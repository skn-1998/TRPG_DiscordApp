import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common'
import { discordSheetDraftSchema, type DiscordSheetDraft } from '@trpg/api-contract'
import { buildSheetLayoutRenderPlan, SHEET_LAYOUT_PATTERN_CARDS } from '@trpg/sheet-engine'
import { selectSplitPanelActions } from '@trpg/sheet-projection'
import { z } from 'zod'
import { CharacterRepository } from '../../../domains/character/repositories/character.repository'
import type { CharacterPaletteEntry, CharacterSheetState } from '../../../domains/character/models/character.entity'
import { CharacterSheetTemplateService } from '../../../domains/character-sheet-template/character-sheet-template.service'
import type { CharacterSheetTemplateEntity } from '../../../domains/character-sheet-template/models/character-sheet-template.entity'
import { toEngineTemplate } from '../../../domains/character-sheet-template/validation/sheet-engine-template.mapper'

const saveDraftBody = z
  .object({
    baseSettingsRevision: z.number().int().nonnegative(),
    settings: discordSheetDraftSchema
  })
  .strict()

function validateSelections(
  draft: DiscordSheetDraft,
  template: CharacterSheetTemplateEntity,
  sheet: CharacterSheetState,
  palette: CharacterPaletteEntry[]
) {
  const engineTemplate = toEngineTemplate(template)
  const plan = buildSheetLayoutRenderPlan(engineTemplate, template.layouts ?? [], null, {
    templateId: template.templateId,
    layoutId: draft.layoutId
  })
  const base = plan.base
  const knownBase =
    base?.pattern === SHEET_LAYOUT_PATTERN_CARDS ||
    (base?.pattern === 'pdf' && typeof base.knobs.pdfRevisionId === 'string' && base.knobs.pdfRevisionId.length > 0)
  if (plan.appliedLayoutId !== draft.layoutId || plan.warnings.length || !knownBase) {
    throw new UnprocessableEntityException('layout-unavailable')
  }
  const fields = new Map(
    engineTemplate.sections.flatMap((section) => section.fields.map((field) => [field.uid, field] as const))
  )
  for (const ref of draft.imageOutputRefs) {
    const field = fields.get(ref.uid)
    if (!field) throw new UnprocessableEntityException('unknown-image-field')
    if (field.type === 'list') {
      const rows = sheet.values[field.uid]
      if (
        !ref.rowId ||
        !field.itemFields.some((column) => column.uid === ref.columnUid) ||
        !Array.isArray(rows) ||
        !rows.some((row) => row?.rowId === ref.rowId)
      ) {
        throw new UnprocessableEntityException('unknown-image-cell')
      }
    } else if (ref.rowId !== undefined || ref.columnUid !== undefined) {
      throw new UnprocessableEntityException('invalid-image-reference')
    }
  }
  const { actions, pinned } = selectSplitPanelActions(palette, draft.panelPaletteRefs, draft.pinnedRollRefs)
  if (actions.length !== draft.panelPaletteRefs.length) throw new UnprocessableEntityException('unknown-palette-reference')
  if (draft.pinnedRollRefs && pinned.length !== draft.pinnedRollRefs.length) {
    throw new UnprocessableEntityException('invalid-pinned-roll')
  }
}

@Injectable()
export class DiscordSheetDraftService {
  constructor(
    private readonly characters: CharacterRepository,
    private readonly templates: CharacterSheetTemplateService
  ) {}

  async save(characterId: string, owner: string, body: unknown) {
    let character = await this.characters.findDiscordSheetDraftSource(characterId, owner)
    if (!character?.sheet || !character.discordSheet) throw new NotFoundException('character not found')
    const parsed = saveDraftBody.safeParse(body)
    if (!parsed.success) throw new UnprocessableEntityException('invalid-discord-sheet-draft')
    const { baseSettingsRevision, settings } = parsed.data
    while (character?.sheet && character.discordSheet) {
      if (baseSettingsRevision !== character.discordSheet.settingsRevision) throw new ConflictException('draft-conflict')
      const sheet = character.sheet
      const template = await this.templates.resolvePinnedRevision(sheet.templateId, sheet.templateVersion, owner)
      validateSelections(settings, template, sheet, character.palette ?? [])
      if (await this.characters.saveDiscordSheetDraft(characterId, owner, baseSettingsRevision, sheet.revision, settings)) {
        return { settingsRevision: baseSettingsRevision + 1 }
      }
      character = await this.characters.findDiscordSheetDraftSource(characterId, owner)
    }
    throw new NotFoundException('character not found')
  }
}
