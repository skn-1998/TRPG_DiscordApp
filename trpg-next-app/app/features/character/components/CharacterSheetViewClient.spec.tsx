/** @jest-environment jsdom */

import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CharacterWire } from '@trpg/api-contract'
import type { CharacterSheetTemplateEntity as Template } from '../../characterTemplate/types/v3'
type CharacterSheetTemplateEntity = Template & Required<Pick<Template, 'layouts' | 'defaultLayoutId'>>
jest.mock('../../../lib/pdf-layout-actions', () => ({ loadTemplatePdfRevision: jest.fn() }))
import { CharacterSheetViewClient } from './CharacterSheetViewClient'

jest.mock('../../characterSheet/TemplateFormRenderer.module.css', () => ({
  __esModule: true,
  default: {
    fieldContainer: 'fieldContainer',
    gridField: 'gridField',
    tableScroll: 'tableScroll'
  }
}))
// Test prerequisite: Mantine の Combobox は dropdown を開くと、選ばれている option（active）へ scrollIntoView を呼ぶ（Select の onDropdownOpen）。jsdom には無いので stub する。
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() })

const sheet: NonNullable<CharacterWire['sheet']> = {
  templateId: 'template-1',
  templateVersion: '1.0.0',
  revision: 1,
  visibility: 'private',
  values: {
    'identity.name': '保存された探索者',
    'stats.hp': 12
  }
}

const character: CharacterWire = {
  characterId: 'character-1',
  characterName: '探索者',
  gameSystemId: 'coc',
  discordUserId: 'user-1',
  sheet
}

const template: CharacterSheetTemplateEntity = {
  templateId: 'template-1',
  name: '探索者テンプレート',
  version: '1.0.0',
  schemaVersion: 3,
  tags: [],
  visibility: 'private',
  authorDiscordUserId: 'user-1',
  status: 'published',
  draftRevision: 1,
  layouts: [],
  defaultLayoutId: null,
  sections: [
    {
      id: 'stats',
      label: '能力値',
      fields: [
        { id: 'hp', uid: 'stats.hp', label: 'HP', type: 'scalar', valueType: 'number' },
        {
          id: 'doubleHp',
          uid: 'stats.doubleHp',
          label: 'HP 二倍',
          type: 'computed',
          resultType: 'number',
          formula: '{stats.hp} * 2'
        }
      ]
    },
    {
      id: 'identity',
      label: '基本情報',
      fields: [
        { id: 'name', uid: 'identity.name', label: '名前', type: 'scalar', valueType: 'text' }
      ]
    }
  ],
  tables: [],
  settings: { rounding: 'round' }
}

const cardsTemplate: CharacterSheetTemplateEntity = {
  ...template,
  layouts: [
    {
      id: 'cards',
      name: 'カード',
      base: { pattern: '02', columns: 2, valueSize: 'large', description: 'inCard' },
      sections: { skills: { show: false } },
      items: { 'stats.hp': { show: false } }
    }
  ],
  defaultLayoutId: 'cards',
  // Invariant: 宣言順は id の辞書順・label の符号順と意図的にずらし、描画順の並べ替えを検出する。
  sections: [
    template.sections[0],
    {
      ...template.sections[1],
      fields: [
        {
          ...template.sections[1].fields[0],
          description: 'キャラクターの名前'
        }
      ]
    },
    {
      id: 'skills',
      label: '技能',
      // 他のまとまり（stats）を指す pool の総量。TFR が受け取ったひな形で評価するので、カードにひな形全体を渡したときだけ数字になる。
      pools: [{ id: 'skillPoints', label: '技能ポイント', total: { formula: '{stats.hp} * 2' }, partsKey: 'occupation' }],
      fields: [
        {
          id: 'dodge',
          uid: 'skills.dodge',
          label: '回避',
          type: 'computed',
          resultType: 'number',
          formula: '{stats.hp} + 10'
        },
        {
          id: 'listen',
          uid: 'skills.listen',
          label: '聞き耳',
          type: 'scalar',
          valueType: 'number',
          partsKeys: [{ id: 'occupation', label: '職業' }]
        }
      ]
    },
    {
      id: 'notes',
      label: 'メモ',
      fields: []
    }
  ]
}

const selectableCardsTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  layouts: [
    cardsTemplate.layouts[0],
    // Invariant: 2 件目は 1 件目より、id の符号順・名前の符号順・名前の日本語の照合順のどれでも前にし、選択肢の並べ替えを検出する（い〔i〕はカ〔ka〕より五十音で前）。
    // id は保存時の検証（engine の SHEET_ID_PATTERN = 英小文字で始まり英小文字・数字・_）を通る形にする。columns は 1 件目と違えて、切り替えの効き目を見る。
    {
      id: 'a_wide',
      name: 'いちらんカード',
      base: { pattern: '02', columns: 4, valueSize: 'normal', description: 'onNameClick' }
    }
  ]
}

const secondLayoutDefaultTemplate: CharacterSheetTemplateEntity = {
  ...selectableCardsTemplate,
  defaultLayoutId: selectableCardsTemplate.layouts[1].id
}

const threeLayoutsTemplate: CharacterSheetTemplateEntity = {
  ...selectableCardsTemplate,
  layouts: [
    ...selectableCardsTemplate.layouts,
    {
      id: 'third',
      name: 'さんばんめ',
      base: { pattern: '02', columns: 3, valueSize: 'normal', description: 'onNameClick' }
    }
  ]
}

const hiddenContentCardsTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  layouts: [
    {
      ...cardsTemplate.layouts[0],
      sections: { identity: { show: false } },
      items: { 'stats.hp': { show: false } }
    }
  ]
}

const cardsWithoutHiddenTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  layouts: [
    {
      id: cardsTemplate.layouts[0].id,
      name: cardsTemplate.layouts[0].name,
      base: { ...cardsTemplate.layouts[0].base }
    }
  ]
}

const hiddenItemOnlyTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  layouts: [{ ...cardsWithoutHiddenTemplate.layouts[0], items: { 'stats.hp': { show: false } } }]
}

const hiddenSectionOnlyTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  layouts: [{ ...cardsWithoutHiddenTemplate.layouts[0], sections: { identity: { show: false } } }]
}

const emptySectionHiddenOnlyTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  layouts: [{ ...cardsWithoutHiddenTemplate.layouts[0], sections: { notes: { show: false } } }]
}

const currentDrawingWithHiddenTemplate: CharacterSheetTemplateEntity = {
  ...hiddenContentCardsTemplate,
  layouts: [
    {
      ...hiddenContentCardsTemplate.layouts[0],
      // 'zz' は engine の語彙に入らない案 id。V-2 の 2 つ目（上から読む基本シート）は案 01 なので、'01' を「語彙に無い案」に使わない。
      base: { pattern: 'zz' }
    }
  ]
}

const allSectionsHiddenTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  layouts: [
    {
      ...cardsTemplate.layouts[0],
      sections: {
        stats: { show: false },
        identity: { show: false },
        skills: { show: false }
      }
    }
  ]
}

const unresolvedDefaultTemplate: CharacterSheetTemplateEntity = {
  ...cardsTemplate,
  defaultLayoutId: 'missing'
}

afterEach(cleanup)

function renderView(
  viewSheet: NonNullable<CharacterWire['sheet']> = sheet,
  viewTemplate: CharacterSheetTemplateEntity = template
) {
  return render(
    <MantineProvider>
      <CharacterSheetViewClient
        character={{ ...character, sheet: viewSheet }}
        sheet={viewSheet}
        template={viewTemplate}
      />
    </MantineProvider>
  )
}

/** カードの data-sheet-card（宣言 index）を DOM の並びで返す。 */
function cardIndexes(container: HTMLElement) {
  return Array.from(container.querySelectorAll('[data-sheet-card]')).map((card) => card.getAttribute('data-sheet-card'))
}

function selectLayout(optionName: string) {
  const select = screen.getByRole('combobox', { name: '見せ方' })
  fireEvent.click(select)
  fireEvent.click(screen.getByRole('option', { name: optionName }))
  return select
}

/**
 * Test intent: front AI.md「シート描画・編集」の D-R2 と「テンプレートの見せ方」、
 * layout-phase-b-decisions-2026-11-01.md の「今日決まったこと」の表の V-1 の行に対し、表示専用面を TFR の view 経路だけで描くことを固定する。
 */
describe('CharacterSheetViewClient', () => {
  it('全まとまりと scalar・computed の値をひな形の宣言順で表示する', () => {
    const { container } = renderView()

    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      '能力値',
      '基本情報'
    ])
    const viewValues = Array.from(container.querySelectorAll('[data-view-value]'))
    expect(viewValues.map((value) => value.getAttribute('data-view-value'))).toEqual([
      'stats.hp',
      'stats.doubleHp',
      'identity.name'
    ])
    expect(viewValues.map((value) => value.textContent)).toEqual(['12', '24', '保存された探索者'])
  })

  // Test intent: fixture の template は見せ方が 0 件なので、表示専用面の操作（見せ方の切り替え・隠れたものの Switch）も描かれず、input を種類を問わず 0 と数えてよい。
  // 見せ方を持つ fixture でこの it を回すときは、この 2 つの操作の input（Select は表示用と hidden の 2 つ・Switch は 1 つ）を除いて数える。
  it('保存用のフォーム部品とエディタを描かない', () => {
    const { container } = renderView()

    expect(container.querySelectorAll('form, input, textarea, select')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /保存/ })).toBeNull()
  })

  // Test intent: front AI.md「シートを開く page の取得と表示値は共有の関数 2 つ」の補填（computed と roll 以外の不在キーを undefined にする）が表示専用面まで届くことを固定する。
  // engine は保存値の無い number を 0 と評価するので、評価値の上に raw を重ねるだけの組み立て（補填なし）ならここが 0 になる。
  it('保存値の無い number 欄は評価値の 0 ではなく — で出す', () => {
    const { container } = renderView({ ...sheet, values: { 'identity.name': '保存された探索者' } })

    expect(container.querySelector('[data-view-value="stats.hp"]')?.textContent).toBe('—')
  })

  /**
   * Test intent: front AI.md「シート描画・編集」の「テンプレートの見せ方」（描画指示も TFR もひな形全体から作り、描くまとまりは添字で選ぶ）、
   * layout-phase-b-decisions-2026-11-01.md の「今日決まったこと」の表の V-2 の行と「問A: 最初に作る表示（V-2）」の「まとまりごとのカード」、
   * 同じ文書の「S7 の事前調査と Fable の判断」の Q2（すべてのまとまりをカードにする）、engine の sheet-layout/patterns.ts と render-plan.ts の不変条件を、表示専用面で固定する。
   */
  describe('下地が案 02（まとまりごとのカード）のとき', () => {
    it('隠れ印のまとまりと項目 0 のまとまりを除き、残りを宣言順のカードにして各カードにそのまとまりを描く', () => {
      const { container } = renderView(sheet, cardsTemplate)

      expect(cardIndexes(container)).toEqual(['0', '1'])
      expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
        '能力値',
        '基本情報'
      ])
    })

    it('隠れ印を外したまとまりはカードになり、項目 0 のまとまりはならない', () => {
      const layoutWithoutSections = { ...cardsTemplate.layouts[0] }
      Reflect.deleteProperty(layoutWithoutSections, 'sections')
      const { container } = renderView(sheet, { ...cardsTemplate, layouts: [layoutWithoutSections] })

      expect(cardIndexes(container)).toEqual(['0', '1', '2'])
    })

    it('つまみ 3 つ（一段に置く数・値の大きさ・説明）をカードへ渡す', () => {
      const { container } = renderView(sheet, cardsTemplate)

      expect(container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('2')
      expect(container.querySelector('[data-view-value="identity.name"]')?.getAttribute('data-view-value-size')).toBe('large')
      expect(container.querySelector('[data-view-description="identity.name"]')).not.toBeNull()
    })

    it('一段に置く数が無い見せ方は engine の既定の数で並べる', () => {
      const baseWithoutColumns = { ...cardsTemplate.layouts[0].base }
      Reflect.deleteProperty(baseWithoutColumns, 'columns')
      const { container } = renderView(sheet, {
        ...cardsTemplate,
        layouts: [{ ...cardsTemplate.layouts[0], base: baseWithoutColumns }]
      })

      // 3 は engine の CARDS_KNOB_DEFAULTS.columns（sheet-layout/patterns.ts）。fixture の columns: 2 と違うことが、上の it でつまみが届いたと言える前提。
      // ここで見るのはグリッドに渡した数（data 属性）だけで、CSS の列の効き目は jsdom では見えないので実ブラウザで確かめる。
      expect(container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('3')
    })

    // Test intent: TFR は受け取ったひな形で注釈を評価する（TFR の view の JSDoc）。カードの TFR にひな形を切って渡すと、他のまとまりを指す pool の総量が error になる。
    // computed の '22' は ViewClient がひな形全体から 1 回作る表示値から来るので、こちらは表示値の配線を見る。
    it('カードの TFR にひな形全体を渡し、他のまとまりを指す pool の総量と computed を数字で出す', () => {
      const layoutWithoutSections = { ...cardsTemplate.layouts[0] }
      Reflect.deleteProperty(layoutWithoutSections, 'sections')
      const { container } = renderView(sheet, { ...cardsTemplate, layouts: [layoutWithoutSections] })

      const skillPoints = container.querySelector('[data-sheet-card="2"] [data-pool-id="skillPoints"]')
      expect(skillPoints?.getAttribute('data-pool-status')).toBe('ok')
      expect(skillPoints?.textContent).toContain('残り 24 / 24')
      expect(container.querySelector('[data-sheet-card="2"] [data-view-value="skills.dodge"]')?.textContent).toBe('22')
    })

    it('見せ方が隠した項目は描かず、それを参照する式は評価する', () => {
      const { container } = renderView(sheet, cardsTemplate)

      expect(container.querySelector('[data-view-value="stats.hp"]')).toBeNull()
      expect(container.querySelector('[data-view-value="stats.doubleHp"]')?.textContent).toBe('24')
    })

    // Test intent: section id は template 上一意でない（engine の annotation-runtime.ts と sheet-layout/normalize.ts の注釈・TFR の spec の「重複 sectionId」）。
    // カードの key を id だけにすると、カードの集合が変わる再描画（見せ方の切り替え）で古いカードが DOM に残る。
    it('同じ id のまとまりが並んでも、カードの集合が変わる再描画で古いカードを残さない', () => {
      const duplicateIdTemplate: CharacterSheetTemplateEntity = {
        ...template,
        layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' } }],
        defaultLayoutId: 'cards',
        sections: [
          { id: 'dup', label: '重複一', fields: [{ id: 'a', uid: 'dup.a', label: 'A', type: 'scalar', valueType: 'number' }] },
          { id: 'other', label: '中間', fields: [{ id: 'b', uid: 'other.b', label: 'B', type: 'scalar', valueType: 'number' }] },
          { id: 'dup', label: '重複二', fields: [{ id: 'c', uid: 'dup.c', label: 'C', type: 'scalar', valueType: 'number' }] }
        ]
      }
      const view = renderView(sheet, duplicateIdTemplate)
      expect(cardIndexes(view.container)).toEqual(['0', '1', '2'])

      view.rerender(
        <MantineProvider>
          <CharacterSheetViewClient
            character={character}
            sheet={sheet}
            template={{
              ...duplicateIdTemplate,
              layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { dup: { show: false } } }]
            }}
          />
        </MantineProvider>
      )
      expect(cardIndexes(view.container)).toEqual(['1'])
    })

    // Test intent: カードの高さは中身なりで上端をそろえる（layout-phase-b-decisions-2026-11-01.md の「S7 の事前調査と Fable の判断」の Q3）。
    // グリッドの既定の stretch では同じ行のカードがいちばん長いカードの高さまで伸びる。jsdom は配置を計算しないので、見るのはグリッドの指定だけ（高さは実ブラウザで確かめる）。
    it('カードのグリッドは上端をそろえ、カードを行の高さまで伸ばさない', () => {
      const { container } = renderView(sheet, cardsTemplate)

      expect(container.querySelector<HTMLElement>('[data-sheet-cards-columns]')?.style.alignItems).toBe('start')
    })
  })

  it.each<[string, CharacterSheetTemplateEntity, string[]]>([
    ['見せ方が無い（layouts: []）', template, ['stats.hp', 'stats.doubleHp', 'identity.name']],
    [
      '下地の案 id が engine の語彙に無い（zz）',
      { ...cardsTemplate, layouts: [{ ...cardsTemplate.layouts[0], base: { pattern: 'zz' } }] },
      ['stats.hp', 'stats.doubleHp', 'identity.name', 'skills.dodge', 'skills.listen']
    ]
  ])('%s とき、カードを作らず見せ方の隠れ印も使わずに全項目を宣言順に描く', (_label, viewTemplate, expectedUids) => {
    const { container } = renderView(sheet, viewTemplate)

    expect(container.querySelectorAll('[data-sheet-card]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-sheet-cards-columns]')).toHaveLength(0)
    expect(
      Array.from(container.querySelectorAll('[data-view-value]')).map((value) => value.getAttribute('data-view-value'))
    ).toEqual(expectedUids)
  })

  /**
   * Test intent: layout-phase-b-decisions-2026-11-01.md の節「S7d-2 の指示書を下書きするときに Fable が決めたこと」の各項を、表示専用面で固定する。
   * 下の各 it の 1 行目は、その節のどの項（「」の中は項の書き出し）を守るかを書き、layout-contract-2026-09-27.md に同じ規則の行があるときだけ、その契約（C-xx）も書く。
   */
  describe('見せ方の切り替えと隠れたものの表示', () => {
    // Test intent: 節の「選択の持ち方」と契約 C-39（選択は templateId と組で持つ）。
    // engine は templateId が違う選択を理由を出さずに捨てて既定で描くので、組が崩れるとこの it が赤になる。
    it('見せ方を切り替えると選んだ見せ方のつまみで描き直す', () => {
      const { container } = renderView(sheet, selectableCardsTemplate)
      expect(container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('2')

      selectLayout('いちらんカード')

      expect(container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('4')
    })

    // Test intent: 節の「選択の持ち方」の訂正（2026-11-17）と契約 C-39（別のひな形の同じ id へ選択を持ち越さない）。
    // 同じ部品へ別のひな形が届く形を rerender で作る。選択を layoutId だけで持ち、描くたびに今の templateId と組み直す実装は、4 列のまま残って赤になる。
    it('別のひな形が届くと、同じ id の見せ方があっても選択を持ち越さず、そのひな形の既定で描く', () => {
      const view = renderView(sheet, selectableCardsTemplate)
      selectLayout('いちらんカード')
      expect(view.container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('4')

      view.rerender(
        <MantineProvider>
          <CharacterSheetViewClient
            character={character}
            sheet={sheet}
            template={{ ...selectableCardsTemplate, templateId: 'template-2' }}
          />
        </MantineProvider>
      )

      expect(view.container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('2')
      expect((screen.getByRole('combobox', { name: '見せ方' }) as HTMLInputElement).value).toBe('カード')
      expect(view.container.querySelector('[data-sheet-layout-selection-missing-notice]')).toBeNull()
    })

    // Test intent: 節の「選択先が消えたときの注記」と契約 C-16（消えた id で描くよう求められたら既定へ退化して描き、黙って別の見せ方にしない）。
    // 同じ templateId のまま、選んでいた見せ方だけが消えたひな形を rerender で渡す。見せ方を 2 件残して、切り替えの値（消えた id ではなく、描いている見せ方）も見る。
    it('選んでいた見せ方が消えたひな形が届くと、選ぶ前の表示に戻して注記を出し、切り替えは描いている見せ方を表示する', () => {
      const view = renderView(sheet, threeLayoutsTemplate)
      selectLayout('いちらんカード')
      expect(view.container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('4')
      expect(view.container.querySelector('[data-sheet-layout-selection-missing-notice]')).toBeNull()

      view.rerender(
        <MantineProvider>
          <CharacterSheetViewClient
            character={character}
            sheet={sheet}
            template={{ ...threeLayoutsTemplate, layouts: [threeLayoutsTemplate.layouts[0], threeLayoutsTemplate.layouts[2]] }}
          />
        </MantineProvider>
      )

      expect(view.container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('2')
      expect(view.container.querySelector('[data-sheet-layout-selection-missing-notice]')?.textContent).toBe('選んでいた見せ方が見つからないため、選ぶ前の表示に戻しています')
      expect((screen.getByRole('combobox', { name: '見せ方' }) as HTMLInputElement).value).toBe('カード')

      selectLayout('さんばんめ')

      expect(view.container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('3')
      expect(view.container.querySelector('[data-sheet-layout-selection-missing-notice]')).toBeNull()
    })

    // Test intent: 節の「選択先が消えたときの注記」（注記は、切り替えを出すかどうかに関係なく出す）と契約 C-16。
    // 隠れたものが無い見せ方を 1 件だけ残して、切り替えも隠れたものの Switch も無い形にする。注記を切り替えの枠の中や、切り替えを出す条件の下へ動かす実装は、ここで赤になる。
    it('選んでいた見せ方が消えて見せ方が 1 件だけ残ると、切り替えは消えるが注記は出す', () => {
      const viewTemplate: CharacterSheetTemplateEntity = {
        ...cardsWithoutHiddenTemplate,
        layouts: [cardsWithoutHiddenTemplate.layouts[0], selectableCardsTemplate.layouts[1]]
      }
      const view = renderView(sheet, viewTemplate)
      selectLayout('いちらんカード')
      expect(view.container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('4')

      view.rerender(
        <MantineProvider>
          <CharacterSheetViewClient
            character={character}
            sheet={sheet}
            template={{ ...viewTemplate, layouts: [viewTemplate.layouts[0]] }}
          />
        </MantineProvider>
      )

      expect(view.container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('2')
      expect(screen.queryByRole('combobox', { name: '見せ方' })).toBeNull()
      expect(screen.queryByRole('switch', { name: '隠れている項目を表示する' })).toBeNull()
      expect(view.container.querySelector('[data-sheet-layout-selection-missing-notice]')?.textContent).toBe('選んでいた見せ方が見つからないため、選ぶ前の表示に戻しています')
    })

    // Test intent: 節の「選択先が消えたときの注記」に対し、注記が engine の警告 sheet-layout-selection-missing のときだけ出ることを固定する（選んでいないとき・ほかの警告だけのときは出さない）。
    it.each<[string, CharacterSheetTemplateEntity]>([
      ['選んでいない（カードで描いている）', cardsTemplate],
      ['既定の id が見せ方に無い（ほかの警告だけ）', unresolvedDefaultTemplate]
    ])('%s とき選択先が消えた注記を描かない', (_label, viewTemplate) => {
      const { container } = renderView(sheet, viewTemplate)

      expect(container.querySelector('[data-sheet-layout-selection-missing-notice]')).toBeNull()
    })

    // Test intent: 節の「選択の持ち方」「隠れたものの表示」と契約 C-08・C-24 に対し、2 つの切り替えが閲覧中の React 状態だけに留まることを固定する。
    it.each<[string, CharacterSheetTemplateEntity, () => void]>([
      ['見せ方', selectableCardsTemplate, () => { selectLayout('いちらんカード') }],
      [
        '隠れたものの表示',
        hiddenContentCardsTemplate,
        () => { fireEvent.click(screen.getByRole('switch', { name: '隠れている項目を表示する' })) }
      ]
    ])('%s を切り替えても URL・storage・history に書かない', (_label, viewTemplate, toggle) => {
      renderView(sheet, viewTemplate)
      const storageSetItem = jest.spyOn(Storage.prototype, 'setItem')
      const pushState = jest.spyOn(window.history, 'pushState')
      const replaceState = jest.spyOn(window.history, 'replaceState')
      const searchBeforeToggle = window.location.search

      try {
        toggle()

        expect(storageSetItem).not.toHaveBeenCalled()
        expect(pushState).not.toHaveBeenCalled()
        expect(replaceState).not.toHaveBeenCalled()
        expect(window.location.search).toBe(searchBeforeToggle)
      } finally {
        storageSetItem.mockRestore()
        pushState.mockRestore()
        replaceState.mockRestore()
      }
    })

    // Test intent: 節の「見せ方の切り替え」に対し、作者の宣言順と表示名だけを選択肢にし、「今の描き方」を入れないことを固定する。
    it('選択肢は見せ方の宣言順の名前だけで、今の描き方を含まない', () => {
      renderView(sheet, selectableCardsTemplate)

      fireEvent.click(screen.getByRole('combobox', { name: '見せ方' }))

      expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['カード', 'いちらんカード'])
      expect(screen.queryByRole('option', { name: '今の描き方' })).toBeNull()
    })

    // Test intent: 節の「見せ方の切り替え」（表示中の値は、閲覧者の選択が無ければ描画指示の appliedLayoutId）に対し、選ぶ前の切り替えが作者の既定を指すことを固定する。
    // 既定を宣言の 2 件目にし、1 件目を出す実装・何も出さない実装と区別する。
    it('選ぶ前の切り替えは作者の既定の見せ方の名前を表示する', () => {
      renderView(sheet, secondLayoutDefaultTemplate)

      expect((screen.getByRole('combobox', { name: '見せ方' }) as HTMLInputElement).value).toBe('いちらんカード')
    })

    // Test intent: 節の「見せ方の切り替え」（2 件以上のときだけ出す）に対し、選べない件数では切り替えを描かないことを固定する。
    it.each<[string, CharacterSheetTemplateEntity]>([
      ['1', cardsTemplate],
      ['0', template]
    ])('見せ方が %s 件のとき切り替えを描かない', (_count, viewTemplate) => {
      renderView(sheet, viewTemplate)

      expect(screen.queryByRole('combobox', { name: '見せ方' })).toBeNull()
    })

    // Test intent: 節の「隠れたものの表示」と契約 C-24 に対し、まとまりと項目を宣言位置のまま印つきで一時表示することを固定する。
    it('隠れたものを表示すると隠れ印のまとまりと項目を宣言順の位置へ印つきで戻す', () => {
      const { container } = renderView(sheet, hiddenContentCardsTemplate)
      expect(cardIndexes(container)).toEqual(['0', '2'])

      fireEvent.click(screen.getByRole('switch', { name: '隠れている項目を表示する' }))

      expect(cardIndexes(container)).toEqual(['0', '1', '2'])
      expect(container.querySelector('[data-sheet-card="1"] [data-view-hidden-section="1"]')?.textContent).toBe('非表示の設定')
      expect(container.querySelector('[data-view-hidden="stats.hp"]')?.textContent).toBe('非表示の設定')
      expect(container.querySelector('[data-view-value="stats.hp"]')?.textContent).toBe('12')
    })

    // Test intent: 節の「隠れたものの表示」（カードで描いていて、項目 0 のまとまりを除く隠れ印のまとまりか隠れた項目があるときだけ出す）と契約 C-24 に対し、隠れたものが無いカード・隠れ印が項目 0 のまとまりだけ・カードでない描き方では一時表示の操作を出さないことを固定する。
    it.each<[string, CharacterSheetTemplateEntity]>([
      ['隠れたものが無いカード', cardsWithoutHiddenTemplate],
      ['隠れ印が項目 0 のまとまりだけ', emptySectionHiddenOnlyTemplate],
      ['今の描き方', currentDrawingWithHiddenTemplate]
    ])('%s のとき隠れたものの Switch を描かない', (_label, viewTemplate) => {
      renderView(sheet, viewTemplate)

      expect(screen.queryByRole('switch', { name: '隠れている項目を表示する' })).toBeNull()
    })

    // Test intent: 節の「隠れたものの表示」（隠れ印のまとまりと隠れた項目の、どちらか 1 つでもあれば出す）と契約 C-24 に対し、片方だけの見せ方でも一時表示の操作を出すことを固定する。
    it.each<[string, CharacterSheetTemplateEntity]>([
      ['隠れた項目だけ', hiddenItemOnlyTemplate],
      ['隠れ印のまとまりだけ', hiddenSectionOnlyTemplate]
    ])('%s のとき隠れたものの Switch を描く', (_label, viewTemplate) => {
      renderView(sheet, viewTemplate)

      expect(screen.getByRole('switch', { name: '隠れている項目を表示する' })).toBeTruthy()
    })

    // Test intent: 節の「カードで描くがカードが 0 枚のとき」に対し、空のグリッドを知らせへ替え、隠れたものの表示でカードを戻すことを固定する。
    it('カードが 0 枚なら知らせを描き、隠れたものを表示するとカードを描く', () => {
      const { container } = renderView(sheet, allSectionsHiddenTemplate)
      expect(container.querySelector('[data-sheet-cards-empty]')?.textContent).toBe('表示するまとまりがありません')
      expect(container.querySelector('[data-sheet-cards-columns]')).toBeNull()

      fireEvent.click(screen.getByRole('switch', { name: '隠れている項目を表示する' }))

      expect(container.querySelector('[data-sheet-cards-empty]')).toBeNull()
      expect(cardIndexes(container)).toEqual(['0', '1', '2'])
    })

    // Test intent: 節の「今の描き方に戻ったときの注記」と契約 C-15・C-16 に対し、未知の案（C-15）と解決できない既定（C-16）を黙って今の描き方へ替えないことを固定する。
    it.each<[string, CharacterSheetTemplateEntity]>([
      ['案 id が engine の語彙に無い', currentDrawingWithHiddenTemplate],
      ['既定の id が見せ方に無い', unresolvedDefaultTemplate]
    ])('%s とき今の描き方の注記を描く', (_label, viewTemplate) => {
      const { container } = renderView(sheet, viewTemplate)

      expect(container.querySelector('[data-sheet-layout-fallback-notice]')?.textContent).toBe(
        '見せ方を使えないため、今の描き方で表示しています'
      )
    })

    // Test intent: 節の「今の描き方に戻ったときの注記」と契約 C-04・C-16 に対し、正常な 0 件とカード描画を退化として知らせないことを固定する。
    it.each<[string, CharacterSheetTemplateEntity]>([
      ['見せ方が 0 件', template],
      ['カードで描いている', cardsTemplate]
    ])('%s とき今の描き方の注記を描かない', (_label, viewTemplate) => {
      const { container } = renderView(sheet, viewTemplate)

      expect(container.querySelector('[data-sheet-layout-fallback-notice]')).toBeNull()
    })
  })
})
