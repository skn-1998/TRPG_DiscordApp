'use client'

import { Card, Group, Select, SimpleGrid, Stack, Switch, Text } from '@mantine/core'
import {
  buildSheetLayoutRenderPlan,
  cardFrameStyle, cardGridStyle,
  type CardsKnobs,
  readCardsKnobs,
  SHEET_LAYOUT_PATTERN_CARDS,
  type SheetLayout,
  type SheetLayoutRenderPlan,
  type SheetLayoutSelection,
  type SheetTemplate
} from '@trpg/sheet-engine'
import { type ReactNode, useMemo, useState } from 'react'
import { buildSheetDisplayValues } from './form-values'
import { TemplateFormRenderer } from './TemplateFormRenderer'
import { PdfSheetView } from './PdfSheetView'
import type { PdfEditorDrafts } from './pdf-layout-client'

interface SheetLayoutViewProps {
  template: SheetTemplate & { layouts: SheetLayout[]; defaultLayoutId: string | null }
  values: Readonly<Record<string, unknown>>
  pdfDrafts?: PdfEditorDrafts
}

/**
 * 下地が案 02（まとまりごとのカード）のときの描き方。まとまりごとに TFR を 1 つ置き、描くまとまりは view.sectionIndexes で選ぶ。
 *
 * Invariant: カードにするまとまりの宣言 index は本体が宣言順に作り、SheetCards は受け取った index だけを受け取った順に描く。
 * Boundary: template と values は全カードに同じひな形全体・全値を渡す。ひな形を切ると、他のまとまりを指す注釈（pool の総量・track の最大値）を TFR が評価できない。
 */
function SheetCards({
  sheetTemplate,
  displayValues,
  plan,
  knobs,
  sectionIndexes,
  showHidden
}: {
  sheetTemplate: SheetTemplate
  displayValues: Record<string, unknown>
  plan: SheetLayoutRenderPlan
  knobs: CardsKnobs
  sectionIndexes: readonly number[]
  showHidden: boolean
}) {
  if (sectionIndexes.length === 0) {
    return <Text size="sm" c="dimmed" data-sheet-cards-empty>表示するまとまりがありません</Text>
  }

  // Why: 列の数は画面ではなくこの箱の幅で決める（画面の幅には縦メニューが含まれ、本文の幅と一致しない）。箱が 48em 未満なら 1 列、以上ならつまみの数。
  // Invariant: 外側の Container は本文幅が 48em を超えられる size にする（size="sm" の本文は最大 688px で届かない）。閾値・この Container・view の page の注記と loading の骨組みの Container は一緒に直す。
  // Invariant: カードの高さは中身なりにし、上端をそろえる。グリッドの既定（stretch）のままだと、同じ行のカードがいちばん長いカード（技能など）の高さまで伸び、短いまとまりが空の枠になる。
  return (
    <SimpleGrid
      type="container"
      cols={{ base: 1, '48em': knobs.columns }}
      data-sheet-cards-columns={knobs.columns}
      style={cardGridStyle}
    >
      {sectionIndexes.map((i) => {
        // Invariant: engine は plan.sections を template.sections と同数・同順で返すため、宣言 index を両方に使う。
        const sectionPlan = plan.sections[i]

        // Boundary: engine の hidden はまとまり直下の固定項目にだけ付き、TFR の hiddenFieldUids も同じ範囲を扱う。
        const hiddenFieldUids = new Set(
          sectionPlan.items.filter((item) => item.hidden === true).map((item) => item.uid)
        )

        // Invariant: section id は template 上一意でない（publish は重複を拒否しない）。key は TFR のまとまりと同じく id と宣言 index の組にする。
        return (
          <Card key={`${sectionPlan.sectionId}:${i}`} withBorder style={cardFrameStyle} data-sheet-card={i}>
            {/* 「非表示の設定」の文言は TemplateFormRenderer の renderViewFieldName の項目の印とそろえる。片方を変えるときは両方。 */}
            {showHidden && sectionPlan.hidden === true ? (
              <Text size="xs" c="dimmed" data-view-hidden-section={i}>非表示の設定</Text>
            ) : null}
            <TemplateFormRenderer
              template={sheetTemplate}
              headingLevel={3}
              values={displayValues}
              view={{
                sectionIndexes: [i],
                hiddenFieldUids,
                showHidden,
                valueSize: knobs.valueSize,
                description: knobs.description
              }}
            />
          </Card>
        )
      })}
    </SimpleGrid>
  )
}

export function SheetLayoutView({ template: sheetTemplate, values, pdfDrafts }: SheetLayoutViewProps) {
  // Invariant: 見せ方の選択（null = 作者の既定）と隠れたものの表示は閲覧者の一時状態で、URL・storage・server に書かない（契約 C-08・C-24）。別のキャラクターへ移ったときは view の page の key で捨てる。
  // Invariant: 選択は、選んだときのひな形の templateId と組で持つ（契約 C-39）。描くたびに今のひな形の templateId と組み直すと、engine の「別のひな形の選択は使わない」の検査が常に通り、同じ部品へ別のひな形が届いたときに、同じ id の見せ方へ選択が持ち越される。
  const [layoutSelection, setLayoutSelection] = useState<SheetLayoutSelection | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const plan = useMemo(
    () => buildSheetLayoutRenderPlan(
      sheetTemplate,
      sheetTemplate.layouts,
      sheetTemplate.defaultLayoutId,
      layoutSelection
    ),
    [layoutSelection, sheetTemplate]
  )
  const displayValues = useMemo(
    () => buildSheetDisplayValues({ template: sheetTemplate, values }),
    [sheetTemplate, values]
  )
  // Boundary: カードで描くのは下地が案 02 のときだけ。下地が無い・案 id が engine の語彙に無いときは、見せ方の隠れ印も使わずに今の描き方（下の view={{}}）で描き、見せ方が 1 件以上なら注記を出す。
  let sheetCards: ReactNode = null
  let hasHiddenContent = false
  if (plan.base !== null && plan.base.pattern === SHEET_LAYOUT_PATTERN_CARDS) {
    const knobs = readCardsKnobs(plan.base.knobs)
    // Invariant: 項目 0 のまとまりは常に除き、隠れ印のまとまりは隠れたものを表示しないときだけ除く。
    // Why: 項目 0 のまとまりは TFR も描かないため、カードにすると空の枠だけが残る。
    const sectionIndexesWithItems = plan.sections.flatMap((_sectionPlan, i) => (
      sheetTemplate.sections[i].fields.length > 0 ? [i] : []
    ))
    const cardSectionIndexes = sectionIndexesWithItems.filter(
      (i) => showHidden || plan.sections[i].hidden !== true
    )
    hasHiddenContent = sectionIndexesWithItems.some(
      (i) => plan.sections[i].hidden === true || plan.sections[i].items.some((item) => item.hidden === true)
    )
    sheetCards = (
      <SheetCards
        sheetTemplate={sheetTemplate}
        displayValues={displayValues}
        plan={plan}
        knobs={knobs}
        sectionIndexes={cardSectionIndexes}
        showHidden={showHidden}
      />
    )
  }
  // Boundary: sheetTemplate.layouts は配列で届き（server の repository の withLayoutDefaults が full 読取で layouts ?? [] を補う。pin 版の取得も同じ読取）、
  // layout の id はひな形の中で一意（保存時の検証 = engine の sheet-layout/validate.ts が sheet-layout-id-duplicate で拒否する・契約 C-05）。
  // 下の Select の data はこの 2 つを前提にする（Mantine の Select は value が重なる選択肢で描画時に例外を投げる）。
  const showsLayoutSelect = sheetTemplate.layouts.length >= 2
  const showsHiddenSwitch = sheetCards !== null && hasHiddenContent
  const selectedLayout = sheetTemplate.layouts.find((layout) => layout.id === plan.appliedLayoutId)
  const isPdf = selectedLayout?.base.pattern === 'pdf'
  const fallback = <Card withBorder radius="md" p="lg"><TemplateFormRenderer template={sheetTemplate} headingLevel={3} values={displayValues} view={{}} /></Card>

  return (
    <Stack gap="lg">
        {showsLayoutSelect || showsHiddenSwitch ? (
          <Group align="flex-end">
            {/* Invariant: 切り替えが表示する値は、実際に描いている見せ方（描画指示の appliedLayoutId）にする。選択が使われなかったとき（選択先が消えた・別のひな形の選択）に、描いていない見せ方の名前を出さない。描いている見せ方が無いとき（選択が使われず、既定も使えないとき）は、値が無いので空欄になる。 */}
            {showsLayoutSelect ? (
              <Select
                label="見せ方"
                data={sheetTemplate.layouts.map((layout) => ({ value: layout.id, label: layout.name }))}
                value={plan.appliedLayoutId}
                allowDeselect={false}
                onChange={(layoutId) => {
                  if (layoutId !== null) setLayoutSelection({ templateId: sheetTemplate.templateId, layoutId })
                }}
              />
            ) : null}
            {showsHiddenSwitch ? (
              <Switch
                label="隠れている項目を表示する"
                checked={showHidden}
                onChange={(event) => setShowHidden(event.currentTarget.checked)}
              />
            ) : null}
          </Group>
        ) : null}

        {/* Why: 選んでいた見せ方が同じひな形から消えたとき、黙って選ぶ前の表示へ替えない（契約 C-16）。理由は engine の描画指示が警告で返すので、それを出口にする。別のひな形の選択は engine が理由を出さずに捨てる（契約 C-39）ので、この注記は出ない。切り替えを出すかどうかと、下の今の描き方の注記とは独立に出す（見せ方が 1 件だけ残って切り替えが消えても出す。下の注記の条件も成り立つときは、2 つの注記が並ぶ）。 */}
        {plan.warnings.some((warning) => warning.code === 'sheet-layout-selection-missing') ? (
          <Text size="sm" c="dimmed" data-sheet-layout-selection-missing-notice>
            選んでいた見せ方が見つからないため、選ぶ前の表示に戻しています
          </Text>
        ) : null}

        {sheetTemplate.layouts.length > 0 && sheetCards === null && !isPdf ? (
          <Text size="sm" c="dimmed" data-sheet-layout-fallback-notice>
            見せ方を使えないため、今の描き方で表示しています
          </Text>
        ) : null}

        {isPdf && selectedLayout ? <PdfSheetView key={`${sheetTemplate.templateId}:${selectedLayout.id}`} template={sheetTemplate} values={displayValues} revisionId={typeof selectedLayout.base.pdfRevisionId === 'string' ? selectedLayout.base.pdfRevisionId : undefined} draft={pdfDrafts?.[selectedLayout.id]} fallback={fallback} /> : sheetCards ?? (
          <Card withBorder radius="md" p="lg">
            {/* 空の view でも TFR は表示専用の経路で描く（全まとまりを宣言順・隠す項目なし・説明なし。キーごとの既定は TFR の view の型）。 */}
            <TemplateFormRenderer
              template={sheetTemplate}
              headingLevel={3}
              values={displayValues}
              view={{}}
            />
          </Card>
        )}
    </Stack>
  )
}
