import type { DiscordSheetDraft } from '@trpg/api-contract'
import {
  evaluateTemplate, pdfImageDocumentSchema, resolvePdfPlacementValues, type PdfLayoutRevision, type SheetTemplate
} from '@trpg/sheet-engine'

export function createPdfImageDocument(template: SheetTemplate, values: Record<string, unknown>,
  refs: DiscordSheetDraft['imageOutputRefs'], revision: PdfLayoutRevision) {
  const evaluated = evaluateTemplate(template, { values })
  const display = { ...values }
  for (const section of template.sections) {
    for (const field of section.fields) {
      if (field.type === 'computed') display[field.uid] = evaluated.values[field.uid]?.value
    }
  }
  const key = (uid: string, rowId?: string, columnUid?: string) => JSON.stringify([uid, rowId, columnUid])
  const allowed = new Set(refs.map(ref => key(ref.uid, ref.rowId, ref.columnUid)))
  const placed = new Set<string>()
  const resolved = resolvePdfPlacementValues(template, display, revision, { rows: evaluated.rows })
  const overlays = revision.placements.flatMap((placement, index) => {
    const binding = placement.binding
    if (!binding) return []
    let ref: string
    if (binding.kind === 'field') ref = key(binding.fieldUid)
    else {
      const rows = values[binding.listFieldUid]
      const rowId = Array.isArray(rows) ? rows[binding.rowIndex-1]?.rowId : undefined
      if (typeof rowId !== 'string') return []
      ref = key(binding.listFieldUid, rowId, binding.columnFieldUid)
    }
    if (!allowed.has(ref)) return []
    const value = resolved.placements[index]
    if (value.status === 'invalid' || value.status === 'error') throw new Error('pdf-placement-unavailable')
    if (value.status !== 'value' && value.status !== 'missing') return []
    placed.add(ref)
    const text = value.checked === undefined ? value.text : value.checked ? '✓' : ''
    return [{ pageIndex: placement.pageIndex, rect: placement.rect, appearance: placement.appearance, text }]
  })
  return { document: pdfImageDocumentSchema.parse({ kind: 'pdf', overlays }),
    diagnostics: placed.size < allowed.size ? ['pdf-unplaced-fields'] : [] }
}
