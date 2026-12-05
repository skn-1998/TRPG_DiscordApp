import { Stack, Text } from '@mantine/core'
import type { ConstraintEvaluationResult, SheetField } from '@trpg/sheet-engine'
import { isPartsScalarField } from './PartsEditorPopover'
import { isRecord, numberDisplayValue, visibleListItemFields } from './renderer-value'

export interface SheetViewOptions {
  /** 描くまとまりの宣言 index とその順。未指定なら、ひな形の全まとまりを宣言順で描く。 */
  sectionIndexes?: readonly number[]
  /**
   * 隠す項目の uid。まとまり直下の項目だけを扱い、engine の描画指示の
   * items[].hidden と範囲を揃える。行の内訳の uid は扱いを決めていない。
   * 評価はひな形全体のまま、描く直前にだけ外す。空の block は見出しごと消え、
   * table の内訳列は残った行から作る。全項目が隠れたまとまりは見出しと pool が残る。
   */
  hiddenFieldUids?: ReadonlySet<string>
  /**
   * true なら項目を外さず「非表示の設定」の印を付ける。C-24 の閲覧者の
   * 一時状態であり、保存しない。
   */
  showHidden?: boolean
  /**
   * 'large' は値の文字だけを lg にする。未指定と 'normal' は sm のまま。
   * table の内訳の Td には効かない。
   */
  valueSize?: 'normal' | 'large'
  /**
   * 文字列の説明だけに効く。未指定なら出さず、カードのつまみの既定
   * 'onNameClick' とは異なる。
   */
  description?: 'inCard' | 'onNameClick'
}

function trackValueText(
  displayValue: number | undefined,
  maxRuntime: ConstraintEvaluationResult
): string {
  const maxValue = maxRuntime.status === 'ok' ? maxRuntime.value : undefined
  return maxRuntime.status === 'error'
    ? String(displayValue ?? '—')
    : `${displayValue ?? '—'} / ${maxValue ?? '—'}`
}

// Invariant: 名前・隠れ印・説明を描くのはこの関数だけ（呼び出し 3 地点）。返すのは p か details なので
// p の中に置かない。summary の中は span。
// 「非表示の設定」の文言は CharacterSheetViewClient のまとまりの印と同じにする。片方を変えるときは両方。
export function renderViewFieldName(
  field: SheetField,
  view: SheetViewOptions
) {
  const name = (
    <>
      {field.label}
      {view.showHidden === true && view.hiddenFieldUids?.has(field.uid) ? (
        <Text component="span" c="dimmed" data-view-hidden={field.uid} ml="xs" size="xs">
          非表示の設定
        </Text>
      ) : null}
    </>
  )
  const description = typeof field.description === 'string' ? field.description : undefined
  const descriptionElement = (
    <Text c="dimmed" size="xs" data-view-description={field.uid}>{description}</Text>
  )

  if (description !== undefined && view.description === 'onNameClick') {
    return (
      <details>
        <summary><Text component="span" fw={500} size="sm">{name}</Text></summary>
        {descriptionElement}
      </details>
    )
  }

  return (
    <>
      <Text fw={500} size="sm">{name}</Text>
      {description !== undefined && view.description === 'inCard' ? (
        descriptionElement
      ) : null}
    </>
  )
}

export function renderViewValue(
  field: SheetField,
  value: unknown,
  displayValue: number | undefined,
  trackMax: ConstraintEvaluationResult | undefined,
  view: SheetViewOptions,
  labelledBy?: string
) {
  // Boundary: labelledBy は table 行で field 名を重ねて描かない合図にだけ使い、値要素の ARIA 名にはしない。
  const label = labelledBy === undefined ? renderViewFieldName(field, view) : null

  if (field.type === 'list') {
    const rows = Array.isArray(value) ? value : []
    const visibleItemFields = visibleListItemFields(field)
    return (
      <Stack gap="xs">
        {label}
        {rows.map((row, rowIndex) => {
          const rowRecord = isRecord(row) ? row : {}
          const rowId = typeof rowRecord.rowId === 'string' ? rowRecord.rowId : undefined
          return (
            <Stack
              key={rowId ?? `invalid-row:${rowIndex}`}
              data-list-row-id={rowId}
              data-list-row-index={rowIndex}
              gap="xs"
            >
              {visibleItemFields.map((itemField, itemFieldIndex) => {
                const itemValue = rowRecord[itemField.uid]
                const itemDisplayValue = isPartsScalarField(itemField)
                  ? numberDisplayValue(itemValue)
                  : undefined
                return (
                  <Stack
                    key={`${itemField.uid}:${itemFieldIndex}`}
                    data-list-item-field-uid={itemField.uid}
                    gap={4}
                  >
                    {renderViewValue(itemField, itemValue, itemDisplayValue, undefined, view)}
                  </Stack>
                )
              })}
            </Stack>
          )
        })}
        {rows.length === 0 ? <Text c="dimmed" data-list-empty={field.uid} size="sm">行がありません</Text> : null}
      </Stack>
    )
  }

  let valueText = '—'
  if (field.type === 'scalar') {
    if (field.valueType === 'number') {
      valueText = isPartsScalarField(field)
        ? (displayValue === undefined ? '—' : String(displayValue))
        : (typeof value === 'number' ? String(value) : '—')
    } else if (field.valueType === 'boolean') valueText = value === true ? 'はい' : value === false ? 'いいえ' : '—'
    else if (field.valueType === 'select') {
      valueText = typeof value === 'string'
        ? (field.options?.find((option) => option.value === value)?.label ?? value)
        : '—'
    } else valueText = typeof value === 'string' && value.length > 0 ? value : '—'
  } else if (field.type === 'computed' || field.type === 'roll') {
    valueText = value === undefined ? '—' : String(value)
  } else if (field.type === 'track') {
    if (trackMax !== undefined) {
      const currentValue = value === undefined ? 0 : numberDisplayValue(value)
      valueText = trackValueText(currentValue, trackMax)
    } else {
      const currentValue = numberDisplayValue(value)
      // Boundary: 行の track の最大値は評価せず、編集経路の「上限 N（目安）」と同じ宣言上の有限値だけを出す。
      const declaredMax = typeof field.max === 'number' && Number.isFinite(field.max) ? field.max : undefined
      valueText = `${currentValue ?? '—'} / ${declaredMax ?? '—'}`
    }
  }

  return (
    <>
      {label}
      <Text
        data-view-value={field.uid}
        data-view-value-size={view.valueSize === 'large' ? 'large' : undefined}
        size={view.valueSize === 'large' ? 'lg' : 'sm'}
      >
        {valueText}
      </Text>
      {/* design-v1-ui の「制約評価 API」節 / SM-9(b): 未確定値は警告せず、評価失敗だけを制約単位で隠さず警告する。 */}
      {field.type === 'track' && trackMax?.status === 'error' ? (
        <Text c="red" data-track-max-error={field.uid} size="sm">最大値を評価できません</Text>
      ) : null}
    </>
  )
}
