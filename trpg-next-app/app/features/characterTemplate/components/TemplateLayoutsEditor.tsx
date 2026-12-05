import { Badge, Button, Card, Checkbox, Group, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core'
import { IconPlus, IconTrash } from '@tabler/icons-react'
import {
  CARDS_COLUMNS,
  CARDS_DESCRIPTIONS,
  CARDS_VALUE_SIZES,
  type CardsKnobs,
  readCardsKnobs,
  SHEET_LAYOUT_PATTERN_CARDS
} from '@trpg/sheet-engine'
import type { CharacterSheetTemplateEntity } from '../types/v3'
import { displayLabel, makeUniqueId, prepareLayoutsLikeServer } from '../utils/v3Template'
import { PdfLayoutEditor, PdfUploadButton } from './PdfLayoutEditor'
import type { PdfEditorDraft, PdfEditorDrafts } from '../../characterSheet/pdf-layout-client'

// Why: 設定の値は engine の語彙（CARDS_COLUMNS・CARDS_VALUE_SIZES・CARDS_DESCRIPTIONS）が正本で、ここには表示名だけを持つ。表示名を型で網羅した Record にして、engine で語彙が増えたら型の誤りで気づけるようにする（エディタの SECTION_LAYOUT_PRESET_LABELS と同じ形）。
const CARDS_COLUMNS_LABELS: Record<CardsKnobs['columns'], string> = { 2: '2つ', 3: '3つ', 4: '4つ' }
const CARDS_VALUE_SIZE_LABELS: Record<CardsKnobs['valueSize'], string> = { normal: '標準', large: '大きめ' }
const CARDS_DESCRIPTION_LABELS: Record<CardsKnobs['description'], string> = { inCard: 'カードに出す', onNameClick: '名前を押すと表示' }
const CARDS_COLUMNS_OPTIONS = CARDS_COLUMNS.map((columns) => ({ value: columns, label: CARDS_COLUMNS_LABELS[columns] }))
const CARDS_VALUE_SIZE_OPTIONS = CARDS_VALUE_SIZES.map((valueSize) => ({ value: valueSize, label: CARDS_VALUE_SIZE_LABELS[valueSize] }))
const CARDS_DESCRIPTION_OPTIONS = CARDS_DESCRIPTIONS.map((description) => ({ value: description, label: CARDS_DESCRIPTION_LABELS[description] }))

interface TemplateLayoutsEditorProps {
  template: CharacterSheetTemplateEntity
  readOnly: boolean
  onChange: (next: Pick<CharacterSheetTemplateEntity, 'layouts' | 'defaultLayoutId'>) => void
  pdfDrafts?: PdfEditorDrafts
  onPdfChange?: (layoutId: string, entry: PdfEditorDraft) => void
}

export function TemplateLayoutsEditor({ template, readOnly, onChange, pdfDrafts = {}, onPdfChange }: TemplateLayoutsEditorProps) {
  // Invariant: この部品で見せ方を書き換える操作は、onChange を直接呼ばずにすべてここを通す。最初に表示する見せ方は、渡された id が残っていればそれ、無ければ先頭、空なら null にする（server は既定を補わず、既定の無い保存や消えた見せ方を指す保存を拒む = engine の sheet-layout/validate.ts の sheet-layout-default-unresolved・契約 C-03・C-17）。見せ方は server と同じ整え方（engine の parse → normalize）を通してから渡すので、各操作は鍵の順を気にしなくてよく、server の応答後に鍵の順や差分の形だけを理由とする余分な自動保存も起きない（parse に通らない見せ方があるときは、整えずにそのまま渡す）。
  const commitLayouts = (layouts: CharacterSheetTemplateEntity['layouts'], preferredDefaultId: string | null) => {
    const defaultLayoutId = layouts.some((layout) => layout.id === preferredDefaultId)
      ? preferredDefaultId
      : (layouts[0]?.id ?? null)
    onChange({ layouts: prepareLayoutsLikeServer(template, layouts), defaultLayoutId })
  }

  const addLayout = () => {
    const id = makeUniqueId('layout', new Set(template.layouts.map((layout) => layout.id)))
    // Why: 名前の番号は足した後の件数にするが、先に消した見せ方があると残りと同じ名前になりうるので、同じ名前が無くなるまで番号を進める（作者が付ける同じ名前は止めないが、画面が自分で作ることはしない = 契約 C-32 は同じ名前を警告の対象にする）。
    const names = new Set(template.layouts.map((layout) => layout.name))
    let number = template.layouts.length + 1
    while (names.has(`見せ方 ${number}`)) number += 1
    const layout = {
      id,
      name: `見せ方 ${number}`,
      base: { pattern: SHEET_LAYOUT_PATTERN_CARDS }
    }
    // Boundary: 既存 object は未知の鍵も含めてそのまま渡し、見せ方を追加する操作で将来の設定を失わない（「書いたのに消える」経路を作らない = 契約 C-11）。
    commitLayouts([...template.layouts, layout], template.defaultLayoutId)
  }

  // Boundary: 差し替えるのは id の一致する見せ方 1 つだけで、ほかの見せ方と最初に表示する見せ方は元のままにする。
  const replaceLayout = (
    id: string,
    update: (layout: CharacterSheetTemplateEntity['layouts'][number]) => CharacterSheetTemplateEntity['layouts'][number]
  ) => {
    commitLayouts(
      template.layouts.map((layout) => (layout.id === id ? update(layout) : layout)),
      template.defaultLayoutId
    )
  }

  // Boundary: 変えるのは名前だけで、ほかの鍵と未知の鍵は元のままにする（契約 C-11）。
  const renameLayout = (id: string, name: string) => {
    replaceLayout(id, (layout) => ({ ...layout, name }))
  }

  // Boundary: 変えるのは下地の中の渡した設定の鍵だけで、下地と見せ方のほかの鍵・未知の鍵は元のままにする（契約 C-11）。触っていない設定の鍵は足さないので、表示専用画面では engine の既定のまま描かれる。
  const changeKnob = (id: string, knob: Partial<CardsKnobs>) => {
    replaceLayout(id, (layout) => ({ ...layout, base: { ...layout.base, ...knob } }))
  }

  // Why: 戻すときも show: true を書き、空になった指定と sections・items の鍵は書き込みの関数の整形に消させる。差分で保存する規則を front に写さないため（契約 C-41）。
  // Boundary: 隠す操作は見せ方の指定だけを書き換え、ひな形の section.layout・field.layout には触らない（契約 C-45）。
  // Boundary: 変えるのは指定したまとまりの上書きの show だけで、その指定のほかの鍵・未知の鍵と、ほかのまとまりの指定は元のままにする（契約 C-11）。
  const setSectionHidden = (layoutId: string, sectionId: string, hidden: boolean) => {
    replaceLayout(layoutId, (layout) => ({
      ...layout,
      sections: {
        ...layout.sections,
        [sectionId]: { ...layout.sections?.[sectionId], show: !hidden }
      }
    }))
  }

  // Boundary: 変えるのは指定した項目の調整の show だけで、その指定のほかの鍵・未知の鍵と、ほかの項目の指定は元のままにする（契約 C-11）。
  const setItemHidden = (layoutId: string, uid: string, hidden: boolean) => {
    replaceLayout(layoutId, (layout) => ({
      ...layout,
      items: {
        ...layout.items,
        [uid]: { ...layout.items?.[uid], show: !hidden }
      }
    }))
  }

  const deleteLayout = (id: string) => {
    commitLayouts(template.layouts.filter((layout) => layout.id !== id), template.defaultLayoutId)
  }

  const moveLayout = (index: number, offset: -1 | 1) => {
    const nextIndex = index + offset
    const layout = template.layouts[index]
    const target = template.layouts[nextIndex]
    if (!layout || !target) return
    const layouts = [...template.layouts]
    layouts[index] = target
    layouts[nextIndex] = layout
    commitLayouts(layouts, template.defaultLayoutId)
  }

  return (
    <Stack gap="md">
      {/* Why: 公開済みの見せ方は、変えると自動保存のたびに身内のキャラクターの表示へ届き、新しい版の知らせも出ない（契約 C-22）ので、書けるときもそれを知らせる。非推奨版は変えられないことを知らせる。 */}
      {template.status !== 'draft' && (
        <Text size="sm" c="dimmed">
          {template.status === 'deprecated'
            ? '非推奨版のテンプレートの見せ方は変えられません'
            : '公開済みのテンプレートの見せ方は、変えるとすぐに身内のキャラクターの表示へ届きます'}
        </Text>
      )}

      {/* Why: 見せ方が 1 件ならそれしかなく、0 件なら無いので、選ぶ欄は書けるときに 2 件以上あるときだけ出す（件数の条件は表示専用画面の見せ方の切り替えと同じ）。
          Invariant: 選んだものをもう一度押しても外さない（allowDeselect={false}）。外すと書き込みの関数が先頭を最初に表示にし、作者の選択が黙って変わる。 */}
      {!readOnly && template.layouts.length >= 2 && (
        <Select
          label="最初に表示する見せ方"
          data={template.layouts.map((layout) => ({ value: layout.id, label: layout.name }))}
          value={template.defaultLayoutId}
          allowDeselect={false}
          onChange={(layoutId) => commitLayouts(template.layouts, layoutId)}
        />
      )}

      {template.layouts.length === 0 && (
        <Text c="dimmed">見せ方はまだありません（表示専用画面では今の描き方で表示されます）</Text>
      )}

      {/* Boundary: 見せ方の id はひな形の中で一意（保存時の検証 = engine の sheet-layout/validate.ts が sheet-layout-id-duplicate で拒否する・契約 C-05）で、画面で足す id も makeUniqueId で既存と重ならないため、React key と DOM 上の識別に使える。 */}
      {template.layouts.map((layout, index) => (
        <Card key={layout.id} data-layout-id={layout.id} withBorder>
          <Stack gap="xs">
            {/* Why: 見せ方の名前は同じものがありうるので、カードの中の入力欄やボタンの読み上げの名前は、今の並びの何番目かで区別する。 */}
            <Group justify="space-between" wrap="nowrap">
              <Group gap="xs">
                {readOnly ? (
                  <Text fw={700}>{layout.name}</Text>
                ) : (
                  <TextInput
                    label="見せ方の名前"
                    aria-label={`${index + 1} 番目の見せ方の名前`}
                    value={layout.name}
                    onChange={(event) => renameLayout(layout.id, event.currentTarget.value)}
                  />
                )}
                {layout.id === template.defaultLayoutId && <Badge>最初に表示</Badge>}
              </Group>
              {!readOnly && (
                <Group gap={4} wrap="nowrap">
                  <Button
                    size="xs"
                    variant="subtle"
                    aria-label={`${index + 1} 番目の見せ方を上へ`}
                    disabled={index === 0}
                    onClick={() => moveLayout(index, -1)}
                  >
                    上へ
                  </Button>
                  <Button
                    size="xs"
                    variant="subtle"
                    aria-label={`${index + 1} 番目の見せ方を下へ`}
                    disabled={index === template.layouts.length - 1}
                    onClick={() => moveLayout(index, 1)}
                  >
                    下へ
                  </Button>
                  <Button
                    size="xs"
                    color="red"
                    variant="subtle"
                    leftSection={<IconTrash size={14} />}
                    aria-label={`${index + 1} 番目の見せ方を削除`}
                    onClick={() => deleteLayout(layout.id)}
                  >
                    削除
                  </Button>
                </Group>
              )}
            </Group>
            {layout.base.pattern === 'pdf' && onPdfChange ? (
              <>
                <PdfLayoutEditor template={template} layoutId={layout.id} revisionId={typeof layout.base.pdfRevisionId === 'string' ? layout.base.pdfRevisionId : undefined} entry={pdfDrafts[layout.id]} readOnly={readOnly} onChange={(entry) => onPdfChange(layout.id, entry)} />
                {!readOnly ? <PdfUploadButton templateId={template.templateId} disabled={readOnly} label="この見せ方のPDFを差し替え" onUploaded={(entry) => onPdfChange(layout.id, entry)} /> : null}
              </>
            ) : layout.base.pattern !== SHEET_LAYOUT_PATTERN_CARDS ? (
              <Text size="sm" c="dimmed">
                この見せ方の並べ方は、まだこの画面では扱えません（表示専用画面では今の描き方で表示されます）
              </Text>
            ) : (
              <>
                <Text size="sm">並べ方: まとまりごとのカード</Text>
                {/* Why: 今の値は表示専用画面と同じ engine の readCardsKnobs で読み、設定が無いものと語彙に無い保存値は既定として見せる（表示専用画面がそう描くため）。読むだけのときも同じ部品を選べない状態で出し、今の値を見せる。 */}
                <Group gap="md">
                  <Stack gap={4}>
                    <Text size="sm" fw={500}>
                      一段に置く数
                    </Text>
                    <SegmentedControl
                      aria-label={`${index + 1} 番目の見せ方の一段に置く数`}
                      data={CARDS_COLUMNS_OPTIONS}
                      value={readCardsKnobs(layout.base).columns}
                      disabled={readOnly}
                      onChange={(columns) => changeKnob(layout.id, { columns })}
                    />
                  </Stack>
                  <Stack gap={4}>
                    <Text size="sm" fw={500}>
                      値の大きさ
                    </Text>
                    <SegmentedControl
                      aria-label={`${index + 1} 番目の見せ方の値の大きさ`}
                      data={CARDS_VALUE_SIZE_OPTIONS}
                      value={readCardsKnobs(layout.base).valueSize}
                      disabled={readOnly}
                      onChange={(valueSize) => changeKnob(layout.id, { valueSize })}
                    />
                  </Stack>
                  <Stack gap={4}>
                    <Text size="sm" fw={500}>
                      説明
                    </Text>
                    <SegmentedControl
                      aria-label={`${index + 1} 番目の見せ方の説明`}
                      data={CARDS_DESCRIPTION_OPTIONS}
                      value={readCardsKnobs(layout.base).description}
                      disabled={readOnly}
                      onChange={(description) => changeKnob(layout.id, { description })}
                    />
                  </Stack>
                </Group>
                <Text size="sm" fw={500}>
                  隠す
                </Text>
                {/* Why: 隠す一覧は、表示専用画面が指定を読むカードの並べ方の見せ方だけに出す。行を増やせる欄は隠せず（契約 C-44）、欄の列と項目が 0 のまとまりは隠しても表示専用画面に違いが出ないため出さない。読むだけのときも同じ部品を選べない状態で出し、今の値を見せる（設定 3 つと同じ）。 */}
                <Stack gap="xs">
                  {/* Why: 表示名は同じものや空がありうるので、読み上げの名前はひな形の宣言位置で区別する。Checkbox を出さないまとまりと項目も位置に数える。 */}
                  {template.sections.map((section, sectionIndex) => {
                    if (section.fields.length === 0) return null
                    const sectionName = displayLabel(section)
                    return (
                      <Stack key={`${section.id}:${sectionIndex}`} gap={4}>
                        <Checkbox
                          label={sectionName}
                          aria-label={`${index + 1} 番目の見せ方の ${sectionIndex + 1} 番目のまとまり（${sectionName}）を隠す`}
                          checked={layout.sections?.[section.id]?.show === false}
                          disabled={readOnly}
                          onChange={(event) =>
                            setSectionHidden(layout.id, section.id, event.currentTarget.checked)
                          }
                        />
                        {/* Why: まとまりを隠す指定と項目を隠す指定は別で、表示専用画面もそれぞれを読むため、隠したまとまりの中の項目も押せるままにする。 */}
                        <Group gap="xs" wrap="wrap">
                          {section.fields.map((field, fieldIndex) => {
                            if (field.type === 'list') {
                              return (
                                <Text key={`${field.uid}:${fieldIndex}`} size="sm" c="dimmed">
                                  行を増やせる欄は隠せません
                                </Text>
                              )
                            }
                            const fieldName = displayLabel(field)
                            return (
                              <Checkbox
                                key={`${field.uid}:${fieldIndex}`}
                                label={fieldName}
                                aria-label={`${index + 1} 番目の見せ方の ${sectionIndex + 1} 番目のまとまりの ${fieldIndex + 1} 番目の項目（${fieldName}）を隠す`}
                                checked={layout.items?.[field.uid]?.show === false}
                                disabled={readOnly}
                                onChange={(event) =>
                                  setItemHidden(layout.id, field.uid, event.currentTarget.checked)
                                }
                              />
                            )
                          })}
                        </Group>
                      </Stack>
                    )
                  })}
                </Stack>
              </>
            )}
          </Stack>
        </Card>
      ))}

      {!readOnly && (
        <><Button leftSection={<IconPlus size={16} />} onClick={addLayout}>
          見せ方を追加
        </Button>
          {onPdfChange ? <PdfUploadButton templateId={template.templateId} disabled={readOnly} onUploaded={(entry) => {
            const id = makeUniqueId('layout', new Set(template.layouts.map((layout) => layout.id)))
            onPdfChange(id, entry)
            commitLayouts([...template.layouts, { id, name: 'PDFキャラシ', base: { pattern: 'pdf' } }], template.defaultLayoutId)
          }} /> : null}
        </>
      )}
    </Stack>
  )
}
