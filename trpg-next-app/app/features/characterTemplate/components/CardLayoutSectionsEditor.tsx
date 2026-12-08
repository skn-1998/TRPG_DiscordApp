import { Button, Card, Checkbox, Group, Stack, Text } from '@mantine/core'
import { orderCardSectionIndexes, type SheetLayout, type SheetSection } from '@trpg/sheet-engine'
import { useId, useState } from 'react'
import { displayLabel } from '../utils/v3Template'

interface CardLayoutSectionsEditorProps {
  layout: SheetLayout
  layoutIndex: number
  sections: readonly SheetSection[]
  readOnly: boolean
  onChange: (layout: SheetLayout) => void
}

export function CardLayoutSectionsEditor({ layout, layoutIndex, sections, readOnly, onChange }: CardLayoutSectionsEditorProps) {
  const sectionIndexes = orderCardSectionIndexes(sections, layout.sectionOrder)
  const orderedIndexes = sectionIndexes.filter((index) => sections[index].fields.length > 0)
  const visibleIds = new Set(orderedIndexes.map((index) => sections[index].id))
  const cardIds = [...visibleIds]
  const allSectionIds = [...new Set(sectionIndexes.flatMap((index) => {
    const section = sections[index]
    return section.fields.length > 0 || !visibleIds.has(section.id) ? [section.id] : []
  }))]
  const removedItemUids = new Set(layout.removedItemUids)

  return (
    <Stack gap="xs">
      <Text size="sm" fw={500}>表示するセクションと項目</Text>
      {cardIds.length < orderedIndexes.length && (
        <Text size="xs" c="dimmed">同じIDのセクションはまとめて移動します。</Text>
      )}
      {orderedIndexes.map((sectionIndex) => {
        const section = sections[sectionIndex]
        const position = cardIds.indexOf(section.id)
        return (
          <SectionCard
            key={sections.some((other, index) => other.id === section.id && index !== sectionIndex)
              ? `${section.id}:${sectionIndex}` : section.id}
            section={section}
            accessName={`${layoutIndex + 1} 番目のレイアウト（${layout.name}）の ${sectionIndex + 1} 番目のセクション（${displayLabel(section)}）`}
            layout={layout}
            removedItemUids={removedItemUids}
            readOnly={readOnly}
            canMoveUp={position > 0}
            canMoveDown={position < cardIds.length - 1}
            onMove={(offset) => {
              const sectionOrder = [...allSectionIds]
              const source = sectionOrder.indexOf(section.id)
              const target = sectionOrder.indexOf(cardIds[position + offset])
              sectionOrder[source] = sectionOrder[target]
              sectionOrder[target] = section.id
              onChange({ ...layout, sectionOrder })
            }}
            onChange={onChange}
          />
        )
      })}
    </Stack>
  )
}

function SectionCard({
  section, accessName, layout, removedItemUids, readOnly, canMoveUp, canMoveDown, onMove, onChange
}: {
  section: SheetSection
  accessName: string
  layout: SheetLayout
  removedItemUids: ReadonlySet<string>
  readOnly: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onMove: (offset: -1 | 1) => void
  onChange: (layout: SheetLayout) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const storedOverride = layout.sections && Object.hasOwn(layout.sections, section.id)
    ? layout.sections[section.id] : undefined
  const sectionVisible = storedOverride?.show !== false
  // rows を使う既存データでは、items に同じ UID を書くと保存時に重複参照になる。
  const rows = storedOverride?.pattern === undefined ? storedOverride?.rows : undefined
  const rowsByUid = new Map(rows?.map((row) => [row.uid, row]))
  const fixedUids = section.fields
    .filter((field) => field.type !== 'list')
    .map((field) => field.uid)
  const isItemVisible = (uid: string) => !removedItemUids.has(uid)
    && (rowsByUid.get(uid) ?? layout.items?.[uid])?.show !== false
  const selectedCount = fixedUids.filter(isItemVisible).length
  const hasVisibleItems = selectedCount > 0 || fixedUids.length < section.fields.length

  const changeItemVisibility = (uids: readonly string[], show: boolean): SheetLayout => {
    const changedUids = new Set(uids)
    const next = layout.removedItemUids === undefined ? layout : {
      ...layout,
      removedItemUids: layout.removedItemUids.filter((uid) => !changedUids.has(uid))
    }
    const itemUpdates = uids.filter((uid) => !rowsByUid.has(uid))
    const adjusted = itemUpdates.length === 0 ? next : {
      ...next,
      items: {
        ...next.items,
        ...Object.fromEntries(itemUpdates.map((uid) => [uid, { ...next.items?.[uid], show }]))
      }
    }
    if (!rows || !uids.some((uid) => rowsByUid.has(uid))) return adjusted

    return {
      ...adjusted,
      sections: {
        ...adjusted.sections,
        [section.id]: { ...storedOverride, rows: rows.map((row) => changedUids.has(row.uid) ? { ...row, show } : row) }
      }
    }
  }

  return (
    <Card withBorder padding="sm" data-layout-section-id={section.id}>
      <Stack gap="xs">
        <Group justify="space-between">
          <Group gap="xs">
            <Checkbox
              label={`${displayLabel(section)}を表示`}
              aria-label={`${accessName}を表示`}
              checked={sectionVisible}
              disabled={readOnly}
              onChange={(event) => onChange({
                ...layout,
                sections: {
                  ...layout.sections,
                  [section.id]: { ...storedOverride, show: event.currentTarget.checked }
                }
              })}
            />
            {fixedUids.length > 0 ? (
              <Text size="xs" c="dimmed">固定項目 {selectedCount}/{fixedUids.length} 件選択</Text>
            ) : null}
          </Group>
          <Group gap={4}>
            <Button size="xs" variant="subtle" aria-label={`${accessName}を上へ`} disabled={readOnly || !canMoveUp} onClick={() => onMove(-1)}>上へ</Button>
            <Button size="xs" variant="subtle" aria-label={`${accessName}を下へ`} disabled={readOnly || !canMoveDown} onClick={() => onMove(1)}>下へ</Button>
            <Button
              size="xs" variant="subtle" aria-label={`${accessName}の項目`}
              aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}
            >
              {expanded ? '折りたたむ' : '展開する'}
            </Button>
          </Group>
        </Group>
        {sectionVisible && !hasVisibleItems && <Text size="sm" c="dimmed">表示する項目がありません</Text>}
        <div id={detailsId} hidden={!expanded}>
          <Stack gap="xs" pl="md">
            {!sectionVisible && <Text size="sm" c="dimmed">セクションを表示すると、チェックした項目が表示されます。</Text>}
            {fixedUids.length > 0 && (
              <Group gap={4}>
                <Button size="xs" variant="light" disabled={readOnly} aria-label={`${accessName}の項目を全てチェック`} onClick={() => onChange(changeItemVisibility(fixedUids, true))}>全てチェック</Button>
                <Button size="xs" variant="light" disabled={readOnly} aria-label={`${accessName}の項目を全てクリア`} onClick={() => onChange(changeItemVisibility(fixedUids, false))}>全てクリア</Button>
              </Group>
            )}
            {section.fields.map((field, fieldIndex) => {
              const label = displayLabel(field)
              const itemName = `${accessName}の ${fieldIndex + 1} 番目の項目（${label}）`
              if (field.type === 'list') {
                return <Text key={field.uid} size="sm" c="dimmed">{label}（行を増やせる欄はセクション単位で表示）</Text>
              }
              return (
                <Checkbox key={field.uid} label={label} aria-label={`${itemName}を表示`} checked={isItemVisible(field.uid)} disabled={readOnly}
                  onChange={(event) => onChange(changeItemVisibility([field.uid], event.currentTarget.checked))}
                />
              )
            })}
          </Stack>
        </div>
      </Stack>
    </Card>
  )
}
