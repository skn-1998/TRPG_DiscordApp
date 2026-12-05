import { z } from 'zod'

const id = z.string().min(1)
const fieldRef = z.object({ uid: id, rowId: id.optional() }).strict()
const imageRef = fieldRef.extend({ columnUid: id.optional() })
const paletteRef = z.object({ key: id, fieldRef }).strict()

export const discordSheetDraftSchema = z.object({
  layoutId: id,
  imageOutputRefs: z.array(imageRef).max(512),
  panelPaletteRefs: z.array(paletteRef).max(512),
  pinnedRollRefs: z.array(paletteRef).max(5).nullish()
}).strict().superRefine((draft, ctx) => {
  const images = draft.imageOutputRefs.map(ref => JSON.stringify([ref.uid, ref.rowId, ref.columnUid]))
  const panel = new Map(draft.panelPaletteRefs.map(ref => [ref.key, ref.fieldRef]))
  const pins = draft.pinnedRollRefs ?? []
  if (new Set(images).size !== images.length) {
    ctx.addIssue({ code: 'custom', path: ['imageOutputRefs'], message: 'duplicate image reference' })
  }
  if (panel.size !== draft.panelPaletteRefs.length) {
    ctx.addIssue({ code: 'custom', path: ['panelPaletteRefs'], message: 'duplicate palette key' })
  }
  if (new Set(pins.map(ref => ref.key)).size !== pins.length) {
    ctx.addIssue({ code: 'custom', path: ['pinnedRollRefs'], message: 'duplicate pinned roll' })
  }
  pins.forEach((ref, index) => {
    const allowed = panel.get(ref.key)
    if (allowed?.uid !== ref.fieldRef.uid || allowed.rowId !== ref.fieldRef.rowId) {
      ctx.addIssue({ code: 'custom', path: ['pinnedRollRefs', index], message: 'pin must reference the same panel entry' })
    }
  })
})
export type DiscordSheetDraft = z.infer<typeof discordSheetDraftSchema>

const imageCell = z.object({ label: z.string(), value: z.string() }).strict()
const imageRow = z.object({ label: z.string().optional(), cells: z.array(imageCell).min(1) }).strict()
export const cardImageDocumentSchema = z.object({
  kind: z.literal('card'), columns: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  valueSize: z.enum(['normal', 'large']),
  sections: z.array(z.object({ label: z.string(), rows: z.array(imageRow).min(1) }).strict())
}).strict()
export type CardImageDocument = z.infer<typeof cardImageDocumentSchema>
