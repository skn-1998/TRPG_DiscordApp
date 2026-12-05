import { createHash } from 'node:crypto'
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { CharacterSheetTemplateService } from '../../../domains/character-sheet-template/character-sheet-template.service'
import { toEngineTemplate } from '../../../domains/character-sheet-template/validation/sheet-engine-template.mapper'
import type { PreviewCharacter } from '../../../domains/character/repositories/character-preview.repository'
import { createCardImageDocument } from './card-image-document'
import { createPdfImageDocument } from './pdf-image-document'
import { PdfStorageError, PdfStorageRepository } from '../../../domains/character-sheet-template/pdf/pdf-storage.repository'
import { evaluateConstraint, resolveNumberValue, type SheetTemplate } from '@trpg/sheet-engine'
import { selectSplitPanelActions, stripMatchingPaletteValueSuffix } from '@trpg/sheet-projection'
import type { DiscordSheetDraft } from '@trpg/api-contract'
import type { CharacterPaletteEntry } from '../../../domains/character/models/character.entity'

// 描画結果が変わる変更では、対応する版を進めて承認前の画像を失効させる。
export const imageRendererVersions = { card: 'card-1', pdf: 'pdf-2' }

export function projectPanelPreview(template: SheetTemplate, values: Record<string, unknown>, palette: CharacterPaletteEntry[], draft: DiscordSheetDraft) {
  const { actions, pinned } = selectSplitPanelActions(palette, draft.panelPaletteRefs, draft.pinnedRollRefs)
  const groups = new Map<string, string[]>()
  const fields = new Map(template.sections.flatMap(section => section.fields.map(field => [field.uid, field] as const)))
  const resources: { label: string; value: string }[] = []
  for (const action of actions) {
    let label = action.label
    if (action.kind === 'resource') {
      const uid = action.fieldRef.uid, field = fields.get(uid)
      const current = values[uid] == null ? '—' : String(resolveNumberValue(uid, values[uid]))
      const max = field?.type === 'track' ? evaluateConstraint(field.max, template, values) : undefined
      label = stripMatchingPaletteValueSuffix(label, current)
      resources.push({ label, value: max?.status === 'ok' ? current + ' / ' + max.value : current })
    }
    const group = action.group.trim() || 'その他'
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(label)
  }
  return { resources, pinned: pinned.map(action => action.label), groups: Array.from(groups, ([label, actions]) => ({ label, actions })) }
}

function digest(input: unknown) {
  const canonical = JSON.stringify(input, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value)
  return createHash('sha256').update(canonical).digest('hex')
}

@Injectable()
export class PreviewInputService {
  constructor(private readonly templates: CharacterSheetTemplateService, private readonly pdf: PdfStorageRepository) {}

  async panel(character: PreviewCharacter, draft: DiscordSheetDraft) {
    const sheet = character.sheet!
    const template = await this.readPinned(character)
    if (!template) return null
    return { name: template.name, ...projectPanelPreview(toEngineTemplate(template), sheet.values, character.palette ?? [], draft) }
  }

  private async readPinned(character: PreviewCharacter) {
    const sheet = character.sheet!
    return this.templates.resolvePinnedRevision(sheet.templateId, sheet.templateVersion, character.discordUserId)
      .catch(error => {
        if (error instanceof NotFoundException || error instanceof ForbiddenException || error instanceof ConflictException) return null
        throw error
      })
  }

  private async templateContext(character: PreviewCharacter) {
    const template = await this.readPinned(character)
    if (!template) return null
    const engine = toEngineTemplate(template)
    return { template, engine, semanticDigest: digest({ sections: engine.sections, tables: engine.tables, settings: engine.settings, name: engine.name }) }
  }

  createSourceCache() {
    return new Map<string, ReturnType<PreviewInputService['templateContext']>>()
  }

  private async imageSource(character: PreviewCharacter, settings: DiscordSheetDraft | undefined, revisionNumber: number | undefined,
    verifyPdfBytes: boolean, cache?: ReturnType<PreviewInputService['createSourceCache']>, publishedSheetRevision?: number) {
    const { sheet, discordSheet: publication } = character
    if (!sheet || !publication || !settings) return { failureCode: 'layout-unavailable' } as const
    const key = JSON.stringify([sheet.templateId, sheet.templateVersion, character.discordUserId])
    const request = cache?.get(key) ?? this.templateContext(character)
    cache?.set(key, request)
    const context = await request
    const layout = context?.template.layouts?.find(candidate => candidate.id === settings.layoutId)
    if (!context || !layout) return { failureCode: 'layout-unavailable' } as const
    const { template } = context
    const source = {
      characterId: character.characterId, publicationId: publication.publicationId,
      threadId: publication.binding?.threadId ?? character.discordThreadId, parentId: publication.binding?.parentId ?? character.discordChannelId,
      bindingGeneration: publication.bindingGeneration, sheetRevision: publishedSheetRevision ?? sheet.revision,
      characterHeaderDigest: digest({ characterName: character.characterName }),
      templateId: sheet.templateId, templateVersion: sheet.templateVersion, templateSemanticDigest: context.semanticDigest,
      layoutId: layout.id, layoutDigest: digest(layout), outputSettingsRevision: revisionNumber
    }
    if (layout.base.pattern !== 'pdf') return { ...context, layout, sourceToken: digest({ ...source, rendererVersion: imageRendererVersions.card }) }
    const ownerId = template.authorDiscordUserId, templateId = template.templateId, revisionId = layout.base.pdfRevisionId
    if (typeof revisionId !== 'string') return { failureCode: 'pdf-placement-unavailable' } as const
    try {
      const revision = await this.pdf.getRevision(ownerId, templateId, revisionId)
      if (!revision) return { failureCode: 'pdf-placement-unavailable' } as const
      const asset = await this.pdf.getAsset(ownerId, templateId, revision.assetId)
      if (!asset) return { failureCode: 'pdf-asset-unavailable' } as const
      if (verifyPdfBytes) {
        const bytes = await this.pdf.readAssetBytes(ownerId, templateId, asset.assetId)
        if (!bytes || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) return { failureCode: 'pdf-asset-unavailable' } as const
      }
      return { ...context, layout, revision, pdfAsset: { ownerId, templateId, assetId: asset.assetId, sha256: asset.sha256 },
        sourceToken: digest({ ...source, pdfAssetDigest: asset.sha256, pdfPlacementRevisionId: revisionId, rendererVersion: imageRendererVersions.pdf }) }
    } catch (error) {
      if (error instanceof PdfStorageError) return { failureCode: 'pdf-asset-unavailable' } as const
      throw error
    }
  }

  async inspectPublished(character: PreviewCharacter, cache: ReturnType<PreviewInputService['createSourceCache']>) {
    const s = character.discordSheet!
    // パネルは値版の差分を別に表示するため、ここでは承認時の値版で表示設定の差分を調べる。
    const source = await this.imageSource(character, s.activeSettings, s.activeSettingsRevision, true, cache, s.publishedImage?.sheetRevision)
    if (source.failureCode) return { token: source.failureCode, reason: source.failureCode }
    return { token: source.sourceToken, reason: s.publishedImage?.sourceToken === source.sourceToken ? undefined : 'image-source-changed' }
  }

  async prepare(character: PreviewCharacter, verifyPdfBytes = false) {
    const publication = character.discordSheet
    const source = await this.imageSource(character, publication?.draftSettings, publication?.settingsRevision, verifyPdfBytes)
    if (source.failureCode) return { failureCode: source.failureCode }
    const draft = publication!.draftSettings!, sheet = character.sheet!
    const { engine, template, sourceToken, layout } = source
    try {
      const panel = projectPanelPreview(engine, sheet.values, character.palette ?? [], draft)
      const header = { characterName: character.characterName, layoutName: layout.name, sourceToken, panel }
      if ('revision' in source && source.revision) return { ...header, pdfAsset: source.pdfAsset,
        ...createPdfImageDocument(engine, sheet.values, draft.imageOutputRefs, source.revision) }
      return { ...header, document: createCardImageDocument(engine, template.layouts ?? [], layout.id, sheet.values, draft.imageOutputRefs) }
    } catch (error) {
      return { failureCode: error instanceof Error && error.message === 'layout-unavailable' ? 'layout-unavailable' : 'image-document-invalid' } as const
    }
  }
}
