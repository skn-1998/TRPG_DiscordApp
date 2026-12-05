/** @jest-environment jsdom */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { MantineProvider } from '@mantine/core'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  DEFAULT_SHEET_FIELD_LAYOUT_SPAN,
  DEFAULT_SHEET_SECTION_GRID_COLUMNS,
  LIST_ROW_ID_PATTERN,
  LIST_ROW_LIMIT,
  LIST_ROW_TEXT_MAX_LENGTH,
  SHEET_FIELD_LAYOUT_SPANS,
  SHEET_SECTION_GRID_COLUMNS,
  allowsParts,
  evaluateAnnotationRuntime,
  evaluateTemplate,
  type SheetField,
  type SheetTemplate,
  validatePublishTemplate
} from '@trpg/sheet-engine'
import { rollOnCreateSpec } from '@trpg/sheet-engine'
import engineIsNumberScalar from '../../../../packages/sheet-engine/src/annotation-runtime'
import { rollOnCreateSpec as engineRollOnCreateSpec } from '../../../../packages/sheet-engine/src/roll-on-create'
import styles from './TemplateFormRenderer.module.css'
import { TemplateFormRenderer } from './TemplateFormRenderer'
import { isPresentablePartsKey } from './parts-key-visibility'

jest.mock('./TemplateFormRenderer.module.css', () => ({
  __esModule: true,
  default: {
    fieldContainer: 'fieldContainer',
    gridField: 'gridField',
    tableScroll: 'tableScroll'
  }
}))

const template: SheetTemplate = {
  templateId: 'template-1',
  name: '探索者テンプレート',
  version: '1.0.0',
  schemaVersion: 3,
  tags: [],
  visibility: 'private',
  authorDiscordUserId: 'discord-user-1',
  sections: [
    {
      id: 'profile',
      label: 'プロフィール',
      layout: { preset: 'grid', columns: 4 },
      fields: [
        { id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text', layout: { span: 1 } },
        {
          id: 'score',
          uid: 'uid_score',
          label: '算出値',
          type: 'computed',
          resultType: 'number',
          formula: '1',
          layout: { span: 2 }
        },
        { id: 'check', uid: 'uid_check', label: '判定', type: 'roll', notation: '1d100', layout: { span: 'full' } },
        { id: 'hp', uid: 'uid_hp', label: '耐久力', type: 'track', max: 10, style: 'gauge' },
        { id: 'items', uid: 'uid_items', label: '所持品', type: 'list', itemFields: [] },
        { id: 'bond', uid: 'uid_bond', label: '関係', type: 'relation' },
        { id: 'tags', uid: 'uid_tags', label: 'タグ', type: 'tag' }
      ]
    },
    {
      id: 'notes',
      label: 'メモ',
      layout: { preset: 'unknown', columns: 99 },
      fields: [{ id: 'note', uid: 'uid_note', label: '備考', type: 'scalar', valueType: 'text' }]
    }
  ],
  tables: [],
  settings: { rounding: 'floor' }
}

function renderForm(
  values: Record<string, unknown>,
  onChange?: (fieldUid: string, value: unknown) => void,
  targetTemplate: SheetTemplate = template,
  onPartsChange?: (fieldUid: string, partsKey: string, value: number) => void
) {
  return render(
    <MantineProvider>
      <TemplateFormRenderer
        template={targetTemplate}
        values={values}
        onChange={onChange}
        onPartsChange={onPartsChange}
      />
    </MantineProvider>
  )
}

function getFieldContainer(sectionLabel: string) {
  const section = screen.getByRole('heading', { level: 2, name: sectionLabel }).closest('section')
  const fieldContainer = section?.querySelector<HTMLElement>('[data-layout-mode]')

  expect(fieldContainer).toBeTruthy()
  return fieldContainer as HTMLElement
}

function getFieldCell(fieldUid: string) {
  const fieldCell = document.querySelector<HTMLElement>(`[data-field-uid="${fieldUid}"]`)

  expect(fieldCell).toBeTruthy()
  return fieldCell as HTMLElement
}

function moveFocusByDomOrder(current: HTMLElement, offset: -1 | 1) {
  const controls = Array.from(document.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex]'))
    .filter((element) => !element.hasAttribute('disabled') && element.tabIndex >= 0)
  act(() => controls[controls.indexOf(current) + offset]?.focus())
}

function createTableTemplate(fields = template.sections[0].fields): SheetTemplate {
  return {
    ...template,
    sections: [{ ...template.sections[0], label: 'テーブル', layout: { preset: 'table' }, fields }]
  }
}

function createBlockedTemplate(layout: unknown, blocks = [
  { id: 'stats', label: '能力値' },
  { id: 'skills', label: '技能' }
]): SheetTemplate {
  const fields: SheetField[] = [
    { id: 'skill-1', uid: 'uid_skill_1', label: '技能 1', type: 'scalar', valueType: 'text', blockId: 'skills' },
    { id: 'default-1', uid: 'uid_default_1', label: '既定 1', type: 'scalar', valueType: 'text' },
    { id: 'missing', uid: 'uid_missing', label: '不在参照', type: 'scalar', valueType: 'text', blockId: 'missing' },
    { id: 'stat-1', uid: 'uid_stat_1', label: '能力値 1', type: 'scalar', valueType: 'text', blockId: 'stats' },
    { id: 'skill-2', uid: 'uid_skill_2', label: '技能 2', type: 'scalar', valueType: 'text', blockId: 'skills' },
    { id: 'default-2', uid: 'uid_default_2', label: '既定 2', type: 'scalar', valueType: 'text' },
    { id: 'stat-2', uid: 'uid_stat_2', label: '能力値 2', type: 'scalar', valueType: 'text', blockId: 'stats' }
  ]

  return {
    ...template,
    sections: [{ ...template.sections[0], label: 'ブロック', layout, blocks, fields }]
  }
}

function createAnnotationTemplate(
  overrides: Partial<SheetTemplate['sections'][number]> = {}
): SheetTemplate {
  return {
    ...template,
    sections: [{
      id: 'skills',
      label: '技能',
      layout: { preset: 'stack' },
      fields: [{
        id: 'skill',
        uid: 'uid_skill',
        label: '技能値',
        type: 'scalar',
        valueType: 'number',
        partsKeys: [{ id: 'career', label: '職業' }]
      }],
      ...overrides
    }]
  }
}

function createTrackTemplate(
  trackOverrides: Partial<Extract<SheetField, { type: 'track' }>> = {},
  extraFields: SheetField[] = []
): SheetTemplate {
  const track: Extract<SheetField, { type: 'track' }> = {
    id: 'hp',
    uid: 'uid_hp',
    label: '耐久力',
    type: 'track',
    max: 10,
    style: 'gauge',
    ...trackOverrides
  }

  return {
    ...template,
    sections: [{ id: 'tracks', label: 'トラック', layout: { preset: 'stack' }, fields: [track, ...extraFields] }]
  }
}

const listItemFields: SheetField[] = [
  { id: 'name', uid: 'uid_row_name', label: '技能名', type: 'scalar', valueType: 'text' },
  {
    id: 'score', uid: 'uid_row_score', label: '技能値', type: 'scalar', valueType: 'number',
    partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '興味' }]
  },
  {
    id: 'category', uid: 'uid_row_category', label: '分類', type: 'scalar', valueType: 'select',
    options: [{ label: '探索', value: 'investigation' }, { label: '戦闘', value: 'combat' }]
  },
  { id: 'trained', uid: 'uid_row_trained', label: '訓練済み', type: 'scalar', valueType: 'boolean' },
  { id: 'resource', uid: 'uid_row_resource', label: '耐久', type: 'track', max: 20, style: 'gauge' },
  {
    id: 'bonus', uid: 'uid_row_bonus', label: '算出値', type: 'computed', resultType: 'number',
    formula: '{row.score} + 1'
  }
]

function createListTemplate(itemFields: SheetField[] = listItemFields): SheetTemplate {
  return {
    ...template,
    sections: [{
      id: 'custom-skills',
      label: 'カスタム欄',
      layout: { preset: 'stack' },
      fields: [{
        id: 'custom-skills',
        uid: 'uid_list',
        label: 'カスタム技能',
        type: 'list',
        itemFields,
        rowRole: { kind: 'rollable', notation: '1d100', labelSubFieldId: 'name' }
      }]
    }]
  }
}

function createDisplayValueSentinel(
  fieldUid: string,
  runtimeValue: unknown,
  rendererValue: unknown
): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  // engine の初回 read 後だけ renderer 用 raw へ切り替え、displayValue の素通しを固定する。
  Object.defineProperty(values, fieldUid, {
    configurable: true,
    enumerable: true,
    get() {
      Object.defineProperty(values, fieldUid, { enumerable: true, value: rendererValue })
      return runtimeValue
    }
  })
  return values
}

const fieldPredicateBase = { id: 'field', uid: 'field-uid', label: 'Field' }
const fieldPredicateFixtures = [
  { name: 'scalar number', field: { ...fieldPredicateBase, type: 'scalar', valueType: 'number' } },
  { name: 'scalar text', field: { ...fieldPredicateBase, type: 'scalar', valueType: 'text' } },
  { name: 'scalar boolean', field: { ...fieldPredicateBase, type: 'scalar', valueType: 'boolean' } },
  { name: 'track', field: { ...fieldPredicateBase, type: 'track', max: 10, style: 'gauge' } },
  { name: 'roll', field: { ...fieldPredicateBase, type: 'roll', notation: '1d6' } },
  { name: 'computed', field: { ...fieldPredicateBase, type: 'computed', resultType: 'number', formula: '1' } },
  { name: 'list', field: { ...fieldPredicateBase, type: 'list', itemFields: [] } },
  { name: 'relation', field: { ...fieldPredicateBase, type: 'relation' } },
  { name: 'tag', field: { ...fieldPredicateBase, type: 'tag' } }
] satisfies Array<{ name: string; field: SheetField }>

const partsFieldPredicateFixtures = fieldPredicateFixtures.flatMap(({ name, field }) => [
  { name: `${name}: parts なし`, field },
  { name: `${name}: parts=true`, field: { ...field, parts: true } as SheetField },
  {
    name: `${name}: partsKeys`,
    field: { ...field, partsKeys: [{ id: 'part', label: 'Part' }] } as SheetField
  },
  {
    name: `${name}: parts 併存`,
    field: { ...field, parts: true, partsKeys: [{ id: 'part', label: 'Part' }] } as SheetField
  }
])

function readRendererCss() {
  return readFileSync(
    join(process.cwd(), 'app/features/characterSheet/TemplateFormRenderer.module.css'),
    'utf8'
  )
}

// 9 型に、作成時ロールの述語が読む宣言変種（track の正常宣言・契約外形、scalar の正常宣言）を足した対象集合。
const creationRollFixtures = [
  ...fieldPredicateFixtures,
  {
    name: 'track: rollOnCreate 宣言',
    field: {
      ...fieldPredicateBase,
      type: 'track',
      max: 10,
      style: 'gauge',
      rollOnCreate: { notation: '3d6*5', partsKey: 'base' }
    } as SheetField
  },
  {
    name: 'track: 契約外形の rollOnCreate',
    // publish を経ずに保存された契約外形。述語は宣言なしとして扱う。
    field: {
      ...fieldPredicateBase,
      type: 'track',
      max: 10,
      style: 'gauge',
      rollOnCreate: true
    } as unknown as SheetField
  },
  {
    name: 'scalar number: rollOnCreate 宣言',
    // 内訳を宣言しない number scalar。publish はこの形の宣言を受理する。
    field: {
      ...fieldPredicateBase,
      type: 'scalar',
      valueType: 'number',
      rollOnCreate: { notation: '2d6+3' }
    } as SheetField
  }
] satisfies Array<{ name: string; field: SheetField }>

function renderRerollForm(
  fields: SheetField[],
  creationRollReroll?: { onRequest: (fieldUid: string) => void; pendingFieldUid?: string }
) {
  return render(
    <MantineProvider>
      <TemplateFormRenderer
        template={{ ...template, sections: [{ ...template.sections[0], fields }] }}
        values={{}}
        creationRollReroll={creationRollReroll}
      />
    </MantineProvider>
  )
}

function withDistinctUids(fixtures: typeof creationRollFixtures) {
  return fixtures.map(({ field }, index) => ({ ...field, uid: `${field.uid}-reroll-${index}` }) as SheetField)
}

/** 同 uid の衝突を避けたうえで、名前で選んだ fixture だけを描画対象にする。 */
function creationRollFieldsNamed(...names: Array<(typeof creationRollFixtures)[number]['name']>) {
  return withDistinctUids(creationRollFixtures).filter((_, index) =>
    names.includes(creationRollFixtures[index].name)
  )
}

function hasRerollControl(fieldUid: string) {
  return document.querySelector(`[data-creation-roll-reroll="${fieldUid}"]`) !== null
}

function readPreviewSource() {
  return readFileSync(
    join(process.cwd(), 'app/features/characterTemplate/components/TemplatePreviewV3.tsx'),
    'utf8'
  )
}

function readPartsEditorSource() {
  return readFileSync(
    join(process.cwd(), 'app/features/characterSheet/fields/PartsEditorPopover.tsx'),
    'utf8'
  )
}

function getPropertyRules(css: string, property: string) {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)

  return [...rules].flatMap(([, selectorList, declarations]) => {
    const value = declarations.match(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`))?.[1]?.trim()
    return value === undefined
      ? []
      : [{ selectors: selectorList.split(',').map((selector) => selector.trim()), value }]
  })
}

type CssSpecificity = readonly [id: number, classLike: number, element: number]

function getSelectorSpecificity(selector: string): CssSpecificity {
  const withoutAttributes = selector.replace(/\[[^\]]+\]/g, '')
  const idCount = withoutAttributes.match(/#[\w-]+/g)?.length ?? 0
  const classCount = withoutAttributes.match(/\.[\w-]+/g)?.length ?? 0
  const attributeCount = selector.match(/\[[^\]]+\]/g)?.length ?? 0
  const pseudoClassCount = withoutAttributes.match(/(?<!:):(?!:)[\w-]+/g)?.length ?? 0
  const pseudoElementCount = withoutAttributes.match(/::[\w-]+/g)?.length ?? 0
  const elementCount = withoutAttributes
    .replace(/#[\w-]+|\.[\w-]+|::?[\w-]+/g, '')
    .match(/(?:^|[\s>+~])[a-zA-Z][\w-]*/g)?.length ?? 0

  return [idCount, classCount + attributeCount + pseudoClassCount, elementCount + pseudoElementCount]
}

function compareCssSpecificity(left: CssSpecificity, right: CssSpecificity) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

function expectMobileSpecificityAtLeastDesktop(desktopCss: string, mobileCss: string, property: string) {
  const desktopSpecificity = getPropertyRules(desktopCss, property)
    .flatMap(({ selectors }) => selectors.map(getSelectorSpecificity))
    .reduce<CssSpecificity>(
      (highest, candidate) => compareCssSpecificity(candidate, highest) > 0 ? candidate : highest,
      [0, 0, 0]
    )
  const mobileSpecificities = getPropertyRules(mobileCss, property)
    .flatMap(({ selectors }) => selectors.map(getSelectorSpecificity))

  expect(desktopSpecificity).not.toEqual([0, 0, 0])
  expect(mobileSpecificities.length).toBeGreaterThan(0)
  mobileSpecificities.forEach((mobileSpecificity) => {
    expect(compareCssSpecificity(mobileSpecificity, desktopSpecificity)).toBeGreaterThanOrEqual(0)
  })
}

function normalizeCssValue(value: string) {
  return value.trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
}

function expectRendererCssContract(css: string) {
  const cssSections = css.split('@media')
  expect(cssSections).toHaveLength(2)
  const [desktopCss, mobileCss = ''] = cssSections
  const columnSelector = /\[data-grid-columns='(\d+)'\]/g
  const spanSelector = /\[data-grid-span='(\d+|full)'\]/g
  const selectorVocabulary = (source: string, selector: RegExp) => new Set(
    [...source.matchAll(selector)].map(([, value]) => value === 'full' ? value : Number(value))
  )

  expect(selectorVocabulary(desktopCss, columnSelector)).toEqual(new Set(SHEET_SECTION_GRID_COLUMNS))
  expect(selectorVocabulary(mobileCss, columnSelector)).toEqual(new Set(SHEET_SECTION_GRID_COLUMNS))
  expect(selectorVocabulary(desktopCss, spanSelector)).toEqual(new Set(SHEET_FIELD_LAYOUT_SPANS))
  expect(selectorVocabulary(mobileCss, spanSelector)).toEqual(
    new Set(SHEET_FIELD_LAYOUT_SPANS.filter((span) => span === 'full' || span >= 2))
  )

  expectMobileSpecificityAtLeastDesktop(desktopCss, mobileCss, 'grid-template-columns')
  expectMobileSpecificityAtLeastDesktop(desktopCss, mobileCss, 'grid-column')
  expect(new Set(getPropertyRules(mobileCss, 'grid-template-columns').map(({ value }) => normalizeCssValue(value)))).toEqual(
    new Set([normalizeCssValue('repeat(2, minmax(0, 1fr))')])
  )
  expect(new Set(getPropertyRules(mobileCss, 'grid-column').map(({ value }) => normalizeCssValue(value)))).toEqual(
    new Set([normalizeCssValue('1 / -1')])
  )
}

afterEach(cleanup)

describe('isPresentablePartsKey', () => {
  // Test intent: 表示・保存が共有する旧公開データ防御の reserved / UNSAFE / 安全キー境界を直接固定する。
  it.each([
    ['reserved', 'base', false],
    ['UNSAFE', '__proto__', false],
    ['安全', 'career', true]
  ] as const)('%s キーの提示可否を固定する', (_caseName, partsKey, expected) => {
    expect(isPresentablePartsKey(partsKey)).toBe(expected)
  })
})

describe('TemplateFormRenderer の作成時ロール振り直し導線', () => {
  // Test intent: cross-package の named import は CJS 変換の都合で型だけ通り runtime で undefined に
  // なりうる（既知の盲点）。公開 import 経路の述語が実際に関数として届き、engine src の実装と
  // 同じ判定を返すことを、9 型＋track 宣言変種で固定する。
  it('公開 import の rollOnCreateSpec が runtime に届き、engine 実装と同じ spec を返す', () => {
    expect(typeof rollOnCreateSpec).toBe('function')

    expect(creationRollFixtures.map(({ field }) => rollOnCreateSpec(field))).toEqual(
      creationRollFixtures.map(({ field }) => engineRollOnCreateSpec(field))
    )
  })

  it('導線を描く field 集合が engine の述語と一致する', () => {
    const fields = withDistinctUids(creationRollFixtures)
    renderRerollForm(fields, { onRequest: jest.fn() })

    expect(fields.map((field) => hasRerollControl(field.uid))).toEqual(
      fields.map((field) => rollOnCreateSpec(field) !== undefined)
    )
  })

  // Test intent: 不変条件「プレビューに振り直しの導線が出ない」を、prop 非受領時の挙動として固定する。
  it('creationRollReroll 未指定なら宣言済み field にも導線を描かない', () => {
    const fields = withDistinctUids(creationRollFixtures)
    renderRerollForm(fields)

    expect(fields.some((field) => hasRerollControl(field.uid))).toBe(false)
    expect(screen.queryByRole('button', { name: /振り直す/ })).toBeNull()
  })

  // Test intent: 上の「未指定なら描かない」が preview を守るのは、preview が prop を渡さない限りである。
  // TemplatePreviewV3 の spec は別 feature の所掌なので、その前提だけをここで固定する。
  // 測っているのはソース文字列の不在であって「渡していない」ことではない。今日の TemplatePreviewV3 は
  // JSX spread を使わないので両者は一致するが、この不変条件を当該ファイルにコメントとして書くだけでも
  // このテストは落ちる。緑を「渡していない」の証明として読まないこと。
  it('TemplatePreviewV3 のソースに creationRollReroll の文字列が現れない', () => {
    expect(readPreviewSource()).not.toContain('creationRollReroll')
  })

  it('宣言された記法を導線の脇に提示する', () => {
    const [field] = creationRollFieldsNamed('track: rollOnCreate 宣言')
    renderRerollForm([field], { onRequest: jest.fn() })

    expect(document.querySelector(`[data-creation-roll-notation="${field.uid}"]`)?.textContent).toBe('3d6*5')
  })

  // Test intent: scalar が作成時ロールの対象になった際、front を触らずに導線が出るという前提を
  // 描画結果として固定する（判定を rollOnCreateSpec 1 本に閉じていることが front 側で効いている証拠）。
  // 述語を spec 側で呼ばずボタンと記法の描画だけを見るので、述語の再実装ではない。
  it('rollOnCreate を宣言した number scalar にも導線と記法を描く', () => {
    const [field] = creationRollFieldsNamed('scalar number: rollOnCreate 宣言')
    renderRerollForm([field], { onRequest: jest.fn() })

    expect(screen.getByRole('button', { name: `${field.label}: 作成時ロールを振り直す` })).toBeTruthy()
    expect(document.querySelector(`[data-creation-roll-notation="${field.uid}"]`)?.textContent).toBe('2d6+3')
  })

  it('押下すると対象 uid で振り直しを要求する', () => {
    const onRequest = jest.fn()
    const [field] = creationRollFieldsNamed('track: rollOnCreate 宣言')
    renderRerollForm([field], { onRequest })

    fireEvent.click(screen.getByRole('button', { name: `${field.label}: 作成時ロールを振り直す` }))

    expect(onRequest).toHaveBeenCalledWith(field.uid)
  })

  // Test intent: 実行中の多重送信防止。実行中の field だけでなく、他の宣言済み field も押せなくする。
  it('実行中は全 field の導線を disabled にする', () => {
    const fields = creationRollFieldsNamed('roll', 'track: rollOnCreate 宣言')
    renderRerollForm(fields, { onRequest: jest.fn(), pendingFieldUid: fields[0].uid })

    const buttons = screen.getAllByRole('button', { name: /作成時ロールを振り直す/ })
    expect(buttons).toHaveLength(2)
    expect(buttons.every((button) => button.hasAttribute('disabled'))).toBe(true)
    expect(buttons[0].dataset.loading).toBe('true')
    expect(buttons[1].dataset.loading).toBeUndefined()
  })
})

describe('TemplateFormRenderer', () => {
  it('front と engine の isNumberScalar が 9 型 field マトリクスで一致する', () => {
    const frontMatches = fieldPredicateFixtures.map(({ field }, index) => {
      const fieldWithPartsSkew = {
        ...field,
        uid: `${field.uid}-${index}`,
        partsKeys: [{ id: 'part', label: 'Part' }]
      } as SheetField
      const view = renderForm({}, undefined, createTableTemplate([fieldWithPartsSkew]))
      const matches = getFieldCell(fieldWithPartsSkew.uid).dataset.tableRowMode === 'parts'
      view.unmount()
      return matches
    })

    expect(frontMatches).toEqual(fieldPredicateFixtures.map(({ field }) => engineIsNumberScalar(field)))
  })

  it('front の isPartsScalarField が 9 型と parts 変種で engine allowsParts の scalar 部分と一致する', () => {
    const frontMatches = partsFieldPredicateFixtures.map(({ field }, index) => {
      const fixture = { ...field, uid: `${field.uid}-parts-${index}` } as SheetField
      const view = renderForm({}, undefined, createTableTemplate([fixture]))
      const rowMode = getFieldCell(fixture.uid).dataset.tableRowMode
      view.unmount()
      return rowMode === 'parts' || rowMode === 'parts-total'
    })

    expect(frontMatches).toEqual(
      partsFieldPredicateFixtures.map(({ field }) => allowsParts(field) && field.type === 'scalar')
    )
  })

  it('desktop / mobile CSS の selector 語彙・詳細度・collapse 値が契約と一致する', () => {
    expectRendererCssContract(readRendererCss())
    expect(getPropertyRules(readRendererCss(), 'overflow-x')).toContainEqual({
      selectors: ['.tableScroll'],
      value: 'auto'
    })
  })

  it('PartsEditorPopover の幅を target prop に固定する', () => {
    const source = readPartsEditorSource()
    expect(source).toContain('width="target"')
    expect(source).not.toContain('width={280}')
  })

  it('mobile collapse 値の等価な空白差を許容する', () => {
    const css = readRendererCss()
    const mutatedCss = css.replace(
      /(@media[\s\S]*?grid-template-columns:\s*)repeat\(2, minmax\(0, 1fr\)\)/,
      '$1repeat( 2 , minmax( 0 , 1fr ) )'
    )

    expect(mutatedCss).not.toBe(css)
    expect(() => expectRendererCssContract(mutatedCss)).not.toThrow()
  })

  it.each([
    ['M1: mobile selector の詳細度低下', (css: string) => css.replace(
      /(@media[\s\S]*?)\.fieldContainer\[data-layout-mode='grid'\]\[data-grid-columns='4'\]/,
      "$1.fieldContainer[data-grid-columns='4']"
    )],
    ['M2: mobile columns の 4 列化', (css: string) => css.replace(
      /(@media[\s\S]*?grid-template-columns:\s*)repeat\(2,/,
      '$1repeat(4,'
    )],
    ['M3: mobile span 語彙の欠落', (css: string) => css.replace(
      /(@media[\s\S]*?),\s*\n\s*\.gridField\[data-grid-span='full'\]/,
      '$1'
    )],
    ['M4: @media の desktop 規則前への移動', (css: string) => {
      const mediaIndex = css.indexOf('@media')
      return `${css.slice(mediaIndex)}\n${css.slice(0, mediaIndex)}`
    }],
    ['M5: mobile columns 3 selector の class 脱落', (css: string) => css.replace(
      /(@media[\s\S]*?)\.fieldContainer(\[data-layout-mode='grid'\]\[data-grid-columns='3'\])/,
      '$1$2'
    )],
    ['M6: mobile columns 4 selector の class 脱落', (css: string) => css.replace(
      /(@media[\s\S]*?)\.fieldContainer(\[data-layout-mode='grid'\]\[data-grid-columns='4'\])/,
      '$1$2'
    )],
    ['M7: mobile span 2 selector の class 脱落', (css: string) => css.replace(
      /(@media[\s\S]*?)\.gridField(\[data-grid-span='2'\])/,
      '$1$2'
    )],
    ['M8: mobile span 3 selector の class 脱落', (css: string) => css.replace(
      /(@media[\s\S]*?)\.gridField(\[data-grid-span='3'\])/,
      '$1$2'
    )]
  ])('%s を CSS 契約違反として検知する', (_case, mutate) => {
    const css = readRendererCss()
    const mutatedCss = mutate(css)

    expect(mutatedCss).not.toBe(css)
    expect(() => expectRendererCssContract(mutatedCss)).toThrow()
  })

  it('セクションとフィールドを宣言順に描画し、grid と不正 preset の DOM 契約を公開する', () => {
    const { container } = renderForm({ uid_score: 42 })

    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'プロフィール',
      'メモ'
    ])
    const content = container.textContent ?? ''
    expect(content.indexOf('名前')).toBeLessThan(content.indexOf('算出値'))
    expect(content.indexOf('算出値')).toBeLessThan(content.indexOf('判定'))
    expect(content.indexOf('プロフィール')).toBeLessThan(content.indexOf('メモ'))
    expect(screen.getByDisplayValue('42')).toBeTruthy()
    expect(screen.getByDisplayValue('—')).toBeTruthy()

    const grid = getFieldContainer('プロフィール')
    expect(grid.classList.contains(styles.fieldContainer)).toBe(true)
    expect(grid.dataset.layoutMode).toBe('grid')
    expect(grid.dataset.gridColumns).toBe('4')
    expect(getFieldCell('uid_name').dataset.gridSpan).toBe('1')
    expect(getFieldCell('uid_name').classList.contains(styles.gridField)).toBe(true)
    expect(getFieldCell('uid_score').dataset.gridSpan).toBe('2')
    expect(getFieldCell('uid_score').classList.contains(styles.gridField)).toBe(true)
    expect(getFieldCell('uid_check').dataset.gridSpan).toBe('full')
    expect(getFieldCell('uid_check').classList.contains(styles.gridField)).toBe(true)

    const fallback = getFieldContainer('メモ')
    expect(fallback.classList.contains(styles.fieldContainer)).toBe(true)
    expect(fallback.dataset.layoutMode).toBe('stack')
    expect(fallback.dataset.gridColumns).toBeUndefined()
  })

  it.each([
    ['legacy layout', { direction: 'row' }, 'stack', undefined],
    ['不正 preset', { preset: 'cards' }, 'stack', undefined],
    ['不正 columns', { preset: 'grid', columns: 5 }, 'grid', '2'],
    ['table の不正 columns', { preset: 'table', columns: 99 }, 'table', undefined]
  ])('%s を canonical layout へ退化させる（入力: %p / 期待: mode=%s, columns=%s）', (_case, layout, expectedMode, expectedColumns) => {
    const targetTemplate = {
      ...template,
      sections: [{ ...template.sections[1], label: '退化対象', layout }]
    }

    renderForm({}, undefined, targetTemplate)

    const fallback = getFieldContainer('退化対象')
    expect(fallback.classList.contains(styles.fieldContainer)).toBe(true)
    expect(fallback.dataset.layoutMode).toBe(expectedMode)
    expect(fallback.dataset.gridColumns).toBe(expectedColumns)
  })

  it('table を既定ブロックから宣言ブロック順に分け、各ブロック内の field 順を維持する', () => {
    renderForm({}, undefined, createBlockedTemplate({ preset: 'table' }))

    const section = screen.getByRole('heading', { level: 2, name: 'ブロック' }).closest('section') as HTMLElement
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      '能力値',
      '技能'
    ])
    expect(Array.from(section.querySelectorAll('table')).map((table) =>
      Array.from(table.rows).map((row) => row.dataset.fieldUid)
    )).toEqual([
      ['uid_default_1', 'uid_missing', 'uid_default_2'],
      ['uid_stat_1', 'uid_stat_2'],
      ['uid_skill_1', 'uid_skill_2']
    ])
  })

  it('headingLevel=3 では section を h3、block を h4 にする', () => {
    render(
      <MantineProvider>
        <TemplateFormRenderer
          headingLevel={3}
          template={createBlockedTemplate({ preset: 'stack' })}
          values={{}}
        />
      </MantineProvider>
    )

    expect(screen.getByRole('heading', { level: 3, name: 'ブロック' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 4, name: '能力値' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 4, name: '技能' })).toBeTruthy()
  })

  it('grid をブロックごとのコンテナに分け、canonical columns を各コンテナへ維持する', () => {
    renderForm({}, undefined, createBlockedTemplate({ preset: 'grid', columns: 4 }))

    const section = screen.getByRole('heading', { level: 2, name: 'ブロック' }).closest('section') as HTMLElement
    const grids = Array.from(section.querySelectorAll<HTMLElement>('[data-layout-mode="grid"]'))
    expect(grids).toHaveLength(3)
    grids.forEach((grid) => {
      expect(grid.classList.contains(styles.fieldContainer)).toBe(true)
      expect(grid.dataset.gridColumns).toBe('4')
    })
    expect(grids.map((grid) => Array.from(grid.querySelectorAll<HTMLElement>('[data-field-uid]'))
      .map((field) => field.dataset.fieldUid))).toEqual([
      ['uid_default_1', 'uid_missing', 'uid_default_2'],
      ['uid_stat_1', 'uid_stat_2'],
      ['uid_skill_1', 'uid_skill_2']
    ])
  })

  it.each([
    ['stack', { preset: 'stack' }],
    ['grid', { preset: 'grid', columns: 4 }],
    ['table', { preset: 'table' }]
  ])('%s では field のない宣言ブロックの見出しとコンテナを描画しない', (_preset, layout) => {
    const blocks = [
      { id: 'stats', label: '能力値' },
      { id: 'empty', label: '空宣言ブロック' },
      { id: 'skills', label: '技能' }
    ]
    renderForm({}, undefined, createBlockedTemplate(layout, blocks))

    const section = screen.getByRole('heading', { level: 2, name: 'ブロック' }).closest('section') as HTMLElement
    const containers = Array.from(section.querySelectorAll<HTMLElement>('[data-layout-mode]'))
    expect(screen.queryByRole('heading', { level: 3, name: '空宣言ブロック' })).toBeNull()
    expect(containers).toHaveLength(3)
    containers.forEach((container) => expect(container.querySelector('[data-field-uid]')).toBeTruthy())
  })

  it('blocks の重複 id は最初の見出しと順序を採用する', () => {
    const blocks = [
      { id: 'stats', label: '能力値（先）' },
      { id: 'skills', label: '技能' },
      { id: 'stats', label: '能力値（後）' }
    ]
    renderForm({}, undefined, createBlockedTemplate({ preset: 'stack' }, blocks))

    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      '能力値（先）',
      '技能'
    ])
    expect(screen.queryByRole('heading', { level: 3, name: '能力値（後）' })).toBeNull()
  })

  it('pool 宣言がある空 section も見出し・コンテナ・pool ごと描画しない', () => {
    const targetTemplate = createAnnotationTemplate({
      label: '空セクション',
      fields: [],
      pools: [{ id: 'orphan', label: '浮遊予算', total: 10, partsKey: 'career' }]
    })

    renderForm({}, undefined, targetTemplate)

    expect(screen.queryByRole('heading', { level: 2, name: '空セクション' })).toBeNull()
    expect(screen.queryByText('浮遊予算')).toBeNull()
    expect(document.querySelector('[data-layout-mode]')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('空 section を skip しても後続 section の annotation index を維持する', () => {
    const targetTemplate: SheetTemplate = {
      ...template,
      sections: [
        {
          id: 'empty', label: '空セクション', layout: { preset: 'stack' }, fields: []
        },
        {
          id: 'limited', label: '上限セクション', layout: { preset: 'stack' },
          fields: [{ id: 'limited', uid: 'uid_limited', label: '上限値', type: 'scalar', valueType: 'number', max: 5 }]
        }
      ]
    }

    renderForm({ uid_limited: 55 }, undefined, targetTemplate)

    expect(screen.queryByRole('heading', { level: 2, name: '空セクション' })).toBeNull()
    expect(document.querySelectorAll('[data-layout-mode]')).toHaveLength(1)
    const limitedSection = screen.getByRole('heading', { level: 2, name: '上限セクション' }).closest('section')
    expect(limitedSection?.querySelector('[data-field-constraint-warning]')?.textContent)
      .toBe('上限 5 を超えています（現在 55）')
  })

  it('blocks 未指定と空配列で既存 section DOM を byte-identical に保つ', () => {
    const blocklessTemplate = {
      ...template,
      sections: [{ ...template.sections[0], layout: { preset: 'stack' }, fields: [template.sections[0].fields[4]] }]
    }
    const { rerender } = renderForm({}, undefined, blocklessTemplate)
    const before = screen.getByRole('heading', { level: 2, name: 'プロフィール' }).closest('section')?.outerHTML
    const emptyBlocksTemplate = {
      ...blocklessTemplate,
      sections: blocklessTemplate.sections.map((section) => ({ ...section, blocks: [] }))
    }

    expect(before).toMatchInlineSnapshot(`"<section style="--stack-gap: var(--mantine-spacing-sm); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root"><h2 style="--title-fw: var(--mantine-h2-font-weight); --title-lh: var(--mantine-h2-line-height); --title-fz: var(--mantine-h2-font-size);" class="m_8a5d1357 mantine-Title-root" data-order="2">プロフィール</h2><div class="fieldContainer" data-layout-mode="stack"><div data-field-uid="uid_items"><div style="width: 100%;" class="m_1b7284a3 mantine-Paper-root" data-with-border="true" data-list-field="uid_items"><div style="--stack-gap: var(--mantine-spacing-sm); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root"><div><p style="font-weight: 600;" class="mantine-focus-auto m_b6d8b162 mantine-Text-root">所持品</p></div><div class="tableScroll"><table style="--table-vertical-spacing: var(--mantine-spacing-xs);" class="m_b23fa0ef mantine-Table-table" data-with-table-border="true"><thead class="m_b242d975 mantine-Table-thead"><tr class="m_4e7aa4fd mantine-Table-tr" data-with-row-border="true"><th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col">行</th><th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col">操作</th></tr></thead><tbody class="m_b2404537 mantine-Table-tbody"></tbody></table></div><p style="--text-fz: var(--mantine-font-size-sm); --text-lh: var(--mantine-line-height-sm);" class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-size="sm" data-list-empty="uid_items">行がありません</p><button style="--button-bg: var(--mantine-color-blue-light); --button-hover: var(--mantine-color-blue-light-hover); --button-color: var(--mantine-color-blue-light-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid transparent;" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="light" type="button" aria-label="所持品: 行を追加"><span class="m_80f1301b mantine-Button-inner"><span class="m_811560b9 mantine-Button-label">行を追加</span></span></button></div></div></div></div></section>"`)

    rerender(
      <MantineProvider>
        <TemplateFormRenderer template={emptyBlocksTemplate} values={{}} />
      </MantineProvider>
    )

    expect(screen.getByRole('heading', { level: 2, name: 'プロフィール' }).closest('section')?.outerHTML).toBe(before)
  })

  it('status=ok の block cap を見出しの Badge に表示する', () => {
    const targetTemplate = createAnnotationTemplate({
      blocks: [{ id: 'combat', label: '戦闘技能', cap: 40 }],
      fields: [{ id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'text', blockId: 'combat' }]
    })

    renderForm({}, undefined, targetTemplate)

    expect(screen.getByRole('heading', { level: 3, name: '戦闘技能' })).toBeTruthy()
    expect(screen.getByText('上限 40').closest('[data-block-cap="40"]')).toBeTruthy()
  })

  it("origin='block' では見出し Badge と field 超過文言に同じ cap を表示する", () => {
    const targetTemplate = createAnnotationTemplate({
      blocks: [{ id: 'combat', label: '戦闘技能', cap: 40 }],
      fields: [{
        id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number', blockId: 'combat'
      }]
    })
    const runtime = evaluateAnnotationRuntime(targetTemplate, { uid_skill: 55 })

    expect(runtime.sections[0].limits[0]).toMatchObject({ origin: 'block', status: 'ok', limit: 40, over: true })
    renderForm({ uid_skill: 55 }, undefined, targetTemplate)

    expect(screen.getByText('上限 40').closest('[data-block-cap="40"]')).toBeTruthy()
    expect(screen.getByText('上限 40 を超えています（現在 55）')).toBeTruthy()
  })

  it('重複 sectionId でも annotation を宣言 index で対応付ける', () => {
    const targetTemplate = {
      ...template,
      sections: [
        {
          id: 'same', label: '第一セクション', layout: { preset: 'stack' as const },
          blocks: [{ id: 'combat', label: '第一ブロック', cap: 10 }],
          fields: [{ id: 'first', uid: 'first', label: '第一値', type: 'scalar' as const, valueType: 'text' as const, blockId: 'combat' }]
        },
        {
          id: 'same', label: '第二セクション', layout: { preset: 'stack' as const },
          blocks: [{ id: 'combat', label: '第二ブロック', cap: 20 }],
          fields: [{ id: 'second', uid: 'second', label: '第二値', type: 'scalar' as const, valueType: 'text' as const, blockId: 'combat' }]
        }
      ]
    }

    renderForm({}, undefined, targetTemplate)

    const firstSection = screen.getByRole('heading', { level: 2, name: '第一セクション' }).closest('section')
    const secondSection = screen.getByRole('heading', { level: 2, name: '第二セクション' }).closest('section')
    expect(firstSection?.querySelector('[data-block-cap]')?.textContent).toBe('上限 10')
    expect(secondSection?.querySelector('[data-block-cap]')?.textContent).toBe('上限 20')
  })

  it('indeterminate の block cap は「上限 —」を表示し、error は見出し脇に警告する', () => {
    const targetTemplate = createAnnotationTemplate({
      blocks: [
        { id: 'pending', label: '未確定', cap: { formula: '{skills.base}' } },
        { id: 'broken', label: '評価失敗', cap: { formula: '1 / 0' } }
      ],
      fields: [
        { id: 'pending', uid: 'uid_pending', label: '未確定値', type: 'scalar', valueType: 'text', blockId: 'pending' },
        { id: 'broken', uid: 'uid_broken', label: '失敗値', type: 'scalar', valueType: 'text', blockId: 'broken' },
        { id: 'base', uid: 'uid_base', label: '参照元', type: 'scalar', valueType: 'number' }
      ]
    })

    renderForm({}, undefined, targetTemplate)

    const pendingGroup = screen.getByRole('heading', { level: 3, name: '未確定' }).parentElement
    const brokenGroup = screen.getByRole('heading', { level: 3, name: '評価失敗' }).parentElement
    expect(pendingGroup?.querySelector('[data-block-cap="indeterminate"]')?.textContent).toBe('上限 —')
    expect(pendingGroup?.querySelector('[data-block-cap-error]')).toBeNull()
    expect(brokenGroup?.querySelector('[data-block-cap]')).toBeNull()
    expect(brokenGroup?.querySelector('[data-block-cap-error="broken"]')?.textContent).toBe('上限を評価できません')
  })

  it('indeterminate の block cap と pool は「—」を表示して警告を抑制する', () => {
    const targetTemplate = createAnnotationTemplate({
      blocks: [{ id: 'pending', label: '未確定', cap: { formula: '{skills.base}' } }],
      pools: [{ id: 'career', label: '職業ポイント', total: { formula: '{skills.base}' }, partsKey: 'career' }],
      fields: [
        {
          id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number', blockId: 'pending',
          partsKeys: [{ id: 'career', label: '職業' }]
        },
        { id: 'base', uid: 'uid_base', label: '参照元', type: 'scalar', valueType: 'number' }
      ]
    })

    renderForm({}, undefined, targetTemplate)

    const headingGroup = screen.getByRole('heading', { level: 3, name: '未確定' }).parentElement
    const pool = screen.getByText('職業ポイント').closest('[data-pool-id="career"]') as HTMLElement
    expect(headingGroup?.querySelector('[data-block-cap="indeterminate"]')?.textContent).toBe('上限 —')
    expect(headingGroup?.querySelector('[data-block-cap-error]')).toBeNull()
    expect(pool.textContent).toContain('残り —')
    expect(pool.querySelector('[data-pool-error]')).toBeNull()
  })

  it('field constraint の超過実値を入力近傍に表示し、非超過 field では表示しない', () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [
        { id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number', max: 40 },
        { id: 'note', uid: 'uid_note', label: '注記', type: 'scalar', valueType: 'text' }
      ]
    })
    const { rerender } = renderForm({ uid_skill: 55 }, undefined, targetTemplate)

    const warning = screen.getByText('上限 40 を超えています（現在 55）')
    expect(getFieldCell('uid_skill').contains(warning)).toBe(true)
    expect(getFieldCell('uid_note').querySelector('[data-field-constraint-warning]')).toBeNull()

    rerender(
      <MantineProvider>
        <TemplateFormRenderer template={targetTemplate} values={{ uid_skill: 40 }} />
      </MantineProvider>
    )
    expect(screen.queryByText('上限 40 を超えています（現在 55）')).toBeNull()
    expect(document.querySelector('[data-field-constraint-warning]')).toBeNull()
  })

  it.each([
    ['P2: uid 値', ['same', 'same'], { dup: 55 }],
    ['P3: 重複 sectionId の canonical path 値', ['same', 'same'], { 'same.low': 55, 'same.high': 3 }],
    ['P4: 異なる sectionId の canonical path 値', ['first', 'second'], { 'first.low': 55, 'second.high': 3 }]
  ])('%s では各 section が自分の limit annotation だけを表示する', (_case, sectionIds, values) => {
    const targetTemplate: SheetTemplate = {
      ...template,
      sections: [
        {
          id: sectionIds[0], label: '上限 5 セクション', layout: { preset: 'stack' },
          fields: [{ id: 'low', uid: 'dup', label: '上限 5 値', type: 'scalar', valueType: 'number', max: 5 }]
        },
        {
          id: sectionIds[1], label: '上限 100 セクション', layout: { preset: 'stack' },
          fields: [{ id: 'high', uid: 'dup', label: '上限 100 値', type: 'scalar', valueType: 'number', max: 100 }]
        }
      ]
    }

    renderForm(values, undefined, targetTemplate)

    const lowSection = screen.getByRole('heading', { level: 2, name: '上限 5 セクション' }).closest('section')
    const highSection = screen.getByRole('heading', { level: 2, name: '上限 100 セクション' }).closest('section')
    expect(lowSection?.querySelector('[data-field-constraint-warning]')?.textContent).toBe('上限 5 を超えています（現在 55）')
    expect(highSection?.querySelector('[data-field-constraint-warning]')).toBeNull()
  })

  it.each([
    ['indeterminate', { formula: '{skills.base}' }, null],
    ['error', { formula: '1 / 0' }, '上限を評価できません']
  ])('status=%s の field limit を契約どおりに表示する', (_status, max, expectedWarning) => {
    const targetTemplate = createAnnotationTemplate({
      fields: [
        { id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number', max },
        { id: 'base', uid: 'uid_base', label: '参照元', type: 'scalar', valueType: 'number' }
      ]
    })

    renderForm({ uid_skill: 55 }, undefined, targetTemplate)

    const warning = getFieldCell('uid_skill').querySelector('[data-field-constraint-warning]')
    expect(warning?.textContent ?? null).toBe(expectedWarning)
  })

  it('同一 section の field limit error は該当 field の近傍だけに表示する', () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [
        { id: 'broken', uid: 'uid_broken', label: '評価失敗', type: 'scalar', valueType: 'number', max: { formula: '1 / 0' } },
        { id: 'healthy', uid: 'uid_healthy', label: '正常値', type: 'scalar', valueType: 'number', max: 100 }
      ]
    })

    renderForm({ uid_broken: 55, uid_healthy: 20 }, undefined, targetTemplate)

    expect(getFieldCell('uid_broken').querySelector('[data-field-constraint-warning]')?.textContent).toBe('上限を評価できません')
    expect(getFieldCell('uid_healthy').querySelector('[data-field-constraint-warning]')).toBeNull()
  })

  it('同一 section の重複 fieldUid では曖昧な上限文言を表示しない', () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [
        { id: 'first', uid: 'dup', label: '上限 5', type: 'scalar', valueType: 'number', max: 5 },
        { id: 'second', uid: 'dup', label: '上限 10', type: 'scalar', valueType: 'number', max: 10 }
      ]
    })

    renderForm({ dup: 20 }, undefined, targetTemplate)

    expect(document.querySelector('[data-field-constraint-warning]')).toBeNull()
  })

  it('displayValue が省略された上限 annotation は undefined を含む文言を表示しない', () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [{ id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number', max: 5 }]
    })

    renderForm({ uid_skill: { parts: { career: 'invalid' } } }, undefined, targetTemplate)

    expect(document.querySelector('[data-field-constraint-warning]')).toBeNull()
    expect(document.body.textContent).not.toContain('undefined')
  })

  it('構造 skew の 6 warning code をフォーム DOM に表示しない', () => {
    const targetTemplate = createAnnotationTemplate({
      blocks: [{ id: 'dup', label: '先' }, { id: 'dup', label: '後' }],
      pools: [
        { id: 'pool', label: '予算', total: 10, partsKey: 'missing', scope: ['missing-block'] },
        { id: 'pool', label: '重複予算', total: 10, partsKey: 'missing' }
      ],
      fields: [
        {
          id: 'number', uid: 'number', label: '数値', type: 'scalar', valueType: 'number',
          partsKeys: [{ id: 'part', label: '先' }, { id: 'part', label: '後' }]
        },
        { id: 'missing', uid: 'missing', label: '不在参照', type: 'scalar', valueType: 'text', blockId: 'missing-block' }
      ]
    })
    const warningCodes = [
      'duplicate-block-id', 'duplicate-pool-id', 'duplicate-parts-key-id',
      'missing-field-block', 'missing-pool-scope-block', 'missing-pool-parts-key-declaration'
    ]

    expect(new Set(evaluateAnnotationRuntime(targetTemplate).warnings.map(({ code }) => code))).toEqual(new Set(warningCodes))
    renderForm({}, undefined, targetTemplate)

    warningCodes.forEach((code) => expect(document.body.innerHTML).not.toContain(code))
  })

  it('status=ok の pool を section 見出し直後にバーと残量で表示する', () => {
    const targetTemplate = createAnnotationTemplate({
      pools: [{ id: 'career', label: '職業ポイント', total: 10, partsKey: 'career' }]
    })

    renderForm({ uid_skill: { parts: { career: 3 } } }, undefined, targetTemplate)

    const section = screen.getByRole('heading', { level: 2, name: '技能' }).closest('section') as HTMLElement
    const pool = screen.getByText('職業ポイント').closest('[data-pool-id="career"]') as HTMLElement
    const progress = screen.getByRole('progressbar', { name: '職業ポイント の予算使用率' })
    expect(section.children[1].contains(pool)).toBe(true)
    expect(pool.dataset.poolStatus).toBe('ok')
    expect(progress.getAttribute('aria-valuenow')).toBe('30')
    expect(screen.getByText('残り 7 / 10')).toBeTruthy()
  })

  it('超過 pool のバーを danger 表現にして超過量を表示する', () => {
    const targetTemplate = createAnnotationTemplate({
      pools: [{ id: 'career', label: '職業ポイント', total: 10, partsKey: 'career' }]
    })

    renderForm({ uid_skill: { parts: { career: 12 } } }, undefined, targetTemplate)

    const pool = screen.getByText('職業ポイント').closest('[data-pool-id="career"]') as HTMLElement
    expect(pool.dataset.poolStatus).toBe('danger')
    expect(screen.getByRole('progressbar', { name: '職業ポイント の予算使用率' }).getAttribute('aria-valuenow')).toBe('100')
    expect(screen.getByText('超過 2')).toBeTruthy()
  })

  it.each([
    ['indeterminate', { formula: '{skills.base}' }, '残り —', null],
    ['error', { formula: '1 / 0' }, null, '残量を評価できません']
  ])('status=%s の pool を契約どおりに表示する', (status, total, expectedRemaining, expectedWarning) => {
    const targetTemplate = createAnnotationTemplate({
      pools: [{ id: 'career', label: '職業ポイント', total, partsKey: 'career' }],
      fields: [
        ...createAnnotationTemplate().sections[0].fields,
        { id: 'base', uid: 'uid_base', label: '参照元', type: 'scalar', valueType: 'number' }
      ]
    })

    renderForm({}, undefined, targetTemplate)

    const pool = screen.getByText('職業ポイント').closest('[data-pool-id="career"]') as HTMLElement
    expect(pool.dataset.poolStatus).toBe(status)
    expect(pool.querySelector('[data-pool-error]')?.textContent ?? null).toBe(expectedWarning)
    if (expectedRemaining !== null) expect(pool.textContent).toContain(expectedRemaining)
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('parts:true の flat number は Popover の base 行に有限値を表示する', async () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [{ id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number', parts: true }]
    })

    renderForm({ uid_skill: 42 }, undefined, targetTemplate, jest.fn())

    fireEvent.click(screen.getByRole('button', { name: '技能値: 内訳を編集' }))

    const baseInput = await screen.findByRole('textbox', { name: '技能値: base' }) as HTMLInputElement
    expect(baseInput.value).toBe('42')
  })

  it('remaining が非有限で status=error へ退化した pool はインライン警告を表示する', () => {
    const targetTemplate = createAnnotationTemplate({
      pools: [{ id: 'career', label: '職業ポイント', total: -Number.MAX_VALUE, partsKey: 'career' }]
    })
    const values = { uid_skill: { parts: { career: Number.MAX_VALUE } } }

    expect(evaluateAnnotationRuntime(targetTemplate, values).sections[0].pools[0]).toMatchObject({ status: 'error' })
    renderForm(values, undefined, targetTemplate)

    const pool = screen.getByText('職業ポイント').closest('[data-pool-id="career"]') as HTMLElement
    expect(pool.querySelector('[data-pool-error="career"]')?.textContent).toBe('残量を評価できません')
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('宣言ブロック内の text scalar を values で制御して uid と変更値を通知する', () => {
    const onChange = jest.fn()
    const targetTemplate = createBlockedTemplate({ preset: 'stack' })
    const { rerender } = renderForm({ uid_stat_1: 'STR 12' }, onChange, targetTemplate)

    const input = screen.getByRole('textbox', { name: '能力値 1' }) as HTMLInputElement
    expect(input.value).toBe('STR 12')

    fireEvent.change(input, { target: { value: 'STR 13' } })
    expect(onChange).toHaveBeenCalledWith('uid_stat_1', 'STR 13')

    rerender(
      <MantineProvider>
        <TemplateFormRenderer template={targetTemplate} values={{ uid_stat_1: 'STR 14' }} onChange={onChange} />
      </MantineProvider>
    )
    expect(input.value).toBe('STR 14')
  })

  it('table preset の単純 field を宣言順の固定 2 列・1 field 1 行で描画する', () => {
    renderForm({ uid_score: 42 }, undefined, createTableTemplate())

    const fieldContainer = getFieldContainer('テーブル')
    const tableElement = fieldContainer.querySelector('table') as HTMLTableElement
    expect(fieldContainer.classList.contains(styles.fieldContainer)).toBe(true)
    expect(fieldContainer.dataset.layoutMode).toBe('table')
    expect(fieldContainer.dataset.gridColumns).toBeUndefined()
    expect(tableElement).toBeTruthy()
    expect(tableElement.parentElement?.classList.contains(styles.tableScroll)).toBe(true)
    expect(Array.from(tableElement.rows).map((row) => row.dataset.fieldUid)).toEqual(
      template.sections[0].fields.map((field) => field.uid)
    )

    const simpleRows = [
      ['uid_name', '名前'],
      ['uid_score', '算出値'],
      ['uid_check', '判定']
    ]
    simpleRows.forEach(([fieldUid, label]) => {
      const matchingRows = tableElement.querySelectorAll(`[data-field-uid="${fieldUid}"]`)
      const row = matchingRows[0] as HTMLTableRowElement
      expect(matchingRows).toHaveLength(1)
      expect(row.tagName).toBe('TR')
      expect(row.dataset.tableRowMode).toBe('columns')
      expect(row.cells).toHaveLength(2)
      expect(row.cells[0].tagName).toBe('TH')
      expect(row.cells[0].scope).toBe('row')
      expect(row.cells[0].dataset.tableColumn).toBe('label')
      expect(row.cells[0].textContent).toBe(label)
      expect(row.cells[1].tagName).toBe('TD')
      expect(row.cells[1].dataset.tableColumn).toBe('value')
    })
  })

  it('table の partsKeys を first-seen union で列展開し、未宣言セルと engine 合計を分離する', () => {
    const fields: SheetField[] = [
      {
        id: 'first', uid: 'uid_first', label: '技能 A', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '趣味' }]
      },
      {
        id: 'second', uid: 'uid_second', label: '技能 B', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'hobby', label: '趣味（後勝ち禁止）' }, { id: 'focus', label: '集中' }]
      },
      { id: 'note', uid: 'uid_note', label: '備考', type: 'scalar', valueType: 'text' }
    ]
    renderForm({
      uid_first: { parts: { career: 20, hobby: 10, base: 5 } },
      uid_second: { parts: { hobby: 4, focus: 3 } }
    }, undefined, createTableTemplate(fields))

    const tableElement = getFieldContainer('テーブル').querySelector('table') as HTMLTableElement
    const headers = Array.from(tableElement.tHead?.rows[0]?.cells ?? [])
    expect(headers.map((cell) => cell.textContent)).toEqual(['項目', '職業', '趣味', '集中', '合計'])
    expect(headers.map((cell) => cell.dataset.partsKey)).toEqual([undefined, 'career', 'hobby', 'focus', undefined])

    const firstRow = getFieldCell('uid_first') as HTMLTableRowElement
    const undeclaredCell = firstRow.querySelector('[data-parts-key="focus"]') as HTMLTableCellElement
    const totalTrigger = firstRow.querySelector('[data-parts-popover-trigger="uid_first"]') as HTMLButtonElement
    expect(undeclaredCell.dataset.partsDeclared).toBe('false')
    expect(undeclaredCell.textContent).toBe('')
    expect(firstRow.cells[4].dataset.tableColumn).toBe('total')
    expect(totalTrigger.textContent).toBe('35')
    expect(20 + 10).not.toBe(35)

    const noteRow = getFieldCell('uid_note') as HTMLTableRowElement
    expect(noteRow.dataset.tableRowMode).toBe('columns')
    expect(noteRow.cells[1].dataset.tableColumn).toBe('value')
    expect(noteRow.cells[1].colSpan).toBe(4)
  })

  it('table の parts 列は text scalar の draft partsKeys を union へ混ぜない', () => {
    const fields: SheetField[] = [
      {
        id: 'skill', uid: 'uid_skill', label: '技能', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'career', label: '職業' }]
      },
      {
        id: 'note', uid: 'uid_note', label: '備考', type: 'scalar', valueType: 'text',
        partsKeys: [{ id: 'hobby', label: '趣味' }]
      }
    ]

    renderForm({}, undefined, createTableTemplate(fields))

    const tableElement = getFieldContainer('テーブル').querySelector('table') as HTMLTableElement
    expect(Array.from(tableElement.querySelectorAll<HTMLElement>('thead [data-parts-key]'))
      .map(({ dataset }) => dataset.partsKey)).toEqual(['career'])
  })

  it('table の parts:true と partsKeys が併存しても union を空に保ち、2 列の合計行へ縮退する', () => {
    const targetTemplate = createTableTemplate([{
      id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true,
      partsKeys: [{ id: 'career', label: '職業' }]
    }])
    renderForm({ uid_free: { parts: { career: 8 } } }, undefined, targetTemplate)

    const tableElement = getFieldContainer('テーブル').querySelector('table') as HTMLTableElement
    const freeRow = getFieldCell('uid_free') as HTMLTableRowElement
    expect(tableElement.tHead).toBeNull()
    expect(freeRow.dataset.tableRowMode).toBe('parts-total')
    expect(freeRow.cells).toHaveLength(2)
    expect(freeRow.querySelector('[data-table-column="total"]')?.textContent).toBe('8')
    expect(freeRow.querySelector('input')).toBeNull()
  })

  it('table の parts:true 併存 field を除外し、正常宣言 field だけで union を作る', () => {
    const fields: SheetField[] = [
      {
        id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true,
        partsKeys: [{ id: 'career', label: '職業' }]
      },
      {
        id: 'declared', uid: 'uid_declared', label: '宣言型', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'hobby', label: '趣味' }]
      }
    ]
    renderForm({}, undefined, createTableTemplate(fields))

    const tableElement = getFieldContainer('テーブル').querySelector('table') as HTMLTableElement
    expect(Array.from(tableElement.querySelectorAll('thead [data-parts-key]'))
      .map((header) => (header as HTMLElement).dataset.partsKey)).toEqual(['hobby'])
    expect(getFieldCell('uid_free').querySelector('[data-parts-key="career"]')).toBeNull()
    expect(getFieldCell('uid_free').dataset.tableRowMode).toBe('parts-total')
  })

  it('table の空 partsKeys も列数に依存せず field 単位の parts 行として描画する', () => {
    const targetTemplate = createTableTemplate([{
      id: 'empty', uid: 'uid_empty', label: '空宣言', type: 'scalar', valueType: 'number', partsKeys: []
    }])

    renderForm({}, jest.fn(), targetTemplate, jest.fn())

    const row = getFieldCell('uid_empty') as HTMLTableRowElement
    expect(row.dataset.tableRowMode).toBe('parts')
    expect(row.cells).toHaveLength(2)
    expect(row.querySelector('input')).toBeNull()
    expect(row.querySelector('[data-table-column="total"]')?.textContent).toBe('')
  })

  it('table 合計は raw parts を再合算せず annotation runtime の sentinel を表示する', () => {
    const targetTemplate = createTableTemplate([{
      id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
      partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '趣味' }, { id: 'base', label: '基礎' }]
    }])
    const runtimeRaw = { parts: { career: 42 } }
    const rendererRaw = { parts: { career: 20, hobby: 10, base: 5 } }
    const values = createDisplayValueSentinel('uid_skill', runtimeRaw, rendererRaw)

    expect(evaluateAnnotationRuntime(targetTemplate, { uid_skill: runtimeRaw })
      .sections[0].fieldBlocks[0].displayValue).toBe(42)
    renderForm(values, undefined, targetTemplate)

    const total = getFieldCell('uid_skill').querySelector('[data-table-column="total"]') as HTMLElement
    expect(Object.values(rendererRaw.parts).reduce((sum, value) => sum + value, 0)).toBe(35)
    expect(total.textContent).toBe('42')
    expect(total.textContent).not.toBe('35')
  })

  it('table の宣言 partsKeys 合計セルから共通 Popover を開き base input を提示する', async () => {
    const targetTemplate = createTableTemplate([{
      id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
      partsKeys: [{ id: 'career', label: '職業' }]
    }])
    renderForm({ uid_skill: { parts: { base: 5, career: 20 } } }, undefined, targetTemplate, jest.fn())

    // Test intent: table 宣言モードでも合計セルを base 編集の入口にし、grid と同じ Popover 実装へ到達させる。
    const row = getFieldCell('uid_skill')
    expect(row.dataset.tableRowMode).toBe('parts')
    fireEvent.click(screen.getByRole('button', { name: '技能値: 内訳を編集' }))

    const baseInput = await screen.findByRole('textbox', { name: '技能値: base' }) as HTMLInputElement
    expect(baseInput.value).toBe('5')
    expect(row.querySelector('[data-parts-popover="uid_skill"]')).toBeTruthy()
  })

  it('table 宣言モードの Popover は canonical 列の宣言キーをすべて除外し、base だけを補完する', async () => {
    const targetTemplate = createTableTemplate([{
      id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
      partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '趣味' }]
    }])
    renderForm({ uid_skill: { parts: { base: 5, career: 20, hobby: 10 } } }, undefined, targetTemplate, jest.fn())

    const careerInput = screen.getByRole('textbox', { name: '技能値: 職業' })
    const hobbyInput = screen.getByRole('textbox', { name: '技能値: 趣味' })
    fireEvent.click(screen.getByRole('button', { name: '技能値: 内訳を編集' }))

    const baseInput = await screen.findByRole('textbox', { name: '技能値: base' }) as HTMLInputElement
    const popover = document.querySelector('[data-parts-popover="uid_skill"]') as HTMLElement
    expect(popover.querySelector('input[aria-label="技能値: 職業"]')).toBeNull()
    expect(popover.querySelector('input[aria-label="技能値: 趣味"]')).toBeNull()
    expect(screen.getAllByRole('textbox', { name: '技能値: 職業' })).toEqual([careerInput])
    expect(screen.getAllByRole('textbox', { name: '技能値: 趣味' })).toEqual([hobbyInput])
    expect(baseInput.value).toBe('5')
  })

  it('table の宣言キー入力は有限数だけを per-key callback へ通知する', () => {
    const onChange = jest.fn()
    const onPartsChange = jest.fn()
    const targetTemplate = createTableTemplate([{
      id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
      partsKeys: [{ id: 'career', label: '職業' }]
    }])
    renderForm({ uid_skill: { parts: { career: 2 } } }, onChange, targetTemplate, onPartsChange)

    const input = screen.getByRole('textbox', { name: '技能値: 職業' }) as HTMLInputElement
    expect(input.value).toBe('2')
    fireEvent.change(input, { target: { value: '-4' } })
    fireEvent.change(input, { target: { value: '0' } })
    for (const value of ['', '-', '1.']) fireEvent.change(input, { target: { value } })

    expect(onPartsChange).toHaveBeenNthCalledWith(1, 'uid_skill', 'career', -4)
    expect(onPartsChange).toHaveBeenNthCalledWith(2, 'uid_skill', 'career', 0)
    expect(onPartsChange).toHaveBeenCalledTimes(2)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('B12-FIX 前の reserved / UNSAFE 宣言キーを table 列と宣言型 Popover 行に提示しない', async () => {
    const partsKeys = [
      { id: '__proto__', label: '危険キー' },
      { id: 'base', label: '予約キー' },
      { id: 'career', label: '職業' }
    ]
    const targetTemplate: SheetTemplate = {
      ...template,
      sections: [
        {
          id: 'table-defense',
          label: 'テーブル防御',
          layout: { preset: 'table' },
          fields: [{
            id: 'table-skill', uid: 'uid_table_skill', label: 'テーブル技能', type: 'scalar', valueType: 'number',
            partsKeys
          }]
        },
        {
          id: 'popover-defense',
          label: 'Popover 防御',
          layout: { preset: 'stack' },
          fields: [{
            id: 'popover-skill', uid: 'uid_popover_skill', label: 'Popover 技能', type: 'scalar', valueType: 'number',
            partsKeys
          }]
        }
      ]
    }

    // 旧公開データが残っても、一般の列・行列挙だけを閉じて専用 base 行を維持する境界を固定する。
    renderForm({}, undefined, targetTemplate, jest.fn())

    const tablePartKeys = Array.from(document.querySelectorAll<HTMLElement>('thead [data-parts-key]'))
      .map((header) => header.dataset.partsKey)
    expect(tablePartKeys).toEqual(['career'])

    fireEvent.click(screen.getByRole('button', { name: 'Popover 技能: 内訳を編集' }))
    const baseInput = await screen.findByRole('textbox', { name: 'Popover 技能: base' })
    const popover = document.querySelector('[data-parts-popover="uid_popover_skill"]') as HTMLElement
    expect(Array.from(popover.querySelectorAll<HTMLInputElement>('input')).map((input) => input.getAttribute('aria-label')))
      .toEqual(['Popover 技能: base', 'Popover 技能: 職業'])
    expect(baseInput).toBeTruthy()
    expect(popover.querySelector('[data-parts-key="__proto__"]')).toBeNull()
    expect(popover.querySelector('[data-parts-key="base"]')).toBe(baseInput)
  })

  it('table の parts:true は canonical キーを編集せず engine 合計だけを表示する', () => {
    const fields: SheetField[] = [
      {
        id: 'declared', uid: 'uid_declared', label: '宣言型', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'career', label: '職業' }]
      },
      { id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true }
    ]
    renderForm({ uid_free: { parts: { custom: 8 } } }, undefined, createTableTemplate(fields))

    const freeRow = getFieldCell('uid_free') as HTMLTableRowElement
    expect(freeRow.dataset.tableRowMode).toBe('parts-total')
    expect(freeRow.querySelector('[data-parts-key="career"]')?.textContent).toBe('')
    expect(freeRow.querySelector('input')).toBeNull()
    expect(freeRow.querySelector('[data-table-column="total"]')?.textContent).toBe('8')
  })

  it('table の parts:true 合計セルから grid と共通の Popover を開く', async () => {
    const targetTemplate = createTableTemplate([{
      id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true
    }])
    renderForm({ uid_free: { parts: { custom: 8, base: 2 } } }, undefined, targetTemplate, jest.fn())

    const freeRow = getFieldCell('uid_free') as HTMLTableRowElement
    const trigger = screen.getByRole('button', { name: '自由型: 内訳を編集' })
    expect(freeRow.querySelector('[data-table-column="total"]')?.textContent).toBe('10')
    expect(freeRow.querySelector('input')).toBeNull()

    fireEvent.click(trigger)

    const baseInput = await screen.findByRole('textbox', { name: '自由型: base' }) as HTMLInputElement
    const popover = document.querySelector('[data-parts-popover="uid_free"]') as HTMLElement
    const customInput = popover.querySelector('input[aria-label="自由型: custom"]') as HTMLInputElement
    expect(popover).toBeTruthy()
    expect(baseInput.value).toBe('2')
    expect(customInput.value).toBe('8')
    expect(freeRow.querySelector('[data-parts-popover="uid_free"]')).toBe(popover)
  })

  it('table の canonical union をブロックごとに分離する', () => {
    const targetTemplate = createTableTemplate([
      {
        id: 'block-a', uid: 'uid_block_a', label: 'A', type: 'scalar', valueType: 'number', blockId: 'a',
        partsKeys: [{ id: 'career', label: '職業' }]
      },
      {
        id: 'block-b', uid: 'uid_block_b', label: 'B', type: 'scalar', valueType: 'number', blockId: 'b',
        partsKeys: [{ id: 'hobby', label: '趣味' }]
      }
    ])
    targetTemplate.sections[0].blocks = [{ id: 'a', label: 'A block' }, { id: 'b', label: 'B block' }]

    renderForm({}, undefined, targetTemplate)

    const tables = Array.from(document.querySelectorAll('table'))
    expect(tables.map((table) => Array.from(table.querySelectorAll('thead [data-parts-key]'))
      .map((header) => (header as HTMLElement).dataset.partsKey))).toEqual([['career'], ['hobby']])
  })

  it('table の displayValue 省略時は合計セルを空表示にする', () => {
    const targetTemplate = createTableTemplate([{
      id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
      partsKeys: [{ id: 'career', label: '職業' }]
    }])
    renderForm({ uid_skill: { parts: { career: 'invalid' } } }, undefined, targetTemplate)

    const total = getFieldCell('uid_skill').querySelector('[data-table-column="total"]') as HTMLElement
    expect(total.textContent).toBe('')
    expect(document.body.textContent).not.toContain('undefined')
  })

  it('track を table の全幅行で専用描画する', () => {
    renderForm({ uid_hp: 8 }, undefined, createTableTemplate())

    const row = getFieldCell('uid_hp') as HTMLTableRowElement
    const cell = row.cells[0]
    expect(row.dataset.tableRowMode).toBe('full-width')
    expect(row.cells).toHaveLength(1)
    expect(cell.colSpan).toBe(2)
    expect(cell.querySelector('[data-track-field="uid_hp"]')).toBeTruthy()
    expect(cell.querySelector('[data-field-placeholder="track"]')).toBeNull()
  })

  it('list を table の全幅行に行 UI として描画する', () => {
    renderForm({}, undefined, createTableTemplate())

    const row = getFieldCell('uid_items') as HTMLTableRowElement
    const cell = row.cells[0]
    expect(row.tagName).toBe('TR')
    expect(row.dataset.tableRowMode).toBe('full-width')
    expect(row.cells).toHaveLength(1)
    expect(cell.tagName).toBe('TD')
    expect(cell.colSpan).toBe(2)
    expect(cell.querySelector('[data-list-field="uid_items"]')).toBeTruthy()
    expect(cell.querySelector('[data-field-placeholder="list"]')).toBeNull()
    expect(screen.getByRole('button', { name: '所持品: 行を追加' })).toBeTruthy()
  })

  it.each([
    ['relation', 'uid_bond'],
    ['tag', 'uid_tags']
  ])('%s を table の全幅行 placeholder として描画する', (fieldType, fieldUid) => {
    renderForm({}, undefined, createTableTemplate())

    const row = getFieldCell(fieldUid) as HTMLTableRowElement
    const cell = row.cells[0]
    expect(row.tagName).toBe('TR')
    expect(row.dataset.tableRowMode).toBe('full-width')
    expect(row.cells).toHaveLength(1)
    expect(cell.tagName).toBe('TD')
    expect(cell.colSpan).toBe(2)
    expect(cell.querySelector(`[data-field-placeholder="${fieldType}"]`)).toBeTruthy()
  })

  it('table の値列でも controlled 入力を values で制御し、uid と変更値を通知する', () => {
    const onChange = jest.fn()
    const targetTemplate = createTableTemplate([template.sections[0].fields[0]])
    const { rerender } = renderForm({ uid_name: '継続探索者' }, onChange, targetTemplate)

    const row = getFieldCell('uid_name') as HTMLTableRowElement
    const input = screen.getByRole('textbox', { name: '名前' }) as HTMLInputElement
    expect(row.cells[1].dataset.tableColumn).toBe('value')
    expect(row.cells[1].contains(input)).toBe(true)
    expect(input.value).toBe('継続探索者')

    fireEvent.change(input, { target: { value: '新規探索者' } })
    expect(onChange).toHaveBeenCalledWith('uid_name', '新規探索者')

    rerender(
      <MantineProvider>
        <TemplateFormRenderer
          template={targetTemplate}
          values={{ uid_name: '更新済み探索者' }}
          onChange={onChange}
        />
      </MantineProvider>
    )
    expect(input.value).toBe('更新済み探索者')
  })

  it('table の number / boolean / select 入力を行見出しで命名する', () => {
    const fields: SheetField[] = [
      { id: 'number', uid: 'uid_number', label: '能力値', type: 'scalar', valueType: 'number' },
      { id: 'boolean', uid: 'uid_boolean', label: '生存', type: 'scalar', valueType: 'boolean' },
      {
        id: 'select', uid: 'uid_select', label: '職業', type: 'scalar', valueType: 'select',
        options: [{ label: '探偵', value: 'detective' }]
      }
    ]

    renderForm({}, undefined, createTableTemplate(fields))

    const controls = [
      ['uid_number', 'textbox', '能力値'],
      ['uid_boolean', 'checkbox', '生存'],
      ['uid_select', 'combobox', '職業']
    ] as const

    controls.forEach(([fieldUid, role, name]) => {
      const row = getFieldCell(fieldUid) as HTMLTableRowElement
      const control = screen.getByRole(role, { name })
      expect(control.getAttribute('aria-labelledby')).toBe(row.cells[0].id)
    })
  })

  it('select の選択肢を再クリックして deselect しても null を通知しない', async () => {
    // Mantine Combobox が選択肢を開く際に呼ぶ browser API を、この操作 spec に限って補う。
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() })
    const onChange = jest.fn()
    const targetTemplate = createAnnotationTemplate({
      fields: [{
        id: 'role', uid: 'uid_role', label: '職業', type: 'scalar', valueType: 'select',
        options: [{ label: '探偵', value: 'detective' }]
      }]
    })
    renderForm({ uid_role: 'detective' }, onChange, targetTemplate)

    fireEvent.click(screen.getByRole('combobox', { name: '職業' }))
    fireEvent.click(await screen.findByRole('option', { name: '探偵' }))

    expect(onChange).not.toHaveBeenCalled()
  })

  it('publish が受理する空白入り uid でも table の値列を行見出しで取得できる', () => {
    const fieldUid = 'uid with space'
    const targetTemplate = createTableTemplate([{ ...template.sections[0].fields[0], uid: fieldUid }])

    expect(validatePublishTemplate(targetTemplate).ok).toBe(true)

    renderForm({ [fieldUid]: '継続探索者' }, undefined, targetTemplate)

    expect(screen.getByRole('textbox', { name: '名前' })).toBeTruthy()
  })

  it('columns 省略時は engine 正本の既定列数で grid 描画する', () => {
    const targetTemplate = {
      ...template,
      sections: [{ ...template.sections[0], label: '既定 grid', layout: { preset: 'grid' } }]
    }

    renderForm({}, undefined, targetTemplate)

    const grid = getFieldContainer('既定 grid')
    expect(grid.classList.contains(styles.fieldContainer)).toBe(true)
    expect(grid.dataset.gridColumns).toBe(String(DEFAULT_SHEET_SECTION_GRID_COLUMNS))
  })

  it('grid の parts 宣言 field は raw を再合算せず displayValue の sentinel だけを表示する', () => {
    const targetTemplate = createAnnotationTemplate({
      layout: { preset: 'grid', columns: 2 },
      fields: [{
        id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '趣味' }]
      }]
    })
    const runtimeRaw = { parts: { career: 42 } }
    const rendererRaw = { parts: { career: 20, hobby: 10, base: 5 } }
    const values = createDisplayValueSentinel('uid_skill', runtimeRaw, rendererRaw)

    const { rerender } = renderForm(values, jest.fn(), targetTemplate, jest.fn())

    const cell = getFieldCell('uid_skill')
    const trigger = screen.getByRole('button', { name: '技能値: 内訳を編集' })
    expect(cell.querySelector('input')).toBeNull()
    expect(trigger.querySelector('[data-field-display-value="uid_skill"]')?.textContent).toBe('42')
    expect(Object.values(rendererRaw.parts).reduce((sum, value) => sum + value, 0)).toBe(35)
    expect(trigger.textContent).not.toBe('35')

    rerender(
      <MantineProvider>
        <TemplateFormRenderer template={targetTemplate} values={{ uid_skill: { parts: { career: 'invalid' } } }} />
      </MantineProvider>
    )
    expect(screen.getByRole('button', { name: '技能値: 内訳を編集' }).textContent).toBe('')
  })

  it('grid Popover の base と宣言キーは有限数だけを per-key callback へ通知する', async () => {
    const onChange = jest.fn()
    const onPartsChange = jest.fn()
    const targetTemplate = createAnnotationTemplate({
      layout: { preset: 'grid', columns: 2 },
      fields: [{
        id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '趣味' }]
      }]
    })
    renderForm({
      uid_skill: { parts: { base: 3, career: 2, hobby: 1 } }
    }, onChange, targetTemplate, onPartsChange)

    const trigger = screen.getByRole('button', { name: '技能値: 内訳を編集' })
    expect(screen.queryByRole('textbox', { name: '技能値: base' })).toBeNull()
    fireEvent.focus(trigger)

    const baseInput = await screen.findByRole('textbox', { name: '技能値: base' }) as HTMLInputElement
    const popover = document.querySelector('[data-parts-popover="uid_skill"]') as HTMLElement
    const careerInput = popover.querySelector('input[aria-label="技能値: 職業"]') as HTMLInputElement
    const hobbyInput = popover.querySelector('input[aria-label="技能値: 趣味"]') as HTMLInputElement
    expect([baseInput.value, careerInput.value, hobbyInput.value]).toEqual(['3', '2', '1'])

    fireEvent.change(baseInput, { target: { value: '-4' } })
    fireEvent.change(careerInput, { target: { value: '0' } })
    for (const value of ['', '-', '1.']) fireEvent.change(baseInput, { target: { value } })

    expect(onPartsChange).toHaveBeenNthCalledWith(1, 'uid_skill', 'base', -4)
    expect(onPartsChange).toHaveBeenNthCalledWith(2, 'uid_skill', 'career', 0)
    expect(onPartsChange).toHaveBeenCalledTimes(2)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('flat number の parts field は Popover の base 行に有限値を表示する', async () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [{
        id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'career', label: '職業' }]
      }]
    })
    renderForm({ uid_skill: 42 }, undefined, targetTemplate, jest.fn())

    fireEvent.click(screen.getByRole('button', { name: '技能値: 内訳を編集' }))

    const baseInput = await screen.findByRole('textbox', { name: '技能値: base' }) as HTMLInputElement
    expect(baseInput.value).toBe('42')
  })

  it('grid Popover は Tab 順を内訳へ接続し、trigger の Enter・Space・Escape で開閉する', async () => {
    const targetTemplate = createAnnotationTemplate({
      layout: { preset: 'grid', columns: 2 },
      fields: [
        { id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true },
        { id: 'note', uid: 'uid_note', label: '備考', type: 'scalar', valueType: 'text' }
      ]
    })
    renderForm({ uid_free: { parts: { base: 1 } } }, undefined, targetTemplate, jest.fn())

    const trigger = screen.getByRole('button', { name: '自由型: 内訳を編集' })
    const noteInput = screen.getByRole('textbox', { name: '備考' })
    act(() => trigger.focus())
    const baseInput = await screen.findByRole('textbox', { name: '自由型: base' })

    fireEvent.keyDown(trigger, { key: 'Tab' })
    moveFocusByDomOrder(trigger, 1)
    expect(document.activeElement).toBe(baseInput)
    fireEvent.keyDown(baseInput, { key: 'Tab', shiftKey: true })
    moveFocusByDomOrder(baseInput, -1)
    expect(document.activeElement).toBe(trigger)
    expect(baseInput.compareDocumentPosition(noteInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    for (const key of ['Enter', ' ']) {
      fireEvent.keyDown(trigger, { key })
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      fireEvent.keyDown(trigger, { key })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    }
  })

  it('stack Popover は Tab 順を内訳へ接続し、trigger の Enter・Space・Escape で開閉する', async () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [
        { id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true },
        { id: 'note', uid: 'uid_note', label: '備考', type: 'scalar', valueType: 'text' }
      ]
    })
    renderForm({ uid_free: { parts: { base: 1 } } }, undefined, targetTemplate, jest.fn())

    const trigger = screen.getByRole('button', { name: '自由型: 内訳を編集' })
    const noteInput = screen.getByRole('textbox', { name: '備考' })
    act(() => trigger.focus())
    const baseInput = await screen.findByRole('textbox', { name: '自由型: base' })

    fireEvent.keyDown(trigger, { key: 'Tab' })
    moveFocusByDomOrder(trigger, 1)
    expect(document.activeElement).toBe(baseInput)
    fireEvent.keyDown(baseInput, { key: 'Tab', shiftKey: true })
    moveFocusByDomOrder(baseInput, -1)
    expect(document.activeElement).toBe(trigger)
    expect(baseInput.compareDocumentPosition(noteInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    for (const key of ['Enter', ' ']) {
      fireEvent.keyDown(trigger, { key })
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      fireEvent.keyDown(trigger, { key })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    }
  })

  it('parts:true Popover は base と raw 既存キーだけを出現順で列挙し、other を表示専用にする', async () => {
    const targetTemplate = createAnnotationTemplate({
      layout: { preset: 'grid', columns: 2 },
      fields: [{
        id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true
      }]
    })
    const { rerender } = renderForm({
      uid_free: { parts: { second: 2, base: 1, other: 7, first: -1 } }
    }, undefined, targetTemplate, jest.fn())

    fireEvent.click(screen.getByRole('button', { name: '自由型: 内訳を編集' }))

    await screen.findByRole('textbox', { name: '自由型: base' })
    const popover = document.querySelector('[data-parts-popover="uid_free"]') as HTMLElement
    expect(Array.from(popover.querySelectorAll('input')).map((input) => input.getAttribute('aria-label'))).toEqual([
      '自由型: base',
      '自由型: second',
      '自由型: first'
    ])
    const otherRow = popover.querySelector('[data-parts-key="other"][data-parts-readonly="true"]') as HTMLElement
    expect(otherRow.querySelector('input')).toBeNull()
    expect(otherRow.querySelector('[data-parts-value="other"]')?.textContent).toBe('7')
    expect(screen.queryByRole('button', { name: /追加/ })).toBeNull()

    rerender(
      <MantineProvider>
        <TemplateFormRenderer template={targetTemplate} values={{ uid_free: { parts: { second: 9, base: 6 } } }} />
      </MantineProvider>
    )
    const updatedInputs = Array.from(popover.querySelectorAll<HTMLInputElement>('input'))
    expect(updatedInputs.map((input) => input.value)).toEqual(['6', '9'])
    expect(document.querySelector('[data-parts-key="other"][data-parts-readonly="true"]')).toBeNull()
  })

  it('parts:true Popover は unsafe な JSON own-key を除外し、非数値を空表示のまま通知できる', async () => {
    const onPartsChange = jest.fn()
    const targetTemplate = createAnnotationTemplate({
      layout: { preset: 'grid', columns: 2 },
      fields: [{
        id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true
      }]
    })
    const value = JSON.parse('{"parts":{"__proto__":4,"constructor":5,"prototype":6,"invalid":"x"}}') as unknown

    expect(() => renderForm({ uid_free: value }, undefined, targetTemplate, onPartsChange)).not.toThrow()
    fireEvent.click(screen.getByRole('button', { name: '自由型: 内訳を編集' }))

    const baseInput = await screen.findByRole('textbox', { name: '自由型: base' })
    const popover = document.querySelector('[data-parts-popover="uid_free"]') as HTMLElement
    const inputs = Array.from(popover.querySelectorAll<HTMLInputElement>('input'))
    expect(inputs.map((input) => input.getAttribute('aria-label'))).toEqual(['自由型: base', '自由型: invalid'])
    expect(inputs.map((input) => input.value)).toEqual(['', ''])

    fireEvent.change(baseInput, { target: { value: '6' } })
    fireEvent.change(inputs[1], { target: { value: '7' } })
    expect(onPartsChange).toHaveBeenNthCalledWith(1, 'uid_free', 'base', 6)
    expect(onPartsChange).toHaveBeenNthCalledWith(2, 'uid_free', 'invalid', 7)
  })

  it('partsKeys に予約 base を含む draft でも Popover の base 行を 1 本だけ描画する', async () => {
    const targetTemplate = createAnnotationTemplate({
      fields: [{
        id: 'declared', uid: 'uid_declared', label: '宣言型', type: 'scalar', valueType: 'number',
        partsKeys: [{ id: 'base', label: '基礎' }, { id: 'career', label: '職業' }]
      }]
    })
    renderForm({ uid_declared: { parts: { base: 2, career: 3 } } }, undefined, targetTemplate, jest.fn())

    fireEvent.click(screen.getByRole('button', { name: '宣言型: 内訳を編集' }))

    await screen.findByRole('textbox', { name: '宣言型: base' })
    const popover = document.querySelector('[data-parts-popover="uid_declared"]') as HTMLElement
    expect(Array.from(popover.querySelectorAll('input')).map((input) => input.getAttribute('aria-label'))).toEqual([
      '宣言型: base', '宣言型: 職業'
    ])
  })

  it('grid の非parts number scalar は有限数だけを plain onChange 経路へ通知する', () => {
    const onChange = jest.fn()
    const onPartsChange = jest.fn()
    const targetTemplate = createAnnotationTemplate({
      layout: { preset: 'grid', columns: 2 },
      fields: [{ id: 'plain', uid: 'uid_plain', label: '単純数値', type: 'scalar', valueType: 'number' }]
    })
    renderForm({ uid_plain: 2 }, onChange, targetTemplate, onPartsChange)

    const input = screen.getByRole('textbox', { name: '単純数値' }) as HTMLInputElement
    expect(input.value).toBe('2')
    expect(getFieldCell('uid_plain').querySelector('[data-parts-popover-trigger]')).toBeNull()
    fireEvent.change(input, { target: { value: '6' } })
    for (const value of ['', '-', '1.']) fireEvent.change(input, { target: { value } })
    expect(onChange).toHaveBeenCalledWith('uid_plain', 6)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onPartsChange).not.toHaveBeenCalled()
  })

  it('stack の非parts number scalar は有限数だけを plain onChange 経路へ通知する', () => {
    const onChange = jest.fn()
    const targetTemplate = createAnnotationTemplate({
      fields: [{ id: 'plain', uid: 'uid_plain', label: '単純数値', type: 'scalar', valueType: 'number' }]
    })
    renderForm({ uid_plain: 2 }, onChange, targetTemplate)

    const input = screen.getByRole('textbox', { name: '単純数値' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '-4' } })
    for (const value of ['', '-', '1.']) fireEvent.change(input, { target: { value } })

    expect(onChange).toHaveBeenCalledWith('uid_plain', -4)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('stack の parts 宣言 field を合計と per-key Popover で描画し whole-field を通知しない', async () => {
    const onChange = jest.fn()
    const onPartsChange = jest.fn()
    const targetTemplate = createAnnotationTemplate({
      fields: [
        {
          id: 'declared', uid: 'uid_declared', label: '宣言型', type: 'scalar', valueType: 'number',
          partsKeys: [{ id: 'career', label: '職業' }]
        },
        { id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true }
      ]
    })
    renderForm({
      uid_declared: { parts: { base: 2, career: 3 } },
      uid_free: { parts: { base: 4, custom: 5 } }
    }, onChange, targetTemplate, onPartsChange)

    const declaredTrigger = screen.getByRole('button', { name: '宣言型: 内訳を編集' })
    const freeTrigger = screen.getByRole('button', { name: '自由型: 内訳を編集' })
    expect(declaredTrigger.textContent).toBe('5')
    expect(freeTrigger.textContent).toBe('9')
    expect(screen.queryByRole('textbox', { name: '宣言型' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: '自由型' })).toBeNull()

    fireEvent.click(declaredTrigger)
    const careerInput = await screen.findByRole('textbox', { name: '宣言型: 職業' })
    fireEvent.change(careerInput, { target: { value: '6' } })
    fireEvent.click(freeTrigger)
    const customInput = await screen.findByRole('textbox', { name: '自由型: custom' })
    fireEvent.change(customInput, { target: { value: '7' } })

    expect(onPartsChange).toHaveBeenNthCalledWith(1, 'uid_declared', 'career', 6)
    expect(onPartsChange).toHaveBeenNthCalledWith(2, 'uid_free', 'custom', 7)
    expect(onPartsChange).toHaveBeenCalledTimes(2)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('stack の parts:true と partsKeys 併存 draft は raw キーを優先して Popover から通知する', async () => {
    const onPartsChange = jest.fn()
    const targetTemplate = createAnnotationTemplate({
      fields: [{
        id: 'free', uid: 'uid_free', label: '自由型', type: 'scalar', valueType: 'number', parts: true,
        partsKeys: [{ id: 'career', label: '職業' }]
      }]
    })
    renderForm({ uid_free: { parts: { custom: 8 } } }, undefined, targetTemplate, onPartsChange)

    fireEvent.click(screen.getByRole('button', { name: '自由型: 内訳を編集' }))

    await screen.findByRole('textbox', { name: '自由型: base' })
    const popover = document.querySelector('[data-parts-popover="uid_free"]') as HTMLElement
    const customInput = popover.querySelector('input[aria-label="自由型: custom"]') as HTMLInputElement
    expect(Array.from(popover.querySelectorAll('input')).map((input) => input.getAttribute('aria-label'))).toEqual([
      '自由型: base', '自由型: custom'
    ])
    expect(popover.querySelector('input[aria-label="自由型: 職業"]')).toBeNull()
    fireEvent.change(customInput, { target: { value: '9' } })
    expect(onPartsChange).toHaveBeenCalledWith('uid_free', 'custom', 9)
  })

  it.each([2, 3] as const)('span %s が columns 以上なら全幅へ clamp する', (span) => {
    const targetTemplate = {
      ...template,
      sections: [{
        ...template.sections[0],
        layout: { preset: 'grid', columns: 2 },
        fields: [{
          id: 'clamped',
          uid: 'uid_clamped',
          label: 'clamp 対象',
          type: 'scalar' as const,
          valueType: 'text' as const,
          layout: { span }
        }]
      }]
    }

    renderForm({}, undefined, targetTemplate)

    const cell = getFieldCell('uid_clamped')
    expect(cell.dataset.gridSpan).toBe('full')
    expect(cell.classList.contains(styles.gridField)).toBe(true)
  })

  it.each([0, 4, 'wide'])('不正 span %s を engine 正本の既定幅として扱う', (span) => {
    const targetTemplate = {
      ...template,
      sections: [{
        ...template.sections[0],
        fields: [{
          id: 'invalid-span',
          uid: 'uid_invalid_span',
          label: '不正 span',
          type: 'scalar',
          valueType: 'text',
          layout: { span }
        }]
      }]
    } as unknown as SheetTemplate

    renderForm({}, undefined, targetTemplate)

    const cell = getFieldCell('uid_invalid_span')
    expect(cell.dataset.gridSpan).toBe(String(DEFAULT_SHEET_FIELD_LAYOUT_SPAN))
    expect(cell.classList.contains(styles.gridField)).toBe(true)
  })

  it('scalar 入力を values で制御して uid と変更値を通知する', () => {
    const onChange = jest.fn()
    const { rerender } = renderForm({ uid_name: '継続探索者' }, onChange)

    const input = screen.getByLabelText('名前') as HTMLInputElement
    expect(input.value).toBe('継続探索者')
    expect(getFieldCell('uid_name').querySelector('[data-parts-popover-trigger]')).toBeNull()

    fireEvent.change(input, { target: { value: '新規探索者' } })
    expect(onChange).toHaveBeenCalledWith('uid_name', '新規探索者')

    rerender(
      <MantineProvider>
        <TemplateFormRenderer template={template} values={{ uid_name: '更新済み探索者' }} onChange={onChange} />
      </MantineProvider>
    )
    expect(input.value).toBe('更新済み探索者')
  })

  it('renderField override は指定 field だけを差し替えて section と layout 構造を保つ', () => {
    const renderField = jest.fn((field: SheetField, defaultNode: ReactNode) => field.uid === 'uid_score'
      ? <div data-preview-field={field.uid}>preview: {field.label}</div>
      : defaultNode)

    render(
      <MantineProvider>
        <TemplateFormRenderer template={template} values={{}} renderField={renderField} />
      </MantineProvider>
    )

    expect(screen.getByRole('heading', { level: 2, name: 'プロフィール' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'メモ' })).toBeTruthy()
    expect(getFieldCell('uid_score').dataset.gridSpan).toBe('2')
    expect(getFieldCell('uid_score').querySelector('[data-preview-field="uid_score"]')?.textContent)
      .toBe('preview: 算出値')
    expect(screen.queryByRole('textbox', { name: '算出値' })).toBeNull()
    expect(screen.getByRole('textbox', { name: '名前' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: '判定' })).toBeTruthy()
    expect(getFieldCell('uid_hp').querySelector('[data-track-field="uid_hp"]')).toBeTruthy()
    expect(renderField.mock.calls.map(([field]) => field.uid)).toEqual([
      'uid_name',
      'uid_score',
      'uid_check',
      'uid_hp',
      'uid_items',
      'uid_bond',
      'uid_tags',
      'uid_note'
    ])
  })

  it('track を grid の全幅かつ読み取り専用の gauge として描画する', () => {
    renderForm({})

    const fieldCell = getFieldCell('uid_hp')
    const track = fieldCell.querySelector('[data-track-field="uid_hp"]') as HTMLElement
    expect(track).toBeTruthy()
    expect(track.style.width).toBe('100%')
    expect(track.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('0 / 10')
    expect(screen.getByRole('progressbar', { name: '耐久力 のゲージ' }).getAttribute('aria-valuenow')).toBe('0')
    expect(track.querySelector('[data-track-checkboxes]')).toBeNull()
    expect(screen.queryByRole('textbox', { name: '耐久力' })).toBeNull()
    expect(fieldCell.dataset.gridSpan).toBe('full')
    expect(fieldCell.classList.contains(styles.gridField)).toBe(true)
  })

  it('list を grid の全幅領域に行 UI として描画する', () => {
    renderForm({})

    const fieldCell = getFieldCell('uid_items')
    const editor = fieldCell.querySelector('[data-list-field="uid_items"]') as HTMLElement
    expect(editor).toBeTruthy()
    expect(editor.style.width).toBe('100%')
    expect(fieldCell.dataset.gridSpan).toBe('full')
    expect(fieldCell.classList.contains(styles.gridField)).toBe(true)
    expect(fieldCell.querySelector('[data-field-placeholder="list"]')).toBeNull()
  })

  it.each([
    ['relation', '関係'],
    ['tag', 'タグ']
  ])('%s を grid の全幅 placeholder として描画する', (fieldType, label) => {
    renderForm({})

    const placeholder = screen.getByText(label).closest(`[data-field-placeholder="${fieldType}"]`) as HTMLElement
    const fieldCell = placeholder.closest('[data-field-uid]') as HTMLElement
    expect(placeholder).toBeTruthy()
    expect(placeholder.style.width).toBe('100%')
    expect(placeholder.textContent).toContain(fieldType)
    expect(fieldCell.dataset.gridSpan).toBe('full')
    expect(fieldCell.classList.contains(styles.gridField)).toBe(true)
  })

  it('track の超過 raw を数値では保持し、gauge の塗りだけ 100% に cap する', () => {
    renderForm({ uid_hp: 15 })

    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('15 / 10')
    expect(screen.getByRole('progressbar', { name: '耐久力 のゲージ' }).getAttribute('aria-valuenow')).toBe('100')
  })

  it('track の gauge は min を原点にせず絶対比率で描画する', () => {
    renderForm({ uid_hp: 5 }, undefined, createTrackTemplate({ min: 5, max: 10 }))

    expect(screen.getByRole('progressbar', { name: '耐久力 のゲージ' }).getAttribute('aria-valuenow')).toBe('50')
  })

  it('未入力 track は min に依存せず 0 表示になる', () => {
    renderForm({}, undefined, createTrackTemplate({ min: 5, max: 10 }))

    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('0 / 10')
    expect(screen.getByRole('progressbar', { name: '耐久力 のゲージ' }).getAttribute('aria-valuenow')).toBe('0')
  })

  it('track の max が indeterminate なら「/ —」へ退化し、警告しない', () => {
    const targetTemplate = createTrackTemplate(
      { max: { formula: '{tracks.base}' } },
      [{ id: 'base', uid: 'uid_base', label: '参照元', type: 'scalar', valueType: 'number' }]
    )
    renderForm({ uid_hp: 6 }, undefined, targetTemplate)

    const track = document.querySelector('[data-track-field="uid_hp"]') as HTMLElement
    expect(track.dataset.trackMaxStatus).toBe('indeterminate')
    expect(track.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('6 / —')
    expect(track.querySelector('[data-track-max-error]')).toBeNull()
    expect(screen.getByRole('progressbar', { name: '耐久力 のゲージ' }).getAttribute('aria-valuenow')).toBe('0')
  })

  it('未入力 track の 0 と生入力欠落で indeterminate の式 max を「0 / —」として併記する', () => {
    const targetTemplate = createTrackTemplate(
      { max: { formula: '{tracks.base}' } },
      [{ id: 'base', uid: 'uid_base', label: '参照元', type: 'scalar', valueType: 'number' }]
    )
    renderForm({}, undefined, targetTemplate)

    const track = document.querySelector('[data-track-field="uid_hp"]') as HTMLElement
    expect(track.dataset.trackMaxStatus).toBe('indeterminate')
    expect(track.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('0 / —')
  })

  it('track の max 評価失敗を値表示から分離したインライン警告にする', () => {
    renderForm({ uid_hp: 6 }, undefined, createTrackTemplate({ max: { formula: '1 / 0' } }))

    const track = document.querySelector('[data-track-field="uid_hp"]') as HTMLElement
    expect(track.dataset.trackMaxStatus).toBe('error')
    expect(track.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('6')
    expect(track.querySelector('[data-track-max-error="uid_hp"]')?.textContent).toBe('最大値を評価できません')
    expect(screen.getByRole('progressbar', { name: '耐久力 のゲージ' }).getAttribute('aria-valuenow')).toBe('0')
  })

  it('未入力 track は max の評価失敗時も 0 と表示する', () => {
    renderForm({}, undefined, createTrackTemplate({ max: { formula: '1 / 0' } }))

    const track = document.querySelector('[data-track-field="uid_hp"]') as HTMLElement
    expect(track.dataset.trackMaxStatus).toBe('error')
    expect(track.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('0')
  })

  it('track の parts raw は有限な part を合算して表示する', () => {
    renderForm({ uid_hp: { parts: { base: 8, other: -2, armor: 3 } } })

    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('9 / 10')
  })

  it.each([
    ['flat', Number.POSITIVE_INFINITY],
    ['parts', { parts: { base: 8, other: Number.NaN } }]
  ])('track の壊れた %s raw は「—」へ退化する', (_shape, raw) => {
    renderForm({ uid_hp: raw })

    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('— / 10')
  })

  it('track の null raw は未入力とみなさず「—」へ退化する', () => {
    renderForm({ uid_hp: null })

    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('— / 10')
  })

  it('max が 0 以下なら gauge の塗りを 0% にする', () => {
    renderForm({ uid_hp: 5 }, undefined, createTrackTemplate({ max: 0 }))

    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('5 / 0')
    expect(screen.getByRole('progressbar', { name: '耐久力 のゲージ' }).getAttribute('aria-valuenow')).toBe('0')
  })

  it('checkboxes style は max 個の箱と値に応じた checked 状態を描画し、gauge を描画しない', () => {
    renderForm({ uid_hp: 4 }, undefined, createTrackTemplate({ style: 'checkboxes' }))

    const checkboxes = document.querySelector('[data-track-checkboxes="uid_hp"]') as HTMLElement
    expect(checkboxes.querySelectorAll('input[type="checkbox"]')).toHaveLength(10)
    expect(checkboxes.querySelectorAll('input:checked')).toHaveLength(4)
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('4 / 10')
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('未入力の checkboxes style は 10 箱をすべて未チェックにして 0 の数値テキストを表示する', () => {
    renderForm({}, undefined, createTrackTemplate({ style: 'checkboxes' }))

    const checkboxes = document.querySelector('[data-track-checkboxes="uid_hp"]') as HTMLElement
    expect(checkboxes.querySelectorAll('input[type="checkbox"]')).toHaveLength(10)
    expect(checkboxes.querySelectorAll('input:checked')).toHaveLength(0)
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('0 / 10')
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('checkboxes style の超過 raw は全箱を checked にし、数値テキストでは超過を保持する', () => {
    renderForm({ uid_hp: 15 }, undefined, createTrackTemplate({ style: 'checkboxes' }))

    const checkboxes = document.querySelector('[data-track-checkboxes="uid_hp"]') as HTMLElement
    expect(checkboxes.querySelectorAll('input[type="checkbox"]')).toHaveLength(10)
    expect(checkboxes.querySelectorAll('input:checked')).toHaveLength(10)
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('15 / 10')
  })

  it('checkboxes style の負値 raw は全箱を未チェックにし、数値テキストでは負値を保持する', () => {
    renderForm({ uid_hp: -3 }, undefined, createTrackTemplate({ style: 'checkboxes' }))

    const checkboxes = document.querySelector('[data-track-checkboxes="uid_hp"]') as HTMLElement
    expect(checkboxes.querySelectorAll('input[type="checkbox"]')).toHaveLength(10)
    expect(checkboxes.querySelectorAll('input:checked')).toHaveLength(0)
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('-3 / 10')
  })

  it('checkboxes style の max が非整数ならマーク列を描画しない', () => {
    renderForm({ uid_hp: 4 }, undefined, createTrackTemplate({ style: 'checkboxes', max: 10.5 }))

    expect(document.querySelector('[data-track-checkboxes="uid_hp"]')).toBeNull()
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('4 / 10.5')
  })

  it.each([1, 30])('checkboxes style の許可境界 max=%s は max 個の箱を描画する', (max) => {
    renderForm({ uid_hp: max }, undefined, createTrackTemplate({ style: 'checkboxes', max }))

    const checkboxes = document.querySelector('[data-track-checkboxes="uid_hp"]') as HTMLElement
    expect(checkboxes).toBeTruthy()
    expect(checkboxes.querySelectorAll('input[type="checkbox"]')).toHaveLength(max)
  })

  it('checkboxes style の max が 30 を超えるならマーク列を描画しない', () => {
    renderForm({ uid_hp: 4 }, undefined, createTrackTemplate({ style: 'checkboxes', max: 31 }))

    expect(document.querySelector('[data-track-checkboxes="uid_hp"]')).toBeNull()
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('4 / 31')
  })

  it('checkboxes style の max が 0 以下ならマーク列を描画しない', () => {
    renderForm({ uid_hp: 5 }, undefined, createTrackTemplate({ style: 'checkboxes', max: 0 }))

    expect(document.querySelector('[data-track-checkboxes="uid_hp"]')).toBeNull()
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('5 / 0')
  })

  it('checkboxes style の max が indeterminate ならマーク列を描画しない', () => {
    const targetTemplate = createTrackTemplate(
      { style: 'checkboxes', max: { formula: '{tracks.base}' } },
      [{ id: 'base', uid: 'uid_base', label: '参照元', type: 'scalar', valueType: 'number' }]
    )
    renderForm({ uid_hp: 6 }, undefined, targetTemplate)

    expect(document.querySelector('[data-track-checkboxes="uid_hp"]')).toBeNull()
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('6 / —')
  })

  it('checkboxes style の壊れた raw はマーク列を描画せず「—」へ退化する', () => {
    renderForm(
      { uid_hp: Number.POSITIVE_INFINITY },
      undefined,
      createTrackTemplate({ style: 'checkboxes' })
    )

    expect(document.querySelector('[data-track-checkboxes="uid_hp"]')).toBeNull()
    expect(document.querySelector('[data-track-display-value="uid_hp"]')?.textContent).toBe('— / 10')
  })

  it('checkboxes style のマーク列を装飾扱いにして tab 到達可能な要素を含めない', () => {
    renderForm({ uid_hp: 4 }, undefined, createTrackTemplate({ style: 'checkboxes' }))

    const checkboxes = document.querySelector('[data-track-checkboxes="uid_hp"]') as HTMLElement
    const potentiallyFocusable = checkboxes.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, [tabindex]'
    )
    expect(checkboxes.getAttribute('aria-hidden')).toBe('true')
    expect(Array.from(potentiallyFocusable).filter((element) => element.tabIndex >= 0)).toHaveLength(0)
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('list の 3 行を labelSubFieldId 以外も含む全編集列で描画し、computed 列だけを隠す', () => {
    const rows = [
      {
        rowId: 'row_first', uid_row_name: '目星', uid_row_score: 70,
        uid_row_category: 'investigation', uid_row_trained: true, uid_row_resource: 12
      },
      { rowId: 'row_second', uid_row_name: '回避', uid_row_score: 45 },
      { rowId: 'row_third', uid_row_name: '図書館', uid_row_score: 60 }
    ]
    renderForm({ uid_list: rows }, jest.fn(), createListTemplate())

    const editor = document.querySelector('[data-list-field="uid_list"]') as HTMLElement
    const renderedRows = Array.from(editor.querySelectorAll<HTMLElement>('[data-list-row-id]'))
    const renderedColumns = Array.from(editor.querySelectorAll<HTMLElement>('thead [data-list-item-field-uid]'))
      .map((header) => header.dataset.listItemFieldUid)

    expect(renderedRows.map((row) => row.dataset.listRowId)).toEqual(['row_first', 'row_second', 'row_third'])
    expect(renderedColumns).toEqual([
      'uid_row_name', 'uid_row_score', 'uid_row_category', 'uid_row_trained', 'uid_row_resource'
    ])
    expect(renderedRows.map((row) => Array.from(row.querySelectorAll<HTMLElement>('td[data-list-item-field-uid]'))
      .map((cell) => cell.dataset.listItemFieldUid))).toEqual(Array.from({ length: 3 }, () => [
      'uid_row_name', 'uid_row_score', 'uid_row_category', 'uid_row_trained', 'uid_row_resource'
    ]))
    expect(editor.querySelector('[data-list-item-field-uid="uid_row_bonus"]')).toBeNull()
    expect((screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 技能名' }) as HTMLInputElement).value)
      .toBe('目星')
    expect((screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 技能値' }) as HTMLInputElement).value)
      .toBe('70')
    expect((screen.getByRole('checkbox', { name: 'カスタム技能 1 行目: 訓練済み' }) as HTMLInputElement).checked)
      .toBe(true)
    expect((screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 耐久' }) as HTMLInputElement).value)
      .toBe('12')
    expect(editor.textContent).toContain('上限 20（目安）')
  })

  it('list 行追加は末尾へ rowId だけの行を足し、engine の rowId pattern に適合させる', () => {
    const onChange = jest.fn()
    const rows = [{ rowId: 'row_existing', uid_row_name: '目星' }]
    renderForm({ uid_list: rows }, onChange, createListTemplate())

    fireEvent.click(screen.getByRole('button', { name: 'カスタム技能: 行を追加' }))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0]).toBe('uid_list')
    const nextRows = onChange.mock.calls[0][1] as Array<Record<string, unknown>>
    expect(nextRows.slice(0, -1)).toEqual(rows)
    expect(Object.keys(nextRows.at(-1) ?? {})).toEqual(['rowId'])
    expect(LIST_ROW_ID_PATTERN.test(String(nextRows.at(-1)?.rowId))).toBe(true)
  })

  it('list 行削除は対象行だけを除き、他行の rowId と値を保つ', () => {
    const onChange = jest.fn()
    const rows = [
      { rowId: 'row_first', uid_row_name: '目星' },
      { rowId: 'row_second', uid_row_name: '回避' },
      { rowId: 'row_third', uid_row_name: '図書館' }
    ]
    renderForm({ uid_list: rows }, onChange, createListTemplate())

    fireEvent.click(screen.getByRole('button', { name: 'カスタム技能 2 行目を削除' }))

    expect(onChange).toHaveBeenCalledWith('uid_list', [rows[0], rows[2]])
    expect(rows.map(({ rowId }) => rowId)).toEqual(['row_first', 'row_second', 'row_third'])
  })

  it('list セル編集は itemField uid の新配列を通知し、空入力ではそのキーを落とす', () => {
    const onChange = jest.fn()
    const rows = [{ rowId: 'row_first', uid_row_name: '目星' }]
    renderForm({ uid_list: rows }, onChange, createListTemplate())
    const input = screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 技能名' })

    fireEvent.change(input, { target: { value: '聞き耳' } })
    fireEvent.change(input, { target: { value: '' } })

    expect(onChange).toHaveBeenNthCalledWith(1, 'uid_list', [{ rowId: 'row_first', uid_row_name: '聞き耳' }])
    expect(onChange).toHaveBeenNthCalledWith(2, 'uid_list', [{ rowId: 'row_first' }])
    const clearedRows = onChange.mock.calls[1]?.[1] as Array<Record<string, unknown>>
    expect(Object.keys(clearedRows[0] ?? {})).toEqual(['rowId'])
    expect(rows).toEqual([{ rowId: 'row_first', uid_row_name: '目星' }])
  })

  it('list text セルは engine と共有する文字数上限を input に設定する', () => {
    renderForm({ uid_list: [{ rowId: 'row_first' }] }, jest.fn(), createListTemplate())

    const input = screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 技能名' }) as HTMLInputElement
    expect(input.maxLength).toBe(LIST_ROW_TEXT_MAX_LENGTH)
  })

  it('LIST_ROW_LIMIT 行では追加を理由付きで disabled にする', () => {
    const rows = Array.from({ length: LIST_ROW_LIMIT }, (_, index) => ({ rowId: `row_${index}` }))
    renderForm({ uid_list: rows }, jest.fn(), createListTemplate([]))

    const button = screen.getByRole('button', {
      name: `カスタム技能: 行を追加（${LIST_ROW_LIMIT} 行の上限に達しています）`
    }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toBe(`${LIST_ROW_LIMIT} 行の上限に達しています`)
  })

  it('list 行 parts は宣言キーだけを表示し、base / other と負数を保存値へ入れない', async () => {
    const onChange = jest.fn()
    const scoreField: SheetField = {
      id: 'score', uid: 'uid_row_score', label: '技能値', type: 'scalar', valueType: 'number',
      partsKeys: [
        { id: 'base', label: '基礎' },
        { id: 'other', label: 'その他' },
        { id: 'career', label: '職業' },
        { id: 'hobby', label: '興味' }
      ]
    }
    renderForm({
      uid_list: [{
        rowId: 'row_first',
        uid_row_score: { parts: { base: 5, other: 3, career: 20, hobby: 2 } }
      }]
    }, onChange, createListTemplate([scoreField]))

    fireEvent.click(screen.getByRole('button', { name: 'カスタム技能 1 行目: 技能値 の内訳を編集' }))

    const careerInput = await screen.findByRole('textbox', {
      name: 'カスタム技能 1 行目: 技能値: 職業'
    }) as HTMLInputElement
    const editor = careerInput.closest('[data-row-parts-editor="uid_row_score"]') as HTMLElement
    expect(Array.from(editor.querySelectorAll<HTMLElement>('[data-parts-key]')).map((input) => input.dataset.partsKey))
      .toEqual(['career', 'hobby'])
    expect(editor.querySelector('[data-parts-key="base"]')).toBeNull()
    expect(editor.querySelector('[data-parts-key="other"]')).toBeNull()

    fireEvent.change(careerInput, { target: { value: '-1' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(careerInput, { target: { value: '4' } })
    expect(onChange).toHaveBeenCalledWith('uid_list', [{
      rowId: 'row_first',
      uid_row_score: { parts: { career: 4, hobby: 2 } }
    }])
  })

  it('list number の parts 形は合計を readOnly 表示し、直接 change では通知しない', () => {
    const onChange = jest.fn()
    renderForm({
      uid_list: [{ rowId: 'row_first', uid_row_score: { parts: { career: 20, hobby: 2 } } }]
    }, onChange, createListTemplate())

    const row = document.querySelector('[data-list-row-id="row_first"]') as HTMLElement
    const input = row.querySelector('input[aria-label="カスタム技能 1 行目: 技能値"]') as HTMLInputElement
    expect(input.value).toBe('22')
    expect(input.readOnly).toBe(true)

    fireEvent.change(input, { target: { value: '99' } })

    expect(onChange).not.toHaveBeenCalled()
  })

  it('list number の内訳変更後は更新済み parts の合計をセルへ表示する', async () => {
    const onChange = jest.fn()
    const targetTemplate = createListTemplate()
    const view = renderForm({
      uid_list: [{ rowId: 'row_first', uid_row_score: { parts: { career: 20, hobby: 2 } } }]
    }, onChange, targetTemplate)
    const row = document.querySelector('[data-list-row-id="row_first"]') as HTMLElement
    const trigger = row.querySelector('[data-row-parts-trigger="uid_row_score"]') as HTMLButtonElement

    fireEvent.click(trigger)
    const careerInput = await screen.findByRole('textbox', {
      name: 'カスタム技能 1 行目: 技能値: 職業'
    })
    fireEvent.change(careerInput, { target: { value: '30' } })

    const nextRows = onChange.mock.calls[0][1] as unknown[]
    view.rerender(
      <MantineProvider>
        <TemplateFormRenderer template={targetTemplate} values={{ uid_list: nextRows }} onChange={onChange} />
      </MantineProvider>
    )
    const updatedRow = document.querySelector('[data-list-row-id="row_first"]') as HTMLElement
    const input = updatedRow.querySelector(
      'input[aria-label="カスタム技能 1 行目: 技能値"]'
    ) as HTMLInputElement
    expect(input.value).toBe('32')
    expect(input.readOnly).toBe(true)
  })

  it('list 行 parts trigger は focus で開き、Enter・Space でトグルして Escape で閉じる', () => {
    renderForm({
      uid_list: [{ rowId: 'row_first', uid_row_score: { parts: { career: 20, hobby: 2 } } }]
    }, jest.fn(), createListTemplate())
    const row = document.querySelector('[data-list-row-id="row_first"]') as HTMLElement
    const trigger = row.querySelector('[data-row-parts-trigger="uid_row_score"]') as HTMLButtonElement

    act(() => trigger.focus())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    for (const key of ['Enter', ' ']) {
      fireEvent.keyDown(trigger, { key })
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      fireEvent.keyDown(trigger, { key })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    }
  })

  it('list itemField の relation は未対応列として描画しない', () => {
    const relationField: SheetField = {
      id: 'owner', uid: 'uid_row_owner', label: '関係', type: 'relation'
    }
    renderForm(
      { uid_list: [{ rowId: 'row_first' }] },
      jest.fn(),
      createListTemplate([...listItemFields, relationField])
    )

    const editor = document.querySelector('[data-list-field="uid_list"]') as HTMLElement
    expect(editor.querySelector('[data-list-item-field-uid="uid_row_owner"]')).toBeNull()
    expect(editor.textContent).not.toContain('関係')
  })

  it('list number の partsKeys がすべて reserved なら内訳 trigger を描画しない', () => {
    const reservedPartsField: SheetField = {
      id: 'score', uid: 'uid_row_score', label: '技能値', type: 'scalar', valueType: 'number',
      partsKeys: [{ id: 'base', label: '基礎' }, { id: 'other', label: 'その他' }]
    }
    renderForm({
      uid_list: [{ rowId: 'row_first', uid_row_score: { parts: { base: 5, other: 3 } } }]
    }, jest.fn(), createListTemplate([reservedPartsField]))

    const row = document.querySelector('[data-list-row-id="row_first"]') as HTMLElement
    expect(row.querySelector('[data-row-parts-trigger="uid_row_score"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'カスタム技能 1 行目: 技能値 の内訳を編集' })).toBeNull()
  })

  it('list number セルは数値を通知し、空入力では対象キーを落とす', () => {
    const onChange = jest.fn()
    renderForm({ uid_list: [{ rowId: 'row_first' }] }, onChange, createListTemplate())
    const input = screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 技能値' })

    fireEvent.change(input, { target: { value: '42' } })
    fireEvent.change(input, { target: { value: '' } })

    expect(onChange).toHaveBeenNthCalledWith(1, 'uid_list', [{ rowId: 'row_first', uid_row_score: 42 }])
    expect(onChange).toHaveBeenNthCalledWith(2, 'uid_list', [{ rowId: 'row_first' }])
  })

  it('list track セルは数値を通知し、空入力では対象キーを落とす', () => {
    const onChange = jest.fn()
    renderForm({ uid_list: [{ rowId: 'row_first' }] }, onChange, createListTemplate())
    const input = screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 耐久' })

    fireEvent.change(input, { target: { value: '12' } })
    fireEvent.change(input, { target: { value: '' } })

    expect(onChange).toHaveBeenNthCalledWith(1, 'uid_list', [{ rowId: 'row_first', uid_row_resource: 12 }])
    expect(onChange).toHaveBeenNthCalledWith(2, 'uid_list', [{ rowId: 'row_first' }])
  })

  it('list select セルは選択済み値を表示し、clear では対象キーを落とす', () => {
    const onChange = jest.fn()
    renderForm({
      uid_list: [{ rowId: 'row_first', uid_row_category: 'investigation' }]
    }, onChange, createListTemplate())
    const row = document.querySelector('[data-list-row-id="row_first"]') as HTMLElement
    const input = row.querySelector('input[aria-label="カスタム技能 1 行目: 分類"]') as HTMLInputElement
    const clearButton = input.closest('td')?.querySelector('button[aria-hidden="true"]') as HTMLButtonElement
    expect(input.value).toBe('探索')

    fireEvent.click(clearButton)

    expect(onChange).toHaveBeenCalledWith('uid_list', [{ rowId: 'row_first' }])
  })

  it('list boolean セルのチェック解除は false を対象キーとして残す', () => {
    const onChange = jest.fn()
    renderForm({
      uid_list: [{ rowId: 'row_first', uid_row_trained: true }]
    }, onChange, createListTemplate())
    const checkbox = screen.getByRole('checkbox', { name: 'カスタム技能 1 行目: 訓練済み' })

    fireEvent.click(checkbox)

    const nextRows = onChange.mock.calls[0][1] as Array<Record<string, unknown>>
    expect(nextRows).toEqual([{ rowId: 'row_first', uid_row_trained: false }])
    expect(Object.prototype.hasOwnProperty.call(nextRows[0], 'uid_row_trained')).toBe(true)
  })

  it('onChange 未指定でも list の入力・追加・削除を描画し、操作では行値を変えない', () => {
    const targetTemplate = createListTemplate([listItemFields[0]])
    const values = { uid_list: [{ rowId: 'row_first', uid_row_name: '目星' }] }
    const view = renderForm(values, undefined, targetTemplate)

    fireEvent.change(screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 技能名' }), {
      target: { value: '聞き耳' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'カスタム技能 1 行目を削除' }))
    fireEvent.click(screen.getByRole('button', { name: 'カスタム技能: 行を追加' }))
    view.rerender(
      <MantineProvider>
        <TemplateFormRenderer template={targetTemplate} values={values} />
      </MantineProvider>
    )

    expect(document.querySelectorAll('[data-list-row-id]')).toHaveLength(1)
    expect((screen.getByRole('textbox', { name: 'カスタム技能 1 行目: 技能名' }) as HTMLInputElement).value)
      .toBe('目星')
  })

  it('list の値が非配列なら throw せず空行表示へ退化する', () => {
    expect(() => renderForm({ uid_list: { rowId: 'not-an-array' } }, jest.fn(), createListTemplate()))
      .not.toThrow()

    expect(document.querySelectorAll('[data-list-row-id]')).toHaveLength(0)
    expect(document.querySelector('[data-list-empty="uid_list"]')?.textContent).toBe('行がありません')
  })
})

describe('TemplateFormRenderer の表示専用（view）', () => {
  const viewTemplate: SheetTemplate = {
    templateId: 'view-template',
    name: '表示専用テンプレート',
    version: '1.0.0',
    schemaVersion: 3,
    tags: [],
    visibility: 'private',
    authorDiscordUserId: 'discord-user-view',
    sections: [
      {
        id: 'parameter',
        label: '能力値',
        layout: { preset: 'stack' },
        fields: [
          { id: 'edu', uid: 'view_edu', label: '教育', type: 'scalar', valueType: 'number' },
          { id: 'name', uid: 'view_name', label: '名前', type: 'scalar', valueType: 'text' },
          { id: 'veteran', uid: 'view_veteran', label: '経験者', type: 'scalar', valueType: 'boolean' },
          {
            id: 'role',
            uid: 'view_role',
            label: '職業',
            type: 'scalar',
            valueType: 'select',
            options: [{ label: '探偵', value: 'detective' }, { label: '記者', value: 'reporter' }]
          },
          {
            id: 'hp',
            uid: 'view_hp',
            label: '耐久力',
            type: 'track',
            max: 12,
            style: 'gauge',
            rollOnCreate: { notation: '1d6+6' }
          }
        ]
      },
      {
        id: 'skill',
        label: '技能',
        layout: { preset: 'grid', columns: 2 },
        blocks: [{ id: 'skill-values', label: '技能値', cap: 25 }],
        pools: [{ id: 'career', label: '職業ポイント', total: { formula: '{parameter.edu} * 4' }, partsKey: 'career' }],
        fields: [
          {
            id: 'points',
            uid: 'view_skill_points',
            label: '技能ポイント',
            type: 'computed',
            resultType: 'number',
            formula: '{parameter.edu} * 4'
          },
          {
            id: 'skill-total',
            uid: 'view_skill_total',
            label: '目星',
            type: 'scalar',
            valueType: 'number',
            blockId: 'skill-values',
            partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '興味' }]
          },
          {
            id: 'custom-skills',
            uid: 'view_custom_skills',
            label: 'カスタム技能',
            type: 'list',
            itemFields: [
              { id: 'name', uid: 'view_row_name', label: '技能名', type: 'scalar', valueType: 'text' },
              { id: 'score', uid: 'view_row_score', label: '技能値', type: 'scalar', valueType: 'number' }
            ]
          }
        ]
      },
      {
        id: 'table',
        label: '内訳表',
        layout: { preset: 'table' },
        fields: [
          {
            id: 'table-a',
            uid: 'view_table_a',
            label: '回避',
            type: 'scalar',
            valueType: 'number',
            partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '興味' }]
          },
          {
            id: 'table-b',
            uid: 'view_table_b',
            label: '聞き耳',
            type: 'scalar',
            valueType: 'number',
            partsKeys: [{ id: 'hobby', label: '興味' }]
          }
        ]
      }
    ],
    tables: [],
    settings: { rounding: 'floor' }
  }
  const viewRawValues: Record<string, unknown> = {
    view_edu: 12,
    view_name: '綾瀬',
    view_veteran: true,
    view_role: 'detective',
    view_hp: 7,
    view_skill_total: { parts: { career: 20, hobby: 10 } },
    view_custom_skills: [
      { rowId: 'view-row-1', view_row_name: '図書館', view_row_score: 55 },
      { rowId: 'view-row-2', view_row_name: '目星', view_row_score: 70 }
    ],
    view_table_a: { parts: { career: 4, hobby: 2 } },
    view_table_b: { parts: { hobby: 3 } }
  }
  const viewEvaluated = evaluateTemplate(viewTemplate, { values: viewRawValues })
  const viewValues: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(viewEvaluated.values).map(([uid, runtime]) => [uid, runtime.value])),
    ...viewRawValues
  }

  // Test intent: front AI.md の D-R2（TFR が描画の正本・第三の描画実装を作らない）に対し、view を渡さない既存経路の DOM が
  // S7b-1 の前後で同じであることを固定する（実行時に作られる id は伏せる。VW-4）。
  it('VW-4: view 未指定の root DOM を変更しない', () => {
    const { container } = render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={viewValues}
          onChange={jest.fn()}
          onPartsChange={jest.fn()}
          creationRollReroll={{ onRequest: jest.fn() }}
        />
      </MantineProvider>
    )

    const root = container.querySelector(':scope > .mantine-Stack-root')
    expect(root).not.toBeNull()
    const normalizedOuterHtml = root?.outerHTML
      .replace(/_r_[a-z0-9]+_/g, '_r_X_')
      .replace(/ (id|for|aria-labelledby|aria-describedby|aria-controls)="mantine-[a-z0-9 -]+"/g, ' $1="mantine-X"')
      .replace(/></g, '>\n<')
    expect(normalizedOuterHtml).toContain('mantine-Stack-root')

    expect(normalizedOuterHtml).toMatchInlineSnapshot(`
"<div style="--stack-gap: var(--mantine-spacing-lg); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<section style="--stack-gap: var(--mantine-spacing-sm); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<h2 style="--title-fw: var(--mantine-h2-font-weight); --title-lh: var(--mantine-h2-line-height); --title-fz: var(--mantine-h2-font-size);" class="m_8a5d1357 mantine-Title-root" data-order="2">能力値</h2>
<div class="fieldContainer" data-layout-mode="stack">
<div data-field-uid="view_edu">
<div class="m_e2f5cd4e m_46b77525 mantine-InputWrapper-root mantine-NumberInput-root" data-size="sm">
<label style="--input-label-size: var(--mantine-font-size-sm);" class="m_8fdc1311 mantine-InputWrapper-label mantine-NumberInput-label" data-size="sm" for="mantine-X" id="mantine-X">教育</label>
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm); --input-right-section-width: var(--ni-right-section-width-sm);" class="m_6c018570 mantine-Input-wrapper mantine-NumberInput-wrapper" data-variant="default" data-size="sm" data-with-right-section="true">
<input inputmode="decimal" class="m_8fb7ebe7 mantine-Input-input mantine-NumberInput-input" data-variant="default" id="mantine-X" type="text" value="12">
<div data-position="right" class="m_82577fc2 mantine-Input-section mantine-NumberInput-section">
<div class="m_95e17d22 mantine-NumberInput-controls" style="--ni-chevron-size: var(--ni-chevron-size-sm);">
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="up" type="button" tabindex="-1" aria-hidden="true">
<svg style="transform: rotate(180deg);" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="down" type="button" tabindex="-1" aria-hidden="true">
<svg viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
</div>
</div>
</div>
</div>
</div>
<div data-field-uid="view_name">
<div class="m_46b77525 mantine-InputWrapper-root mantine-TextInput-root" data-size="sm">
<label style="--input-label-size: var(--mantine-font-size-sm);" class="m_8fdc1311 mantine-InputWrapper-label mantine-TextInput-label" data-size="sm" for="mantine-X" id="mantine-X">名前</label>
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm);" class="m_6c018570 mantine-Input-wrapper mantine-TextInput-wrapper" data-variant="default" data-size="sm">
<input class="m_8fb7ebe7 mantine-Input-input mantine-TextInput-input" data-variant="default" id="mantine-X" value="綾瀬">
</div>
</div>
</div>
<div data-field-uid="view_veteran">
<div style="--checkbox-radius: var(--mantine-radius-sm); --checkbox-color: var(--mantine-color-blue-filled);" class="m_bf2d988c mantine-Checkbox-root m_5f75b09e mantine-Checkbox-root" data-variant="filled" data-label-position="right" data-checked="true">
<div class="m_5f6e695e mantine-Checkbox-body">
<div class="m_26062bec mantine-Checkbox-inner" data-label-position="right">
<input class="mantine-focus-auto m_26063560 mantine-Checkbox-input" data-with-error-styles="true" id="mantine-X" type="checkbox" checked="">
<svg viewBox="0 0 10 7" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" class="m_bf295423 mantine-Checkbox-icon">
<path d="M4 4.586L1.707 2.293A1 1 0 1 0 .293 3.707l3 3a.997.997 0 0 0 1.414 0l5-5A1 1 0 1 0 8.293.293L4 4.586z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</div>
<div class="m_d3ea56bb mantine-Checkbox-labelWrapper">
<label class="m_8ee546b8 mantine-Checkbox-label" for="mantine-X">経験者</label>
</div>
</div>
</div>
</div>
<div data-field-uid="view_role">
<div class="m_46b77525 mantine-InputWrapper-root mantine-Select-root" data-size="sm">
<label style="--input-label-size: var(--mantine-font-size-sm);" class="m_8fdc1311 mantine-InputWrapper-label mantine-Select-label" data-size="sm" for="mantine-X" id="mantine-X">職業</label>
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm); --input-right-section-pointer-events: none;" class="m_6c018570 mantine-Input-wrapper mantine-Select-wrapper" data-variant="default" data-size="sm" data-pointer="true" data-with-right-section="true">
<input class="m_8fb7ebe7 mantine-Input-input mantine-Select-input" data-variant="default" readonly="" role="combobox" aria-haspopup="listbox" aria-expanded="false" autocomplete="off" id="mantine-X" value="探偵">
<div data-position="right" class="m_82577fc2 mantine-Input-section mantine-Select-section">
<svg style="--combobox-chevron-size: var(--combobox-chevron-size-sm);" class="m_2943220b mantine-ComboboxChevron-chevron" data-size="sm" data-combobox-chevron="true" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M4.93179 5.43179C4.75605 5.60753 4.75605 5.89245 4.93179 6.06819C5.10753 6.24392 5.39245 6.24392 5.56819 6.06819L7.49999 4.13638L9.43179 6.06819C9.60753 6.24392 9.89245 6.24392 10.0682 6.06819C10.2439 5.89245 10.2439 5.60753 10.0682 5.43179L7.81819 3.18179C7.73379 3.0974 7.61933 3.04999 7.49999 3.04999C7.38064 3.04999 7.26618 3.0974 7.18179 3.18179L4.93179 5.43179ZM10.0682 9.56819C10.2439 9.39245 10.2439 9.10753 10.0682 8.93179C9.89245 8.75606 9.60753 8.75606 9.43179 8.93179L7.49999 10.8636L5.56819 8.93179C5.39245 8.75606 5.10753 8.75606 4.93179 8.93179C4.75605 9.10753 4.75605 9.39245 4.93179 9.56819L7.18179 11.8182C7.35753 11.9939 7.64245 11.9939 7.81819 11.8182L10.0682 9.56819Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</div>
</div>
</div>
<input type="hidden" value="detective">
</div>
<div data-field-uid="view_hp">
<div style="--stack-gap: calc(0.25rem * var(--mantine-scale)); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<div style="width: 100%;" class="m_1b7284a3 mantine-Paper-root" data-with-border="true" data-track-field="view_hp" data-track-max-status="ok">
<div style="--stack-gap: calc(0.25rem * var(--mantine-scale)); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<p style="font-weight: 600;" class="mantine-focus-auto m_b6d8b162 mantine-Text-root">耐久力</p>
<div class="m_db6d6462 mantine-Progress-root">
<div style="--progress-section-size: 58.333333333333336%; --progress-section-color: var(--mantine-color-blue-filled);" class="m_2242eb65 mantine-Progress-section" aria-label="耐久力 のゲージ" role="progressbar" aria-valuemax="100" aria-valuemin="0" aria-valuenow="58.333333333333336" aria-valuetext="58.333333333333336%">
</div>
</div>
<p style="--text-fz: var(--mantine-font-size-sm); --text-lh: var(--mantine-line-height-sm);" class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-size="sm" data-track-display-value="view_hp">7 / 12</p>
</div>
</div>
<div style="--group-gap: var(--mantine-spacing-xs); --group-align: center; --group-justify: flex-start; --group-wrap: wrap;" class="m_4081bf90 mantine-Group-root" data-creation-roll-reroll="view_hp">
<button style="--button-height: var(--button-height-xs); --button-padding-x: var(--button-padding-x-xs); --button-fz: var(--mantine-font-size-xs); --button-bg: var(--mantine-color-blue-light); --button-hover: var(--mantine-color-blue-light-hover); --button-color: var(--mantine-color-blue-light-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid transparent;" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="light" data-size="xs" type="button" aria-label="耐久力: 作成時ロールを振り直す">
<span class="m_80f1301b mantine-Button-inner">
<span class="m_811560b9 mantine-Button-label">振り直す</span>
</span>
</button>
<p style="--text-fz: var(--mantine-font-size-xs); --text-lh: var(--mantine-line-height-xs);" class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-size="xs" data-creation-roll-notation="view_hp">1d6+6</p>
</div>
</div>
</div>
</div>
</section>
<section style="--stack-gap: var(--mantine-spacing-sm); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<h2 style="--title-fw: var(--mantine-h2-font-weight); --title-lh: var(--mantine-h2-line-height); --title-fz: var(--mantine-h2-font-size);" class="m_8a5d1357 mantine-Title-root" data-order="2">技能</h2>
<div style="--stack-gap: var(--mantine-spacing-sm); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<div style="--stack-gap: calc(0.25rem * var(--mantine-scale)); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root" data-pool-id="career" data-pool-status="ok">
<p style="font-weight: 600;" class="mantine-focus-auto m_b6d8b162 mantine-Text-root">職業ポイント</p>
<div class="m_db6d6462 mantine-Progress-root">
<div style="--progress-section-size: 41.66666666666667%; --progress-section-color: var(--mantine-color-blue-filled);" class="m_2242eb65 mantine-Progress-section" aria-label="職業ポイント の予算使用率" role="progressbar" aria-valuemax="100" aria-valuemin="0" aria-valuenow="41.66666666666667" aria-valuetext="41.66666666666667%">
</div>
</div>
<p style="--text-fz: var(--mantine-font-size-sm); --text-lh: var(--mantine-line-height-sm);" class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-size="sm">残り 28 / 48</p>
</div>
</div>
<div class="fieldContainer" data-layout-mode="grid" data-grid-columns="2">
<div class="gridField" data-field-uid="view_skill_points" data-grid-span="1">
<div class="m_46b77525 mantine-InputWrapper-root mantine-TextInput-root" data-size="sm">
<label style="--input-label-size: var(--mantine-font-size-sm);" class="m_8fdc1311 mantine-InputWrapper-label mantine-TextInput-label" data-size="sm" for="mantine-X" id="mantine-X">技能ポイント</label>
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm);" class="m_6c018570 mantine-Input-wrapper mantine-TextInput-wrapper" data-variant="default" data-size="sm">
<input class="m_8fb7ebe7 mantine-Input-input mantine-TextInput-input" data-variant="default" readonly="" id="mantine-X" value="48">
</div>
</div>
</div>
<div class="gridField" data-field-uid="view_custom_skills" data-grid-span="full">
<div style="width: 100%;" class="m_1b7284a3 mantine-Paper-root" data-with-border="true" data-list-field="view_custom_skills">
<div style="--stack-gap: var(--mantine-spacing-sm); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<div>
<p style="font-weight: 600;" class="mantine-focus-auto m_b6d8b162 mantine-Text-root">カスタム技能</p>
</div>
<div class="tableScroll">
<table style="--table-vertical-spacing: var(--mantine-spacing-xs);" class="m_b23fa0ef mantine-Table-table" data-with-table-border="true">
<thead class="m_b242d975 mantine-Table-thead">
<tr class="m_4e7aa4fd mantine-Table-tr" data-with-row-border="true">
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col">行</th>
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col" data-list-item-field-uid="view_row_name">技能名</th>
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col" data-list-item-field-uid="view_row_score">技能値</th>
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col">操作</th>
</tr>
</thead>
<tbody class="m_b2404537 mantine-Table-tbody">
<tr class="m_4e7aa4fd mantine-Table-tr" data-with-row-border="true" data-list-row-id="view-row-1" data-list-row-index="0">
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="row">1</th>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-list-item-field-uid="view_row_name">
<div class="m_46b77525 mantine-InputWrapper-root mantine-TextInput-root" data-size="sm">
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm);" class="m_6c018570 mantine-Input-wrapper mantine-TextInput-wrapper" data-variant="default" data-size="sm">
<input class="m_8fb7ebe7 mantine-Input-input mantine-TextInput-input" data-variant="default" aria-label="カスタム技能 1 行目: 技能名" maxlength="64" id="mantine-X" value="図書館">
</div>
</div>
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-list-item-field-uid="view_row_score">
<div style="--stack-gap: var(--mantine-spacing-xs); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<div class="m_e2f5cd4e m_46b77525 mantine-InputWrapper-root mantine-NumberInput-root" data-size="sm">
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm); --input-right-section-width: var(--ni-right-section-width-sm);" class="m_6c018570 mantine-Input-wrapper mantine-NumberInput-wrapper" data-variant="default" data-size="sm" data-with-right-section="true">
<input inputmode="decimal" class="m_8fb7ebe7 mantine-Input-input mantine-NumberInput-input" data-variant="default" aria-label="カスタム技能 1 行目: 技能値" id="mantine-X" type="text" value="55">
<div data-position="right" class="m_82577fc2 mantine-Input-section mantine-NumberInput-section">
<div class="m_95e17d22 mantine-NumberInput-controls" style="--ni-chevron-size: var(--ni-chevron-size-sm);">
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="up" type="button" tabindex="-1" aria-hidden="true">
<svg style="transform: rotate(180deg);" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="down" type="button" tabindex="-1" aria-hidden="true">
<svg viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
</div>
</div>
</div>
</div>
</div>
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true">
<button style="--button-height: var(--button-height-xs); --button-padding-x: var(--button-padding-x-xs); --button-fz: var(--mantine-font-size-xs); --button-bg: var(--mantine-color-blue-light); --button-hover: var(--mantine-color-blue-light-hover); --button-color: var(--mantine-color-blue-light-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid transparent;" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="light" data-size="xs" type="button" aria-label="カスタム技能 1 行目を削除">
<span class="m_80f1301b mantine-Button-inner">
<span class="m_811560b9 mantine-Button-label">削除</span>
</span>
</button>
</td>
</tr>
<tr class="m_4e7aa4fd mantine-Table-tr" data-with-row-border="true" data-list-row-id="view-row-2" data-list-row-index="1">
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="row">2</th>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-list-item-field-uid="view_row_name">
<div class="m_46b77525 mantine-InputWrapper-root mantine-TextInput-root" data-size="sm">
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm);" class="m_6c018570 mantine-Input-wrapper mantine-TextInput-wrapper" data-variant="default" data-size="sm">
<input class="m_8fb7ebe7 mantine-Input-input mantine-TextInput-input" data-variant="default" aria-label="カスタム技能 2 行目: 技能名" maxlength="64" id="mantine-X" value="目星">
</div>
</div>
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-list-item-field-uid="view_row_score">
<div style="--stack-gap: var(--mantine-spacing-xs); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<div class="m_e2f5cd4e m_46b77525 mantine-InputWrapper-root mantine-NumberInput-root" data-size="sm">
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm); --input-right-section-width: var(--ni-right-section-width-sm);" class="m_6c018570 mantine-Input-wrapper mantine-NumberInput-wrapper" data-variant="default" data-size="sm" data-with-right-section="true">
<input inputmode="decimal" class="m_8fb7ebe7 mantine-Input-input mantine-NumberInput-input" data-variant="default" aria-label="カスタム技能 2 行目: 技能値" id="mantine-X" type="text" value="70">
<div data-position="right" class="m_82577fc2 mantine-Input-section mantine-NumberInput-section">
<div class="m_95e17d22 mantine-NumberInput-controls" style="--ni-chevron-size: var(--ni-chevron-size-sm);">
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="up" type="button" tabindex="-1" aria-hidden="true">
<svg style="transform: rotate(180deg);" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="down" type="button" tabindex="-1" aria-hidden="true">
<svg viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
</div>
</div>
</div>
</div>
</div>
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true">
<button style="--button-height: var(--button-height-xs); --button-padding-x: var(--button-padding-x-xs); --button-fz: var(--mantine-font-size-xs); --button-bg: var(--mantine-color-blue-light); --button-hover: var(--mantine-color-blue-light-hover); --button-color: var(--mantine-color-blue-light-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid transparent;" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="light" data-size="xs" type="button" aria-label="カスタム技能 2 行目を削除">
<span class="m_80f1301b mantine-Button-inner">
<span class="m_811560b9 mantine-Button-label">削除</span>
</span>
</button>
</td>
</tr>
</tbody>
</table>
</div>
<button style="--button-bg: var(--mantine-color-blue-light); --button-hover: var(--mantine-color-blue-light-hover); --button-color: var(--mantine-color-blue-light-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid transparent;" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="light" type="button" aria-label="カスタム技能: 行を追加">
<span class="m_80f1301b mantine-Button-inner">
<span class="m_811560b9 mantine-Button-label">行を追加</span>
</span>
</button>
</div>
</div>
</div>
</div>
<div style="--stack-gap: var(--mantine-spacing-xs); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<div style="--group-gap: var(--mantine-spacing-xs); --group-align: center; --group-justify: flex-start; --group-wrap: wrap;" class="m_4081bf90 mantine-Group-root">
<h3 style="--title-fw: var(--mantine-h3-font-weight); --title-lh: var(--mantine-h3-line-height); --title-fz: var(--mantine-h3-font-size);" class="m_8a5d1357 mantine-Title-root" data-order="3">技能値</h3>
<div class="m_347db0ec mantine-Badge-root" data-block-cap="25">
<span class="m_5add502a mantine-Badge-label">上限 25</span>
</div>
</div>
<div class="fieldContainer" data-layout-mode="grid" data-grid-columns="2">
<div class="gridField" data-field-uid="view_skill_total" data-grid-span="1">
<div style="--stack-gap: calc(0.25rem * var(--mantine-scale)); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<p style="--text-fz: var(--mantine-font-size-sm); --text-lh: var(--mantine-line-height-sm); font-weight: 500;" class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-size="sm">目星</p>
<button style="--button-bg: var(--mantine-color-default); --button-hover: var(--mantine-color-default-hover); --button-color: var(--mantine-color-default-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid var(--mantine-color-default-border);" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="default" data-block="true" type="button" aria-label="目星: 内訳を編集" data-parts-popover-trigger="view_skill_total" aria-haspopup="dialog" aria-expanded="false" id="mantine-X">
<span class="m_80f1301b mantine-Button-inner">
<span class="m_811560b9 mantine-Button-label">
<span class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-field-display-value="view_skill_total">30</span>
</span>
</span>
</button>
<p style="--text-fz: var(--mantine-font-size-sm); --text-lh: var(--mantine-line-height-sm);" class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-size="sm" data-field-constraint-warning="view_skill_total">上限 25 を超えています（現在 30）</p>
</div>
</div>
</div>
</div>
</section>
<section style="--stack-gap: var(--mantine-spacing-sm); --stack-align: stretch; --stack-justify: flex-start;" class="m_6d731127 mantine-Stack-root">
<h2 style="--title-fw: var(--mantine-h2-font-weight); --title-lh: var(--mantine-h2-line-height); --title-fz: var(--mantine-h2-font-size);" class="m_8a5d1357 mantine-Title-root" data-order="2">内訳表</h2>
<div class="fieldContainer" data-layout-mode="table">
<div class="tableScroll">
<table style="--table-vertical-spacing: var(--mantine-spacing-sm);" class="m_b23fa0ef mantine-Table-table" data-with-table-border="true">
<thead class="m_b242d975 mantine-Table-thead">
<tr class="m_4e7aa4fd mantine-Table-tr" data-with-row-border="true" data-table-header-mode="parts">
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col" data-table-column="label">項目</th>
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col" data-table-column="part" data-parts-key="career">職業</th>
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col" data-table-column="part" data-parts-key="hobby">興味</th>
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" scope="col" data-table-column="total">合計</th>
</tr>
</thead>
<tbody class="m_b2404537 mantine-Table-tbody">
<tr class="m_4e7aa4fd mantine-Table-tr" data-with-row-border="true" data-field-uid="view_table_a" data-table-row-mode="parts">
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" id="_r_X_" scope="row" data-table-column="label">回避</th>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-table-column="part" data-parts-key="career" data-parts-declared="true">
<div class="m_e2f5cd4e m_46b77525 mantine-InputWrapper-root mantine-NumberInput-root" data-size="sm">
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm); --input-right-section-width: var(--ni-right-section-width-sm);" class="m_6c018570 mantine-Input-wrapper mantine-NumberInput-wrapper" data-variant="default" data-size="sm" data-with-right-section="true">
<input inputmode="decimal" class="m_8fb7ebe7 mantine-Input-input mantine-NumberInput-input" data-variant="default" aria-label="回避: 職業" id="mantine-X" type="text" value="4">
<div data-position="right" class="m_82577fc2 mantine-Input-section mantine-NumberInput-section">
<div class="m_95e17d22 mantine-NumberInput-controls" style="--ni-chevron-size: var(--ni-chevron-size-sm);">
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="up" type="button" tabindex="-1" aria-hidden="true">
<svg style="transform: rotate(180deg);" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="down" type="button" tabindex="-1" aria-hidden="true">
<svg viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
</div>
</div>
</div>
</div>
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-table-column="part" data-parts-key="hobby" data-parts-declared="true">
<div class="m_e2f5cd4e m_46b77525 mantine-InputWrapper-root mantine-NumberInput-root" data-size="sm">
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm); --input-right-section-width: var(--ni-right-section-width-sm);" class="m_6c018570 mantine-Input-wrapper mantine-NumberInput-wrapper" data-variant="default" data-size="sm" data-with-right-section="true">
<input inputmode="decimal" class="m_8fb7ebe7 mantine-Input-input mantine-NumberInput-input" data-variant="default" aria-label="回避: 興味" id="mantine-X" type="text" value="2">
<div data-position="right" class="m_82577fc2 mantine-Input-section mantine-NumberInput-section">
<div class="m_95e17d22 mantine-NumberInput-controls" style="--ni-chevron-size: var(--ni-chevron-size-sm);">
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="up" type="button" tabindex="-1" aria-hidden="true">
<svg style="transform: rotate(180deg);" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="down" type="button" tabindex="-1" aria-hidden="true">
<svg viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
</div>
</div>
</div>
</div>
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-table-column="total">
<button style="--button-bg: var(--mantine-color-default); --button-hover: var(--mantine-color-default-hover); --button-color: var(--mantine-color-default-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid var(--mantine-color-default-border);" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="default" data-block="true" type="button" aria-label="回避: 内訳を編集" data-parts-popover-trigger="view_table_a" aria-haspopup="dialog" aria-expanded="false" id="mantine-X">
<span class="m_80f1301b mantine-Button-inner">
<span class="m_811560b9 mantine-Button-label">
<span class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-field-display-value="view_table_a">6</span>
</span>
</span>
</button>
</td>
</tr>
<tr class="m_4e7aa4fd mantine-Table-tr" data-with-row-border="true" data-field-uid="view_table_b" data-table-row-mode="parts">
<th class="m_4e7aa4f3 mantine-Table-th" data-with-column-border="true" id="_r_X_" scope="row" data-table-column="label">聞き耳</th>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-table-column="part" data-parts-key="career" data-parts-declared="false">
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-table-column="part" data-parts-key="hobby" data-parts-declared="true">
<div class="m_e2f5cd4e m_46b77525 mantine-InputWrapper-root mantine-NumberInput-root" data-size="sm">
<div style="--input-height: var(--input-height-sm); --input-fz: var(--mantine-font-size-sm); --input-right-section-width: var(--ni-right-section-width-sm);" class="m_6c018570 mantine-Input-wrapper mantine-NumberInput-wrapper" data-variant="default" data-size="sm" data-with-right-section="true">
<input inputmode="decimal" class="m_8fb7ebe7 mantine-Input-input mantine-NumberInput-input" data-variant="default" aria-label="聞き耳: 興味" id="mantine-X" type="text" value="3">
<div data-position="right" class="m_82577fc2 mantine-Input-section mantine-NumberInput-section">
<div class="m_95e17d22 mantine-NumberInput-controls" style="--ni-chevron-size: var(--ni-chevron-size-sm);">
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="up" type="button" tabindex="-1" aria-hidden="true">
<svg style="transform: rotate(180deg);" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
<button class="mantine-focus-auto m_80b4b171 mantine-NumberInput-control m_87cf2631 mantine-UnstyledButton-root" data-direction="down" type="button" tabindex="-1" aria-hidden="true">
<svg viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M3.13523 6.15803C3.3241 5.95657 3.64052 5.94637 3.84197 6.13523L7.5 9.56464L11.158 6.13523C11.3595 5.94637 11.6759 5.95657 11.8648 6.15803C12.0536 6.35949 12.0434 6.67591 11.842 6.86477L7.84197 10.6148C7.64964 10.7951 7.35036 10.7951 7.15803 10.6148L3.15803 6.86477C2.95657 6.67591 2.94637 6.35949 3.13523 6.15803Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd">
</path>
</svg>
</button>
</div>
</div>
</div>
</div>
</td>
<td class="m_4e7aa4ef mantine-Table-td" data-with-column-border="true" data-table-column="total">
<button style="--button-bg: var(--mantine-color-default); --button-hover: var(--mantine-color-default-hover); --button-color: var(--mantine-color-default-color); --button-bd: calc(0.0625rem * var(--mantine-scale)) solid var(--mantine-color-default-border);" class="mantine-focus-auto mantine-active m_77c9d27d mantine-Button-root m_87cf2631 mantine-UnstyledButton-root" data-variant="default" data-block="true" type="button" aria-label="聞き耳: 内訳を編集" data-parts-popover-trigger="view_table_b" aria-haspopup="dialog" aria-expanded="false" id="mantine-X">
<span class="m_80f1301b mantine-Button-inner">
<span class="m_811560b9 mantine-Button-label">
<span class="mantine-focus-auto m_b6d8b162 mantine-Text-root" data-field-display-value="view_table_b">3</span>
</span>
</span>
</button>
</td>
</tr>
</tbody>
</table>
</div>
</div>
</section>
</div>"
`)
  })

  // Test intent: front AI.md の D-R2 に対し、view が第三の編集 UI を作らず、
  // renderField・振り直し・変更 callback の全経路を閉じることを固定する（VW-1）。
  it('VW-1: view では編集部品と編集 callback を使わない', () => {
    const onChange = jest.fn()
    const onPartsChange = jest.fn()
    const renderField = jest.fn((_field: SheetField, defaultNode: ReactNode) => defaultNode)

    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={viewValues}
          onChange={onChange}
          onPartsChange={onPartsChange}
          renderField={renderField}
          creationRollReroll={{ onRequest: jest.fn() }}
          view={{}}
        />
      </MantineProvider>
    )

    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryAllByRole('combobox')).toHaveLength(0)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(renderField).not.toHaveBeenCalled()
    expect(document.querySelector('[data-creation-roll-reroll]')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    expect(onPartsChange).not.toHaveBeenCalled()
  })

  // Test intent: front AI.md の D-R2（値を描くのは TFR だけ）に対し、型別の文字・list 行・table 内訳・
  // annotation の表示と、値が無い・壊れているときの「—」への退化を同じ view 経路で固定する（VW-2）。
  it('VW-2: 型ごとの値を文字で描き、table の宣言内訳と合計を分ける', () => {
    render(
      <MantineProvider>
        <TemplateFormRenderer template={viewTemplate} values={viewValues} view={{}} />
      </MantineProvider>
    )

    const valueText = (fieldUid: string) =>
      document.querySelector(`[data-view-value="${fieldUid}"]`)?.textContent
    expect(valueText('view_edu')).toBe('12')
    expect(valueText('view_name')).toBe('綾瀬')
    expect(valueText('view_veteran')).toBe('はい')
    expect(valueText('view_role')).toBe('探偵')
    expect(valueText('view_skill_points')).toBe('48')
    expect(valueText('view_hp')).toBe('7 / 12')
    expect(valueText('view_skill_total')).toBe('30')
    expect(Array.from(document.querySelectorAll('[data-view-value="view_row_name"]')).map((node) => node.textContent))
      .toEqual(['図書館', '目星'])
    expect(Array.from(document.querySelectorAll('[data-view-value="view_row_score"]')).map((node) => node.textContent))
      .toEqual(['55', '70'])
    expect(screen.getByText('残り 28 / 48')).toBeTruthy()
    expect(screen.getByText('上限 25 を超えています（現在 30）')).toBeTruthy()

    const tableARow = document.querySelector('[data-field-uid="view_table_a"]') as HTMLElement
    const tableBRow = document.querySelector('[data-field-uid="view_table_b"]') as HTMLElement
    expect(tableARow.querySelector('[data-parts-key="career"]')?.textContent).toBe('4')
    expect(tableARow.querySelector('[data-parts-key="hobby"]')?.textContent).toBe('2')
    expect(tableARow.querySelector('[data-view-value="view_table_a"]')?.textContent).toBe('6')
    expect(tableBRow.querySelector('[data-parts-key="career"]')?.textContent).toBe('')
    expect(tableBRow.querySelector('[data-parts-key="hobby"]')?.textContent).toBe('3')
    expect(tableBRow.querySelector('[data-view-value="view_table_b"]')?.textContent).toBe('3')

    cleanup()
    const rollTemplate: SheetTemplate = {
      ...viewTemplate,
      sections: viewTemplate.sections.map((section, sectionIndex) => sectionIndex === 0
        ? {
          ...section,
          fields: [
            ...section.fields,
            { id: 'luck-roll', uid: 'view_roll', label: '幸運', type: 'roll', notation: '1d100' }
          ]
        }
        : section)
    }
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={rollTemplate}
          values={{ ...viewValues, view_roll: 31 }}
          view={{ sectionIndexes: [0] }}
        />
      </MantineProvider>
    )
    expect(document.querySelector('[data-view-value="view_roll"]')?.textContent).toBe('31')

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={{ ...viewValues, view_edu: undefined, view_name: '', view_veteran: false, view_role: 'unknown' }}
          view={{ sectionIndexes: [0] }}
        />
      </MantineProvider>
    )
    expect(document.querySelector('[data-view-value="view_edu"]')?.textContent).toBe('—')
    expect(document.querySelector('[data-view-value="view_name"]')?.textContent).toBe('—')
    expect(document.querySelector('[data-view-value="view_veteran"]')?.textContent).toBe('いいえ')
    expect(document.querySelector('[data-view-value="view_role"]')?.textContent).toBe('unknown')
  })

  // Test intent: design-v1-ui の「制約評価 API」節 SM-9(b)（未確定は「—」へ退化し、評価失敗だけを警告する）に対し、view が壊れた値を「—」に、評価できない track の最大値を警告 1 行にし、
  // list の行では列を編集経路と同じに絞り（計算列を出さない）、track の最大値は評価せず宣言値で描くことを固定する（VW-2 退化）。
  it('VW-2: 壊れた値と評価不能な track を表示用の退化形にする', () => {
    const degradationTemplate: SheetTemplate = {
      ...viewTemplate,
      sections: [{
        id: 'fallbacks',
        label: '退化表示',
        layout: { preset: 'stack' },
        fields: [
          { id: 'bad-boolean', uid: 'view_bad_boolean', label: '不正真偽', type: 'scalar', valueType: 'boolean' },
          {
            id: 'bad-select',
            uid: 'view_bad_select',
            label: '不正選択',
            type: 'scalar',
            valueType: 'select',
            options: [{ label: '有効', value: 'valid' }]
          },
          {
            id: 'missing-computed',
            uid: 'view_missing_computed',
            label: '未算出',
            type: 'computed',
            resultType: 'number',
            formula: '1'
          },
          { id: 'source', uid: 'view_track_source', label: '最大値の元', type: 'scalar', valueType: 'number' },
          {
            id: 'indeterminate-track',
            uid: 'view_indeterminate_track',
            label: '未確定トラック',
            type: 'track',
            max: { formula: '{fallbacks.source}' },
            style: 'gauge'
          },
          {
            id: 'bad-parts',
            uid: 'view_bad_parts',
            label: '不正内訳',
            type: 'scalar',
            valueType: 'number',
            partsKeys: [{ id: 'career', label: '職業' }, { id: 'hobby', label: '興味' }]
          },
          { id: 'not-a-list', uid: 'view_not_a_list', label: '不正リスト', type: 'list', itemFields: [] },
          {
            id: 'error-track',
            uid: 'view_error_track',
            label: '評価失敗トラック',
            type: 'track',
            max: { formula: '1 / 0' },
            style: 'gauge'
          },
          {
            id: 'filtered-list',
            uid: 'view_filtered_list',
            label: '列選択リスト',
            type: 'list',
            itemFields: [
              { id: 'name', uid: 'view_row_name', label: '名前', type: 'scalar', valueType: 'text' },
              { id: 'track', uid: 'view_row_track', label: '行トラック', type: 'track', max: 8, style: 'gauge' },
              {
                id: 'formula-track',
                uid: 'view_row_formula_track',
                label: '式トラック',
                type: 'track',
                max: { formula: '8' },
                style: 'gauge'
              },
              {
                id: 'computed',
                uid: 'view_row_computed',
                label: '行算出値',
                type: 'computed',
                resultType: 'number',
                formula: '1'
              }
            ]
          }
        ]
      }]
    }
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={degradationTemplate}
          values={{
            view_bad_boolean: 'true',
            view_bad_select: 1,
            view_indeterminate_track: 6,
            view_bad_parts: { parts: { career: 4, hobby: undefined } },
            view_not_a_list: { rowId: 'not-an-array' },
            view_error_track: 5,
            view_filtered_list: [{
              rowId: 'view-degradation-row',
              view_row_name: '図書館',
              view_row_formula_track: 3,
              view_row_computed: 99
            }]
          }}
          view={{}}
        />
      </MantineProvider>
    )

    const valueText = (fieldUid: string) =>
      document.querySelector(`[data-view-value="${fieldUid}"]`)?.textContent
    expect(valueText('view_bad_boolean')).toBe('—')
    expect(valueText('view_bad_select')).toBe('—')
    expect(valueText('view_missing_computed')).toBe('—')
    expect(valueText('view_indeterminate_track')).toBe('6 / —')
    expect(document.querySelector('[data-track-max-error="view_indeterminate_track"]')).toBeNull()
    expect(valueText('view_bad_parts')).toBe('—')

    const emptyList = document.querySelector('[data-list-empty="view_not_a_list"]')
    expect(emptyList?.textContent).toBe('行がありません')
    expect(emptyList?.parentElement?.querySelectorAll('[data-list-row-id]')).toHaveLength(0)

    expect(valueText('view_error_track')).toBe('5')
    expect(document.querySelector('[data-track-max-error="view_error_track"]')?.textContent)
      .toBe('最大値を評価できません')
    expect(valueText('view_row_track')).toBe('— / 8')
    expect(valueText('view_row_formula_track')).toBe('3 / —')
    expect(document.querySelector('[data-list-item-field-uid="view_row_computed"]')).toBeNull()
  })

  // Test intent: front AI.md「テンプレートの見せ方」（TFR にはひな形全体を渡し、描くまとまりは添字で選ぶ。一部のまとまりだけの
  // ひな形で評価すると、まとまりを跨ぐ式〔pool の total〕が壊れる）に対し、section 選択は描画順だけへ作用し、
  // template 全体の annotation 評価と宣言 index 対応を変えないことを固定する（VW-3）。
  it('VW-3: sectionIndexes の指定順だけを描き、評価は template 全体で行う', () => {
    render(
      <MantineProvider>
        <TemplateFormRenderer template={viewTemplate} values={viewValues} view={{ sectionIndexes: [1] }} />
      </MantineProvider>
    )
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['技能'])
    expect(document.querySelector('[data-view-value="view_skill_points"]')?.textContent).toBe('48')
    expect(screen.getByText('残り 28 / 48')).toBeTruthy()

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer template={viewTemplate} values={viewValues} view={{ sectionIndexes: [2, 0] }} />
      </MantineProvider>
    )
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent))
      .toEqual(['内訳表', '能力値'])

    cleanup()
    expect(() => render(
      <MantineProvider>
        <TemplateFormRenderer template={viewTemplate} values={viewValues} view={{ sectionIndexes: [5] }} />
      </MantineProvider>
    )).not.toThrow()
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0)

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer template={viewTemplate} values={viewValues} view={{}} />
      </MantineProvider>
    )
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent))
      .toEqual(['能力値', '技能', '内訳表'])
  })

  // Test intent: front AI.md「テンプレートの見せ方」（TFR にはひな形全体を渡し、評価はひな形全体で 1 回）と layout-phase-b-decisions-2026-11-01.md の S7 の節の末尾（隠す段は評価の後・描く直前）に対し、hiddenFieldUids が描画だけに作用し、同じまとまりの pool の残りを変えないことを固定する（VW-5）。
  it('VW-5: hiddenFieldUids の項目を描かず、pool の残りを変えない', () => {
    const secondaryField: SheetField = {
      id: 'skill-secondary',
      uid: 'view_skill_secondary',
      label: '二つ目の配点',
      type: 'scalar',
      valueType: 'number',
      partsKeys: [{ id: 'career', label: '職業' }]
    }
    const poolTemplate: SheetTemplate = {
      ...viewTemplate,
      sections: viewTemplate.sections.map((section, sectionIndex) => sectionIndex === 1
        ? {
          ...section,
          fields: [
            ...section.fields.map((field) => field.uid === 'view_skill_total'
              ? { ...field, label: '隠す技能' }
              : field),
            secondaryField
          ]
        }
        : section)
    }
    const poolValues = {
      ...viewValues,
      view_skill_total: { parts: { career: 15, hobby: 10 } },
      view_skill_secondary: { parts: { career: 5 } }
    }

    render(
      <MantineProvider>
        <TemplateFormRenderer template={poolTemplate} values={poolValues} view={{ sectionIndexes: [1] }} />
      </MantineProvider>
    )
    const remainingBefore = screen.getByText('残り 28 / 48').textContent
    expect(document.querySelector('[data-view-value="view_skill_total"]')).not.toBeNull()
    expect(document.querySelector('[data-view-value="view_skill_secondary"]')).not.toBeNull()

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={poolTemplate}
          values={poolValues}
          view={{ sectionIndexes: [1], hiddenFieldUids: new Set(['view_skill_total']) }}
        />
      </MantineProvider>
    )

    expect(document.querySelector('[data-field-uid="view_skill_total"]')).toBeNull()
    expect(document.querySelector('[data-view-value="view_skill_total"]')).toBeNull()
    expect(screen.queryByText('隠す技能')).toBeNull()
    expect(screen.getByText('残り 28 / 48').textContent).toBe(remainingBefore)
  })

  // Test intent: layout-phase-b-decisions-2026-11-01.md の S7 の節の末尾（隠す段の帰結 = 空の block は見出しごと消える・table の内訳の列は残った行から作る）に対し、隠れた項目だけの block と table の行とその行だけが宣言した列が消え、showHidden で戻ることを固定する（VW-5b）。
  it('VW-5b: 隠れた項目だけの block と table 行・専用列を描かない', () => {
    const hiddenFieldUids = new Set(['view_skill_total', 'view_table_a'])

    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={viewValues}
          view={{ sectionIndexes: [1, 2], hiddenFieldUids }}
        />
      </MantineProvider>
    )

    expect(screen.queryByRole('heading', { name: '技能値' })).toBeNull()
    expect(document.querySelector('[data-block-cap]')).toBeNull()
    expect(document.querySelector('[data-field-uid="view_table_a"]')).toBeNull()
    expect(document.querySelector('thead [data-parts-key="career"]')).toBeNull()
    expect(document.querySelector('thead [data-parts-key="hobby"]')).not.toBeNull()

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={viewValues}
          view={{ sectionIndexes: [1, 2], hiddenFieldUids, showHidden: true }}
        />
      </MantineProvider>
    )

    expect(screen.getByRole('heading', { name: '技能値' })).toBeTruthy()
    expect(document.querySelector('[data-block-cap="25"]')).not.toBeNull()
    expect(document.querySelector('[data-field-uid="view_table_a"]')).not.toBeNull()
    expect(document.querySelector('thead [data-parts-key="career"]')).not.toBeNull()
    expect(document.querySelector('thead [data-parts-key="hobby"]')).not.toBeNull()
  })

  // Test intent: 契約 C-24（閲覧者の一時状態は保存しない）に対し、showHidden の一時状態だけが隠れた項目を仮の文言「非表示の設定」の印つきで DOM に戻し、隠れていない項目には印が無いことを固定する（VW-6）。
  it('VW-6: showHidden true で隠れた項目を印と値つきで描く', () => {
    const hiddenFieldUids = new Set(['view_name'])

    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={viewValues}
          view={{ sectionIndexes: [0], hiddenFieldUids }}
        />
      </MantineProvider>
    )
    expect(document.querySelector('[data-view-hidden]')).toBeNull()
    expect(screen.queryByText('非表示の設定')).toBeNull()

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={viewValues}
          view={{ sectionIndexes: [0], hiddenFieldUids, showHidden: false }}
        />
      </MantineProvider>
    )
    expect(document.querySelector('[data-view-hidden]')).toBeNull()
    expect(screen.queryByText('非表示の設定')).toBeNull()

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={viewTemplate}
          values={viewValues}
          view={{ sectionIndexes: [0], hiddenFieldUids, showHidden: true }}
        />
      </MantineProvider>
    )
    expect(document.querySelector('[data-view-hidden="view_name"]')?.textContent).toBe('非表示の設定')
    expect(screen.getByText('非表示の設定')).toBeTruthy()
    expect(document.querySelectorAll('[data-view-hidden]')).toHaveLength(1)
    expect(document.querySelector('[data-view-value="view_name"]')?.textContent).toBe('綾瀬')
  })

  // Test intent: layout-phase-b-decisions-2026-11-01.md の S7 の節のつまみ valueSize（normal／large・既定 normal）に対し、large が renderViewValue の値の文字だけへ Mantine の lg として届き、normal と未指定は sm のままであることを固定する（VW-7）。
  it('VW-7: valueSize large を直下・list 行・table 合計の値へ適用する', () => {
    render(
      <MantineProvider>
        <TemplateFormRenderer template={viewTemplate} values={viewValues} view={{ valueSize: 'large' }} />
      </MantineProvider>
    )

    const largeValues = [
      document.querySelector('[data-view-value="view_edu"]'),
      document.querySelector('[data-view-value="view_row_score"]'),
      document.querySelector('[data-field-uid="view_table_a"] [data-view-value="view_table_a"]')
    ] as HTMLElement[]
    for (const value of largeValues) {
      expect(value).not.toBeNull()
      expect(value.getAttribute('data-view-value-size')).toBe('large')
      expect(value.getAttribute('data-size')).toBe('lg')
      expect(value.style.getPropertyValue('--text-fz')).toBe('var(--mantine-font-size-lg)')
    }
    const partCell = document.querySelector('[data-field-uid="view_table_a"] [data-parts-key="career"]')
    expect(partCell?.hasAttribute('data-view-value-size')).toBe(false)
    expect(partCell?.querySelector('[data-view-value-size]')).toBeNull()

    for (const view of [{}, { valueSize: 'normal' as const }]) {
      cleanup()
      render(
        <MantineProvider>
          <TemplateFormRenderer template={viewTemplate} values={viewValues} view={view} />
        </MantineProvider>
      )
      const normalValues = [
        document.querySelector('[data-view-value="view_edu"]'),
        document.querySelector('[data-view-value="view_row_score"]'),
        document.querySelector('[data-field-uid="view_table_a"] [data-view-value="view_table_a"]')
      ] as HTMLElement[]
      for (const value of normalValues) {
        expect(value).not.toBeNull()
        expect(value.hasAttribute('data-view-value-size')).toBe(false)
        expect(value.getAttribute('data-size')).toBe('sm')
      }
    }
  })

  // Test intent: layout-phase-b-decisions-2026-11-01.md の S7 の節のつまみ description（inCard／onNameClick）と S7b-2 で決めたこと（list の行の内訳の名前にも同じ関数が効く）に対し、inCard・onNameClick・未指定を同じ名前の関数で描き分けることを固定する（VW-8）。
  it('VW-8: description を inCard または名前 click で表示する', () => {
    const descriptionTemplate: SheetTemplate = {
      ...viewTemplate,
      sections: viewTemplate.sections.map((section, sectionIndex) => sectionIndex === 1
        ? {
          ...section,
          fields: section.fields.map((field) => {
            if (field.uid === 'view_skill_points') return { ...field, description: '技能ポイントの説明' }
            if (field.type !== 'list') return field
            return {
              ...field,
              itemFields: field.itemFields.map((itemField) => itemField.uid === 'view_row_name'
                ? { ...itemField, description: '技能名の説明' }
                : itemField)
            }
          })
        }
        : section)
    }

    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={descriptionTemplate}
          values={viewValues}
          view={{ sectionIndexes: [1], description: 'inCard' }}
        />
      </MantineProvider>
    )
    expect(document.querySelector('[data-view-description="view_skill_points"]')?.textContent)
      .toBe('技能ポイントの説明')
    expect(Array.from(document.querySelectorAll('[data-view-description="view_row_name"]')).map((node) => node.textContent))
      .toEqual(['技能名の説明', '技能名の説明'])

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={descriptionTemplate}
          values={viewValues}
          view={{ sectionIndexes: [1], description: 'onNameClick' }}
        />
      </MantineProvider>
    )
    const details = document.querySelector('[data-view-description="view_skill_points"]')?.closest('details')
    const summary = details?.querySelector('summary')
    expect(details?.hasAttribute('open')).toBe(false)
    expect(summary).not.toBeNull()
    fireEvent.click(summary as HTMLElement)
    expect(details?.hasAttribute('open')).toBe(true)
    expect(screen.queryAllByRole('button')).toHaveLength(0)

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer template={descriptionTemplate} values={viewValues} view={{ sectionIndexes: [1] }} />
      </MantineProvider>
    )
    expect(document.querySelector('[data-view-description]')).toBeNull()
  })

  // Test intent: VW-4 の DOM 不変契約に対し、table の単純な行は view だけで説明を Th に足し、編集経路の Th は文字だけを保つことを固定する（VW-8b）。
  it('VW-8b: table の単純な行は view だけ説明を Th に描く', () => {
    const simpleField: SheetField = {
      id: 'table-simple',
      uid: 'view_table_simple',
      label: '単純値',
      description: '単純値の説明',
      type: 'scalar',
      valueType: 'number'
    }
    const simpleTableTemplate: SheetTemplate = {
      ...viewTemplate,
      sections: viewTemplate.sections.map((section, sectionIndex) => sectionIndex === 2
        ? { ...section, fields: [...section.fields, simpleField] }
        : section)
    }
    const simpleTableValues = { ...viewValues, view_table_simple: 9 }

    render(
      <MantineProvider>
        <TemplateFormRenderer
          template={simpleTableTemplate}
          values={simpleTableValues}
          view={{ sectionIndexes: [2], description: 'inCard' }}
        />
      </MantineProvider>
    )
    const viewRow = document.querySelector('[data-field-uid="view_table_simple"][data-table-row-mode="columns"]')
    const viewHeading = viewRow?.querySelector('th')
    expect(viewHeading?.querySelector('[data-view-description="view_table_simple"]')?.textContent)
      .toBe('単純値の説明')

    cleanup()
    render(
      <MantineProvider>
        <TemplateFormRenderer template={simpleTableTemplate} values={simpleTableValues} />
      </MantineProvider>
    )
    const editRow = document.querySelector('[data-field-uid="view_table_simple"][data-table-row-mode="columns"]')
    const editHeading = editRow?.querySelector('th')
    expect(editHeading?.textContent).toBe(simpleField.label)
    expect(editHeading?.innerHTML).toBe(simpleField.label)
    expect(editHeading?.querySelector('[data-view-description]')).toBeNull()
    expect(editHeading?.querySelector('[data-view-hidden]')).toBeNull()
  })
})
