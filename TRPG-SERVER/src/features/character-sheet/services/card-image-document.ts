import { cardImageDocumentSchema, type CardImageDocument, type DiscordSheetDraft } from '@trpg/api-contract'
import {
  buildSheetLayoutRenderPlan,
  evaluateConstraint,
  evaluateTemplate,
  readCardsKnobs,
  SHEET_LAYOUT_PATTERN_CARDS,
  type SheetField,
  type SheetLayout,
  type SheetTemplate
} from '@trpg/sheet-engine'

export function createCardImageDocument(
  template: SheetTemplate,
  layouts: SheetLayout[],
  layoutId: string,
  values: Record<string, unknown>,
  refs: DiscordSheetDraft['imageOutputRefs']
): CardImageDocument {
  const plan = buildSheetLayoutRenderPlan(template, layouts, null, { templateId: template.templateId, layoutId })
  if (plan.appliedLayoutId !== layoutId || plan.warnings.length || plan.base?.pattern !== SHEET_LAYOUT_PATTERN_CARDS) {
    throw new Error('layout-unavailable')
  }
  const { columns, valueSize } = readCardsKnobs(plan.base.knobs)
  const evaluated = evaluateTemplate(template, { values })
  const sections: CardImageDocument['sections'] = []
  const selected = new Set(refs.map((ref) => JSON.stringify([ref.uid, ref.rowId, ref.columnUid])))
  function display(field: SheetField, raw: unknown, result: string | number | boolean | undefined) {
    if (field.type !== 'computed' && raw == null) return '—'
    if (field.type === 'scalar' && field.valueType === 'select') {
      return field.options?.find((opt) => opt.value === raw)?.label ?? String(result ?? '—')
    }
    if (field.type === 'track') {
      const max = evaluateConstraint(field.max, template, values)
      return max.status === 'ok' ? String(result ?? '—') + ' / ' + max.value : String(result ?? '—')
    }
    if (field.type === 'tag' && Array.isArray(raw)) return raw.filter((tag) => typeof tag === 'string').join('、')
    return String(result ?? '—')
  }
  for (const index of plan.cardSectionIndexes ?? plan.sections.keys()) {
    const sectionPlan = plan.sections[index]
    if (sectionPlan.hidden) continue
    const section = template.sections[index]
    const rows: CardImageDocument['sections'][number]['rows'] = []
    for (const item of sectionPlan.items) {
      if (item.hidden || item.removed) continue
      const field = section.fields[item.fieldIndex]
      const raw = values[field.uid]
      if (field.type !== 'list') {
        if (selected.has(JSON.stringify([field.uid, null, null]))) {
          rows.push({ cells: [{ label: field.label, value: display(field, raw, evaluated.values[field.uid]?.value) }] })
        }
        continue
      }
      if (!Array.isArray(raw)) continue
      raw.forEach((row: Record<string, unknown> | null, rowIndex) => {
        if (!row || typeof row.rowId !== 'string') return
        const cells = (item.columns ?? []).flatMap((column) => {
          const child = field.itemFields[column.itemFieldIndex]
          if (!selected.has(JSON.stringify([field.uid, row.rowId, child.uid]))) return []
          const value = evaluated.rows[field.uid]?.[rowIndex]?.[child.uid]?.value
          return [{ label: child.label, value: display(child, row[child.uid], value) }]
        })
        if (cells.length) rows.push({ label: field.label, cells })
      })
    }
    if (rows.length) sections.push({ label: section.label, rows })
  }
  return cardImageDocumentSchema.parse({ kind: 'card', columns, valueSize, sections })
}
