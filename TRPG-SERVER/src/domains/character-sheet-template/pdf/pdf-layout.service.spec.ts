import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException
} from '@nestjs/common'
import {
  addPdfManualPlacement,
  createPdfLayoutDraft,
  type PdfAsset,
  type PdfLayoutDraft,
  type PdfLayoutRevision,
  type SheetLayout
} from '@trpg/sheet-engine'
import type { CharacterSheetTemplateEntity } from '../models/character-sheet-template.entity'
import { CharacterSheetTemplateRepository } from '../repositories/character-sheet-template.repository'
import { PdfLayoutService } from './pdf-layout.service'
import { PdfParserService } from './pdf-parser.service'
import { PdfQuotaExceededException } from './pdf-quota-exception'
import { PdfStorageError, PdfStorageRepository } from './pdf-storage.repository'

describe('PdfLayoutService authorization and attachment contracts', () => {
  let service: PdfLayoutService
  let template: CharacterSheetTemplateEntity
  let asset: PdfAsset
  let draft: PdfLayoutDraft
  let revisions: Map<string, PdfLayoutRevision>
  const templates = { findById: jest.fn() }
  const parser = { parse: jest.fn() }
  const storage = {
    putAsset: jest.fn(),
    getAsset: jest.fn(),
    readAssetBytes: jest.fn(),
    putRevision: jest.fn(),
    getRevision: jest.fn()
  }

  function pdfLayout(revisionId: string, id = 'pdf-layout'): SheetLayout {
    return { id, name: 'PDF', base: { pattern: 'pdf', pdfRevisionId: revisionId } }
  }

  function revision(id: string, overrides: Partial<PdfLayoutRevision> = {}): PdfLayoutRevision {
    const value: PdfLayoutRevision = {
      ...draft,
      pdfRevisionId: id,
      ownerId: 'owner',
      templateId: 'template',
      createdAt: '2026-11-30T00:00:00.000Z',
      ...overrides
    }
    revisions.set(id, value)
    return value
  }

  function withReference(id: string): CharacterSheetTemplateEntity {
    return { ...template, layouts: [pdfLayout(id)] }
  }

  beforeEach(() => {
    template = {
      templateId: 'template',
      authorDiscordUserId: 'owner',
      status: 'draft',
      version: '0.1.0',
      schemaVersion: 3,
      name: 'Test',
      tags: [],
      visibility: 'private',
      settings: { rounding: 'floor' },
      draftRevision: 1,
      sections: [
        {
          id: 'main',
          label: 'Main',
          fields: [
            {
              id: 'hp',
              uid: 'hp-uid',
              label: 'HP',
              type: 'scalar',
              valueType: 'number',
              parts: true,
              partsKeys: [{ id: 'bonus', label: 'Bonus' }]
            }
          ]
        }
      ],
      layouts: [],
      defaultLayoutId: null,
      tables: []
    }
    asset = {
      assetId: 'asset',
      ownerId: 'owner',
      templateId: 'template',
      byteSize: 10,
      sha256: 'a'.repeat(64),
      detectorVersion: 'test',
      createdAt: '2026-11-30T00:00:00.000Z',
      pages: [
        { pageIndex: 0, widthAtScale1: 600, heightAtScale1: 800, rotation: 0, cropBox: [0, 0, 600, 800], userUnit: 1 }
      ],
      widgets: []
    }
    draft = addPdfManualPlacement(
      createPdfLayoutDraft(asset),
      0,
      { x: 0, y: 0, width: 10000, height: 10000 },
      'placement'
    )
    draft.placements[0].binding = { kind: 'field', fieldUid: 'hp-uid', expectedType: 'scalar:number' }
    revisions = new Map()
    templates.findById.mockImplementation(async (id: string) => (id === template.templateId ? template : null))
    parser.parse.mockResolvedValue({
      detectorVersion: asset.detectorVersion,
      pages: asset.pages,
      widgets: asset.widgets
    })
    storage.putAsset.mockResolvedValue(asset)
    storage.getAsset.mockImplementation(async (ownerId: string, _templateId: string, id: string) =>
      ownerId === asset.ownerId && id === asset.assetId ? asset : null
    )
    storage.getRevision.mockImplementation(async (ownerId: string, templateId: string, id: string) => {
      const stored = revisions.get(id)
      return stored?.ownerId === ownerId && stored.templateId === templateId ? stored : null
    })
    storage.putRevision.mockImplementation(
      async (ownerId: string, templateId: string, requestId: string, input: PdfLayoutDraft) => ({
        ...input,
        ownerId,
        templateId,
        pdfRevisionId: `saved-${requestId}`,
        createdAt: asset.createdAt
      })
    )
    storage.readAssetBytes.mockResolvedValue(Buffer.from('%PDF-test'))
    service = new PdfLayoutService(
      templates as unknown as CharacterSheetTemplateRepository,
      storage as unknown as PdfStorageRepository,
      parser as unknown as PdfParserService
    )
  })

  it('accepts an owner private/published template and passes only parsed metadata and bytes to storage', async () => {
    template.status = 'published'
    const bytes = Buffer.from('%PDF-test')
    await expect(service.upload('template', 'owner', 'upload:1', bytes)).resolves.toBe(asset)
    expect(parser.parse).toHaveBeenCalledWith(bytes)
    expect(storage.putAsset).toHaveBeenCalledWith('owner', 'template', 'upload:1', bytes, {
      detectorVersion: 'test',
      pages: asset.pages,
      widgets: []
    })
  })

  it.each(['public', 'unlisted', 'private'] as const)(
    'does not turn %s visibility into PDF permission for another owner',
    async (visibility) => {
      template.visibility = visibility
      await expect(service.asset('template', 'stranger', 'asset')).rejects.toBeInstanceOf(ForbiddenException)
      await expect(service.upload('template', 'stranger', 'id', Buffer.from('PDF'))).rejects.toBeInstanceOf(
        ForbiddenException
      )
      expect(storage.getAsset).not.toHaveBeenCalled()
      expect(parser.parse).not.toHaveBeenCalled()
    }
  )

  it('rejects missing templates and the system identity before storage access', async () => {
    await expect(service.asset('missing', 'owner', 'asset')).rejects.toBeInstanceOf(NotFoundException)
    template.authorDiscordUserId = 'system'
    await expect(service.prepare('template', 'system', 'prepare', draft)).rejects.toBeInstanceOf(ForbiddenException)
    expect(storage.putRevision).not.toHaveBeenCalled()
  })

  it('keeps deprecated templates readable but refuses uploads and new candidates', async () => {
    template.status = 'deprecated'
    await expect(service.asset('template', 'owner', 'asset')).resolves.toBe(asset)
    await expect(service.upload('template', 'owner', 'upload', Buffer.from('PDF'))).rejects.toBeInstanceOf(
      ConflictException
    )
    await expect(service.prepare('template', 'owner', 'prepare', draft)).rejects.toBeInstanceOf(ConflictException)
    expect(storage.putAsset).not.toHaveBeenCalled()
    expect(storage.putRevision).not.toHaveBeenCalled()
  })

  it('rejects empty or oversized PDF and invalid idempotency IDs before parsing', async () => {
    await expect(service.upload('template', 'owner', 'upload', Buffer.alloc(0))).rejects.toBeInstanceOf(
      BadRequestException
    )
    await expect(
      service.upload('template', 'owner', 'upload', Buffer.alloc(20 * 1024 * 1024 + 1))
    ).rejects.toBeInstanceOf(BadRequestException)
    await expect(service.upload('template', 'owner', 'invalid id', Buffer.from('PDF'))).rejects.toBeInstanceOf(
      BadRequestException
    )
    expect(parser.parse).not.toHaveBeenCalled()
  })

  it('does not expose a different template asset just because both templates belong to the owner', async () => {
    asset.templateId = 'other-origin'
    await expect(service.asset('template', 'owner', 'asset')).rejects.toBeInstanceOf(NotFoundException)
    await expect(service.bytes('template', 'owner', 'asset')).rejects.toBeInstanceOf(NotFoundException)
    await expect(service.prepare('template', 'owner', 'prepare', draft)).rejects.toBeInstanceOf(NotFoundException)
    expect(storage.readAssetBytes).not.toHaveBeenCalled()
    expect(storage.putRevision).not.toHaveBeenCalled()
  })

  it('permits shared asset bytes when a same-owner fork has its own associated revision', async () => {
    asset.templateId = 'source-template'
    revision('fork-revision')
    template.layouts = [pdfLayout('fork-revision')]
    await expect(service.bytes('template', 'owner', 'asset')).resolves.toEqual(Buffer.from('%PDF-test'))
    expect(storage.getRevision).toHaveBeenCalledWith('owner', 'template', 'fork-revision')
    expect(storage.readAssetBytes).toHaveBeenCalledWith('owner', 'template', 'asset')
  })

  it('requires a destination-scoped revision when reading a candidate', async () => {
    revision('foreign', { templateId: 'different-template' })
    await expect(service.revision('template', 'owner', 'foreign')).rejects.toBeInstanceOf(NotFoundException)
    expect(storage.getRevision).toHaveBeenCalledWith('owner', 'template', 'foreign')
  })

  it.each([
    ['unknown outer property', () => ({ ...draft, unexpected: true })],
    ['missing page', () => ({ ...draft, placements: [{ ...draft.placements[0], pageIndex: 1 }] })],
    [
      'duplicate number',
      () => ({ ...draft, placements: [draft.placements[0], { ...draft.placements[0], placementId: 'second' }] })
    ],
    ['counter at used number', () => ({ ...draft, nextPlacementNumber: 1 })]
  ] as const)('rejects candidate %s before persistence', async (_name, input) => {
    await expect(service.prepare('template', 'owner', 'candidate', input())).rejects.toBeInstanceOf(BadRequestException)
    expect(storage.putRevision).not.toHaveBeenCalled()
  })

  it('rejects an absent base and changing a persisted placement number', async () => {
    await expect(
      service.prepare('template', 'owner', 'missing-base', { ...draft, basePdfRevisionId: 'missing' })
    ).rejects.toBeInstanceOf(NotFoundException)
    revision('base')
    await expect(
      service.prepare('template', 'owner', 'renumber', {
        ...draft,
        basePdfRevisionId: 'base',
        nextPlacementNumber: 3,
        placements: [{ ...draft.placements[0], number: 2 }]
      })
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(storage.putRevision).not.toHaveBeenCalled()
  })

  it('allows a shape-valid mapping to a new unsaved field until the merged template is attached', async () => {
    const input = {
      ...draft,
      placements: [
        {
          ...draft.placements[0],
          binding: { kind: 'field' as const, fieldUid: 'new-unsaved', expectedType: 'scalar:number' as const }
        }
      ]
    }
    await expect(service.prepare('template', 'owner', 'new-field', input)).resolves.toMatchObject({
      placements: input.placements
    })
    expect(storage.putRevision).toHaveBeenCalledWith('owner', 'template', 'new-field', input)
    revision('candidate', input)
    const candidate = withReference('candidate')
    await expect(service.validateReferences(template, candidate)).rejects.toBeInstanceOf(BadRequestException)
    candidate.sections = [
      {
        id: 'main',
        label: 'Main',
        fields: [{ id: 'new', uid: 'new-unsaved', label: 'New', type: 'scalar', valueType: 'number' }]
      }
    ]
    await expect(service.validateReferences(template, candidate)).resolves.toBeUndefined()
  })

  it('validates declared numeric parts when attaching a new reference', async () => {
    revision('valid-part', {
      placements: [
        {
          ...draft.placements[0],
          binding: { kind: 'field', fieldUid: 'hp-uid', expectedType: 'scalar:number', part: 'bonus' }
        }
      ]
    })
    await expect(service.validateReferences(template, withReference('valid-part'))).resolves.toBeUndefined()
    revision('invalid-part', {
      placements: [
        {
          ...draft.placements[0],
          binding: { kind: 'field', fieldUid: 'hp-uid', expectedType: 'scalar:number', part: 'removed-part' }
        }
      ]
    })
    await expect(service.validateReferences(template, withReference('invalid-part'))).rejects.toBeInstanceOf(
      BadRequestException
    )
  })

  it.each([
    { type: 'scalar', valueType: 'text' },
    { type: 'computed', resultType: 'number', formula: '1' }
  ])('uses expectedType to reject a changed field kind/type with the same UID: %j', async (fieldType) => {
    revision('candidate')
    const candidate = withReference('candidate')
    candidate.sections = [
      {
        id: 'main',
        label: 'Main',
        fields: [{ id: 'hp', uid: 'hp-uid', label: 'HP', ...fieldType }]
      }
    ]
    await expect(service.validateReferences(template, candidate)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('retains an identical immutable reference after fields disappear without reading or rewriting the revision', async () => {
    const before = withReference('retained')
    const candidate = { ...before, sections: [] }
    await expect(service.validateReferences(before, candidate)).resolves.toBeUndefined()
    expect(storage.getRevision).not.toHaveBeenCalled()
    expect(storage.putRevision).not.toHaveBeenCalled()
  })

  it('does not transfer retained-reference leniency to a new layout or candidate', async () => {
    revision('candidate', {
      placements: [
        { ...draft.placements[0], binding: { kind: 'field', fieldUid: 'deleted', expectedType: 'scalar:number' } }
      ]
    })
    const before = withReference('candidate')
    const candidate = { ...before, layouts: [pdfLayout('candidate', 'different-layout')] }
    await expect(service.validateReferences(before, candidate)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('rejects a stale base even when the candidate has otherwise valid fields and numbers', async () => {
    revision('old')
    revision('candidate', { basePdfRevisionId: 'stale' })
    await expect(service.validateReferences(withReference('old'), withReference('candidate'))).rejects.toBeInstanceOf(
      ConflictException
    )
    revision('candidate', { basePdfRevisionId: 'old' })
    await expect(service.validateReferences(withReference('old'), withReference('candidate'))).resolves.toBeUndefined()
  })

  it('requires null base for a replacement PDF and permits its new numbering', async () => {
    revision('old', { assetId: 'old-asset', nextPlacementNumber: 99 })
    revision('replacement', { basePdfRevisionId: 'old' })
    await expect(service.validateReferences(withReference('old'), withReference('replacement'))).rejects.toBeInstanceOf(
      ConflictException
    )
    revision('replacement', { basePdfRevisionId: null })
    await expect(
      service.validateReferences(withReference('old'), withReference('replacement'))
    ).resolves.toBeUndefined()
  })

  it('rejects system attachments and missing or cross-template revisions', async () => {
    await expect(
      service.validateReferences(null, { ...withReference('missing'), authorDiscordUserId: 'system' })
    ).rejects.toBeInstanceOf(ForbiddenException)
    await expect(service.validateReferences(null, withReference('missing'))).rejects.toBeInstanceOf(BadRequestException)
    revision('foreign', { templateId: 'foreign-template' })
    await expect(service.validateReferences(null, withReference('foreign'))).rejects.toBeInstanceOf(BadRequestException)
  })

  it('forks a same-owner placement revision while preserving numbers and clearing obsolete bindings', async () => {
    const old = revision('source', {
      nextPlacementNumber: 9,
      placements: [
        {
          ...draft.placements[0],
          number: 7,
          binding: { kind: 'field', fieldUid: 'deleted', expectedType: 'scalar:number' }
        }
      ]
    })
    template.layouts = [{ id: 'cards', name: 'Cards', base: { pattern: 'stack' } }, pdfLayout('source')]
    const result = await service.forkLayouts(template, 'target-template', 'owner')
    expect(storage.putRevision).toHaveBeenCalledWith(
      'owner',
      'target-template',
      'fork:target-template:pdf-layout',
      expect.objectContaining({
        assetId: asset.assetId,
        basePdfRevisionId: null,
        nextPlacementNumber: 9,
        placements: [{ ...old.placements[0], binding: null }]
      })
    )
    expect(result.layouts[1].base.pdfRevisionId).toBe('saved-fork:target-template:pdf-layout')
    expect(result.layouts[0]).toBe(template.layouts[0])
    expect(result.warnings).toEqual([
      {
        code: 'sheet-layout-ref-removed',
        path: 'layouts.1.base.pdfRevisionId',
        message: expect.stringContaining('枠7')
      }
    ])
    expect(old.placements[0].binding).not.toBeNull()
  })

  it('rejects cross-owner PDF forks before loading the revision but keeps card-only forks available', async () => {
    template.layouts = [pdfLayout('source')]
    await expect(service.forkLayouts(template, 'target', 'stranger')).rejects.toBeInstanceOf(ForbiddenException)
    expect(storage.getRevision).not.toHaveBeenCalled()
    template.layouts = [{ id: 'cards', name: 'Cards', base: { pattern: 'stack' } }]
    await expect(service.forkLayouts(template, 'target', 'stranger')).resolves.toEqual({
      layouts: template.layouts,
      warnings: []
    })
  })

  it('preserves quota diagnostics and maps transaction readiness failures to 503', async () => {
    storage.putAsset.mockRejectedValueOnce(
      new PdfStorageError('pdf-storage-quota-exceeded', { usedBytes: 100, limitBytes: 100, requestedBytes: 1 })
    )
    const quotaFailure = service.upload('template', 'owner', 'upload', Buffer.from('PDF'))
    await expect(quotaFailure).rejects.toBeInstanceOf(PdfQuotaExceededException)
    await expect(quotaFailure).rejects.toMatchObject({
      status: 409,
      usage: { usedBytes: 100, limitBytes: 100, requestedBytes: 1 }
    })
    storage.getAsset.mockRejectedValueOnce(new PdfStorageError('pdf-storage-transactions-required'))
    await expect(service.asset('template', 'owner', 'asset')).rejects.toBeInstanceOf(ServiceUnavailableException)
  })

  it('reports a draft above its logical byte budget as 413 rather than a storage outage', async () => {
    storage.putRevision.mockRejectedValueOnce(new PdfStorageError('pdf-layout-too-large'))
    await expect(service.prepare('template', 'owner', 'too-large', draft)).rejects.toMatchObject({ status: 413 })
  })
})
