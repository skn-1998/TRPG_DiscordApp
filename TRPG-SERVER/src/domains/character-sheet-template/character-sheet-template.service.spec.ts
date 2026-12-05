import { TypedEventService } from '../../core/events/typed-event.service'
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import type { SheetLayout } from '@trpg/sheet-engine'
import { v4 as uuidv4 } from 'uuid'
import { CharacterSheetTemplateService } from './character-sheet-template.service'
import { PdfLayoutService } from './pdf/pdf-layout.service'
import type { UpdateCharacterSheetTemplateDto } from './dto/update-character-sheet-template.dto'
import { CharacterSheetTemplateRepository } from './repositories/character-sheet-template.repository'
import { TEMPLATE_VALIDATION_PORT, TemplateValidationPort } from './validation/template-validation.port'
import {
  CharacterSheetTemplateEntity,
  CharacterSheetTemplateSummary,
  SheetTemplateStatus,
  SheetTemplateVisibility
} from './models/character-sheet-template.entity'

jest.mock('uuid', () => ({ v4: jest.fn() }))

describe('CharacterSheetTemplateService', () => {
  let service: CharacterSheetTemplateService
  let repository: jest.Mocked<CharacterSheetTemplateRepository>
  let validationPort: jest.Mocked<TemplateValidationPort>

  const template: CharacterSheetTemplateEntity = {
    templateId: 'template-1',
    status: 'draft',
    version: '0.1.0',
    schemaVersion: 3,
    name: 'Template',
    tags: [],
    visibility: 'private',
    authorDiscordUserId: 'user-1',
    sections: [
      {
        id: 'main',
        fields: [{ id: 'hp', uid: 'uid-hp', label: 'HP', type: 'scalar' }]
      }
    ],
    layouts: [],
    defaultLayoutId: null,
    tables: [],
    settings: { rounding: 'floor' },
    draftRevision: 1
  }

  const layout = (overrides: Partial<SheetLayout> = {}): SheetLayout => ({
    id: 'layout_a',
    name: 'Layout A',
    base: { pattern: 'stack' },
    ...overrides
  })

  const summary = (
    templateId: string,
    authorDiscordUserId: string,
    status: SheetTemplateStatus,
    visibility: SheetTemplateVisibility
  ): CharacterSheetTemplateSummary => ({
    templateId,
    status,
    version: '1.0.0',
    schemaVersion: 3,
    name: templateId,
    tags: [],
    visibility,
    authorDiscordUserId,
    draftRevision: 1
  })

  beforeEach(async () => {
    const repositoryMock = {
      create: jest.fn(),
      findById: jest.fn(),
      findListedSummariesForRequester: jest.fn(),
      updateDraft: jest.fn(),
      updateLayouts: jest.fn(),
      patchMetadata: jest.fn(),
      publish: jest.fn(),
      deprecatePublished: jest.fn(),
      removeDraft: jest.fn()
    }

    const validationPortMock = {
      validateForSave: jest.fn(),
      validateForPublish: jest.fn()
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: TypedEventService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
        CharacterSheetTemplateService,
        { provide: PdfLayoutService, useValue: { validateReferences: jest.fn(), forkLayouts: jest.fn(async (source) => ({ layouts: source.layouts, warnings: [] })) } },
        { provide: CharacterSheetTemplateRepository, useValue: repositoryMock },
        { provide: TEMPLATE_VALIDATION_PORT, useValue: validationPortMock }
      ]
    }).compile()

    service = moduleRef.get(CharacterSheetTemplateService)
    repository = moduleRef.get(CharacterSheetTemplateRepository)
    validationPort = moduleRef.get(TEMPLATE_VALIDATION_PORT)
    ;(uuidv4 as jest.Mock).mockReturnValue('generated-template-id')
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  it('draft 作成時は authorDiscordUserId と layouts を組み立て、保存前検証を通す', async () => {
    repository.create.mockImplementation(async (entity) => entity)
    const layouts = [{ id: 'table_play', name: '卓用', base: { pattern: '01' } }]

    // Test intent: create の組み立てから M-1 の 2 キーが消える退行を repository 境界で検出する。
    const result = await service.create(
      {
        name: 'New Template',
        sections: template.sections,
        layouts,
        defaultLayoutId: 'table_play',
        settings: { rounding: 'round' }
      },
      'user-1'
    )

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: 'generated-template-id',
        status: 'draft',
        version: '0.1.0',
        schemaVersion: 3,
        name: 'New Template',
        authorDiscordUserId: 'user-1',
        visibility: 'private',
        draftRevision: 1,
        layouts,
        defaultLayoutId: 'table_play',
        settings: { rounding: 'round' }
      })
    )
    expect(validationPort.validateForSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'New Template' }))
    expect(result).toMatchObject({
      authorDiscordUserId: 'user-1', layouts, defaultLayoutId: 'table_play', layoutReport: { warnings: [] }
    })
  })

  it('T-56/C-41: create は下地と同値の width を差分形へ正規化して repository.create に渡す', async () => {
    repository.create.mockImplementation(async (entity) => entity)
    const sections = [{
      id: 'main', label: 'Main', layout: { preset: 'grid', columns: 2 },
      fields: [{
        id: 'hp', uid: 'uid-hp', label: 'HP', type: 'scalar', valueType: 'number', layout: { span: 1 }
      }]
    }]

    // Test intent: create が prepare の戻り（正規化済み entity）を捨てて生の entity を repository へ渡す退行を検出する。repository.create(entity) に戻すと赤。
    const result = await service.create({
      name: 'Normalized Template',
      sections,
      layouts: [layout({ items: { 'uid-hp': { width: 1 } } })],
      defaultLayoutId: 'layout_a'
    }, 'user-1')

    expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({
      layouts: [layout()],
      defaultLayoutId: 'layout_a'
    }))
    expect(result.layouts).toEqual([layout()])
    expect(result.layoutReport.warnings).toEqual([])
  })

  it('U-29: create はひな形を validateForSave で検証してから layouts を prepare する', async () => {
    const sections = [{ id: 'main', label: 'Main' }] as unknown as CharacterSheetTemplateEntity['sections']
    validationPort.validateForSave.mockRejectedValueOnce(new BadRequestException(['invalid sections']))

    // Test intent: prepare を validateForSave より先に置くと、崩れた sections の走査で TypeError になり 400 が 500 に化ける退行を検出する。
    await expect(service.create({ name: 'Invalid sections', sections }, 'user-1'))
      .rejects.toBeInstanceOf(BadRequestException)
    expect(repository.create).not.toHaveBeenCalled()
  })

  it('U-23: 同じ name の 2 レイアウトを含む create は name-duplicate warning を応答で返す', async () => {
    const layouts = [
      layout({ id: 'layout_a', name: 'Duplicate' }),
      layout({ id: 'layout_b', name: 'Duplicate' })
    ]
    repository.create.mockImplementation(async (entity) => entity)

    // Test intent: validate の警告を report に合流しない、または create の応答で捨てる退行を検出する。
    const result = await service.create({
      name: 'Duplicate names',
      layouts,
      defaultLayoutId: 'layout_a'
    }, 'user-1')

    expect(result.layoutReport.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-name-duplicate' })
    ])
  })

  it('自分所有の draft を新しい要求者所有 draft として fork できる', async () => {
    repository.findById.mockResolvedValue(template)
    repository.create.mockImplementation(async (entity) => entity)

    const result = await service.fork('template-1', 'user-1')

    expect(result.templateId).not.toBe(template.templateId)
    expect(result).toMatchObject({
      status: 'draft',
      draftRevision: 1,
      authorDiscordUserId: 'user-1'
    })
  })

  it.each(['published', 'deprecated'] as const)('自分所有の status=%s も fork できる', async (status) => {
    repository.findById.mockResolvedValue({ ...template, status })
    repository.create.mockImplementation(async (entity) => entity)

    const result = await service.fork('template-1', 'user-1')

    expect(result.templateId).not.toBe(template.templateId)
    expect(result).toMatchObject({
      status: 'draft',
      draftRevision: 1,
      authorDiscordUserId: 'user-1'
    })
  })

  it('published かつ public の複製元でも fork 生成物は private にする', async () => {
    repository.findById.mockResolvedValue({ ...template, status: 'published', visibility: 'public' })
    repository.create.mockImplementation(async (entity) => entity)

    const result = await service.fork('template-1', 'user-1')

    expect(result.visibility).toBe('private')
  })

  it('T-39: fork 生成物は名前を加工し version とテンプレート定義を複製元から継承する', async () => {
    const layouts = [{
      id: 'reading', name: '読み物用', base: { pattern: '10' }, items: { 'uid-hp': { width: 2 } }
    }]
    const source: CharacterSheetTemplateEntity = {
      ...template,
      version: '2.3.4',
      name: 'CoC Template',
      gameSystemId: 'Cthulhu7th',
      tags: ['coc', 'horror'],
      license: 'CC-BY-4.0',
      layouts,
      defaultLayoutId: 'reading',
      tables: [{ id: 'damage-bonus', resultType: 'number', rows: [] }],
      settings: { rounding: 'ceil', locale: 'ja' }
    }
    repository.findById.mockResolvedValue(source)
    repository.create.mockImplementation(async (entity) => entity)

    const result = await service.fork('template-1', 'user-1')

    // Test intent: fork の明示列挙から M-1 の 2 キーが消える退行を生成物で検出する。
    expect(result).toMatchObject({
      name: 'CoC Template のコピー',
      version: source.version,
      gameSystemId: source.gameSystemId,
      tags: source.tags,
      license: source.license,
      sections: source.sections,
      layouts,
      defaultLayoutId: 'reading',
      tables: source.tables,
      settings: source.settings
    })
    // Test intent: T-39 fork が create の共通 prepare を外れ、複製先参照を失う退行を検出する。
    expect(result.layoutReport.warnings).toEqual([])
    expect(result.layouts[0].items).toEqual({ 'uid-hp': { width: 2 } })
  })

  it('fork 生成物の forkedFrom に複製元の templateId と version を記録する', async () => {
    repository.findById.mockResolvedValue({ ...template, version: '1.2.3' })
    repository.create.mockImplementation(async (entity) => entity)

    const result = await service.fork('template-1', 'user-1')

    expect(result.forkedFrom).toStrictEqual({ templateId: 'template-1', version: '1.2.3' })
  })

  it('system 所有 published を非所有者が fork できる', async () => {
    repository.findById.mockResolvedValue({
      ...template,
      status: 'published',
      authorDiscordUserId: 'system'
    })
    repository.create.mockImplementation(async (entity) => entity)

    const result = await service.fork('template-1', 'user-1')

    expect(result).toMatchObject({ authorDiscordUserId: 'user-1', status: 'draft' })
  })

  it('system 所有 deprecated の fork は 409 にする', async () => {
    repository.findById.mockResolvedValue({
      ...template,
      status: 'deprecated',
      authorDiscordUserId: 'system'
    })

    await expect(service.fork('template-1', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    expect(repository.create).not.toHaveBeenCalled()
  })

  it.each(['draft', 'published', 'deprecated'] as const)(
    '第三者所有の status=%s は fork を 403 にする',
    async (status) => {
      repository.findById.mockResolvedValue({ ...template, status, authorDiscordUserId: 'other-user' })

      await expect(service.fork('template-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
      expect(repository.create).not.toHaveBeenCalled()
    }
  )

  it('存在しない templateId の fork は 404 にする', async () => {
    repository.findById.mockResolvedValue(null)

    await expect(service.fork('missing', 'user-1')).rejects.toBeInstanceOf(NotFoundException)
    expect(repository.create).not.toHaveBeenCalled()
  })

  it('fork の保存前検証に失敗した場合は repository.create を呼ばない', async () => {
    repository.findById.mockResolvedValue(template)
    validationPort.validateForSave.mockRejectedValue(new BadRequestException('invalid template'))

    await expect(service.fork('template-1', 'user-1')).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.create).not.toHaveBeenCalled()
  })

  it('fork は複製元に対する update 系 repository 操作を行わない', async () => {
    repository.findById.mockResolvedValue(template)
    repository.create.mockImplementation(async (entity) => entity)

    await service.fork('template-1', 'user-1')

    expect(repository.updateDraft).not.toHaveBeenCalled()
    expect(repository.patchMetadata).not.toHaveBeenCalled()
    expect(repository.publish).not.toHaveBeenCalled()
    expect(repository.deprecatePublished).not.toHaveBeenCalled()
    expect(repository.removeDraft).not.toHaveBeenCalled()
  })

  it('一覧は自分の全テンプレートと system published のサマリー取得に委譲する', async () => {
    const summaries = [
      summary('own-private', 'user-1', 'draft', 'private'),
      summary('system-published', 'system', 'published', 'private')
    ]
    repository.findListedSummariesForRequester.mockResolvedValue(summaries)

    const result = await service.findSummaries('user-1')

    expect(result).toBe(summaries)
    expect(repository.findListedSummariesForRequester).toHaveBeenCalledWith('user-1')
  })

  it('単体取得は所有者のみ許可する', async () => {
    repository.findById.mockResolvedValue(template)

    await expect(service.findOne('template-1', 'other-user')).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('findOne は system published でも非所有者を 403 にする', async () => {
    repository.findById.mockResolvedValue({
      ...template,
      status: 'published',
      authorDiscordUserId: 'system'
    })

    await expect(service.findOne('template-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('存在しないテンプレートは 404', async () => {
    repository.findById.mockResolvedValue(null)

    await expect(service.findOne('missing', 'user-1')).rejects.toBeInstanceOf(NotFoundException)
  })

  it.each([
    ['resolveForCreate', 'published'],
    ['resolvePinnedRevision', 'published'],
    ['resolvePinnedRevision', 'deprecated']
  ] as const)('%s は status=%s / version 一致を受理する', async (method, status) => {
    const resolved = { ...template, status, version: '1.0.0' }
    repository.findById.mockResolvedValue(resolved)

    await expect(service[method]('template-1', '1.0.0', 'user-1')).resolves.toBe(resolved)
    expect(repository.findById).toHaveBeenCalledWith('template-1')
  })

  it.each([
    ['resolveForCreate', 'published'],
    ['resolvePinnedRevision', 'published'],
    ['resolvePinnedRevision', 'deprecated']
  ] as const)('%s は system 所有の status=%s / version 一致を非所有者にも許可する', async (method, status) => {
    const resolved = { ...template, status, version: '1.0.0', authorDiscordUserId: 'system' }
    repository.findById.mockResolvedValue(resolved)

    await expect(service[method]('template-1', '1.0.0', 'user-1')).resolves.toBe(resolved)
    expect(repository.findById).toHaveBeenCalledWith('template-1')
  })

  it.each(['resolveForCreate', 'resolvePinnedRevision'] as const)(
    '%s は存在しないテンプレートを 404 にする',
    async (method) => {
      repository.findById.mockResolvedValue(null)

      await expect(service[method]('missing', '1.0.0', 'user-1')).rejects.toBeInstanceOf(NotFoundException)
    }
  )

  it.each(['resolveForCreate', 'resolvePinnedRevision'] as const)(
    '%s は第三者所有テンプレートを従来どおり 403 にする',
    async (method) => {
      repository.findById.mockResolvedValue({ ...template, status: 'published', version: '1.0.0' })

      await expect(service[method]('template-1', '1.0.0', 'other-user')).rejects.toBeInstanceOf(ForbiddenException)
    }
  )

  it.each([
    ['resolveForCreate', 'draft', '1.0.0', 'sheet template for create must be published at the requested version'],
    ['resolveForCreate', 'deprecated', '1.0.0', 'sheet template for create must be published at the requested version'],
    ['resolveForCreate', 'published', '0.9.0', 'sheet template for create must be published at the requested version'],
    [
      'resolvePinnedRevision',
      'draft',
      '1.0.0',
      'pinned sheet template revision must be published or deprecated at the requested version'
    ],
    [
      'resolvePinnedRevision',
      'published',
      '0.9.0',
      'pinned sheet template revision must be published or deprecated at the requested version'
    ]
  ] as const)(
    '%s は status=%s / requested version=%s を固有メッセージの 409 にする',
    async (method, status, version, message) => {
      repository.findById.mockResolvedValue({ ...template, status, version: '1.0.0' })
      const resolution = service[method]('template-1', version, 'user-1')

      await expect(resolution).rejects.toMatchObject({ message })
      await expect(resolution).rejects.toBeInstanceOf(ConflictException)
    }
  )

  it.each([
    ['resolveForCreate', 'draft'],
    ['resolveForCreate', 'deprecated'],
    ['resolvePinnedRevision', 'draft']
  ] as const)('%s は system 所有でも status=%s を 409 にする', async (method, status) => {
    repository.findById.mockResolvedValue({
      ...template,
      status,
      version: '1.0.0',
      authorDiscordUserId: 'system'
    })

    await expect(service[method]('template-1', '1.0.0', 'user-1')).rejects.toBeInstanceOf(ConflictException)
  })

  it('draft autosave は draftRevision 不一致を 409 にする', async () => {
    repository.findById.mockResolvedValue(template)

    await expect(service.update('template-1', { draftRevision: 0, name: 'Updated' }, 'user-1')).rejects.toBeInstanceOf(
      ConflictException
    )
    expect(repository.updateDraft).not.toHaveBeenCalled()
  })

  it('system 所有 draft の更新は非所有者を 403 にする', async () => {
    repository.findById.mockResolvedValue({ ...template, authorDiscordUserId: 'system' })

    await expect(service.update('template-1', { draftRevision: 1, name: 'Updated' }, 'user-1')).rejects.toBeInstanceOf(
      ForbiddenException
    )
    expect(repository.updateDraft).not.toHaveBeenCalled()
  })

  it.each(['published', 'deprecated'] as const)(
    'system 所有 %s の metadata patch は非所有者を 403 にする',
    async (status) => {
      repository.findById.mockResolvedValue({ ...template, status, authorDiscordUserId: 'system' })

      await expect(service.update('template-1', { name: 'Patched', tags: ['coc'] }, 'user-1')).rejects.toBeInstanceOf(
        ForbiddenException
      )
      expect(repository.patchMetadata).not.toHaveBeenCalled()
    }
  )

  it('draft autosave は構造を検証して draftRevision をインクリメントする repository に委譲する', async () => {
    const layouts = [{ id: 'table_play', name: '卓用', base: { pattern: '01' } }]
    const updated = { ...template, name: 'Updated', layouts, defaultLayoutId: 'table_play', draftRevision: 2 }
    repository.findById.mockResolvedValue(template)
    repository.updateDraft.mockResolvedValue(updated)

    // Test intent: pickDraftUpdate から 2 キーが抜け、受理後に消える退行を repository 引数で検出する。
    const result = await service.update(
      'template-1',
      { draftRevision: 1, name: 'Updated', layouts, defaultLayoutId: 'table_play' },
      'user-1'
    )

    expect(validationPort.validateForSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Updated' }))
    expect(repository.updateDraft).toHaveBeenCalledWith('template-1', 'user-1', 1, {
      name: 'Updated',
      layouts,
      defaultLayoutId: 'table_play'
    })
    expect(result).toEqual({ ...updated, layoutReport: { warnings: [] } })
  })

  it('T-54: draft autosave は省略したレイアウトキーを updateDraft の更新値へ補わない', async () => {
    const updated = { ...template, name: 'Updated', draftRevision: 2 }
    repository.findById.mockResolvedValue(template)
    repository.updateDraft.mockResolvedValue(updated)

    // Test intent: 省略した 2 キーを既定値で $set し、既存レイアウトを消す変異を完全一致で検出する。
    const result = await service.update('template-1', { draftRevision: 1, name: 'Updated' }, 'user-1')

    expect(repository.updateDraft).toHaveBeenCalledWith('template-1', 'user-1', 1, { name: 'Updated' })
    expect(result).toEqual({ ...updated, layoutReport: { warnings: [] } })
  })

  it('U-29: draft update はひな形を validateForSave で検証してから layouts を prepare する', async () => {
    const sections = [{ id: 'main', label: 'Main' }] as unknown as CharacterSheetTemplateEntity['sections']
    repository.findById.mockResolvedValue(template)
    validationPort.validateForSave.mockRejectedValueOnce(new BadRequestException(['invalid sections']))

    // Test intent: prepare を validateForSave より先に置くと、崩れた sections の走査で TypeError になり 400 が 500 に化ける退行を検出する。
    await expect(service.update('template-1', { draftRevision: 1, sections }, 'user-1'))
      .rejects.toBeInstanceOf(BadRequestException)
    expect(repository.updateDraft).not.toHaveBeenCalled()
  })

  it('T-06: 同じ id の layouts を持つ draft update は 400 で保存しない', async () => {
    repository.findById.mockResolvedValue(template)
    const layouts = [layout(), layout({ name: 'Layout B' })]

    // Test intent: draft update が共通 prepare を外れ、重複 id を repository へ渡す退行を検出する。
    await expect(service.update(
      'template-1',
      { draftRevision: 1, layouts, defaultLayoutId: 'layout_a' },
      'user-1'
    )).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.updateDraft).not.toHaveBeenCalled()
  })

  it('T-56: 下地と同値の width を差分形へ正規化して $set.layouts に保存する', async () => {
    const current = {
      ...template,
      sections: [{
        id: 'main', label: 'Main', layout: { preset: 'grid', columns: 2 },
        fields: [{
          id: 'hp', uid: 'uid-hp', label: 'HP', type: 'scalar', valueType: 'number', layout: { span: 1 }
        }]
      }]
    }
    const normalizedLayouts = [layout()]
    repository.findById.mockResolvedValue(current)
    repository.updateDraft.mockImplementation(async (_id, _author, _revision, patch) => ({
      ...current, ...patch, draftRevision: 2
    }))

    // Test intent: normalize の結果を捨て、生の width を $set する退行を検出する。
    const result = await service.update('template-1', {
      draftRevision: 1,
      layouts: [layout({ items: { 'uid-hp': { width: 1 } } })],
      defaultLayoutId: 'layout_a'
    }, 'user-1')

    expect(repository.updateDraft).toHaveBeenCalledWith('template-1', 'user-1', 1, {
      layouts: normalizedLayouts,
      defaultLayoutId: 'layout_a'
    })
    expect(result.layouts).toEqual(normalizedLayouts)
  })

  it('C-41: 正規化済みの current に冗長な width を付けて再送しても $set.layouts は正規化済み', async () => {
    const current = {
      ...template,
      sections: [{
        id: 'main', label: 'Main', layout: { preset: 'grid', columns: 2 },
        fields: [{
          id: 'hp', uid: 'uid-hp', label: 'HP', type: 'scalar', valueType: 'number', layout: { span: 1 }
        }]
      }],
      layouts: [layout()],
      defaultLayoutId: 'layout_a'
    }
    repository.findById.mockResolvedValue(current)
    repository.updateDraft.mockImplementation(async (_id, _author, _revision, patch) => ({
      ...current, ...patch, draftRevision: 2
    }))

    // Test intent: $set 条件の dto.layouts !== undefined の辺を消すと、pickDraftUpdate の生の layouts が deep-equal の辺をすり抜ける退行を検出する。
    await service.update('template-1', {
      draftRevision: 1,
      layouts: [layout({ items: { 'uid-hp': { width: 1 } } })],
      defaultLayoutId: 'layout_a'
    }, 'user-1')

    expect(repository.updateDraft).toHaveBeenCalledWith('template-1', 'user-1', 1, {
      layouts: [layout()],
      defaultLayoutId: 'layout_a'
    })
  })

  it.each([
    ['T-67', layout({ items: { 'uid-hp': { width: 2 } } }), []],
    ['T-68', layout({ sections: { main: { show: false } } }), []],
    ['T-69', layout({ sections: { main: { pattern: 'grid' } } }), [{
      ...template.sections[0], id: 'renamed'
    }]]
  ] as const)('%s: 削除・改名した参照を $set.layouts から除き warning を返す', async (_id, currentLayout, sections) => {
    const current = { ...template, layouts: [currentLayout], defaultLayoutId: 'layout_a' }
    repository.findById.mockResolvedValue(current)
    repository.updateDraft.mockImplementation(async (_templateId, _author, _revision, patch) => ({
      ...current, ...patch, draftRevision: 2
    }))

    // Test intent: prune の結果を $set へ反映しない、または除去通知を応答で捨てる退行を検出する。
    const result = await service.update('template-1', { draftRevision: 1, sections: [...sections] }, 'user-1')

    expect(repository.updateDraft).toHaveBeenCalledWith('template-1', 'user-1', 1, {
      sections: [...sections],
      layouts: [layout()]
    })
    expect(result.layoutReport.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-ref-removed' })
    ])
  })

  it.each([
    { status: 'published' as const, key: 'layouts', dto: { draftRevision: 1, layouts: [] } },
    { status: 'published' as const, key: 'defaultLayoutId', dto: { draftRevision: 1, defaultLayoutId: null } },
    { status: 'deprecated' as const, key: 'layouts', dto: { draftRevision: 1, layouts: [] } },
    { status: 'deprecated' as const, key: 'defaultLayoutId', dto: { draftRevision: 1, defaultLayoutId: null } }
  ])('status=$status の一般 update は $key だけの要求を 400 で拒否する', async ({ status, dto }) => {
    repository.findById.mockResolvedValue({ ...template, status })

    // Test intent: 片方の判定を落とし、レイアウトキーを metadata patch で黙って落とす退行を検出する。
    const update = service.update('template-1', dto, 'user-1')

    await expect(update).rejects.toMatchObject({ message: 'layouts must be updated via the layouts route' })
    await expect(update).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.patchMetadata).not.toHaveBeenCalled()
  })

  it.each(['published', 'deprecated'] as const)(
    'status=%s の一般 update は構造キーとレイアウト 2 キーの同梱を 409 で拒否する',
    async (status) => {
      repository.findById.mockResolvedValue({ ...template, status })

      // Test intent: 400 判定を構造衝突より前へ戻し、同じ全キー payload の応答を状態で分裂させる変異を検出する。
      const update = service.update(
        'template-1',
        { draftRevision: 1, sections: [], layouts: [], defaultLayoutId: null },
        'user-1'
      )

      await expect(update).rejects.toBeInstanceOf(ConflictException)
      expect(repository.patchMetadata).not.toHaveBeenCalled()
    }
  )

  it('published への構造変更は 409', async () => {
    repository.findById.mockResolvedValue({ ...template, status: 'published' })

    await expect(service.update('template-1', { sections: [], draftRevision: 1 }, 'user-1')).rejects.toBeInstanceOf(
      ConflictException
    )
    expect(repository.patchMetadata).not.toHaveBeenCalled()
  })

  it('published は name/tags のメタ patch のみ許可する', async () => {
    const published = { ...template, status: 'published' as const, visibility: 'public' as const }
    const patched = { ...published, name: 'Patched', tags: ['coc'] }
    repository.findById.mockResolvedValue(published)
    repository.patchMetadata.mockResolvedValue(patched)

    const result = await service.update('template-1', { name: 'Patched', tags: ['coc'] }, 'user-1')

    expect(repository.patchMetadata).toHaveBeenCalledWith('template-1', 'user-1', {
      name: 'Patched',
      tags: ['coc']
    })
    expect(result).toEqual({ ...patched, layoutReport: { warnings: [] } })
  })

  it.each([
    { id: 'T-03', layouts: [layout(), layout({ id: 'layout_b', name: 'Layout B' })] },
    { id: 'T-22', layouts: [layout({ id: 'layout_b', name: 'Layout B' })] }
  ])('$id: layouts-only は既定を B へ付け替えて置換保存する', async ({ layouts }) => {
    const current = {
      ...template,
      layouts: [layout(), layout({ id: 'layout_b', name: 'Layout B' })],
      defaultLayoutId: 'layout_a'
    }
    repository.findById.mockResolvedValue(current)
    repository.updateLayouts.mockResolvedValue({ ...current, layouts, defaultLayoutId: 'layout_b', draftRevision: 2 })

    const result = await service.updateLayouts(
      'template-1', { draftRevision: 1, layouts, defaultLayoutId: 'layout_b' }, 'user-1'
    )

    // Test intent: server が既定を自動補完する、または削除した A を patch に残す退行を exact 引数で検出する。
    expect(repository.updateLayouts).toHaveBeenCalledWith('template-1', 'user-1', 1, {
      layouts, defaultLayoutId: 'layout_b'
    })
    expect(result).toMatchObject({ layouts, defaultLayoutId: 'layout_b', layoutReport: { warnings: [] } })
  })

  it('C-41: layouts-only も正規化済みの layouts を $set に渡す', async () => {
    const current = {
      ...template,
      sections: [{
        id: 'main', label: 'Main', layout: { preset: 'grid', columns: 2 },
        fields: [{
          id: 'hp', uid: 'uid-hp', label: 'HP', type: 'scalar', valueType: 'number', layout: { span: 1 }
        }]
      }],
      layouts: [layout()],
      defaultLayoutId: 'layout_a'
    }
    repository.findById.mockResolvedValue(current)
    repository.updateLayouts.mockImplementation(async (_id, _author, _revision, patch) => ({
      ...current, ...patch, draftRevision: 2
    }))

    // Test intent: prepared.entity.layouts でなく merged.layouts／dto.layouts を渡す変異を検出する。
    await service.updateLayouts('template-1', {
      draftRevision: 1,
      layouts: [layout({ items: { 'uid-hp': { width: 1 } } })],
      defaultLayoutId: 'layout_a'
    }, 'user-1')

    expect(repository.updateLayouts.mock.calls[0]?.[3]).toStrictEqual({
      layouts: [layout()],
      defaultLayoutId: 'layout_a'
    })
  })

  it.each([
    ['T-04', 'draft', [layout({ id: 'layout_b', name: 'Layout B' })], 'layout_a'],
    ['T-04', 'published', [layout({ id: 'layout_b', name: 'Layout B' })], 'layout_a'],
    ['T-31', 'draft', [layout()], 'missing'],
    ['T-31', 'published', [layout()], 'missing'],
    ['T-73', 'draft', [layout()], null],
    ['T-73', 'published', [layout()], null]
  ] as const)('%s: status=%s の不正な既定を layouts-only は 400 で保存しない', async (
    _id, status, layouts, defaultLayoutId
  ) => {
    repository.findById.mockResolvedValue({
      ...template, status, layouts: [layout(), layout({ id: 'layout_b', name: 'Layout B' })], defaultLayoutId: 'layout_a'
    })

    // Test intent: prepare の既定参照検査を迂回し、不整合な置換状態を保存する退行を検出する。
    await expect(service.updateLayouts(
      'template-1', { draftRevision: 1, layouts: [...layouts], defaultLayoutId }, 'user-1'
    )).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.updateLayouts).not.toHaveBeenCalled()
  })

  it('T-19/T-64: published の layouts-only は検査済み構造を再検査せず 2 キーだけ保存する', async () => {
    const published = { ...template, status: 'published' as const }
    const layouts = [layout({ items: { 'uid-hp': { width: 2 } } })]
    repository.findById.mockResolvedValue(published)
    repository.updateLayouts.mockResolvedValue({ ...published, layouts, defaultLayoutId: 'layout_a', draftRevision: 2 })

    const result = await service.updateLayouts(
      'template-1', { draftRevision: 1, layouts, defaultLayoutId: 'layout_a' }, 'user-1'
    )

    // Test intent: published を拒否する、構造検査を重ねる、または構造キーを patch に混ぜる退行を検出する。
    expect(validationPort.validateForSave).not.toHaveBeenCalled()
    expect(repository.updateLayouts).toHaveBeenCalledWith('template-1', 'user-1', 1, {
      layouts, defaultLayoutId: 'layout_a'
    })
    expect(result.layoutReport.warnings).toEqual([])
  })

  it.each(['draft', 'published', 'deprecated'] as const)(
    'T-29: system 所有 status=%s の layouts-only は非所有者を 403 にする',
    async (status) => {
      repository.findById.mockResolvedValue({ ...template, status, authorDiscordUserId: 'system' })

      // Test intent: assertOwner を deprecated 判定の後ろへ移すと deprecated ケースが 409 になる退行を検出する。
      await expect(service.updateLayouts(
        'template-1', { draftRevision: 1, layouts: [], defaultLayoutId: null }, 'user-1'
      )).rejects.toBeInstanceOf(ForbiddenException)
      expect(repository.updateLayouts).not.toHaveBeenCalled()
    }
  )

  it('T-34: 同じ内容と版の layouts-only 再送は 2 回目を 409 にする', async () => {
    const updated = { ...template, layouts: [layout()], defaultLayoutId: 'layout_a', draftRevision: 2 }
    const dto = { draftRevision: 1, layouts: [layout()], defaultLayoutId: 'layout_a' }
    repository.findById.mockResolvedValue(template)
    repository.updateLayouts.mockResolvedValueOnce(updated).mockResolvedValueOnce(null)

    await expect(service.updateLayouts('template-1', dto, 'user-1')).resolves.toMatchObject(updated)
    await expect(service.updateLayouts('template-1', dto, 'user-1')).rejects.toBeInstanceOf(ConflictException)
    expect(repository.updateLayouts).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['T-36', 'draft', { sections: [] }],
    ['T-36', 'published', { sections: [] }],
    ['C-28', 'draft', { name: 'Not allowed' }]
  ] as const)('%s: status=%s の layouts-only は許可外キーを 400 にする', async (_id, status, extra) => {
    repository.findById.mockResolvedValue({ ...template, status })

    // Test intent: value が定義された許可外キーを黙って落として 2 キーだけ保存する退行を検出する。
    await expect(service.updateLayouts('template-1', {
      draftRevision: 1, layouts: [], defaultLayoutId: null, ...extra
    } as UpdateCharacterSheetTemplateDto, 'user-1')).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.updateLayouts).not.toHaveBeenCalled()
  })

  it('U-26: 値が undefined の宣言済みキーは layouts-only を 400 にしない', async () => {
    const updated = { ...template, draftRevision: 2 }
    repository.findById.mockResolvedValue(template)
    repository.updateLayouts.mockResolvedValue(updated)
    const dto = {
      draftRevision: 1,
      layouts: [],
      defaultLayoutId: null,
      name: undefined
    } as UpdateCharacterSheetTemplateDto

    // Test intent: 許可外キー判定を Object.keys(dto) に簡略化して宣言済み undefined を拒む退行を検出する。
    await expect(service.updateLayouts('template-1', dto, 'user-1')).resolves.toMatchObject(updated)
    expect(repository.updateLayouts).toHaveBeenCalledWith(
      'template-1', 'user-1', 1, { layouts: [], defaultLayoutId: null }
    )
  })

  it('T-49: deprecated の layouts-only は 409 にする', async () => {
    repository.findById.mockResolvedValue({ ...template, status: 'deprecated' })

    // Test intent: deprecated 凍結判定を外し、repository の CAS まで進む退行を検出する。
    await expect(service.updateLayouts(
      'template-1', { draftRevision: 1, layouts: [], defaultLayoutId: null }, 'user-1'
    )).rejects.toBeInstanceOf(ConflictException)
    expect(repository.updateLayouts).not.toHaveBeenCalled()
  })

  it('T-52: 同名 2 件の layouts-only は成功し warning を返す', async () => {
    const layouts = [layout({ name: 'Duplicate' }), layout({ id: 'layout_b', name: 'Duplicate' })]
    repository.findById.mockResolvedValue(template)
    repository.updateLayouts.mockImplementation(async (_id, _author, _revision, patch) => ({
      ...template, ...patch, draftRevision: 2
    }))

    const result = await service.updateLayouts(
      'template-1', { draftRevision: 1, layouts, defaultLayoutId: 'layout_a' }, 'user-1'
    )

    expect(result.layoutReport.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-name-duplicate' })
    ])
  })

  it.each([
    ['draftRevision', { layouts: [], defaultLayoutId: null }],
    ['layouts', { draftRevision: 1, defaultLayoutId: null }],
    ['defaultLayoutId', { draftRevision: 1, layouts: [] }]
  ])('%s が無い layouts-only は 400 にする', async (_key, dto) => {
    repository.findById.mockResolvedValue(template)

    // Test intent: 置換保存の必須 3 キーのいずれかを省略して現状値を暗黙利用する退行を検出する。
    await expect(service.updateLayouts(
      'template-1', dto as UpdateCharacterSheetTemplateDto, 'user-1'
    )).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.updateLayouts).not.toHaveBeenCalled()
  })

  it('C-26: layouts-only は draftRevision 不一致を内容検査前に 409 にする', async () => {
    repository.findById.mockResolvedValue(template)

    // Test intent: CAS 比較を prepare の後ろへ移すと内容不正が先に 400 になる退行を検出する。
    await expect(service.updateLayouts(
      'template-1', { draftRevision: 0, layouts: [layout()], defaultLayoutId: 'missing' }, 'user-1'
    )).rejects.toBeInstanceOf(ConflictException)
    expect(repository.updateLayouts).not.toHaveBeenCalled()
  })

  it('T-75: draft の PUT と layouts-only は同じ draftRevision で相互に競合する', async () => {
    const patchUpdated = { ...template, draftRevision: 2 }
    repository.findById.mockResolvedValueOnce(template).mockResolvedValueOnce(patchUpdated)
    repository.updateLayouts.mockResolvedValueOnce(patchUpdated)

    await service.updateLayouts('template-1', { draftRevision: 1, layouts: [], defaultLayoutId: null }, 'user-1')
    await expect(service.update('template-1', { draftRevision: 1, name: 'Old PUT' }, 'user-1'))
      .rejects.toBeInstanceOf(ConflictException)

    const putUpdated = { ...template, name: 'PUT', draftRevision: 2 }
    repository.findById.mockReset().mockResolvedValueOnce(template).mockResolvedValueOnce(putUpdated)
    repository.updateDraft.mockResolvedValueOnce(putUpdated)
    await service.update('template-1', { draftRevision: 1, name: 'PUT' }, 'user-1')
    await expect(service.updateLayouts(
      'template-1', { draftRevision: 1, layouts: [], defaultLayoutId: null }, 'user-1'
    )).rejects.toBeInstanceOf(ConflictException)

    // Test intent: どちらか一方が別の版鍵を使い、古い writer が後勝ちする退行を両順序で検出する。
    expect(repository.updateLayouts).toHaveBeenCalledTimes(1)
    expect(repository.updateDraft).toHaveBeenCalledTimes(1)
  })

  it('publish は validateForPublish 後に published へ遷移する', async () => {
    const published = { ...template, status: 'published' as const, visibility: 'public' as const }
    repository.findById.mockResolvedValue({ ...template, visibility: 'public' })
    repository.publish.mockResolvedValue(published)

    const result = await service.publish('template-1', 'user-1')

    expect(validationPort.validateForPublish).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: 'template-1' })
    )
    expect(repository.publish).toHaveBeenCalledWith('template-1', 'user-1', 1, expect.any(Date))
    expect(result).toBe(published)
  })

  it('system 所有 draft の publish は非所有者を 403 にする', async () => {
    repository.findById.mockResolvedValue({ ...template, authorDiscordUserId: 'system', visibility: 'public' })

    await expect(service.publish('template-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
    expect(validationPort.validateForPublish).not.toHaveBeenCalled()
    expect(repository.publish).not.toHaveBeenCalled()
  })

  it('publish は validateForPublish 後に draftRevision 競合が起きたら 409', async () => {
    repository.findById.mockResolvedValue({ ...template, visibility: 'public' })
    repository.publish.mockResolvedValue(null)

    await expect(service.publish('template-1', 'user-1')).rejects.toBeInstanceOf(ConflictException)

    expect(validationPort.validateForPublish).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: 'template-1' })
    )
    expect(repository.publish).toHaveBeenCalledWith('template-1', 'user-1', 1, expect.any(Date))
  })

  it('draft delete は物理削除結果を返す', async () => {
    repository.findById.mockResolvedValue(template)
    repository.removeDraft.mockResolvedValue(template)

    await expect(service.remove('template-1', 'user-1')).resolves.toEqual({
      templateId: 'template-1',
      status: 'draft',
      deleted: true
    })
    expect(repository.removeDraft).toHaveBeenCalledWith('template-1', 'user-1')
  })

  it('system 所有 draft の物理削除は非所有者を 403 にする', async () => {
    repository.findById.mockResolvedValue({ ...template, authorDiscordUserId: 'system' })

    await expect(service.remove('template-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
    expect(repository.removeDraft).not.toHaveBeenCalled()
  })

  it('system 所有 published の delete は非所有者を 403 にする', async () => {
    repository.findById.mockResolvedValue({
      ...template,
      status: 'published',
      authorDiscordUserId: 'system'
    })

    await expect(service.remove('template-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
    expect(repository.removeDraft).not.toHaveBeenCalled()
    expect(repository.deprecatePublished).not.toHaveBeenCalled()
  })

  it('system 所有 deprecated の remove は非所有者を 403 にする', async () => {
    repository.findById.mockResolvedValue({
      ...template,
      status: 'deprecated',
      authorDiscordUserId: 'system'
    })

    await expect(service.remove('template-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
    expect(repository.removeDraft).not.toHaveBeenCalled()
    expect(repository.deprecatePublished).not.toHaveBeenCalled()
  })

  it('published delete は deprecated へ遷移する', async () => {
    const published = { ...template, status: 'published' as const, visibility: 'public' as const }
    const deprecated = { ...published, status: 'deprecated' as const }
    repository.findById.mockResolvedValue(published)
    repository.deprecatePublished.mockResolvedValue(deprecated)

    await expect(service.remove('template-1', 'user-1')).resolves.toBe(deprecated)
    expect(repository.deprecatePublished).toHaveBeenCalledWith('template-1', 'user-1')
  })

  it('Zod 構造検証に失敗した作成は全メッセージを順序どおり配列で 400 にする', async () => {
    let caught: unknown
    try {
      await service.create({ name: '', version: 'not-semver' }, 'user-1')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(BadRequestException)
    expect((caught as BadRequestException).getResponse()).toStrictEqual({
      message: [
        'Invalid string: must match pattern /^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$/',
        'Too small: expected string to have >=1 characters'
      ],
      error: 'Bad Request',
      statusCode: 400
    })
    expect(repository.create).not.toHaveBeenCalled()
  })

  it('T-08/T-38: ひな形に無い uid を指す create は 400 で保存しない', async () => {
    // Test intent: create が参照閉包の検査を通らず、未知 uid を永続化する退行を検出する。
    await expect(service.create({
      name: 'Invalid refs',
      sections: template.sections,
      layouts: [layout({ items: { missing_uid: { width: 2 } } })],
      defaultLayoutId: 'layout_a'
    }, 'user-1')).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.create).not.toHaveBeenCalled()
  })

  it('U-20: shape の崩れた layouts create は例外を漏らさず 400 で保存しない', async () => {
    // Test intent: prepare の第 0 段 parse を外し、後続 3 関数が生 JSON で例外になる退行を検出する。
    await expect(service.create({
      name: 'Invalid shape',
      layouts: [null] as unknown as SheetLayout[],
      defaultLayoutId: null
    }, 'user-1')).rejects.toBeInstanceOf(BadRequestException)
    expect(repository.create).not.toHaveBeenCalled()
  })

  // Test intent: engine の parse の後ろで見せ方の要素を確かめ直し、DB に直接入った文書を読み直す fork だけが 500 や 400 になる退行（U-33・U-20）を検出する。
  it.each(['null', '{}'])(
    'U-33: 見せ方の要素に自前の constructor 鍵（値 %s）がある文書の fork は、その見せ方を値で写して作成する',
    async (constructorJson) => {
      const storedLayout = JSON.parse(
        `{"id":"layout_a","name":"Layout A","base":{"pattern":"stack"},"constructor":${constructorJson}}`
      )
      // Why: 経路が入力をその場で書き換えても気付けるよう、期待値は入力と object を共有しない写しにする。
      const expectedLayout = JSON.parse(
        `{"id":"layout_a","name":"Layout A","base":{"pattern":"stack"},"constructor":${constructorJson}}`
      )
      repository.findById.mockResolvedValue({ ...template, layouts: [storedLayout], defaultLayoutId: 'layout_a' })
      repository.create.mockImplementation(async (entity) => entity)

      await service.fork('template-1', 'user-1')

      expect(repository.create.mock.calls.map(([entity]) => entity.layouts)).toEqual([[expectedLayout]])
    }
  )

  // Test intent: engine の parse の後ろで見せ方の要素を確かめ直し、DB に直接入った文書を読み直す layouts なしの draft の PUT だけが 500 や 400 になる退行（U-33・U-20）を検出する。
  it.each(['null', '{}'])(
    'U-33: 見せ方の要素に自前の constructor 鍵（値 %s）がある draft の layouts なしの PUT は、更新値に layouts を足さない',
    async (constructorJson) => {
      const storedLayout = JSON.parse(
        `{"id":"layout_a","name":"Layout A","base":{"pattern":"stack"},"constructor":${constructorJson}}`
      )
      const current = { ...template, layouts: [storedLayout], defaultLayoutId: 'layout_a' }
      const updated = { ...current, name: 'Updated', draftRevision: 2 }
      repository.findById.mockResolvedValue(current)
      repository.updateDraft.mockResolvedValue(updated)

      const result = await service.update('template-1', { draftRevision: 1, name: 'Updated' }, 'user-1')

      expect(repository.updateDraft.mock.calls).toEqual([['template-1', 'user-1', 1, { name: 'Updated' }]])
      expect(result).toEqual({ ...updated, layoutReport: { warnings: [] } })
    }
  )

  // Test intent: 作成か複製が repository へ渡す前に見せ方の空の object を消し、作成と更新で保存結果が分かれる退行（C-11・C-18）を検出する。
  it.each([
    ['作成', async (layouts: SheetLayout[]) => {
      return service.create({
        name: 'Template with empty objects',
        sections: template.sections,
        layouts,
        defaultLayoutId: 'layout_a'
      }, 'user-1')
    }],
    ['複製', async (layouts: SheetLayout[]) => {
      repository.findById.mockResolvedValue({ ...template, layouts, defaultLayoutId: 'layout_a' })
      return service.fork('template-1', 'user-1')
    }]
  ] as const)('C-11: %s は見せ方の空の object の値を repository へそのまま渡す', async (_operation, save) => {
    const layouts: SheetLayout[] = [{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack', knob: {} },
      sections: { main: { opts: {} } },
      items: { 'uid-hp': { extra: {} } },
      meta: {}
    }]
    // Why: 経路が入力をその場で書き換えても気付けるよう、期待値は入力と object を共有しない写しにする。
    const expected = JSON.parse(JSON.stringify(layouts))
    repository.create.mockImplementation(async (entity) => entity)

    const result = await save(layouts)

    expect(repository.create.mock.calls.map(([entity]) => entity.layouts)).toEqual([expected])
    expect(result.layouts).toEqual(expected)
  })

  // Test intent: draft の PUT かレイアウト専用の PATCH が repository へ渡す前に見せ方の空の object を消し、作成と更新で保存結果が分かれる退行（C-11・C-18）を検出する。
  it.each([
    [
      'draft の PUT',
      async (layouts: SheetLayout[]) => {
        repository.updateDraft.mockImplementation(async (_id, _author, _revision, update) => ({
          ...template,
          ...update,
          draftRevision: 2
        }))
        return service.update(
          'template-1',
          { draftRevision: 1, layouts, defaultLayoutId: 'layout_a' },
          'user-1'
        )
      },
      () => repository.updateDraft.mock.calls.map(([, , , update]) => update.layouts)
    ],
    [
      'レイアウト専用の PATCH',
      async (layouts: SheetLayout[]) => {
        repository.updateLayouts.mockImplementation(async (_id, _author, _revision, update) => ({
          ...template,
          ...update,
          draftRevision: 2
        }))
        return service.updateLayouts(
          'template-1',
          { draftRevision: 1, layouts, defaultLayoutId: 'layout_a' },
          'user-1'
        )
      },
      () => repository.updateLayouts.mock.calls.map(([, , , update]) => update.layouts)
    ]
  ] as const)('C-11: %s は見せ方の空の object の値を repository へそのまま渡す', async (
    _operation,
    save,
    savedLayouts
  ) => {
    const layouts: SheetLayout[] = [{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack', knob: {} },
      sections: { main: { opts: {} } },
      items: { 'uid-hp': { extra: {} } },
      meta: {}
    }]
    // Why: 経路が入力をその場で書き換えても気付けるよう、期待値は入力と object を共有しない写しにする。
    const expected = JSON.parse(JSON.stringify(layouts))
    repository.findById.mockResolvedValue({ ...template, layouts: [], defaultLayoutId: null })

    const result = await save(layouts)

    expect(savedLayouts()).toEqual([expected])
    expect(result.layouts).toEqual(expected)
  })
})
