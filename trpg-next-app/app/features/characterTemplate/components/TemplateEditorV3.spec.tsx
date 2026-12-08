/** @jest-environment jsdom */

import { MantineProvider } from '@mantine/core'
import type { DependencyList } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import layoutNormalizationCases from '@trpg/sheet-engine/fixtures/layout-normalization.json'
import { normalizeSheetLayouts, parseSheetLayouts, pruneSheetLayoutRefs, validatePublishTemplate, validateStandaloneRollNotations } from '@trpg/sheet-engine'
import { GENERIC_NETWORK_ERROR_MESSAGE } from '../../../lib/api-response.util'
import { saveTemplateDraft, saveTemplateLayouts } from '../actions'
import type { CharacterSheetTemplateEntity, LookupTable, SheetField, SheetSection, SheetTemplate } from '../types/v3'
import { toSheetTemplate } from '../utils/v3Template'
import { AUTOSAVE_DEBOUNCE_MS, TemplateEditorV3 } from './TemplateEditorV3'

jest.mock('../../../lib/pdf-layout-actions', () => ({
  loadTemplatePdfRevision: jest.fn(async () => ({ error: 'fixture: PDF asset omitted' })),
  prepareTemplatePdfRevision: jest.fn()
}))

jest.mock('../actions', () => ({
  saveTemplateDraft: jest.fn(),
  saveTemplateLayouts: jest.fn()
}))
// Test intent: preview 経由で TemplateFormRenderer を推移 import するため、jest が解釈できない CSS Module を差し替える。
jest.mock('../../characterSheet/TemplateFormRenderer.module.css', () => ({
  __esModule: true,
  default: {
    fieldContainer: 'fieldContainer',
    gridField: 'gridField',
    tableScroll: 'tableScroll'
  }
}))
// Test prerequisite: Mantine Select の選択後フォーカス処理を jsdom 上でも実行可能にする。
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() })

const initialTemplate: CharacterSheetTemplateEntity = {
  templateId: 'template-1',
  name: '探索者テンプレート',
  version: '1.0.0',
  schemaVersion: 3,
  tags: [],
  visibility: 'private',
  authorDiscordUserId: 'discord-user-1',
  status: 'draft',
  draftRevision: 1,
  layouts: [{ id: 'table_play', name: '卓用', base: { pattern: '01' } }],
  defaultLayoutId: 'table_play',
  sections: [
    {
      id: 'basic',
      label: '基本',
      fields: [{ id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' }]
    }
  ],
  tables: [],
  settings: { rounding: 'floor' }
}

const editedTables: LookupTable[] = [{ id: 'luck', rows: [['01', '大成功']] }]
const editedTablesText = JSON.stringify(editedTables, null, 2)
const reEditedTablesText = JSON.stringify([{ id: 'luck', rows: [['02', '成功']] }], null, 2)
const mockedSaveTemplateDraft = jest.mocked(saveTemplateDraft)
const mockedSaveTemplateLayouts = jest.mocked(saveTemplateLayouts)
const nativeFetch = globalThis.fetch

type LayoutFixtureSection = {
  id: string
  layout?: unknown
  fields: Array<{ type: string; id: string; layout?: unknown }>
}

type LayoutFixture = {
  name: string
  input: { sections: LayoutFixtureSection[] }
  expected: { sections: LayoutFixtureSection[] }
}

const layoutFixtures = layoutNormalizationCases as LayoutFixture[]

function renderEditor(template = initialTemplate) {
  return render(
    <MantineProvider>
      <TemplateEditorV3 initialTemplate={template} />
    </MantineProvider>
  )
}

function templateWithField(field: SheetField): CharacterSheetTemplateEntity {
  return {
    ...initialTemplate,
    sections: [{ id: 'test', label: 'test', fields: [field] }]
  }
}

function templateWithSection(section: SheetSection): CharacterSheetTemplateEntity {
  return { ...initialTemplate, sections: [section] }
}

const blockIdFieldCases: Array<[string, SheetField]> = [
  ['text', { id: 'text', uid: 'uid_text', label: 'text', type: 'scalar', valueType: 'text' }],
  [
    'computed',
    { id: 'computed', uid: 'uid_computed', label: 'computed', type: 'computed', resultType: 'number', formula: '0' }
  ],
  ['roll', { id: 'roll', uid: 'uid_roll', label: 'roll', type: 'roll', notation: '1d100' }],
  ['track', { id: 'track', uid: 'uid_track', label: 'track', type: 'track', max: 10, style: 'gauge' }],
  ['list', { id: 'list', uid: 'uid_list', label: 'list', type: 'list', itemFields: [] }],
  ['relation', { id: 'relation', uid: 'uid_relation', label: 'relation', type: 'relation' }],
  ['tag', { id: 'tag', uid: 'uid_tag', label: 'tag', type: 'tag' }]
]

function toPersistableSections(sections: LayoutFixtureSection[]): SheetSection[] {
  return sections.map((section) => ({
    ...section,
    label: section.id,
    fields: section.fields.map(toPersistableField)
  })) as SheetSection[]
}

function toPersistableField(field: LayoutFixtureSection['fields'][number]): SheetField {
  const base = { ...field, uid: `uid_${field.id}`, label: field.id }
  if (field.type === 'scalar') return { ...base, type: 'scalar', valueType: 'number' } as SheetField
  if (field.type === 'computed') {
    return { ...base, type: 'computed', resultType: 'number', formula: '0' } as SheetField
  }
  if (field.type === 'roll') return { ...base, type: 'roll', notation: '1d100' } as SheetField
  if (field.type === 'track') return { ...base, type: 'track', max: 10, style: 'gauge' } as SheetField
  if (field.type === 'list') return { ...base, type: 'list', itemFields: [] } as SheetField
  if (field.type === 'relation') return { ...base, type: 'relation' } as SheetField
  return { ...base, type: 'tag' } as SheetField
}

function toLayoutFixtureSections(sections: SheetSection[]): LayoutFixtureSection[] {
  return sections.map((section) => ({
    id: section.id,
    ...(section.layout === undefined ? {} : { layout: section.layout }),
    fields: section.fields.map((field) => ({
      type: field.type,
      id: field.id,
      ...(field.layout === undefined ? {} : { layout: field.layout })
    }))
  }))
}

function editTables() {
  fireEvent.change(screen.getByLabelText('tables'), { target: { value: editedTablesText } })
}

function getLayoutFixture(name: string): LayoutFixture {
  const fixture = layoutFixtures.find((candidate) => candidate.name === name)
  if (!fixture) throw new Error(`layout fixture not found: ${name}`)
  return fixture
}

async function advanceAutosave(milliseconds = AUTOSAVE_DEBOUNCE_MS) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds)
  })
}

function selectOption(selectName: string, optionName: string) {
  const select = screen.getByRole('combobox', { name: selectName })
  fireEvent.click(select)
  fireEvent.click(screen.getByRole('option', { name: optionName }))
  return select
}

describe('TemplateEditorV3 autosave', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    mockedSaveTemplateDraft.mockImplementation(async (_templateId, _intent, payload) => ({
      template: { ...payload, draftRevision: payload.draftRevision + 1 }
    }))
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it('tables だけの編集を autosave payload に反映する', async () => {
    renderEditor()

    editTables()
    await advanceAutosave()

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    expect(mockedSaveTemplateDraft).toHaveBeenCalledWith(
      initialTemplate.templateId,
      'autosave',
      expect.objectContaining({ tables: editedTables })
    )
  })

  it('entity から編集状態を経た autosave でも layouts と defaultLayoutId を保持する', async () => {
    renderEditor()

    editTables()
    await advanceAutosave()

    // Test intent: buildEditorPayload の 2 段正規化がトップレベルの M-1 キーを落とす退行を検出する。
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2]).toMatchObject({
      layouts: initialTemplate.layouts,
      defaultLayoutId: initialTemplate.defaultLayoutId
    })
  })

  // Test intent: Select は表示ラベルだけを和訳し、保存語彙（value）は英語 enum のままという分離を固定する。
  // option の value を表示ラベルで置き換える退行は、ラベル文字列を見る既存 pin では検出できない。
  it('公開範囲は表示ラベルではなく英語 enum 値を保存する', async () => {
    renderEditor()

    selectOption('公開範囲', '公開')
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].visibility).toBe('public')
  })

  // Test intent: 日本語 label と保存値を分離し、BCDice の ID だけが payload に入ることを固定する。
  it('ゲームシステムは日本語ラベルではなく BCDice の ID を保存する', async () => {
    renderEditor()

    const select = screen.getByRole('combobox', { name: 'ゲームシステム' })
    fireEvent.change(select, { target: { value: 'Cthulhu' } })
    fireEvent.click(screen.getByRole('option', { name: 'クトゥルフ神話TRPG（Cthulhu）' }))
    await advanceAutosave()

    const savedGameSystemId = mockedSaveTemplateDraft.mock.calls[0]?.[2].gameSystemId
    expect(savedGameSystemId).toBe('Cthulhu')
    expect(savedGameSystemId).not.toBe('クトゥルフ神話TRPG')
  })

  it('一覧に無い既存 gameSystemId を表示し、別項目の autosave でも保持する', async () => {
    renderEditor({ ...initialTemplate, gameSystemId: 'coc7' })

    const select = screen.getByRole('combobox', { name: 'ゲームシステム' }) as HTMLInputElement
    expect(select.value).toBe('coc7（一覧に無い ID）')
    fireEvent.click(select)
    expect(screen.getByRole('option', { name: 'coc7（一覧に無い ID）' })).toBeTruthy()

    editTables()
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].gameSystemId).toBe('coc7')
  })

  it('端数処理は表示ラベルではなく英語 enum 値を保存する', async () => {
    // Test prerequisite: 既定の floor を選んでも state が変わらず autosave が起きないため、別の値から選び直す。
    renderEditor({ ...initialTemplate, settings: { rounding: 'round' } })

    selectOption('端数処理', '切り捨て')
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].settings.rounding).toBe('floor')
  })

  it('draft 更新後の template state を Immer auto-freeze で凍結する', () => {
    const reactModule = jest.requireActual<typeof import('react')>('react')
    const originalUseMemo = reactModule.useMemo
    let updatedTemplateState: object | undefined
    // Test intent: payload は再構築されるため、render が参照する実 state を既存の memo 境界で捕捉する。
    const useMemoSpy = jest.spyOn(reactModule, 'useMemo').mockImplementation(<T,>(
      factory: () => T,
      dependencies: DependencyList
    ): T => {
      const candidate = dependencies[1]
      if (typeof candidate === 'object' && candidate !== null && 'templateId' in candidate) {
        updatedTemplateState = candidate
      }
      return originalUseMemo(factory, dependencies)
    })

    try {
      const isolatedTemplate = JSON.parse(JSON.stringify(initialTemplate)) as CharacterSheetTemplateEntity
      renderEditor(isolatedTemplate)
      updatedTemplateState = undefined

      fireEvent.change(screen.getByLabelText('テンプレート名'), { target: { value: '凍結確認' } })

      expect(updatedTemplateState).toBeDefined()
      expect(Object.isFrozen(updatedTemplateState)).toBe(true)
    } finally {
      useMemoSpy.mockRestore()
    }
  })

  it.each(layoutFixtures)('$name を共有 fixture どおり autosave payload に正規化する', async ({ input, expected }) => {
    renderEditor({ ...initialTemplate, sections: toPersistableSections(input.sections) })

    editTables()
    await advanceAutosave()

    const persisted = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect(persisted).toBeDefined()
    expect(toLayoutFixtureSections(persisted!.sections)).toEqual(expected.sections)
  })

  it('section layout preset と columns を保存し、clear では対象 property を落とす', async () => {
    renderEditor()

    selectOption('レイアウトプリセット', '格子状')
    const columnsSelect = screen.getByRole('combobox', { name: 'グリッド列数' }) as HTMLInputElement
    expect(columnsSelect.value).toBe('')
    selectOption('グリッド列数', '3')
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.layout).toEqual({ preset: 'grid', columns: 3 })

    fireEvent.click(screen.getByLabelText('列設定を初期化'))
    expect(columnsSelect.value).toBe('')
    await advanceAutosave()
    // Test intent: editor state では columns を落とし、保存境界では既定値 2 へ正規化する。
    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.layout).toEqual({ preset: 'grid', columns: 2 })

    fireEvent.click(screen.getByLabelText('配置設定を初期化'))
    await advanceAutosave()

    const clearedSection = mockedSaveTemplateDraft.mock.calls[2]?.[2].sections[0]
    expect(clearedSection?.layout).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(clearedSection, 'layout')).toBe(false)
  })

  it('grid 選択時だけ columns と単純 field の span を表示する', () => {
    renderEditor()

    expect(screen.queryByRole('combobox', { name: 'グリッド列数' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: '表示幅' })).toBeNull()

    selectOption('レイアウトプリセット', '格子状')
    expect(screen.getByRole('combobox', { name: 'グリッド列数' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: '表示幅' })).toBeTruthy()

    selectOption('レイアウトプリセット', '表形式')
    expect(screen.queryByRole('combobox', { name: 'グリッド列数' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: '表示幅' })).toBeNull()

    selectOption('レイアウトプリセット', '縦一列')
    expect(screen.queryByRole('combobox', { name: 'グリッド列数' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: '表示幅' })).toBeNull()
  })

  it('track field には grid 内でも表示幅を表示しない', () => {
    renderEditor(
      templateWithSection({
        id: 'status',
        label: 'ステータス',
        layout: { preset: 'grid', columns: 2 },
        fields: [{ id: 'hp', uid: 'uid_hp', label: 'HP', type: 'track', max: 10, style: 'gauge' }]
      })
    )

    expect(screen.queryByRole('combobox', { name: '表示幅' })).toBeNull()
  })

  it('field span を保存し、clear 直後は未選択へ戻して payload では既定 1 に正規化する', async () => {
    renderEditor(
      templateWithSection({
        id: 'grid',
        label: 'grid',
        // Test prerequisite: span 3 が選択肢に出るのは columns 4 のときだけ（選択肢 = 1〜columns−1 ＋全幅）。
        layout: { preset: 'grid', columns: 4 },
        fields: [{ id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' }]
      })
    )
    const spanSelect = screen.getByRole('combobox', { name: '表示幅' }) as HTMLInputElement

    expect(spanSelect.value).toBe('')
    selectOption('表示幅', '3')
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]?.layout?.span).toBe(3)

    fireEvent.click(screen.getByLabelText('幅指定を初期化'))
    // Test intent: clear 時点の editor state と、保存境界での既定値具現化を別々に固定する。
    expect(spanSelect.value).toBe('')
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.fields[0]?.layout?.span).toBe(1)
  })

  it.each([
    ['columns 3', { preset: 'grid', columns: 3 }, ['1', '2', '全幅']],
    ['columns 未設定（実効 2）', { preset: 'grid' }, ['1', '全幅']]
  ] as Array<[string, SheetSection['layout'], string[]]>)(
    'grid %s の span 選択肢を 1〜columns−1 ＋全幅に絞る',
    (_caseName, layout, expectedOptions) => {
      renderEditor(
        templateWithSection({
          id: 'grid',
          label: 'grid',
          layout,
          fields: [{ id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' }]
        })
      )

      fireEvent.click(screen.getByRole('combobox', { name: '表示幅' }))

      expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(expectedOptions)
    }
  )

  it('preset のない legacy columns は grid 選択時に引き継ぐ', async () => {
    renderEditor(
      templateWithSection({
        id: 'legacy',
        label: 'legacy',
        layout: { columns: 3 },
        fields: [{ id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' }]
      })
    )

    selectOption('レイアウトプリセット', '格子状')

    expect((screen.getByRole('combobox', { name: 'グリッド列数' }) as HTMLInputElement).value).toBe('3')
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.layout).toEqual({ preset: 'grid', columns: 3 })
  })

  // Test intent: layout property の削除経路をクリアボタンだけに保つ（選択済み項目の再クリックは無効化）。
  it('選択済み preset の再クリックでは layout を消さない', async () => {
    renderEditor()

    const presetSelect = selectOption('レイアウトプリセット', '格子状') as HTMLInputElement
    selectOption('レイアウトプリセット', '格子状')

    expect(presetSelect.value).toBe('格子状')
    expect(screen.getByRole('combobox', { name: 'グリッド列数' })).toBeTruthy()
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.layout).toEqual({ preset: 'grid', columns: 2 })
  })

  it('preset キーのない legacy layout は preset を未選択表示にする', () => {
    renderEditor(
      templateWithSection({
        id: 'legacy',
        label: 'legacy',
        layout: { direction: 'row' },
        fields: [{ id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' }]
      })
    )

    expect((screen.getByRole('combobox', { name: 'レイアウトプリセット' }) as HTMLInputElement).value).toBe('')
  })

  it('保存成功後の再整形では autosave を再実行しない', async () => {
    renderEditor()

    editTables()
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
  })

  it('autosave の reject を表示し、tables の編集内容を保持する', async () => {
    const saveError = new Error('draft save failed')
    mockedSaveTemplateDraft.mockRejectedValue(saveError)
    renderEditor()

    editTables()
    await advanceAutosave()

    expect(screen.getByText(GENERIC_NETWORK_ERROR_MESSAGE)).toBeTruthy()
    expect(screen.getByText('保存されていません。再試行するか、編集を続けると自動保存を再開します。')).toBeTruthy()
    expect((screen.getByLabelText('tables') as HTMLTextAreaElement).value).toBe(editedTablesText)
  })

  it('保存失敗後は同じ内容を時間経過だけで再送しない', async () => {
    mockedSaveTemplateDraft.mockResolvedValueOnce({
      conflict: false,
      messages: ['一時的に保存できません'],
      retryable: true
    })
    renderEditor()

    editTables()
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 3)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
  })

  it('非正規化 grid の保存失敗後は時間経過だけで再送せず失敗表示を維持する', async () => {
    let resolveSave!: (result: Awaited<ReturnType<typeof saveTemplateDraft>>) => void
    mockedSaveTemplateDraft.mockImplementationOnce(
      () =>
        new Promise<Awaited<ReturnType<typeof saveTemplateDraft>>>((resolve) => {
          resolveSave = resolve
        })
    )
    const gridFixture = getLayoutFixture('canonical U14 grid')
    renderEditor({ ...initialTemplate, sections: toPersistableSections(gridFixture.input.sections) })

    editTables()
    await advanceAutosave()
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveSave({ conflict: false, messages: ['一時的に保存できません'], retryable: true })
    })
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 3)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    expect(screen.getByText('保存されていません。再試行するか、編集を続けると自動保存を再開します。')).toBeTruthy()
  })

  // 成功応答後の stale 突合も正規化 payload 基底であること。生 state 基底へ戻すと、
  // 非正規化 draft では偽 stale になり保存済み表示へ戻れなくなる。
  it('非正規化 grid の保存成功後は保存済みを表示し追加送信しない', async () => {
    let resolveSave!: (result: Awaited<ReturnType<typeof saveTemplateDraft>>) => void
    mockedSaveTemplateDraft.mockImplementationOnce(
      () =>
        new Promise<Awaited<ReturnType<typeof saveTemplateDraft>>>((resolve) => {
          resolveSave = resolve
        })
    )
    const gridFixture = getLayoutFixture('canonical U14 grid')
    renderEditor({ ...initialTemplate, sections: toPersistableSections(gridFixture.input.sections) })

    editTables()
    await advanceAutosave()
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const savedPayload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    if (!savedPayload) throw new Error('autosave payload was not captured')

    await act(async () => {
      resolveSave({ template: { ...savedPayload, draftRevision: savedPayload.draftRevision + 1 } })
    })
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 3)

    expect(screen.getByText('保存しました。')).toBeTruthy()
    expect(screen.queryByText('未保存の変更があります。autosave を待機中です。')).toBeNull()
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
  })

  it('local validation 失敗中は入力修正を案内し autosave 待機中と表示しない', async () => {
    renderEditor()

    fireEvent.change(screen.getByLabelText('tables'), { target: { value: '{' } })
    await advanceAutosave()

    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()
    expect(screen.getByText('入力を修正してください。修正すると自動保存を再開します。')).toBeTruthy()
    expect(screen.queryByText('未保存の変更があります。autosave を待機中です。')).toBeNull()
  })

  it('保存失敗中は待機案内を出さず、再編集後の autosave 成功で通常系へ戻す', async () => {
    mockedSaveTemplateDraft.mockResolvedValueOnce({
      conflict: false,
      messages: ['一時的に保存できません'],
      retryable: true
    })
    renderEditor()

    editTables()
    await advanceAutosave()

    expect(screen.getByText('保存されていません。再試行するか、編集を続けると自動保存を再開します。')).toBeTruthy()
    expect(screen.queryByText('未保存の変更があります。autosave を待機中です。')).toBeNull()

    fireEvent.change(screen.getByLabelText('tables'), { target: { value: reEditedTablesText } })

    expect(screen.getByText('未保存の変更があります。autosave を待機中です。')).toBeTruthy()
    expect(screen.queryByText('一時的に保存できません')).toBeNull()
    expect(screen.queryByText('検証エラー')).toBeNull()
    expect(screen.queryByRole('button', { name: '再試行' })).toBeNull()

    await advanceAutosave()

    expect(screen.getByText('保存しました。')).toBeTruthy()
    expect(screen.queryByText('保存されていません。再試行するか、編集を続けると自動保存を再開します。')).toBeNull()
  })

  it('template のない失敗応答後も再編集で autosave を再実行する', async () => {
    mockedSaveTemplateDraft.mockResolvedValueOnce({
      conflict: false,
      messages: ['保存に失敗しました'],
      retryable: true
    })
    renderEditor()

    editTables()
    await advanceAutosave()

    expect(screen.getByText('保存に失敗しました')).toBeTruthy()
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)

    fireEvent.change(screen.getByLabelText('tables'), { target: { value: reEditedTablesText } })
    await advanceAutosave()

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
  })

  it('retryable 失敗の内容へ戻すと失敗表示と再試行ボタンを復元する', async () => {
    mockedSaveTemplateDraft.mockResolvedValueOnce({
      conflict: false,
      messages: ['一時的に保存できません'],
      retryable: true
    })
    renderEditor()

    editTables()
    await advanceAutosave()
    fireEvent.change(screen.getByLabelText('tables'), { target: { value: reEditedTablesText } })
    expect(screen.queryByText('一時的に保存できません')).toBeNull()
    expect(screen.queryByRole('button', { name: '再試行' })).toBeNull()

    fireEvent.change(screen.getByLabelText('tables'), { target: { value: editedTablesText } })
    expect(screen.getByText('一時的に保存できません')).toBeTruthy()
    expect(screen.getByRole('button', { name: '再試行' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '再試行' }))
    })

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
    expect(mockedSaveTemplateDraft).toHaveBeenLastCalledWith(
      initialTemplate.templateId,
      'autosave',
      expect.objectContaining({ tables: editedTables })
    )
  })

  it('publish の retryable 失敗は publish intent のまま再試行する', async () => {
    mockedSaveTemplateDraft.mockResolvedValueOnce({
      conflict: false,
      messages: ['一時的に publish できません'],
      retryable: true
    })
    renderEditor()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '公開する' }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '再試行' }))
    })

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
    expect(mockedSaveTemplateDraft.mock.calls.map(([, intent]) => intent)).toEqual(['publish', 'publish'])
  })

  it('publish の部分成功は保存済みと失敗を併記し、更新後 revision で publish を再試行する', async () => {
    const updated = { ...initialTemplate, draftRevision: 2, updatedAt: '2026-08-06T01:00:00.000Z' }
    mockedSaveTemplateDraft.mockResolvedValueOnce({
      template: updated,
      messages: ['一時的に publish できません'],
      retryable: true
    })
    renderEditor()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '公開する' }))
    })

    expect(screen.getByText('保存しました。')).toBeTruthy()
    expect(screen.getByText('draftRevision 2 / schemaVersion 3')).toBeTruthy()
    expect(screen.getByText('一時的に publish できません')).toBeTruthy()
    expect(screen.getByRole('button', { name: '再試行' })).toBeTruthy()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '再試行' }))
    })

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
    expect(mockedSaveTemplateDraft.mock.calls.map(([, intent]) => intent)).toEqual(['publish', 'publish'])
    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].draftRevision).toBe(updated.draftRevision)
  })

  it.each([
    ['publish 連打', '公開する'],
    ['publish 中の保存押下', '保存']
  ])('%s は同一 tick に UI disabled を迂回しても送信を 1 回だけ開始する', async (_caseName, secondButtonName) => {
    let resolveSave!: (result: Awaited<ReturnType<typeof saveTemplateDraft>>) => void
    mockedSaveTemplateDraft.mockImplementationOnce(
      () =>
        new Promise<Awaited<ReturnType<typeof saveTemplateDraft>>>((resolve) => {
          resolveSave = resolve
        })
    )
    renderEditor()
    const publishButton = screen.getByRole('button', { name: '公開する' }) as HTMLButtonElement
    const secondButton = screen.getByRole('button', { name: secondButtonName }) as HTMLButtonElement

    act(() => {
      publishButton.click()
      secondButton.disabled = false
      secondButton.click()
    })

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    if (!payload) throw new Error('publish payload was not captured')
    await act(async () => {
      resolveSave({ template: { ...payload, draftRevision: payload.draftRevision + 1 } })
    })
  })

  it('全 intent の in-flight 中は保存と publish の両ボタンを無効化する', async () => {
    let resolveSave!: (result: Awaited<ReturnType<typeof saveTemplateDraft>>) => void
    mockedSaveTemplateDraft.mockImplementationOnce(
      () =>
        new Promise<Awaited<ReturnType<typeof saveTemplateDraft>>>((resolve) => {
          resolveSave = resolve
        })
    )
    renderEditor()

    fireEvent.click(screen.getByRole('button', { name: '公開する' }))

    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '公開する' }) as HTMLButtonElement).disabled).toBe(true)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    if (!payload) throw new Error('publish payload was not captured')
    await act(async () => {
      resolveSave({ template: { ...payload, draftRevision: payload.draftRevision + 1 } })
    })
  })

  it('422 の恒久エラーには再試行ボタンも再試行の案内も出さない', async () => {
    mockedSaveTemplateDraft.mockResolvedValueOnce({
      conflict: false,
      messages: ['入力値が不正です'],
      retryable: false
    })
    renderEditor()

    editTables()
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 3)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    expect(screen.getByText('入力値が不正です')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '再試行' })).toBeNull()
    expect(
      screen.getByText('保存されていません。エラー内容を修正して編集を続けると自動保存を再開します。')
    ).toBeTruthy()
    expect(screen.queryByText(/再試行するか/)).toBeNull()
    expect(screen.queryByText('未保存の変更があります。autosave を待機中です。')).toBeNull()
  })

  it('conflict 中の retryable 失敗は競合案内を置き換えない', async () => {
    mockedSaveTemplateDraft
      .mockResolvedValueOnce({ conflict: true, messages: ['draftRevision が競合しました'] })
      .mockResolvedValueOnce({
        conflict: false,
        messages: ['一時的に保存できません'],
        retryable: true
      })
    renderEditor()

    editTables()
    await advanceAutosave()
    expect(screen.getByText('他所で更新あり。再読み込みして最新の draft を確認してください。')).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
    expect(screen.getByText('一時的に保存できません')).toBeTruthy()
    expect(screen.getByText('他所で更新あり。再読み込みして最新の draft を確認してください。')).toBeTruthy()
    expect(screen.queryByText('保存されていません。再試行するか、編集を続けると自動保存を再開します。')).toBeNull()
    expect(screen.queryByRole('button', { name: '再試行' })).toBeNull()
    expect(screen.getByRole('button', { name: '再読み込み' })).toBeTruthy()
  })

  it('保存中の編集は並行送信せず、完了後に最新内容を autosave する', async () => {
    let resolveFirstSave!: (result: Awaited<ReturnType<typeof saveTemplateDraft>>) => void
    mockedSaveTemplateDraft.mockImplementationOnce(
      () =>
        new Promise<Awaited<ReturnType<typeof saveTemplateDraft>>>((resolve) => {
          resolveFirstSave = resolve
        })
    )
    renderEditor()

    editTables()
    await advanceAutosave()
    const firstPayload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    if (!firstPayload) throw new Error('first autosave payload was not captured')

    fireEvent.change(screen.getByLabelText('tables'), { target: { value: reEditedTablesText } })
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirstSave({ template: { ...firstPayload, draftRevision: firstPayload.draftRevision + 1 } })
    })
    await advanceAutosave()

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].tables).toEqual([{ id: 'luck', rows: [['02', '成功']] }])
  })
})

describe('TemplateEditorV3 validation tabs', () => {
  afterEach(cleanup)

  const validationErrorTemplate = templateWithSection({
    id: 'skills',
    label: '技能',
    fields: [{ id: 'skill', uid: 'uid_skill', label: '', type: 'scalar', valueType: 'number' }]
  })

  it('検証ボタン押下で検証結果タブへ自動切替する', () => {
    renderEditor(validationErrorTemplate)

    // Test intent: 非 active panel 内の文字列ではなく選択状態を測り、自動切替の欠落を検出する。
    // 既存の検証 14 ケースは keepMounted で panel が DOM に残るためタブ状態に依存せず通る。
    // 自動切替を検出できるのは、選択状態を測る pin（この it と、シートレイアウト編集から検証する it）だけ。
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    expect(screen.getByRole('tab', { name: '検証結果', selected: true })).toBeTruthy()
    expect(screen.getByText('検証エラー')).toBeTruthy()
  })

  it('初期表示では入力プレビューが active で検証 Alert を DOM に出さない', () => {
    renderEditor(validationErrorTemplate)

    expect(screen.getByRole('tab', { name: '入力プレビュー', selected: true })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '検証結果', selected: false })).toBeTruthy()
    expect(screen.queryByText('検証エラー')).toBeNull()
    expect(screen.queryByText('検証警告')).toBeNull()
  })

  it('検証後にプレビューへ戻っても検証結果を保持する', () => {
    renderEditor(validationErrorTemplate)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))
    expect(screen.getByText('検証エラー')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '入力プレビュー' }))
    expect(screen.getByRole('tab', { name: '入力プレビュー', selected: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '検証結果' }))

    expect(screen.getByRole('tab', { name: '検証結果', selected: true })).toBeTruthy()
    expect(screen.getByText('検証エラー')).toBeTruthy()
  })

  // Test intent: 保存失敗の詳細と手動再試行はタブの外（全幅領域）が所有する。
  // 非 active panel を除外する role クエリで測るため、再試行ボタンをタブ内へ戻すと赤になる。
  it('保存失敗中は入力プレビュータブが active のままでも再試行ボタンへ到達できる', async () => {
    // Test prerequisite: 再試行も失敗させ、押下が到達したことを送信回数と intent で確認できる状態にする。
    mockedSaveTemplateDraft.mockResolvedValue({
      conflict: false,
      messages: ['一時的に保存できません'],
      retryable: true
    })
    renderEditor()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })

    expect(screen.getByRole('tab', { name: '入力プレビュー', selected: true })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '再試行' }))
    })

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
    expect(mockedSaveTemplateDraft.mock.calls.map(([, intent]) => intent)).toEqual(['save', 'save'])
  })
})

describe('TemplateEditorV3 publish validation warnings', () => {
  afterEach(cleanup)

  it('engine の警告を配列順のまま error と分離して表示し、publish をブロックしない', () => {
    const warningTemplate: CharacterSheetTemplateEntity = {
      ...initialTemplate,
      sections: [
        { id: 'legacy', label: '旧レイアウト', fields: [], layout: { direction: 'row' } },
        {
          id: 'stack',
          label: '技能',
          layout: { preset: 'stack' },
          blocks: [{ id: 'combat', label: '戦闘' }],
          fields: [
            {
              id: 'value',
              uid: 'uid_value',
              label: '技能値',
              type: 'scalar',
              valueType: 'number',
              layout: { span: 2 }
            }
          ]
        }
      ]
    }
    const publishResult = validatePublishTemplate(toSheetTemplate(warningTemplate))
    const warningLines = [
      '[旧レイアウト] section layout without preset is ignored',
      '[旧レイアウト] section has no fields',
      '[技能 / 技能値] field layout span is ignored outside grid',
      '[技能 / ブロック 1 (戦闘)] declared block has no fields: combat'
    ]

    renderEditor(warningTemplate)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const warningAlert = screen.getByText('検証警告').closest('[role="alert"]')
    const alertText = warningAlert?.textContent ?? ''
    const renderedPositions = warningLines.map((line) => alertText.indexOf(line))
    expect(publishResult.ok).toBe(true)
    expect(publishResult.warnings.map(({ path }) => path)).toEqual([
      'sections.legacy.layout',
      'sections.legacy.fields',
      'stack.value.layout.span',
      'sections.stack.blocks.0'
    ])
    expect(publishResult.warnings.length).toBeGreaterThan(1)
    expect(renderedPositions.every((position) => position >= 0)).toBe(true)
    expect(renderedPositions).toEqual([...renderedPositions].sort((left, right) => left - right))
    expect(screen.queryByText('検証エラー')).toBeNull()
    expect((screen.getByRole('button', { name: '公開する' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('engine の警告がゼロなら警告 Alert を表示しない', () => {
    const publishResult = validatePublishTemplate(toSheetTemplate(initialTemplate))

    renderEditor()
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    expect(publishResult.warnings).toEqual([])
    expect(screen.queryByText('検証警告')).toBeNull()
  })
})

describe('TemplateEditorV3 publish validation issue locations', () => {
  afterEach(cleanup)

  const field = {
    id: 'skill',
    uid: 'uid_skill',
    label: '技能値',
    type: 'scalar',
    valueType: 'number'
  } satisfies SheetField

  const cases: Array<{
    name: string
    template: CharacterSheetTemplateEntity
    expectedPath: string
    expectedLocation: string
  }> = [
    {
      name: 'blocks の意味検証 id path',
      template: templateWithSection({
        id: 'skills',
        label: '技能',
        blocks: [{ id: 'Bad', label: '戦闘' }],
        fields: [{ ...field, blockId: 'Bad' }]
      }),
      expectedPath: 'sections.skills.blocks.0.id',
      expectedLocation: '技能 / ブロック 1 (戦闘)'
    },
    {
      name: 'pools の意味検証 id path',
      template: templateWithSection({
        id: 'skills',
        label: '技能',
        pools: [{ id: 'career', label: '職業ポイント', total: 100, partsKey: 'career' }],
        fields: [field]
      }),
      expectedPath: 'sections.skills.pools.0.partsKey',
      expectedLocation: '技能 / プール 1 (職業ポイント)'
    },
    {
      name: 'field label の Zod index path',
      template: templateWithSection({
        id: 'skills',
        label: '技能',
        fields: [{ ...field, label: '' }]
      }),
      expectedPath: 'sections.0.fields.0.label',
      expectedLocation: '技能 / skill'
    },
    {
      name: 'partsKeys の意味検証 field path',
      template: templateWithSection({
        id: 'skills',
        label: '技能',
        fields: [
          {
            ...field,
            partsKeys: [
              { id: 'career', label: '職業' },
              { id: 'career', label: '趣味' }
            ]
          }
        ]
      }),
      expectedPath: 'skills.skill.partsKeys.1.id',
      expectedLocation: '技能 / 技能値 / パーツキー 2'
    },
    {
      name: '解決不能 path',
      template: {
        ...templateWithSection({ id: 'skills', label: '技能', fields: [field] }),
        settings: { rounding: 'nearest' } as unknown as CharacterSheetTemplateEntity['settings']
      },
      expectedPath: 'settings.rounding',
      expectedLocation: 'settings.rounding'
    }
  ]

  const missingLabelCases: Array<{
    name: string
    template: CharacterSheetTemplateEntity
    expectedPath: string
    expectedLocation: string
  }> = [
    {
      name: 'section',
      template: templateWithSection({ id: 'skills', fields: [field] } as unknown as SheetSection),
      expectedPath: 'sections.0.label',
      expectedLocation: 'skills'
    },
    {
      name: 'field',
      template: templateWithSection({
        id: 'skills',
        label: '技能',
        fields: [
          { id: 'skill', uid: 'uid_skill', type: 'scalar', valueType: 'number' } as unknown as SheetField
        ]
      }),
      expectedPath: 'sections.0.fields.0.label',
      expectedLocation: 'sections.0.fields.0.label'
    },
    {
      name: 'block',
      template: templateWithSection({
        id: 'skills',
        label: '技能',
        blocks: [{ id: 'combat' }],
        fields: [{ ...field, blockId: 'combat' }]
      } as unknown as SheetSection),
      expectedPath: 'sections.0.blocks.0.label',
      expectedLocation: '技能 / ブロック 1 (combat)'
    }
  ]

  it.each(cases)('$name を validator 実出力から位置表示する', ({ template, expectedPath, expectedLocation }) => {
    const publishResult = validatePublishTemplate(toSheetTemplate(template))
    const publishIssue = publishResult.issues.find((issue) => issue.path === expectedPath)

    expect(publishIssue).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(within(errorAlert as HTMLElement).getByText(`[${expectedLocation}] ${publishIssue!.message}`)).toBeTruthy()
  })

  it.each(missingLabelCases)('$name label が欠落しても id または raw path で位置表示する', ({
    template,
    expectedPath,
    expectedLocation
  }) => {
    const publishResult = validatePublishTemplate(toSheetTemplate(template))
    const publishIssue = publishResult.issues.find((issue) => issue.path === expectedPath)

    expect(publishIssue).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(within(errorAlert as HTMLElement).getByText(`[${expectedLocation}] ${publishIssue!.message}`)).toBeTruthy()
  })

  it('数字 section id と同じ index が解決可能なら raw path に fallback する', () => {
    const template: CharacterSheetTemplateEntity = {
      ...initialTemplate,
      sections: [
        {
          id: 'other',
          label: '別セクション',
          blocks: [{ id: 'other_block', label: '別ブロック' }],
          fields: [
            {
              id: 'other_field',
              uid: 'uid_other_field',
              label: '別フィールド',
              type: 'scalar',
              valueType: 'number',
              blockId: 'other_block'
            }
          ]
        },
        {
          id: '0',
          label: '数字IDセクション',
          blocks: [{ id: 'Bad', label: '数字IDブロック' }],
          fields: [
            {
              id: 'skill',
              uid: 'uid_skill_numeric',
              label: '技能値',
              type: 'scalar',
              valueType: 'number',
              blockId: 'Bad'
            }
          ]
        }
      ]
    }
    const publishResult = validatePublishTemplate(toSheetTemplate(template))
    const publishIssue = publishResult.issues.find((issue) => issue.path === 'sections.0.blocks.0.id')

    expect(publishIssue).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(
      within(errorAlert as HTMLElement).getByText(`[sections.0.blocks.0.id] ${publishIssue!.message}`)
    ).toBeTruthy()
  })

  it('sections id の canonical field と wrapper section が衝突したら raw path に fallback する', () => {
    const template: CharacterSheetTemplateEntity = {
      ...initialTemplate,
      sections: [
        {
          id: 'sections',
          label: '本来のセクション',
          layout: { preset: 'stack' },
          fields: [
            {
              id: 'target',
              uid: 'uid_sections_target',
              label: '本来のフィールド',
              type: 'scalar',
              valueType: 'number',
              layout: { span: 2 }
            }
          ]
        },
        {
          id: 'target',
          label: '衝突先セクション',
          fields: [
            {
              id: 'other',
              uid: 'uid_target_other',
              label: '別フィールド',
              type: 'scalar',
              valueType: 'number'
            }
          ]
        }
      ]
    }
    const publishResult = validatePublishTemplate(toSheetTemplate(template))
    const publishWarning = publishResult.warnings.find((warning) => warning.path === 'sections.target.layout.span')

    expect(publishWarning).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const warningAlert = screen.getByText('検証警告').closest('[role="alert"]')
    expect(warningAlert).not.toBeNull()
    expect(
      within(warningAlert as HTMLElement).getByText(`[sections.target.layout.span] ${publishWarning!.message}`)
    ).toBeTruthy()
  })

  it('list itemField の standalone roll issue を nested field まで位置表示する', () => {
    const template = templateWithSection({
      id: 'main',
      label: 'メイン',
      fields: [
        {
          id: 'items',
          uid: 'uid_items',
          label: '所持品',
          type: 'list',
          itemFields: [
            {
              id: 'broken',
              uid: 'uid_items_broken',
              label: '壊れたロール',
              type: 'roll',
              notation: 'not-a-roll'
            }
          ]
        }
      ]
    })
    const standaloneIssues = validateStandaloneRollNotations(toSheetTemplate(template))
    const standaloneIssue = standaloneIssues.find((issue) => issue.path === 'main.items.broken.notation')

    expect(standaloneIssue).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(
      within(errorAlert as HTMLElement).getByText(`[メイン / 所持品 / 壊れたロール] ${standaloneIssue!.message}`)
    ).toBeTruthy()
  })

  it('track の不正な rollOnCreate notation を section と field の位置つきで表示する', () => {
    const template = templateWithSection({
      id: 'status',
      label: 'ステータス',
      fields: [
        {
          id: 'hp',
          uid: 'uid_hp',
          label: 'HP',
          type: 'track',
          max: 10,
          style: 'gauge',
          rollOnCreate: { notation: '1d20+{parameter.con}' }
        }
      ]
    })
    const publishResult = validatePublishTemplate(toSheetTemplate(template))
    const publishIssue = publishResult.issues.find(
      (issue) => issue.path === 'status.hp.rollOnCreate.notation'
    )

    expect(publishIssue).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(
      within(errorAlert as HTMLElement).getByText(`[ステータス / HP] ${publishIssue!.message}`)
    ).toBeTruthy()
  })

  it('relation attr の partsKeys issue を nested field と index まで位置表示する', () => {
    const template = templateWithSection({
      id: 'main',
      label: 'メイン',
      fields: [
        {
          id: 'owner',
          uid: 'uid_owner',
          label: '所有者',
          type: 'relation',
          attrs: [
            {
              id: 'luck',
              uid: 'uid_owner_luck',
              label: '幸運',
              type: 'scalar',
              valueType: 'number',
              partsKeys: [
                { id: 'career', label: '職業' },
                { id: 'career', label: '趣味' }
              ]
            }
          ]
        }
      ]
    })
    const publishResult = validatePublishTemplate(toSheetTemplate(template))
    const publishIssue = publishResult.issues.find((issue) => issue.path === 'main.owner.luck.partsKeys.1.id')

    expect(publishIssue).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(
      within(errorAlert as HTMLElement).getByText(
        `[メイン / 所有者 / 幸運 / パーツキー 2] ${publishIssue!.message}`
      )
    ).toBeTruthy()
  })

  it('空白だけの block label は block id へ fallback する', () => {
    const template = templateWithSection({
      id: 'skills',
      label: '技能',
      blocks: [{ id: 'combat', label: '   ' }],
      fields: [{ ...field, blockId: 'combat' }]
    })
    const publishResult = validatePublishTemplate(toSheetTemplate(template))
    const publishIssue = publishResult.issues.find((issue) => issue.path === 'sections.0.blocks.0.label')

    expect(publishIssue).toBeDefined()
    renderEditor(template)
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(
      within(errorAlert as HTMLElement).getByText(`[技能 / ブロック 1 (combat)] ${publishIssue!.message}`)
    ).toBeTruthy()
  })
})

describe('TemplateEditorV3 field annotations', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    mockedSaveTemplateDraft.mockImplementation(async (_templateId, _intent, payload) => ({
      template: { ...payload, draftRevision: payload.draftRevision + 1 }
    }))
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it.each(blockIdFieldCases)('%s field の blockId を set/clear する', async (_fieldType, field) => {
    renderEditor(
      templateWithSection({
        id: 'test',
        label: 'test',
        blocks: [{ id: 'combat', label: '戦闘' }],
        fields: [field]
      })
    )

    fireEvent.change(screen.getByRole('combobox', { name: 'ブロック ID' }), { target: { value: 'combat' } })
    await advanceAutosave()

    const setField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(setField?.blockId).toBe('combat')

    fireEvent.change(screen.getByRole('combobox', { name: 'ブロック ID' }), { target: { value: '' } })
    await advanceAutosave()

    const clearedField = mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.fields[0]
    expect(clearedField?.blockId).toBeUndefined()
    expect(JSON.stringify(clearedField)).not.toContain('blockId')
  })

  it('blockId 候補は field が属する section の block id のみにする', () => {
    renderEditor({
      ...initialTemplate,
      sections: [
        {
          id: 'first',
          label: 'first',
          blocks: [
            { id: 'combat', label: '戦闘' },
            { id: 'social', label: '交渉' }
          ],
          fields: [{ id: 'first_field', uid: 'uid_first', label: 'first field', type: 'scalar', valueType: 'text' }]
        },
        {
          id: 'second',
          label: 'second',
          blocks: [{ id: 'foreign', label: '別セクション' }],
          fields: [{ id: 'second_field', uid: 'uid_second', label: 'second field', type: 'scalar', valueType: 'text' }]
        }
      ]
    })

    fireEvent.focus(screen.getByRole('combobox', { name: 'ブロック ID' }))
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['combat', 'social'])
    expect(screen.queryByRole('option', { name: 'foreign' })).toBeNull()
  })

  it('section タブ切替時に field 詳細を閉じ、元のタブへ戻ると復元する', () => {
    renderEditor({
      ...initialTemplate,
      sections: [
        {
          id: 'first',
          label: 'first',
          fields: [{ id: 'first_field', uid: 'uid_first', label: 'first field', type: 'scalar', valueType: 'text' }]
        },
        {
          id: 'second',
          label: 'second',
          fields: [{ id: 'second_field', uid: 'uid_second', label: 'second field', type: 'scalar', valueType: 'text' }]
        }
      ]
    })

    expect(screen.getByText('フィールド詳細')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('tab', { name: 'second' })[0]!)
    expect(screen.queryByText('フィールド詳細')).toBeNull()
    fireEvent.click(screen.getAllByRole('tab', { name: 'first' })[0]!)
    expect(screen.getByText('フィールド詳細')).toBeTruthy()
    expect(screen.getByDisplayValue('first_field')).toBeTruthy()
  })

  it('number scalar の max を number/formula で set/clear する', async () => {
    renderEditor(
      templateWithField({ id: 'score', uid: 'uid_score', label: 'score', type: 'scalar', valueType: 'number' })
    )

    fireEvent.change(screen.getByLabelText('上限'), { target: { value: '99' } })
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]).toMatchObject({ max: 99 })

    fireEvent.click(screen.getByRole('radio', { name: '式' }))
    fireEvent.change(screen.getByLabelText('上限の式'), { target: { value: '{ability.edu}' } })
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.fields[0]).toMatchObject({
      max: { formula: '{ability.edu}' }
    })

    fireEvent.click(screen.getByRole('radio', { name: '数値' }))
    await advanceAutosave()
    const clearedField = mockedSaveTemplateDraft.mock.calls[2]?.[2].sections[0]?.fields[0]
    expect((clearedField as { max?: unknown }).max).toBeUndefined()
    expect(JSON.stringify(clearedField)).not.toContain('max')
  })

  it('型 Select から track を選ぶと検証通過形の track field を作る', async () => {
    renderEditor(templateWithSection({ id: 'status', label: 'ステータス', fields: [] }))

    fireEvent.click(screen.getByRole('combobox', { name: '型' }))
    expect(screen.getByRole('option', { name: 'トラック' })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: 'トラック' }))
    fireEvent.click(screen.getByRole('button', { name: 'フィールド追加' }))
    await advanceAutosave()

    const createdField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(createdField).toMatchObject({
      id: 'track',
      label: 'track',
      type: 'track',
      max: 10,
      style: 'gauge'
    })
    expect(createdField?.type).not.toBe('scalar')
  })

  it('track 詳細で max/min/style/rollOnCreate を編集し、非公開 annotation を保持する', async () => {
    renderEditor(
      templateWithField({
        id: 'hp',
        uid: 'uid_hp',
        label: 'HP',
        type: 'track',
        min: 1,
        max: 10,
        style: 'gauge',
        rollOnCreate: { notation: '1d20' },
        thresholds: [{ at: 2, label: '瀕死' }],
        resetOn: 'rest',
        resetTo: 'max'
      })
    )

    expect(screen.getByLabelText('上限の入力方式')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('上限'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('下限'), { target: { value: '' } })
    selectOption('スタイル', 'チェックボックス')
    fireEvent.change(screen.getByLabelText('作成時ロール記法'), { target: { value: '' } })
    await advanceAutosave()

    const clearedConstraints = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(clearedConstraints).toMatchObject({
      type: 'track',
      max: 0,
      style: 'checkboxes',
      thresholds: [{ at: 2, label: '瀕死' }],
      resetOn: 'rest',
      resetTo: 'max'
    })
    expect((clearedConstraints as { min?: unknown }).min).toBeUndefined()
    expect(JSON.stringify(clearedConstraints)).not.toContain('"min"')
    expect((clearedConstraints as { rollOnCreate?: unknown }).rollOnCreate).toBeUndefined()
    expect(JSON.stringify(clearedConstraints)).not.toContain('rollOnCreate')

    fireEvent.change(screen.getByLabelText('作成時ロール記法'), { target: { value: '1d20+10' } })
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.fields[0]).toMatchObject({
      type: 'track',
      rollOnCreate: { notation: '1d20+10' }
    })
  })

  it('track の resource role に複数の delta を省略せず保存する', async () => {
    renderEditor(
      templateWithField({
        id: 'hp',
        uid: 'uid_hp',
        label: 'HP',
        type: 'track',
        max: 10,
        style: 'gauge'
      })
    )

    fireEvent.click(screen.getByRole('button', { name: '増減量追加' }))
    fireEvent.click(screen.getByRole('button', { name: '増減量追加' }))
    fireEvent.change(screen.getByLabelText('増減量 1'), { target: { value: '-2' } })
    fireEvent.change(screen.getByLabelText('増減量 2'), { target: { value: '3' } })
    await advanceAutosave()

    const savedField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(savedField?.role).toEqual({ kind: 'resource', deltas: [-2, 3] })
  })

  it('track の resource delta を全行削除すると role property を落とす', async () => {
    renderEditor(
      templateWithField({
        id: 'hp',
        uid: 'uid_hp',
        label: 'HP',
        type: 'track',
        max: 10,
        style: 'gauge',
        role: { kind: 'resource', deltas: [-1, 1] }
      })
    )

    fireEvent.click(screen.getByRole('button', { name: '増減量 1 を削除' }))
    fireEvent.click(screen.getByRole('button', { name: '増減量 1 を削除' }))
    await advanceAutosave()

    const savedField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(savedField?.role).toBeUndefined()
    expect(JSON.stringify(savedField)).not.toContain('"role"')
  })

  it('delta 0 は独自に拒否せず publish 検証の deltas 契約違反として表示する', () => {
    const trackField = {
      id: 'hp',
      uid: 'uid_hp',
      label: 'HP',
      type: 'track',
      max: 10,
      style: 'gauge',
      role: { kind: 'resource', deltas: [-1] }
    } satisfies SheetField
    const invalidTemplate = templateWithField({ ...trackField, role: { kind: 'resource', deltas: [0] } })
    const publishIssue = validatePublishTemplate(toSheetTemplate(invalidTemplate)).issues.find(
      (issue) => issue.path === 'sections.0.fields.0.role.deltas.0'
    )

    expect(publishIssue).toBeDefined()
    renderEditor(templateWithField(trackField))
    fireEvent.change(screen.getByLabelText('増減量 1'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    const errorAlert = screen.getByText('検証エラー').closest('[role="alert"]')
    expect(errorAlert).not.toBeNull()
    expect(within(errorAlert as HTMLElement).getByText(`[test / HP] ${publishIssue!.message}`)).toBeTruthy()
  })

  it('track の non-resource role は他項目の編集と autosave でも保持する', async () => {
    const role = { kind: 'rollable', notation: '1d100', group: '技能' } as const
    renderEditor(
      templateWithField({
        id: 'hp',
        uid: 'uid_hp',
        label: 'HP',
        type: 'track',
        max: 10,
        style: 'gauge',
        role
      })
    )

    expect(screen.getByText(/このトラックには rollable role が設定されています/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '増減量追加' })).toBeNull()
    expect(screen.queryByLabelText('増減量 1')).toBeNull()

    fireEvent.change(screen.getByLabelText('表示名'), { target: { value: 'HP 上限' } })
    fireEvent.change(screen.getByLabelText('上限'), { target: { value: '20' } })
    await advanceAutosave()

    const savedField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(savedField).toMatchObject({ label: 'HP 上限', max: 20, role })
  })

  it('track の non-resource role は明示ボタンを押した時だけ resource role へ置き換える', async () => {
    renderEditor(
      templateWithField({
        id: 'hp',
        uid: 'uid_hp',
        label: 'HP',
        type: 'track',
        max: 10,
        style: 'gauge',
        role: { kind: 'rollable', notation: '1d100', group: '技能' }
      })
    )

    expect(screen.queryByRole('button', { name: '増減量追加' })).toBeNull()
    expect(screen.queryByLabelText('増減量 1')).toBeNull()
    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'resource role へ置き換える' }))
    expect((screen.getByLabelText('増減量 1') as HTMLInputElement).value).toBe('-1')
    await advanceAutosave()

    const savedField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(savedField?.role).toEqual({ kind: 'resource', deltas: [-1] })
  })

  it.each([
    ['空文字', ''],
    ['符号だけ', '-'],
    ['小数入力途中', '1.']
  ])('delta の%sは blur 後に確定済みの表示と保存値へ戻す', async (_caseName, draftValue) => {
    renderEditor(
      templateWithField({
        id: 'hp',
        uid: 'uid_hp',
        label: 'HP',
        type: 'track',
        max: 10,
        style: 'gauge',
        role: { kind: 'resource', deltas: [-1] }
      })
    )

    fireEvent.change(screen.getByLabelText('表示名'), { target: { value: 'HP 更新' } })
    const deltaInput = screen.getByLabelText('増減量 1') as HTMLInputElement
    fireEvent.change(deltaInput, { target: { value: draftValue } })
    fireEvent.blur(deltaInput)

    expect(deltaInput.value).toBe('-1')
    await advanceAutosave()

    const savedField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(savedField?.role).toEqual({ kind: 'resource', deltas: [-1] })
    const savedDelta = savedField?.role?.kind === 'resource' ? savedField.role.deltas[0] : undefined
    expect(deltaInput.value).toBe(String(savedDelta))
  })

  it('rollable role 付き field の label 編集で既存 role を保持する', async () => {
    const role = { kind: 'rollable', notation: '1d100', group: '技能' } as const
    renderEditor(
      templateWithField({
        id: 'luck',
        uid: 'uid_luck',
        label: '幸運',
        type: 'scalar',
        valueType: 'number',
        role
      })
    )

    fireEvent.change(screen.getByLabelText('表示名'), { target: { value: '幸運値' } })
    await advanceAutosave()

    const savedField = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]
    expect(savedField?.label).toBe('幸運値')
    expect(savedField?.role).toEqual(role)
  })

  it('非 required の formula を空にしても入力欄を維持し、式を打ち直せる', async () => {
    renderEditor(
      templateWithField({
        id: 'score',
        uid: 'uid_score',
        label: 'score',
        type: 'scalar',
        valueType: 'number',
        max: { formula: '{ability.edu}' }
      })
    )

    fireEvent.change(screen.getByLabelText('上限の式'), { target: { value: '' } })
    expect(screen.getByLabelText('上限の式')).toBeTruthy()
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]).toMatchObject({
      max: { formula: '' }
    })

    fireEvent.change(screen.getByLabelText('上限の式'), { target: { value: '{ability.dex} * 2' } })
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.fields[0]).toMatchObject({
      max: { formula: '{ability.dex} * 2' }
    })
  })

  it.each([
    ['text scalar', { id: 'text', uid: 'uid_text', label: 'text', type: 'scalar', valueType: 'text' }],
    ['computed', { id: 'computed', uid: 'uid_computed', label: 'computed', type: 'computed', resultType: 'number', formula: '0' }]
  ] as Array<[string, SheetField]>)('%s には max/partsKeys を表示しない', (_fieldType, field) => {
    renderEditor(templateWithField(field))

    expect(screen.queryByLabelText('上限')).toBeNull()
    expect(screen.queryByText('パーツキー')).toBeNull()
  })

  it('partsKeys の id/label 行を追加・編集し、最終行の削除で property を落とす', async () => {
    renderEditor(
      templateWithField({ id: 'score', uid: 'uid_score', label: 'score', type: 'scalar', valueType: 'number' })
    )

    fireEvent.click(screen.getByRole('button', { name: 'パーツキー追加' }))
    fireEvent.change(screen.getByLabelText('パーツキー 1 の id'), { target: { value: 'career' } })
    fireEvent.change(screen.getByLabelText('パーツキー 1 の表示名'), { target: { value: '職業' } })
    expect(screen.queryByLabelText('パーツキー 1 の式')).toBeNull()
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]).toMatchObject({
      partsKeys: [{ id: 'career', label: '職業' }]
    })

    fireEvent.click(screen.getByRole('button', { name: 'パーツキー 1 を削除' }))
    await advanceAutosave()

    const clearedField = mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.fields[0]
    expect((clearedField as { partsKeys?: unknown }).partsKeys).toBeUndefined()
    expect(JSON.stringify(clearedField)).not.toContain('partsKeys')
  })

  it('parts:true の number scalar では partsKeys 編集を無効化する', () => {
    renderEditor(
      templateWithField({
        id: 'score',
        uid: 'uid_score',
        label: 'score',
        type: 'scalar',
        valueType: 'number',
        parts: true
      })
    )

    expect(screen.getByText('parts:true と partsKeys は併存できないため、partsKeys の編集を無効化しています。')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'パーツキー追加' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('number scalar の作成時ロール記法を宣言し、空にすると宣言ごと落とす', async () => {
    renderEditor(
      templateWithField({ id: 'con', uid: 'uid_con', label: 'CON', type: 'scalar', valueType: 'number' })
    )

    fireEvent.change(screen.getByLabelText('作成時ロール記法'), { target: { value: '3d6*5' } })
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]).toMatchObject({
      type: 'scalar',
      valueType: 'number',
      rollOnCreate: { notation: '3d6*5' }
    })

    fireEvent.change(screen.getByLabelText('作成時ロール記法'), { target: { value: '' } })
    await advanceAutosave()

    const clearedField = mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.fields[0]
    expect((clearedField as { rollOnCreate?: unknown }).rollOnCreate).toBeUndefined()
    expect(JSON.stringify(clearedField)).not.toContain('rollOnCreate')
  })

  // Test intent: 記法欄が rollOnCreate を作り直すと、updateField の Object.assign で宣言済みの行き先が消える。
  // publish は宣言済み partsKey を指す行き先を受理する（sheet-engine publish.spec.ts の
  // 'accepts a scalar creation roll targeting a declared parts key'）ので、API / seed 由来の
  // テンプレートを開いて記法を打ち直すと出目の行き先が parts.rolled から base へ黙って移る。
  it('partsKey を宣言した number scalar の記法を打ち直しても partsKey を保持する', async () => {
    renderEditor(
      templateWithField({
        id: 'con',
        uid: 'uid_con',
        label: 'CON',
        type: 'scalar',
        valueType: 'number',
        partsKeys: [{ id: 'rolled', label: '出目' }],
        rollOnCreate: { notation: '3d6*5', partsKey: 'rolled' }
      })
    )

    fireEvent.change(screen.getByLabelText('作成時ロール記法'), { target: { value: '3d6*5+6' } })
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.fields[0]).toMatchObject({
      rollOnCreate: { notation: '3d6*5+6', partsKey: 'rolled' }
    })
  })

  // Test intent: publish が scalar の rollOnCreate を受理するのは number だけなので
  // （sheet-engine の publish.ts / validateScalarRollOnCreate）、他の valueType では宣言させない。
  it.each([
    ['text', { id: 'memo', uid: 'uid_memo', label: 'memo', type: 'scalar', valueType: 'text' }],
    ['select', { id: 'job', uid: 'uid_job', label: 'job', type: 'scalar', valueType: 'select', options: [] }]
  ] as Array<[string, SheetField]>)('%s scalar には作成時ロール記法を表示しない', (_valueType, field) => {
    renderEditor(templateWithField(field))

    expect(screen.queryByLabelText('作成時ロール記法')).toBeNull()
  })
})

describe('TemplateEditorV3 rollOnCreate preview', () => {
  afterEach(() => {
    cleanup()
    if (nativeFetch === undefined) {
      Reflect.deleteProperty(globalThis, 'fetch')
    } else {
      globalThis.fetch = nativeFetch
    }
  })

  // scalar / track は同一の入力欄を共有するので、以下の観点を両型で走らせて片型だけの退行を捕まえる。
  // scalar を valueType: 'number' 固定にするのは、publish が number 以外の scalar 宣言を受理せず
  // （sheet-engine の publish.ts / validateScalarRollOnCreate）入力欄自体が出ないため。
  function renderRollOnCreateEditor(fieldType: 'scalar' | 'track', notation?: string, gameSystemId?: string) {
    const declaration = notation === undefined ? {} : { rollOnCreate: { notation } }
    const field: SheetField =
      fieldType === 'scalar'
        ? { id: 'con', uid: 'uid_con', label: 'CON', type: 'scalar', valueType: 'number', ...declaration }
        : { id: 'hp', uid: 'uid_hp', label: 'HP', type: 'track', max: 10, style: 'gauge', ...declaration }
    const template = templateWithField(field)
    renderEditor(gameSystemId ? { ...template, gameSystemId } : template)
  }

  describe.each(['scalar', 'track'] as const)('%s field', (fieldType) => {
    const renderFieldEditor = (notation?: string, gameSystemId?: string) =>
      renderRollOnCreateEditor(fieldType, notation, gameSystemId)

    it('notation を POST し、details を結果として表示する', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        json: async () => ({ total: 55, details: '(3D6*5) ＞ 11[2,4,5]*5 ＞ 55' })
      } as Response)
      globalThis.fetch = fetchMock
      renderFieldEditor('3d6*5')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '試しロール' }))
      })

      expect(await screen.findByText('結果: (3D6*5) ＞ 11[2,4,5]*5 ＞ 55')).toBeTruthy()
      expect(fetchMock).toHaveBeenCalledWith('/templates/dice-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notation: '3d6*5' })
      })
    })

    it('template.gameSystemId を試しロール request に渡す', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        json: async () => ({ total: 55, details: '(3D6*5) ＞ 11[2,4,5]*5 ＞ 55' })
      } as Response)
      globalThis.fetch = fetchMock
      renderFieldEditor('3d6*5', 'Cthulhu7th')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '試しロール' }))
      })

      expect(fetchMock).toHaveBeenCalledWith('/templates/dice-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notation: '3d6*5', gameSystemId: 'Cthulhu7th' })
      })
    })

    it('ロール後に notation を変更すると旧結果を消す', async () => {
      globalThis.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ total: 6, details: '(1D6) ＞ 6' })
      } as Response)
      renderFieldEditor('1d6')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '試しロール' }))
      })
      expect(await screen.findByText('結果: (1D6) ＞ 6')).toBeTruthy()

      fireEvent.change(screen.getByRole('textbox', { name: '作成時ロール記法' }), {
        target: { value: '2d6' }
      })

      expect(screen.queryByText('結果: (1D6) ＞ 6')).toBeNull()
    })

    it('notation を空にして rollOnCreate を削除すると旧結果を消す', async () => {
      globalThis.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ total: 6, details: '(1D6) ＞ 6' })
      } as Response)
      renderFieldEditor('1d6')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '試しロール' }))
      })
      expect(await screen.findByText('結果: (1D6) ＞ 6')).toBeTruthy()

      fireEvent.change(screen.getByRole('textbox', { name: '作成時ロール記法' }), {
        target: { value: '' }
      })

      expect(screen.queryByText('結果: (1D6) ＞ 6')).toBeNull()
      expect((screen.getByRole('button', { name: '試しロール' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('試しロール実行中は notation 入力を無効化する', async () => {
      let resolveFetch!: (response: Response) => void
      globalThis.fetch = jest.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        })
      )
      renderFieldEditor('1d6')
      const notationInput = screen.getByRole('textbox', {
        name: '作成時ロール記法'
      }) as HTMLInputElement

      fireEvent.click(screen.getByRole('button', { name: '試しロール' }))

      expect(notationInput.disabled).toBe(true)

      await act(async () => {
        resolveFetch({ json: async () => ({ total: 6, details: '(1D6) ＞ 6' }) } as Response)
      })
    })

    it('不正 notation はサーバーへ送らず最初の検証 message を表示する', () => {
      const fetchMock = jest.fn()
      globalThis.fetch = fetchMock
      renderFieldEditor('abc')

      fireEvent.click(screen.getByRole('button', { name: '試しロール' }))

      expect(fetchMock).not.toHaveBeenCalled()
      const alert = screen.getByText('invalid standalone roll expression').closest('[role="alert"]')
      expect(alert).not.toBeNull()
    })

    it('notation が空なら試しロールを無効化する', () => {
      renderFieldEditor()

      expect((screen.getByRole('button', { name: '試しロール' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('429 応答は分類済みエラーメッセージを表示する', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        json: async () => ({ status: 429, messages: ['dice preview rate limit exceeded'] })
      } as Response)
      globalThis.fetch = fetchMock
      renderFieldEditor('1d6')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '試しロール' }))
      })

      const alert = screen
        .getByText(
          'ロール回数の上限に達しました。少し待ってから再試行してください。 dice preview rate limit exceeded'
        )
        .closest('[role="alert"]')
      expect(alert).not.toBeNull()
      expect((alert as HTMLElement).textContent).toContain(
        'ロール回数の上限に達しました。少し待ってから再試行してください。'
      )
      expect((alert as HTMLElement).textContent).toContain('dice preview rate limit exceeded')
    })

    it('legacy total は表示せず、評価値を含む details だけを表示する', async () => {
      globalThis.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ total: 987654321, details: '(3D6*5) ＞ 11[2,4,5]*5 ＞ 55' })
      } as Response)
      renderFieldEditor('3d6*5')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '試しロール' }))
      })

      expect(await screen.findByText('結果: (3D6*5) ＞ 11[2,4,5]*5 ＞ 55')).toBeTruthy()
      expect(screen.queryByText(/987654321/)).toBeNull()
    })
  })
})

describe('TemplateEditorV3 section blocks and pools', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    mockedSaveTemplateDraft.mockImplementation(async (_templateId, _intent, payload) => ({
      template: { ...payload, draftRevision: payload.draftRevision + 1 }
    }))
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it('blocks を追加・編集・並べ替えし、cap と最終行の clear で property を落とす', async () => {
    renderEditor(templateWithSection({ id: 'test', label: 'test', fields: [] }))

    fireEvent.click(screen.getByRole('button', { name: 'ブロック追加' }))
    fireEvent.click(screen.getByRole('button', { name: 'ブロック追加' }))
    fireEvent.change(screen.getByLabelText('ブロック 1 の id'), { target: { value: 'combat' } })
    fireEvent.change(screen.getByLabelText('ブロック 1 の表示名'), { target: { value: '戦闘' } })
    fireEvent.change(screen.getByLabelText('ブロック 1 の上限予算'), { target: { value: '80' } })
    fireEvent.change(screen.getByLabelText('ブロック 2 の id'), { target: { value: 'social' } })
    fireEvent.change(screen.getByLabelText('ブロック 2 の表示名'), { target: { value: '交渉' } })
    const secondCapMode = screen.getByLabelText('ブロック 2 の上限予算の入力方式')
    fireEvent.click(within(secondCapMode).getByRole('radio', { name: '式' }))
    fireEvent.change(screen.getByLabelText('ブロック 2 の上限予算の式'), { target: { value: '{ability.edu}' } })
    fireEvent.click(screen.getByRole('button', { name: 'ブロック 2 を上へ' }))
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.blocks).toEqual([
      { id: 'social', label: '交渉', cap: { formula: '{ability.edu}' } },
      { id: 'combat', label: '戦闘', cap: 80 }
    ])

    const firstCapMode = screen.getByLabelText('ブロック 1 の上限予算の入力方式')
    fireEvent.click(within(firstCapMode).getByRole('radio', { name: '数値' }))
    await advanceAutosave()
    const clearedCap = mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.blocks?.[0]
    expect(clearedCap?.cap).toBeUndefined()
    expect(JSON.stringify(clearedCap)).not.toContain('cap')

    fireEvent.click(screen.getByRole('button', { name: 'ブロック 1 を削除' }))
    fireEvent.click(screen.getByRole('button', { name: 'ブロック 1 を削除' }))
    await advanceAutosave()
    const clearedBlocksSection = mockedSaveTemplateDraft.mock.calls[2]?.[2].sections[0]
    expect(clearedBlocksSection?.blocks).toBeUndefined()
    expect(JSON.stringify(clearedBlocksSection)).not.toContain('blocks')
    // 単独実行で約1.8秒。並行プロセス負荷下で 5 秒超の実測があり、既定の 5000ms では落ちるため延長する
  }, 15000)

  it('number の cap を formula に切り替えて式を保存する', async () => {
    renderEditor(
      templateWithSection({
        id: 'test',
        label: 'test',
        blocks: [{ id: 'combat', label: '戦闘', cap: 80 }],
        fields: []
      })
    )

    const capMode = screen.getByLabelText('ブロック 1 の上限予算の入力方式')
    fireEvent.click(within(capMode).getByRole('radio', { name: '式' }))
    const formulaInput = screen.getByLabelText('ブロック 1 の上限予算の式')
    expect(formulaInput).toBeTruthy()
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.blocks?.[0]?.cap).toEqual({ formula: '' })

    fireEvent.change(formulaInput, { target: { value: '{ability.edu}' } })
    await advanceAutosave()

    const savedBlock = mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.blocks?.[0]
    expect(savedBlock?.cap).toEqual({ formula: '{ability.edu}' })
    expect(JSON.stringify(savedBlock)).toContain('"formula":"{ability.edu}"')
  })

  it('pool 先頭行の削除後も生き残る total の formula と値を保持する', async () => {
    renderEditor(
      templateWithSection({
        id: 'test',
        label: 'test',
        fields: [],
        pools: [
          { id: 'numeric', label: '数値', total: 10, partsKey: 'career' },
          { id: 'formula', label: '式', total: { formula: '{x}' }, partsKey: 'career' }
        ]
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'プール 1 を削除' }))

    const formulaInput = screen.getByLabelText('プール 1 の予算の式') as HTMLInputElement
    expect(formulaInput.value).toBe('{x}')
    await advanceAutosave()

    const savedPool = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.pools?.[0]
    expect(savedPool?.total).toEqual({ formula: '{x}' })
    expect(JSON.stringify(savedPool)).toContain('"formula":"{x}"')
  })

  it('partsKey/scope の選択肢と自由入力を反映し、scope/pools clear 後も total を保持する', async () => {
    renderEditor(
      templateWithSection({
        id: 'test',
        label: 'test',
        blocks: [
          { id: 'combat', label: '戦闘' },
          { id: 'social', label: '交渉' }
        ],
        fields: [
          {
            id: 'score',
            uid: 'uid_score',
            label: 'score',
            type: 'scalar',
            valueType: 'number',
            partsKeys: [
              { id: 'career', label: '職業' },
              { id: 'hobby', label: '趣味' }
            ]
          }
        ]
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'プール追加' }))
    fireEvent.change(screen.getByLabelText('プール 1 の id'), { target: { value: 'career_pool' } })
    fireEvent.change(screen.getByLabelText('プール 1 の表示名'), { target: { value: '職業ポイント' } })
    const totalMode = screen.getByLabelText('プール 1 の予算の入力方式')
    fireEvent.click(within(totalMode).getByRole('radio', { name: '式' }))
    fireEvent.change(screen.getByLabelText('プール 1 の予算の式'), {
      target: { value: '{ability.edu} * 2' }
    })

    const partsKeyInput = screen.getByRole('combobox', { name: 'プール 1 のパーツキー' })
    fireEvent.focus(partsKeyInput)
    const partsKeyOptions = screen.getAllByRole('option').map((option) => option.textContent)
    expect(partsKeyOptions).toEqual(['career', 'hobby'])
    expect(partsKeyOptions).not.toContain('base')
    expect(partsKeyOptions).not.toContain('other')
    fireEvent.change(partsKeyInput, { target: { value: 'custom' } })

    const scopeInput = screen.getByRole('combobox', { name: 'プール 1 のスコープ' })
    fireEvent.click(scopeInput)
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['combat', 'social'])
    fireEvent.click(screen.getByRole('option', { name: 'combat' }))
    fireEvent.click(screen.getByRole('option', { name: 'social' }))
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.pools).toEqual([
      {
        id: 'career_pool',
        label: '職業ポイント',
        total: { formula: '{ability.edu} * 2' },
        partsKey: 'custom',
        scope: ['combat', 'social']
      }
    ])

    fireEvent.click(screen.getByRole('button', { name: 'プール 1 のスコープをクリア' }))
    fireEvent.change(screen.getByLabelText('プール 1 の予算の式'), { target: { value: '' } })
    await advanceAutosave()
    const clearedPool = mockedSaveTemplateDraft.mock.calls[1]?.[2].sections[0]?.pools?.[0]
    expect(clearedPool?.total).toEqual({ formula: '' })
    expect(clearedPool?.scope).toBeUndefined()
    expect(JSON.stringify(clearedPool)).not.toContain('scope')

    fireEvent.click(screen.getByRole('button', { name: 'プール 1 を削除' }))
    await advanceAutosave()
    const clearedPoolsSection = mockedSaveTemplateDraft.mock.calls[2]?.[2].sections[0]
    expect(clearedPoolsSection?.pools).toBeUndefined()
    expect(JSON.stringify(clearedPoolsSection)).not.toContain('pools')
    // 単独実行で約3.2秒。suite 全体実行時の負荷で既定の 5000ms を超えるため延長する
  }, 15000)

  it('MultiSelect で scope をすべて外すと property を落とす', async () => {
    renderEditor(
      templateWithSection({
        id: 'test',
        label: 'test',
        blocks: [
          { id: 'combat', label: '戦闘' },
          { id: 'social', label: '交渉' }
        ],
        fields: [],
        pools: [
          {
            id: 'career_pool',
            label: '職業ポイント',
            total: 10,
            partsKey: 'career',
            scope: ['combat', 'social']
          }
        ]
      })
    )

    const scopeInput = screen.getByRole('combobox', { name: 'プール 1 のスコープ' })
    fireEvent.keyDown(scopeInput, { key: 'Backspace' })
    fireEvent.keyDown(scopeInput, { key: 'Backspace' })
    await advanceAutosave()

    const savedPool = mockedSaveTemplateDraft.mock.calls[0]?.[2].sections[0]?.pools?.[0]
    expect(savedPool?.scope).toBeUndefined()
    expect(JSON.stringify(savedPool)).not.toContain('scope')
  })
})

/**
 * Test intent: layout-s8-decisions-2026-11-03.md の決定のうち、作業画面のタブと、見せ方の一覧・追加・削除・並べ替え・名前・最初に表示する見せ方の選択・カードの設定・隠す設定・消すときと識別子を変えるときの見せ方の追従・ひな形の状態ごとに見せ方を書けるかに関わる項を固定する。
 * 下の各 it の 1 行目は、守る項のある節を次の短い名前で書き、layout-contract-2026-09-27.md に同じ規則の行があるときだけ、その契約（C-xx）も書く。
 * 「決まったこと」= 節「決まったこと（2026-11-03 20:28・オーナーの回答）」
 * 「Fable が決めたこと」= 節「Fable が決めたこと（確認だけでよい）」
 * 「指示書を下書きするときに Fable が決めたこと」= 節「S8a の指示書を下書きするときに Fable が決めたこと（2026-11-03）」
 * 「削除と並べ替えで Fable が決めたこと」= 節「S8b-1 の指示書を下書きするときに Fable が決めたこと（2026-11-04）」
 * 「削除と並べ替えのレビューで決めたこと」= 節「S8b-1 の検収とレビューで決めたこと（2026-11-04）」
 * 「名前と最初に表示する見せ方で Fable が決めたこと」= 節「S8b-2 の指示書を下書きするときに Fable が決めたこと（2026-11-04）」
 * 「カードの設定で Fable が決めたこと」= 節「S8c の指示書を下書きするときに Fable が決めたこと（2026-11-04）」
 * 「隠す設定で Fable が決めたこと」= 節「S8d-1 の指示書を下書きするときに Fable が決めたこと（2026-11-04）」
 * 「追従で Fable が決めたこと」= 節「S8d-2 の指示書を下書きするときに Fable が決めたこと（2026-11-04）」
 * 「公開済みの見せ方で Fable が決めたこと」= 節「S8e の指示書を下書きするときに Fable が決めたこと（2026-11-04）」
 * 「配線で Fable が決めたこと」= 節「S8e-3 の指示書を下書きするときに Fable が決めたこと（2026-11-04）」
 */
describe('TemplateEditorV3 sheet layout tab', () => {
  const templateWithLayouts: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    layouts: [
      { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
      { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
    ],
    defaultLayoutId: 'aa_list'
  }
  const templateWithoutLayouts: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    layouts: [],
    defaultLayoutId: null
  }
  const templateWithUnknownLayoutKeys: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    layouts: [
      {
        id: 'table_play',
        name: '卓用',
        base: { pattern: '01', futureKnob: 'keep' },
        sections: { basic: { show: false } },
        futureKey: { nested: [1] }
      }
    ],
    defaultLayoutId: 'table_play'
  }
  // Invariant: 最初に表示する見せ方を末尾に置く。「残りの先頭」「消した位置の前後」「並べ替えでは最初に表示する見せ方が変わらない」を、消す位置と動かす位置の組み合わせで見分けるため。
  const templateWithThreeLayouts: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    layouts: [
      { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
      { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } },
      { id: 'mm_wide', name: 'まんなか', base: { pattern: '02' } }
    ],
    defaultLayoutId: 'mm_wide'
  }
  // Invariant: 画面で足したときと同じ id と名前にする。先頭を消して足すと、新しい見せ方が消した見せ方の id を使い直す。
  const templateWithGeneratedIds: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    layouts: [
      { id: 'layout', name: '見せ方 1', base: { pattern: '02' } },
      { id: 'layout_2', name: '見せ方 2', base: { pattern: '02' } }
    ],
    defaultLayoutId: 'layout'
  }
  // Invariant: カードの設定を 4 つの形で持つ（既定と違う値・語彙に無い値と、下地と見せ方の未知の鍵・設定無し・カードでない並べ方）。今の値を表示専用画面と同じ読み方で見せることと、変えた設定の鍵だけを書くことを見分けるため。最初に表示する見せ方は先頭でも末尾でもない 3 番目に置く。見せ方の未知の鍵は、server が返す形と同じく schema の鍵（id、name、base、sections、items）の後ろに置く（書き込みの関数が鍵を server と同じ順に並べ直すので、この順は送信の回数に効かない）。
  const templateWithCardKnobs: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    layouts: [
      { id: 'tuned', name: '調整済み', base: { pattern: '02', columns: 2, valueSize: 'large', description: 'inCard' } },
      { id: 'odd', name: '語彙の外', base: { pattern: '02', columns: 9, futureKnob: 'keep' }, sections: { basic: { show: false } }, items: { uid_name: { show: false } }, futureKey: 'keep' },
      { id: 'plain', name: '設定なし', base: { pattern: '02' } },
      { id: 'table_view', name: '別の並べ方', base: { pattern: '01' } }
    ],
    defaultLayoutId: 'plain'
  }
  // Invariant: 5 つの見せ方は、項目と未知の鍵・見せ方だけの未知の鍵・まとまりの上書きと未知の鍵（戻した後も上書きのほかの鍵が残ることを見る）・隠したまとまりと項目・カードでない並べ方をそれぞれ持つ。まとまりは、固定の項目 2 つ・行を増やせる欄だけ・項目 0 の 3 つの形で、隠す一覧に出すものと出さないものを見分ける。隠した見せ方は、先頭の見せ方から値を読む実装と見分けるため先頭以外に置く。見せ方の未知の鍵は、server が返す形と同じく schema の鍵（id、name、base、sections、items）の後ろに置く（書き込みの関数が鍵を server と同じ順に並べ直すので、この順は送信の回数に効かない）。
  const templateWithHideTargets: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    sections: [
      {
        id: 'basic',
        label: '基本',
        fields: [
          { id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' },
          { id: 'age', uid: 'uid_age', label: '年齢', type: 'scalar', valueType: 'number' }
        ]
      },
      {
        id: 'gear',
        label: '持ち物',
        fields: [
          {
            id: 'gear',
            uid: 'uid_gear',
            label: '持ち物',
            type: 'list',
            itemFields: [{ id: 'name', uid: 'uid_gear_name', label: '品名', type: 'scalar', valueType: 'text' }]
          }
        ]
      },
      { id: 'empty', label: '空', fields: [] }
    ],
    layouts: [
      { id: 'cards', name: 'カード', base: { pattern: '02' }, items: { uid_age: { futureKnob: 'keep' } }, futureKey: 'keep' },
      { id: 'loose', name: '未知の鍵', base: { pattern: '02' }, futureKey: 'keep' },
      { id: 'nested', name: '上書き', base: { pattern: '02' }, sections: { basic: { futureKnob: 'keep' }, gear: { show: false } } },
      { id: 'hidden', name: '隠した', base: { pattern: '02' }, sections: { basic: { show: false } }, items: { uid_name: { show: false, futureKnob: 'keep' }, uid_age: { show: false } } },
      { id: 'table', name: '表', base: { pattern: '01' } }
    ],
    defaultLayoutId: 'cards'
  }
  // Invariant: 2 つの見せ方はどちらもまとまりの上書きと項目の調整を持ち、1 つ目だけがほかのまとまり（skills）の上書きと未知の鍵を持つ（消すときに上書きと調整の両方が消えることと、残る指定と未知の鍵を見分けるため）。ほかのまとまりの上書きは中身を変えておく（ほかのまとまりが使う識別子に変えたとき、どちらの指定が残ったかを見分けるため）。見せ方の未知の鍵は、server が返す形と同じく schema の鍵（id、name、base、sections、items）の後ろに置く（消す操作と識別子を変える操作も鍵を server と同じ順に並べ直すので、この順は送信の回数に効かない）。
  const templateWithLayoutRefs: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    sections: [
      {
        id: 'basic',
        label: '基本',
        fields: [
          { id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' },
          { id: 'age', uid: 'uid_age', label: '年齢', type: 'scalar', valueType: 'number' }
        ]
      },
      {
        id: 'skills',
        label: '技能',
        fields: [{ id: 'skill', uid: 'uid_skill', label: '技能値', type: 'scalar', valueType: 'number' }]
      }
    ],
    layouts: [
      { id: 'first', name: '1 つ目', base: { pattern: '02' }, sections: { basic: { show: false }, skills: { show: false, futureKnob: 'skills' } }, items: { uid_name: { show: false, futureKnob: 'keep' }, uid_age: { show: false } }, futureKey: 'keep' },
      { id: 'second', name: '2 つ目', base: { pattern: '02' }, sections: { basic: { show: false } }, items: { uid_age: { show: false } } }
    ],
    defaultLayoutId: 'first'
  }
  const validationErrorTemplate = templateWithSection({
    id: 'skills',
    label: '技能',
    fields: [{ id: 'skill', uid: 'uid_skill', label: '', type: 'scalar', valueType: 'number' }]
  })

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  // Test prerequisite: 応答の見せ方を server と同じ engine の関数で整え（engine の prepareSheetLayouts と同じ parse → prune → normalize の順。server の保存は、その関数を呼ぶ。validate は通さない）、送信形が違えば応答後の 2 回目の自動保存として観測できるようにする。素通しの mock ではこの差を検出できない。
  // mockImplementation は clearMocks で消えず、前の it の「前回の応答」を持ち越すので、この describe の it は render の前に毎回呼ぶ（保存を失敗させる it は mockResolvedValue で置き換え、これを呼ばない）。
  function respondLikeServer(initial: CharacterSheetTemplateEntity) {
    let before: SheetTemplate = toSheetTemplate(initial)
    let saved = initial
    mockedSaveTemplateDraft.mockImplementation(async (_templateId, _intent, payload) => {
      const parsed = parseSheetLayouts(payload.layouts)
      if (!parsed.ok) {
        return { conflict: false, messages: parsed.issues.map((issue) => issue.message), retryable: false }
      }

      const after = toSheetTemplate(payload)
      const pruned = pruneSheetLayoutRefs(before, after, parsed.layouts)
      const layouts = normalizeSheetLayouts(after, pruned.layouts)
      const template = { ...payload, layouts, draftRevision: payload.draftRevision + 1 }
      before = toSheetTemplate(template)
      saved = template
      return { template }
    })
    return () => saved
  }

  function expandSectionCards(panel: HTMLElement) {
    for (const button of within(panel).getAllByRole('button', { name: /セクション（.+）の項目$/, expanded: false })) {
      fireEvent.click(button)
    }
  }

  it('TR-03/08〜12/14/15: カード順と表示選択を混在一覧の一件だけに保存し、再読込して戻す', async () => {
    const card = {
      ...templateWithHideTargets.layouts[0],
      items: { uid_age: { show: false, futureKnob: 'keep' } }
    }
    const original: CharacterSheetTemplateEntity = {
      ...templateWithHideTargets,
      layouts: [
        card,
        { id: 'pdf_a', name: '帳票A', base: { pattern: 'pdf', pdfRevisionId: 'revision_a' } },
        templateWithHideTargets.layouts[1],
        { id: 'pdf_b', name: '帳票B', base: { pattern: 'pdf', pdfRevisionId: 'revision_b' } }
      ]
    }
    const readSaved = respondLikeServer(original)
    const view = renderEditor(original)
    const open = (name: string) => {
      fireEvent.click(screen.getByRole('tab', { name }))
      return screen.getByRole('tabpanel', { name })
    }
    const attributes = (container: HTMLElement, attr: string) => [...container.querySelectorAll(`[${attr}]`)]
      .map((element) => element.getAttribute(attr))
    const editor = open('シートレイアウト編集')
    const layout = editor.querySelector<HTMLElement>('[data-layout-id="cards"]')!
    const basic = within(layout.querySelector<HTMLElement>('[data-layout-section-id="basic"]')!)
    const firstField = /1 番目の項目（名前）/
    expect(attributes(editor, 'data-layout-id')).toEqual(['cards', 'pdf_a', 'loose', 'pdf_b'])
    expect(attributes(layout, 'data-layout-section-id')).toEqual(['basic', 'gear'])
    expect((basic.getByRole('button', { name: /セクション（基本）を上へ$/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(basic.getByText('固定項目 1/2 件選択')).toBeTruthy()
    expect(basic.queryByRole('checkbox', { name: firstField })).toBeNull()
    expect(within(layout).queryByRole('button', { name: /カードを追加|セクションを追加/ })).toBeNull()

    fireEvent.click(basic.getByRole('button', { name: /セクション（基本）の項目$/, expanded: false }))
    expect(basic.queryByRole('button', { name: /カードから外す|カードに戻す/ })).toBeNull()
    fireEvent.click(basic.getByRole('button', { name: /全てチェック$/ }))
    expect(basic.getByText('固定項目 2/2 件選択')).toBeTruthy()
    fireEvent.click(basic.getByRole('button', { name: /全てクリア$/ }))
    fireEvent.click(basic.getByRole('button', { name: /セクション（基本）の項目$/, expanded: true }))
    expect(basic.getByText('固定項目 0/2 件選択')).toBeTruthy()
    expect(basic.getByText('表示する項目がありません')).toBeTruthy()
    fireEvent.click(basic.getByRole('button', { name: /セクション（基本）を下へ$/ }))
    expect(attributes(layout, 'data-layout-section-id')).toEqual(['gear', 'basic'])
    expect((basic.getByRole('button', { name: /セクション（基本）を下へ$/ }) as HTMLButtonElement).disabled).toBe(true)
    const preview = open('プレビュー')
    expect(attributes(preview, 'data-sheet-card')).toEqual(['1', '0'])
    expect(within(preview).getByText('表示する項目がありません')).toBeTruthy()
    expect(preview.querySelector('[data-view-value="uid_name"]')).toBeNull()

    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const saved = readSaved()
    expect(saved.layouts[0]).toEqual({
      ...card,
      sectionOrder: ['gear', 'basic', 'empty'],
      items: { ...card.items, uid_name: { show: false } }
    })
    expect(saved.layouts.slice(1)).toEqual(original.layouts.slice(1))
    expect(saved.sections).toEqual(original.sections)
    expect(saved.defaultLayoutId).toBe(original.defaultLayoutId)

    view.unmount()
    renderEditor(saved)
    const reloaded = open('シートレイアウト編集')
    const reloadedLayout = reloaded.querySelector<HTMLElement>('[data-layout-id="cards"]')!
    const reloadedBasic = within(reloadedLayout.querySelector<HTMLElement>('[data-layout-section-id="basic"]')!)
    expect(attributes(reloadedLayout, 'data-layout-section-id')).toEqual(['gear', 'basic'])
    expect(reloadedBasic.getByText('固定項目 0/2 件選択')).toBeTruthy()
    fireEvent.click(reloadedBasic.getByRole('button', { name: /セクション（基本）の項目$/, expanded: false }))
    expect((reloadedBasic.getByRole('checkbox', { name: firstField }) as HTMLInputElement).checked).toBe(false)
    expect((reloadedBasic.getByRole('checkbox', { name: /項目（年齢）を表示$/ }) as HTMLInputElement).checked).toBe(false)
    fireEvent.click(reloadedBasic.getByRole('checkbox', { name: firstField }))
    expect((reloadedBasic.getByRole('checkbox', { name: firstField }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(reloadedBasic.getByRole('button', { name: /セクション（基本）を上へ$/ }))
    expect(attributes(reloadedLayout, 'data-layout-section-id')).toEqual(['basic', 'gear'])
    await advanceAutosave()
    expect(readSaved().layouts[0].items?.uid_name).toBeUndefined()
  })

  it('TR-02/07: 親がオフの間も子を変更でき、親を戻すと選択とリストを描く', async () => {
    const template: CharacterSheetTemplateEntity = {
      ...templateWithHideTargets,
      sections: [{
        ...templateWithHideTargets.sections[0],
        fields: [...templateWithHideTargets.sections[0].fields, ...templateWithHideTargets.sections[1].fields]
      }],
      layouts: [templateWithHideTargets.layouts[0]]
    }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
    const editor = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(editor)
    const parent = within(editor).getByRole('checkbox', { name: /セクション（基本）を表示$/ })
    fireEvent.click(within(editor).getByRole('checkbox', { name: /項目（名前）を表示$/ }))
    fireEvent.click(parent)
    fireEvent.click(within(editor).getByRole('checkbox', { name: /項目（年齢）を表示$/ }))
    expect(within(editor).queryByRole('checkbox', { name: /項目（持ち物）/ })).toBeNull()
    expect(within(editor).getByText(/セクションを表示すると/)).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'プレビュー' }))
    const preview = screen.getByRole('tabpanel', { name: 'プレビュー' })
    expect(preview.querySelector('[data-sheet-card]')).toBeNull()
    expect(preview.querySelector('[data-sheet-cards-empty]')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
    fireEvent.click(within(editor).getByRole('checkbox', { name: /項目（名前）を表示$/ }))
    fireEvent.click(parent)
    fireEvent.click(screen.getByRole('tab', { name: 'プレビュー' }))
    const visiblePreview = screen.getByRole('tabpanel', { name: 'プレビュー' })
    expect(visiblePreview.querySelector('[data-view-value="uid_name"]')).toBeTruthy()
    expect(visiblePreview.querySelector('[data-view-value="uid_age"]')).toBeNull()
    expect(within(visiblePreview).getByText('持ち物')).toBeTruthy()
    await advanceAutosave()
    expect(mockedSaveTemplateDraft.mock.calls[0]?.[2].layouts[0].items).toEqual({
      uid_age: { show: false, futureKnob: 'keep' }
    })
  })

  it('TR-04: 表示設定の保存拒否を表示し、再取得では前回成功時の状態を開く', async () => {
    const template = { ...templateWithHideTargets, layouts: [templateWithHideTargets.layouts[0]] }
    const readSaved = respondLikeServer(template)
    const view = renderEditor(template)
    const openEditor = () => {
      fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
      const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
      expandSectionCards(panel)
      return within(panel)
    }
    const editor = openEditor()
    fireEvent.click(editor.getByRole('checkbox', { name: /項目（年齢）を表示$/ }))
    await advanceAutosave()
    const lastSuccessful = readSaved()
    expect(lastSuccessful.layouts[0].items?.uid_age.show).toBe(false)

    mockedSaveTemplateDraft.mockResolvedValueOnce({ messages: ['表示設定の保存が拒否されました'], retryable: false })
    fireEvent.click(editor.getByRole('checkbox', { name: /項目（名前）を表示$/ }))
    await advanceAutosave()
    expect(screen.getByText('表示設定の保存が拒否されました')).toBeTruthy()
    expect(mockedSaveTemplateDraft.mock.calls[1]?.[2].layouts[0].items?.uid_name).toEqual({ show: false })
    expect(readSaved()).toEqual(lastSuccessful)

    view.unmount()
    renderEditor(readSaved())
    const reloaded = openEditor()
    expect((reloaded.getByRole('checkbox', { name: /項目（名前）を表示$/ }) as HTMLInputElement).checked).toBe(true)
    expect((reloaded.getByRole('checkbox', { name: /項目（年齢）を表示$/ }) as HTMLInputElement).checked).toBe(false)
  })

  it('旧形式で外した項目を未チェックで開き、チェックすると既存の rows 設定を保って表示する', async () => {
    const layout = {
      ...templateWithHideTargets.layouts[0],
      sections: { basic: { rows: [{ uid: 'uid_name', show: false, futureRowKey: 'keep' }] } },
      removedItemUids: ['uid_name', 'uid_age']
    }
    const template = { ...templateWithHideTargets, layouts: [layout] }
    const readSaved = respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
    const editor = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(editor)
    const name = within(editor).getByRole('checkbox', { name: /項目（名前）を表示$/ }) as HTMLInputElement
    const age = within(editor).getByRole('checkbox', { name: /項目（年齢）を表示$/ }) as HTMLInputElement
    expect([name.checked, age.checked]).toEqual([false, false])
    fireEvent.click(name)
    await advanceAutosave()
    expect(readSaved().layouts).toEqual([{
      ...layout,
      sections: { basic: { rows: [{ uid: 'uid_name', futureRowKey: 'keep' }] } },
      removedItemUids: ['uid_age']
    }])
    fireEvent.click(within(editor).getByRole('button', { name: /セクション（基本）の項目を全てチェック$/ }))
    await advanceAutosave()
    expect(age.checked).toBe(true)
    expect(readSaved().layouts[0].removedItemUids).toBeUndefined()
  })

  it('同じIDの旧セクションをまとめて動かし、一意なID列から順序を復元する', async () => {
    const [basic, gear] = templateWithHideTargets.sections
    const template = {
      ...templateWithHideTargets,
      sections: [basic, gear, { ...basic, fields: [{ ...basic.fields[0], uid: 'duplicate_name' }] }],
      layouts: [templateWithHideTargets.layouts[0]]
    }
    const readSaved = respondLikeServer(template)
    const view = renderEditor(template)
    const openEditor = () => {
      fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
      return screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    }
    const editor = openEditor()
    const ids = (panel: HTMLElement) => [...panel.querySelectorAll('[data-layout-section-id]')]
      .map((element) => element.getAttribute('data-layout-section-id'))
    expect(ids(editor)).toEqual(['basic', 'gear', 'basic'])
    fireEvent.click(within(editor).getByRole('button', { name: /3 番目のセクション（基本）を下へ$/ }))
    expect(ids(editor)).toEqual(['gear', 'basic', 'basic'])
    await advanceAutosave()
    const saved = readSaved()
    expect(saved.layouts[0].sectionOrder).toEqual(['gear', 'basic'])
    view.unmount()
    renderEditor(saved)
    expect(ids(openEditor())).toEqual(['gear', 'basic', 'basic'])
  })

  it('初期表示ではテンプレート編集を選び、シートレイアウト編集を選ばない', () => {
    // Test intent: 「決まったこと」の作業画面のタブ（今のエディタを丸ごと「テンプレート編集」に入れ、「シートレイアウト編集」を足す）に対し、開いた直後は今のエディタのタブが選ばれていることを固定する。
    respondLikeServer(initialTemplate)
    renderEditor()

    expect(screen.getByRole('tab', { name: 'テンプレート編集', selected: true })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'シートレイアウト編集', selected: false })).toBeTruthy()
  })

  it('見せ方を宣言順に並べ、既定の見せ方だけに印を出す', () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の宣言順・名前・既定表示の対応を固定する。
    respondLikeServer(templateWithLayouts)
    renderEditor(templateWithLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    const cards = [...panel.querySelectorAll<HTMLElement>('[data-layout-id]')]
    expect(cards.map((card) => card.dataset.layoutId)).toEqual(['zz_table', 'aa_list'])
    expect((within(cards[0]).getByRole('textbox', { name: '1 番目のレイアウト名' }) as HTMLInputElement).value).toBe('わたしの卓用')
    expect((within(cards[1]).getByRole('textbox', { name: '2 番目のレイアウト名' }) as HTMLInputElement).value).toBe('あの一覧')
    expect(within(cards[0]).queryByText('最初に表示')).toBeNull()
    expect(within(cards[1]).getByText('最初に表示')).toBeTruthy()
  })

  it('カードの並べ方を判定し、扱えない値は注記する', () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の並べ方表示と、契約 C-15 の未知語彙の退化を固定する。
    respondLikeServer(templateWithLayouts)
    renderEditor(templateWithLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const cards = [
      ...screen.getByRole('tabpanel', { name: 'シートレイアウト編集' }).querySelectorAll<HTMLElement>('[data-layout-id]')
    ]
    expect(within(cards[0]).getByText('並べ方: まとまりごとのカード')).toBeTruthy()
    expect(
      within(cards[1]).getByText(
        'この見せ方の並べ方は、まだこの画面では扱えません（表示専用画面では今の描き方で表示されます）'
      )
    ).toBeTruthy()
  })

  it('見せ方がないときは 0 件の文言を出し、カードを出さない', () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の 0 件表示と、契約 C-04 の現行描画への退化を固定する。
    respondLikeServer(templateWithoutLayouts)
    renderEditor(templateWithoutLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect(within(panel).getByText('見せ方はまだありません（表示専用画面では今の描き方で表示されます）')).toBeTruthy()
    expect(panel.querySelector('[data-layout-id]')).toBeNull()
  })

  it('見せ方があるときは 0 件の文言を出さない', () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の 0 件の項に対し、見せ方がある一覧に 0 件の文言を出さないことを、0 件の隣の 1 件で固定する。
    respondLikeServer(initialTemplate)
    renderEditor()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect(panel.querySelectorAll('[data-layout-id]')).toHaveLength(1)
    expect(within(panel).queryByText('見せ方はまだありません（表示専用画面では今の描き方で表示されます）')).toBeNull()
  })

  it('見せ方を追加するたびに一意な id と最初の既定を保存する', async () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の追加の項（末尾に足す・名前は「見せ方 N」・0 件から足したものを最初に表示）と、「Fable が決めたこと」の識別子と既定の規則、契約 C-03・C-05 を送信 payload で固定する。
    respondLikeServer(templateWithoutLayouts)
    renderEditor(templateWithoutLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '見せ方を追加' }))
    await advanceAutosave()
    const firstPayload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: firstPayload?.layouts, defaultLayoutId: firstPayload?.defaultLayoutId }).toStrictEqual({
      layouts: [{ id: 'layout', name: '見せ方 1', base: { pattern: '02' } }],
      defaultLayoutId: 'layout'
    })

    fireEvent.click(screen.getByRole('button', { name: '見せ方を追加' }))
    await advanceAutosave()
    const secondPayload = mockedSaveTemplateDraft.mock.calls[1]?.[2]
    expect({ layouts: secondPayload?.layouts, defaultLayoutId: secondPayload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'layout', name: '見せ方 1', base: { pattern: '02' } },
        { id: 'layout_2', name: '見せ方 2', base: { pattern: '02' } }
      ],
      defaultLayoutId: 'layout'
    })
  })

  it('見せ方を追加しても既存の見せ方の未知キーを保つ', async () => {
    // Test intent: 「Fable が決めたこと」の既存保存経路を使う決定と、契約 C-11 の未知キーを落とさない境界を固定する。
    respondLikeServer(templateWithUnknownLayoutKeys)
    renderEditor(templateWithUnknownLayoutKeys)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '見せ方を追加' }))
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect(payload?.layouts[0]).toStrictEqual({
      id: 'table_play',
      name: '卓用',
      base: { pattern: '01', futureKnob: 'keep' },
      sections: { basic: { show: false } },
      futureKey: { nested: [1] }
    })
    expect(payload?.layouts).toHaveLength(2)
    expect(payload?.defaultLayoutId).toBe('table_play')
  })

  it('最初に表示する見せ方を消すと、残りの先頭が最初に表示する見せ方になる', async () => {
    // Test intent: 「Fable が決めたこと」の最初に表示する見せ方の規則の「それを消したら残りの先頭になる」と、契約 C-17（既定を消す保存は同じ保存で新しい既定を送る）を、送信 payload で固定する。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '3 番目の見せ方を削除' }))
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'zz_table'
    })
  })

  it('最初に表示しない見せ方を消しても、最初に表示する見せ方は変わらない', async () => {
    // Test intent: 「削除と並べ替えで Fable が決めたこと」の書き込みの関数の「受け取ったものが配列に残っていればそれ」に対し、最初に表示しない見せ方を消しても、最初に表示する見せ方を先頭へ付け替えないことを送信 payload で固定する。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '1 番目の見せ方を削除' }))
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } },
        { id: 'mm_wide', name: 'まんなか', base: { pattern: '02' } }
      ],
      defaultLayoutId: 'mm_wide'
    })
  })

  it('最後の 1 件を消すと、見せ方は空になり最初に表示する見せ方も無くなる', async () => {
    // Test intent: 「Fable が決めたこと」の最初に表示する見せ方の規則の「0 件になったら無し」と契約 C-03（空なら null）を送信 payload で、消して 0 件になった一覧に「指示書を下書きするときに Fable が決めたこと」の 0 件の文言が出ることを画面で固定する。
    respondLikeServer(initialTemplate)
    renderEditor()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '1 番目の見せ方を削除' }))
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [],
      defaultLayoutId: null
    })
    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect(within(panel).getByText('見せ方はまだありません（表示専用画面では今の描き方で表示されます）')).toBeTruthy()
    expect(panel.querySelector('[data-layout-id]')).toBeNull()
  })

  it('上へ・下へで並びだけが変わり、最初に表示する見せ方は変わらない', async () => {
    // Test intent: 「削除と並べ替えで Fable が決めたこと」の「隣のカードと入れ替える」と、「Fable が決めたこと」の最初に表示する見せ方の規則の「並べ替えでは変わらない」を、送信 payload と一覧の並びで固定する。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '3 番目の見せ方を上へ' }))
    await advanceAutosave()
    const firstPayload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: firstPayload?.layouts, defaultLayoutId: firstPayload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
        { id: 'mm_wide', name: 'まんなか', base: { pattern: '02' } },
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'mm_wide'
    })
    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect([...panel.querySelectorAll<HTMLElement>('[data-layout-id]')].map((card) => card.dataset.layoutId)).toStrictEqual([
      'zz_table',
      'mm_wide',
      'aa_list'
    ])

    fireEvent.click(screen.getByRole('button', { name: '1 番目の見せ方を下へ' }))
    await advanceAutosave()
    const secondPayload = mockedSaveTemplateDraft.mock.calls[1]?.[2]
    expect({ layouts: secondPayload?.layouts, defaultLayoutId: secondPayload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'mm_wide', name: 'まんなか', base: { pattern: '02' } },
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'mm_wide'
    })
  })

  it('先頭の「上へ」と末尾の「下へ」は押せない', () => {
    // Test intent: 「削除と並べ替えで Fable が決めたこと」の「先頭の「上へ」と末尾の「下へ」は押せない」を、押せるボタンと並べて固定する。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    expect((screen.getByRole('button', { name: '1 番目の見せ方を上へ' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '3 番目の見せ方を下へ' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '1 番目の見せ方を下へ' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: '2 番目の見せ方を上へ' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: '2 番目の見せ方を下へ' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: '3 番目の見せ方を上へ' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('消してから足しても、残っている見せ方と id も名前も重ならない', async () => {
    // Test intent: 「Fable が決めたこと」の識別子を自動で付ける項と契約 C-05（id は一意）に対し、消して空いた id を新しい見せ方が使い直しても残りと重ならないことと、契約 C-17 の付け替えにより、消した見せ方の id が新しい見せ方を最初に表示する見せ方にしないことを、送信 payload で固定する。足した見せ方の名前が、足した後の件数の「見せ方 2」では残りと重なるので「見せ方 3」になること（「削除と並べ替えのレビューで決めたこと」の名前の付け方）も、同じ payload で固定する。
    respondLikeServer(templateWithGeneratedIds)
    renderEditor(templateWithGeneratedIds)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '1 番目の見せ方を削除' }))
    await advanceAutosave()
    fireEvent.click(screen.getByRole('button', { name: '見せ方を追加' }))
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[1]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'layout_2', name: '見せ方 2', base: { pattern: '02' } },
        { id: 'layout', name: '見せ方 3', base: { pattern: '02' } }
      ],
      defaultLayoutId: 'layout_2'
    })
  })

  it('見せ方の名前を変えると、名前だけを変えて未知の鍵を残す', async () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」の名前を変える操作（変えるのは名前だけ）と、契約 C-11（未知の鍵を落とさない）を、送信 payload で固定する。
    respondLikeServer(templateWithUnknownLayoutKeys)
    renderEditor(templateWithUnknownLayoutKeys)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.change(screen.getByRole('textbox', { name: '1 番目のレイアウト名' }), {
      target: { value: '卓用 改' }
    })
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        {
          id: 'table_play',
          name: '卓用 改',
          base: { pattern: '01', futureKnob: 'keep' },
          sections: { basic: { show: false } },
          futureKey: { nested: [1] }
        }
      ],
      defaultLayoutId: 'table_play'
    })
  })

  it('見せ方の名前を変えても、ほかの見せ方と最初に表示する見せ方は変わらない', async () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」の名前を変える操作（書き込みの関数を通す）に対し、変わるのは入力欄のある見せ方の名前だけで、ほかの見せ方と、「削除と並べ替えで Fable が決めたこと」の書き込みの関数の「受け取ったものが配列に残っていればそれ」による最初に表示する見せ方も変わらないことを、先頭でも末尾でもない見せ方（最初に表示する見せ方は末尾）の名前を変えて、送信 payload で固定する。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.change(screen.getByRole('textbox', { name: '2 番目のレイアウト名' }), {
      target: { value: 'あの一覧 改' }
    })
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
        { id: 'aa_list', name: 'あの一覧 改', base: { pattern: '01' } },
        { id: 'mm_wide', name: 'まんなか', base: { pattern: '02' } }
      ],
      defaultLayoutId: 'mm_wide'
    })
  })

  it('並べ替えると、カードの要素と名前の入力欄の値がその見せ方と一緒に動く', () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」のテストで新しく見るものの項（並べ替えたとき、カードの要素がその見せ方と一緒に動く）を、並べ替えの前に取ったカードの要素と、その中の名前の入力欄の値で固定する。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    const card = panel.querySelector<HTMLElement>('[data-layout-id="mm_wide"]')!

    fireEvent.click(screen.getByRole('button', { name: '3 番目の見せ方を上へ' }))

    expect(card.dataset.layoutId).toBe('mm_wide')
    expect([...panel.querySelectorAll<HTMLElement>('[data-layout-id]')][1]).toBe(card)
    expect((within(card).getByRole('textbox', { name: '2 番目のレイアウト名' }) as HTMLInputElement).value).toBe('まんなか')
  })

  it('見せ方の名前が空のときは保存せず、何番目の見せ方かを知らせる', async () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」の名前のローカルの検査（空の名前を送らずに知らせる）を、送信の回数と保存エラーの文言で固定する。
    respondLikeServer(initialTemplate)
    renderEditor()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.change(screen.getByRole('textbox', { name: '1 番目のレイアウト名' }), {
      target: { value: '' }
    })
    await advanceAutosave()

    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()
    expect(screen.getByText('1 番目のレイアウト名は必須で、128 文字までです')).toBeTruthy()
  })

  it('見せ方が 1 件の下書きでは、最初に表示する見せ方の選択を出さない', () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」の選択を出す条件（書けるときに 2 件以上あるときだけ）に対し、1 件のときに出さないことを固定する。
    respondLikeServer(initialTemplate)
    renderEditor()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect(within(panel).queryByRole('combobox', { name: '最初に表示する見せ方' })).toBeNull()
  })

  it('最初に表示する見せ方の選択肢は、見せ方の宣言順の名前にする', () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」の選択の項の「選択肢は宣言順の名前」を、開いた一覧の選択肢の並びで固定する（宣言順が、逆順・id の順・名前の順・最初に表示する見せ方を先にする順のどれとも違う 3 件で見る）。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('combobox', { name: '最初に表示する見せ方' }))

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toStrictEqual(['わたしの卓用', 'あの一覧', 'まんなか'])
  })

  it('最初に表示する見せ方を真ん中のものに選んでから消すと、残りの先頭が最初に表示する見せ方になる', async () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」の選択（選んだ id を書き込みの関数に渡す）と、テストで新しく見るものの項（真ん中の最初に表示する見せ方を消すと、消した位置の後ろではなく残りの先頭になる）を、契約 C-17 とともに送信 payload で固定する。
    respondLikeServer(templateWithThreeLayouts)
    renderEditor(templateWithThreeLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    selectOption('最初に表示する見せ方', 'あの一覧')
    await advanceAutosave()
    const selectedPayload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: selectedPayload?.layouts, defaultLayoutId: selectedPayload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } },
        { id: 'mm_wide', name: 'まんなか', base: { pattern: '02' } }
      ],
      defaultLayoutId: 'aa_list'
    })

    fireEvent.click(screen.getByRole('button', { name: '2 番目の見せ方を削除' }))
    await advanceAutosave()
    const deletedPayload = mockedSaveTemplateDraft.mock.calls[1]?.[2]
    expect({ layouts: deletedPayload?.layouts, defaultLayoutId: deletedPayload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
        { id: 'mm_wide', name: 'まんなか', base: { pattern: '02' } }
      ],
      defaultLayoutId: 'zz_table'
    })
  })

  it('選んである見せ方をもう一度選んでも、最初に表示する見せ方は変わらない', async () => {
    // Test intent: 「名前と最初に表示する見せ方で Fable が決めたこと」の「選んだものをもう一度押しても外れない」を、送信の回数と選択の表示で固定する（最初に表示する見せ方が先頭でない形で見る）。
    respondLikeServer(templateWithLayouts)
    renderEditor(templateWithLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    selectOption('最初に表示する見せ方', 'あの一覧')
    await advanceAutosave()

    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()
    expect((screen.getByRole('combobox', { name: '最初に表示する見せ方' }) as HTMLInputElement).value).toBe('あの一覧')
  })

  it('カードの設定は、カードの並べ方の見せ方にだけ、表示案の選択肢を表示案の順で出す', () => {
    // Test intent: 「カードの設定で Fable が決めたこと」の置き場所（並べ方が「まとまりごとのカード」の見せ方にだけ、一段に置く数・値の大きさ・説明の順に出す）と部品の形（選択肢の文字と並びは表示案の原文どおり）を、1 番目のカードの設定の並びと選択肢の文字の並びと、カードでない 4 番目のカードに設定が無いことで固定する。
    respondLikeServer(templateWithCardKnobs)
    renderEditor(templateWithCardKnobs)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    const optionLabels = (groupName: string) => within(within(panel).getByRole('radiogroup', { name: groupName })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).labels?.[0]?.textContent)
    expect(within(panel).getAllByRole('radiogroup').slice(0, 3).map((group) => group.getAttribute('aria-label'))).toStrictEqual(['1 番目の見せ方の一段に置く数', '1 番目の見せ方の値の大きさ', '1 番目の見せ方の説明'])
    expect(optionLabels('1 番目の見せ方の一段に置く数')).toStrictEqual(['2つ', '3つ', '4つ'])
    expect(optionLabels('1 番目の見せ方の値の大きさ')).toStrictEqual(['標準', '大きめ'])
    expect(optionLabels('1 番目の見せ方の説明')).toStrictEqual(['カードに出す', '名前を押すと表示'])
    expect(within(panel).queryByRole('radiogroup', { name: '4 番目の見せ方の一段に置く数' })).toBeNull()
    expect(within(panel).queryByRole('radiogroup', { name: '4 番目の見せ方の値の大きさ' })).toBeNull()
    expect(within(panel).queryByRole('radiogroup', { name: '4 番目の見せ方の説明' })).toBeNull()
  })

  it('カードの設定は、保存した値を選んだ形で見せ、設定が無いものと語彙に無いものは既定を見せる', () => {
    // Test intent: 「カードの設定で Fable が決めたこと」の今の値の見せ方（表示専用画面と同じ engine の読み方で、設定が無いものと語彙に無い保存値は既定）と、契約 C-15（語彙に無い値は拒まず既定へ）の作業画面での見え方を、既定と違う値・語彙に無い値と未知の鍵・設定無しの 3 つのカードで選ばれている選択肢により固定する。
    respondLikeServer(templateWithCardKnobs)
    renderEditor(templateWithCardKnobs)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    const isChecked = (groupName: string, optionName: string) => (within(within(panel).getByRole('radiogroup', { name: groupName })).getByRole('radio', { name: optionName }) as HTMLInputElement).checked
    expect(isChecked('1 番目の見せ方の一段に置く数', '2つ')).toBe(true)
    expect(isChecked('1 番目の見せ方の値の大きさ', '大きめ')).toBe(true)
    expect(isChecked('1 番目の見せ方の説明', 'カードに出す')).toBe(true)
    // 既定（3つ・標準・名前を押すと表示）は engine の CARDS_KNOB_DEFAULTS（sheet-layout/patterns.ts）。
    expect(isChecked('2 番目の見せ方の一段に置く数', '3つ')).toBe(true)
    expect(isChecked('2 番目の見せ方の値の大きさ', '標準')).toBe(true)
    expect(isChecked('2 番目の見せ方の説明', '名前を押すと表示')).toBe(true)
    expect(isChecked('3 番目の見せ方の一段に置く数', '3つ')).toBe(true)
    expect(isChecked('3 番目の見せ方の値の大きさ', '標準')).toBe(true)
    expect(isChecked('3 番目の見せ方の説明', '名前を押すと表示')).toBe(true)
  })

  it('カードの設定を変えると、その見せ方の下地に変えた設定の鍵だけを足し、ほかの見せ方は変えない', async () => {
    // Test intent: 「カードの設定で Fable が決めたこと」の書き方（変えた設定の鍵 1 つだけを書き、触っていない設定の鍵は足さない。一段に置く数は数値のまま）と契約 C-11 を、設定が無い 3 番目の見せ方の一段に置く数を「4つ」にした送信 payload で固定する。下地の鍵の順を server の並べ直しと同じにしていること（応答の後に自動保存を繰り返さない）も、送信の回数で固定する。
    respondLikeServer(templateWithCardKnobs)
    renderEditor(templateWithCardKnobs)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(within(screen.getByRole('radiogroup', { name: '3 番目の見せ方の一段に置く数' })).getByRole('radio', { name: '4つ' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)
    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'tuned', name: '調整済み', base: { pattern: '02', columns: 2, valueSize: 'large', description: 'inCard' } },
        { id: 'odd', name: '語彙の外', base: { pattern: '02', columns: 9, futureKnob: 'keep' }, sections: { basic: { show: false } }, items: { uid_name: { show: false } }, futureKey: 'keep' },
        { id: 'plain', name: '設定なし', base: { pattern: '02', columns: 4 } },
        { id: 'table_view', name: '別の並べ方', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'plain'
    })
  })

  it('カードの設定は、語彙に無い保存値と未知の鍵を残したまま、ほかの設定を書き足す', async () => {
    // Test intent: 「カードの設定で Fable が決めたこと」の書き方（下地のほかの鍵 = 並べ方・語彙に無い値・未知の鍵と、見せ方のほかの鍵を元のまま残す）と契約 C-11・C-15 を、語彙に無い一段に置く数と、下地と見せ方の未知の鍵を持つ 2 番目の見せ方の値の大きさと説明を変えた送信 payload で固定する（最初に表示する見せ方は変わらない。値の大きさと説明は、既定と同じ値を書く it と合わせて設定ごとに 2 つの値を選ぶので、ここで選ぶ値は既定と違う値のままにする）。
    respondLikeServer(templateWithCardKnobs)
    renderEditor(templateWithCardKnobs)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(within(screen.getByRole('radiogroup', { name: '2 番目の見せ方の値の大きさ' })).getByRole('radio', { name: '大きめ' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '2 番目の見せ方の説明' })).getByRole('radio', { name: 'カードに出す' }))
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'tuned', name: '調整済み', base: { pattern: '02', columns: 2, valueSize: 'large', description: 'inCard' } },
        { id: 'odd', name: '語彙の外', base: { pattern: '02', columns: 9, futureKnob: 'keep', valueSize: 'large', description: 'inCard' }, sections: { basic: { show: false } }, items: { uid_name: { show: false } }, futureKey: 'keep' },
        { id: 'plain', name: '設定なし', base: { pattern: '02' } },
        { id: 'table_view', name: '別の並べ方', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'plain'
    })
  })

  it('カードの設定で既定と同じ値を選んでも、鍵を消さずにその値を書く', async () => {
    // Test intent: 「カードの設定で Fable が決めたこと」の「既定と同じ値を選んだときも、その値を書く（鍵を消さない）」を、既定と違う値を持つ 1 番目の見せ方の設定 3 つをそれぞれ既定の値（「3つ」「標準」「名前を押すと表示」）にした送信 payload で、設定ごとに固定する（ほかの見せ方と、最初に表示する見せ方は変わらない）。値の大きさと説明は、語彙に無い保存値と未知の鍵を残す it が既定と違う値を選ぶので、合わせると設定ごとに 2 つの値を選び、選んだ値をそのまま書くことも見る。
    respondLikeServer(templateWithCardKnobs)
    renderEditor(templateWithCardKnobs)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(within(screen.getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getByRole('radio', { name: '3つ' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '1 番目の見せ方の値の大きさ' })).getByRole('radio', { name: '標準' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '1 番目の見せ方の説明' })).getByRole('radio', { name: '名前を押すと表示' }))
    await advanceAutosave()
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'tuned', name: '調整済み', base: { pattern: '02', columns: 3, valueSize: 'normal', description: 'onNameClick' } },
        { id: 'odd', name: '語彙の外', base: { pattern: '02', columns: 9, futureKnob: 'keep' }, sections: { basic: { show: false } }, items: { uid_name: { show: false } }, futureKey: 'keep' },
        { id: 'plain', name: '設定なし', base: { pattern: '02' } },
        { id: 'table_view', name: '別の並べ方', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'plain'
    })
  })

  it.each(['draft', 'published'] as const)('カードの設定は、%s では選べる状態で出す', (status) => {
    // Test intent: 「カードの設定で Fable が決めたこと」の読むだけのときの項（同じ部品を選べない状態で出す）と「公開済みの見せ方で Fable が決めたこと」（見せ方を書けるのは下書きと公開済み = 契約 C-37）に対し、書けるときは同じ部品を選べる状態で出すことを、1 番目のカードの設定の選択肢がすべて選べることで固定する（この spec の fireEvent.click は選べない選択肢を押しても変更を届けるので、押して保存する it ではこの違いを見分けない）。
    const template = { ...templateWithCardKnobs, status }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).disabled)).toStrictEqual([false, false, false])
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の値の大きさ' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).disabled)).toStrictEqual([false, false])
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の説明' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).disabled)).toStrictEqual([false, false])
  })

  it('表示項目の一覧は、カードの見せ方で、項目のあるまとまりと固定の項目にだけ出し、行を増やせる欄の位置には注記を出す', () => {
    // Test intent: 「隠す設定で Fable が決めたこと」の置き場所と出さない対象、および契約 C-44 を、カードの見せ方の宣言順の一覧・カードでない見せ方の不在・欄の位置の注記で固定する。
    respondLikeServer(templateWithHideTargets)
    renderEditor(templateWithHideTargets)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(panel)
    expect(within(panel).getAllByRole('checkbox', { name: /^1 番目のレイアウト/ }).map((checkbox) => checkbox.getAttribute('aria-label'))).toStrictEqual([
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示',
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示',
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）の 2 番目の項目（年齢）を表示',
      '1 番目のレイアウト（カード）の 2 番目のセクション（持ち物）を表示'
    ])
    expect(within(panel).queryAllByRole('checkbox', { name: /^5 番目のレイアウト/ })).toHaveLength(0)
    expect(within(panel).getAllByText('持ち物（行を増やせる欄はセクション単位で表示）')).toHaveLength(4)
  })

  it('表示項目の一覧の読み上げの名前は checkbox を出さないまとまりと項目も数えた位置で呼び、空白だけの表示名は画面の文字と読み上げの名前で識別子にする', () => {
    // Test intent: 「隠す設定で Fable が決めたこと」の画面の文字と読み上げの名前の項（M と K は checkbox を出さないまとまりと項目も数えた宣言順の位置・表示名は空白だけならその id）を、項目が 0 のまとまりの後ろにある表示名が空白だけのまとまりと、行を増やせる欄の後ろにある表示名が空白だけの固定の項目の、読み上げの名前と画面の文字で固定する。
    const template: CharacterSheetTemplateEntity = {
      ...initialTemplate,
      sections: [
        { id: 'empty', label: '空', fields: [] },
        {
          id: 'gear',
          label: '  ',
          fields: [
            {
              id: 'gear',
              uid: 'uid_gear',
              label: '持ち物',
              type: 'list',
              itemFields: [{ id: 'name', uid: 'uid_gear_name', label: '品名', type: 'scalar', valueType: 'text' }]
            },
            { id: 'weight', uid: 'uid_weight', label: '  ', type: 'scalar', valueType: 'number' }
          ]
        }
      ],
      layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' } }],
      defaultLayoutId: 'cards'
    }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(panel)
    expect(within(panel).getAllByRole('checkbox', { name: /^1 番目のレイアウト/ }).map((checkbox) => checkbox.getAttribute('aria-label'))).toStrictEqual([
      '1 番目のレイアウト（カード）の 2 番目のセクション（gear）を表示',
      '1 番目のレイアウト（カード）の 2 番目のセクション（gear）の 2 番目の項目（weight）を表示'
    ])
    expect(within(panel).getByText('gearを表示')).toBeTruthy()
    expect(within(panel).getByText('weight')).toBeTruthy()
  })

  it('表示項目の一覧は、その見せ方の今の指定を選んだ形で見せる', () => {
    // Test intent: 「隠す設定で Fable が決めたこと」の今の値の読み方を、指定なし・まとまりだけ隠した形・まとまりと項目を隠した形の checked で固定する。
    respondLikeServer(templateWithHideTargets)
    renderEditor(templateWithHideTargets)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(panel)
    const checked = (...names: string[]) => names.map((name) => (within(panel).getByRole('checkbox', { name }) as HTMLInputElement).checked)
    expect(checked(
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示',
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示',
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）の 2 番目の項目（年齢）を表示',
      '1 番目のレイアウト（カード）の 2 番目のセクション（持ち物）を表示'
    )).toStrictEqual([true, true, true, true])
    expect(checked(
      '3 番目のレイアウト（上書き）の 1 番目のセクション（基本）を表示',
      '3 番目のレイアウト（上書き）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示',
      '3 番目のレイアウト（上書き）の 1 番目のセクション（基本）の 2 番目の項目（年齢）を表示',
      '3 番目のレイアウト（上書き）の 2 番目のセクション（持ち物）を表示'
    )).toStrictEqual([true, true, true, false])
    expect(checked(
      '4 番目のレイアウト（隠した）の 1 番目のセクション（基本）を表示',
      '4 番目のレイアウト（隠した）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示',
      '4 番目のレイアウト（隠した）の 1 番目のセクション（基本）の 2 番目の項目（年齢）を表示',
      '4 番目のレイアウト（隠した）の 2 番目のセクション（持ち物）を表示'
    )).toStrictEqual([false, false, false, true])
  })

  it('隠すと、その見せ方の指定に show: false を書き、ほかの指定と未知の鍵を残して 1 回だけ保存する', async () => {
    // Test intent: 「隠す設定で Fable が決めたこと」の隠す書き方と契約 C-11 を、まとまり・項目・未知の鍵を持つ複数の見せ方の送信 payload で固定する。隠す操作は sections・items・show を既存の鍵の後ろに足すので、書き込みの関数が鍵を server と同じ順に並べ直すこと（同じ節の整える関数の項）も送信の回数で固定する（toStrictEqual は鍵の順を見ない）。
    respondLikeServer(templateWithHideTargets)
    renderEditor(templateWithHideTargets)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(panel)
    for (const name of [
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示',
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）の 2 番目の項目（年齢）を表示',
      '2 番目のレイアウト（未知の鍵）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示',
      '3 番目のレイアウト（上書き）の 1 番目のセクション（基本）を表示'
    ]) {
      fireEvent.click(within(panel).getByRole('checkbox', { name }))
    }
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { basic: { show: false } }, items: { uid_age: { show: false, futureKnob: 'keep' } }, futureKey: 'keep' },
        { id: 'loose', name: '未知の鍵', base: { pattern: '02' }, items: { uid_name: { show: false } }, futureKey: 'keep' },
        { id: 'nested', name: '上書き', base: { pattern: '02' }, sections: { basic: { show: false, futureKnob: 'keep' }, gear: { show: false } } },
        { id: 'hidden', name: '隠した', base: { pattern: '02' }, sections: { basic: { show: false } }, items: { uid_name: { show: false, futureKnob: 'keep' }, uid_age: { show: false } } },
        { id: 'table', name: '表', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'cards'
    })
  })

  it('戻すと、その指定の show を消し、空になった指定の鍵も残さずに 1 回だけ保存する', async () => {
    // Test intent: 「隠す設定で Fable が決めたこと」の戻す書き方と契約 C-41・C-43 を、show: true と空の指定が整形後の送信 payload に残らないことと送信回数で固定する。3 番目の見せ方の、未知の鍵だけを持つ基本の上書きを隠してから戻し、まとまりの上書きのほかの鍵が戻した後も残ること（契約 C-11）も見る（3 番目の見せ方の期待値は fixture のまま）。
    respondLikeServer(templateWithHideTargets)
    renderEditor(templateWithHideTargets)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(panel)
    fireEvent.click(within(panel).getByRole('checkbox', { name: '3 番目のレイアウト（上書き）の 1 番目のセクション（基本）を表示' }))
    fireEvent.click(within(panel).getByRole('checkbox', { name: '3 番目のレイアウト（上書き）の 1 番目のセクション（基本）を表示' }))
    fireEvent.click(within(panel).getByRole('checkbox', { name: '4 番目のレイアウト（隠した）の 1 番目のセクション（基本）を表示' }))
    fireEvent.click(within(panel).getByRole('checkbox', { name: '4 番目のレイアウト（隠した）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'cards', name: 'カード', base: { pattern: '02' }, items: { uid_age: { futureKnob: 'keep' } }, futureKey: 'keep' },
        { id: 'loose', name: '未知の鍵', base: { pattern: '02' }, futureKey: 'keep' },
        { id: 'nested', name: '上書き', base: { pattern: '02' }, sections: { basic: { futureKnob: 'keep' }, gear: { show: false } } },
        { id: 'hidden', name: '隠した', base: { pattern: '02' }, items: { uid_name: { futureKnob: 'keep' }, uid_age: { show: false } } },
        { id: 'table', name: '表', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'cards'
    })
  })

  it.each(['draft', 'published'] as const)('表示項目の一覧は、%s では選べる状態で出す', (status) => {
    // Test intent: 「隠す設定で Fable が決めたこと」の今の値の項（読むだけのときは同じ部品を選べない状態で出す）と「公開済みの見せ方で Fable が決めたこと」（見せ方を書けるのは下書きと公開済み = 契約 C-37）に対し、書けるときは同じ部品を選べる状態で出すことと、隠したまとまりの中の項目も押せるままにする項を、1 番目の見せ方の checkbox と、まとまりを隠した 4 番目の見せ方の項目の checkbox がすべて選べることで固定する（この spec の fireEvent.click は選べない checkbox を押しても変更を届けるので、押して保存する it ではこの違いを見分けない）。
    const template = { ...templateWithHideTargets, status }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(panel)
    expect(within(panel).getAllByRole('checkbox', { name: /^1 番目のレイアウト/ }).map((checkbox) => (checkbox as HTMLInputElement).disabled)).toStrictEqual([false, false, false, false])
    expect(['4 番目のレイアウト（隠した）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示', '4 番目のレイアウト（隠した）の 1 番目のセクション（基本）の 2 番目の項目（年齢）を表示'].map((name) => (within(panel).getByRole('checkbox', { name }) as HTMLInputElement).disabled)).toStrictEqual([false, false])
  })

  it('整えられない見せ方があっても、名前を変える操作は落とさない', async () => {
    // Test intent: 「隠す設定で Fable が決めたこと」の parse に通らない見せ方を整えずに渡す例外を、名前と元の指定を持つ送信 payload で固定する（応答は parse に通らず保存のエラーになるので、送信の回数は見ない）。
    const template: CharacterSheetTemplateEntity = { ...initialTemplate, layouts: [{ id: 'broken', name: '崩れた', base: { pattern: '02' }, sections: { constructor: { show: false } } }], defaultLayoutId: 'broken' }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    fireEvent.change(within(panel).getByRole('textbox', { name: '1 番目のレイアウト名' }), { target: { value: '直した' } })
    await advanceAutosave()

    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    // Why: まとまりの id に `constructor` を使った指定は、toStrictEqual の型の比較（両側の `constructor` が同じ値か）が別々の object で必ず外れる。値と鍵の順を JSON の文字列で比べる。
    expect(JSON.stringify({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId })).toBe(
      JSON.stringify({
        layouts: [{ id: 'broken', name: '直した', base: { pattern: '02' }, sections: { constructor: { show: false } } }],
        defaultLayoutId: 'broken'
      })
    )
  })

  it('同じ id のまとまりが 2 つあると、片方を隠すと両方が隠した形で見える', async () => {
    // Test intent: 「隠す設定で Fable が決めたこと」と契約 C-06 のまとまりは id で指す規則を、同じ id の 2 つの checked と 1 つの指定を持つ送信 payload で固定する。
    const template: CharacterSheetTemplateEntity = {
      ...initialTemplate,
      sections: [
        { id: 'basic', label: '基本', fields: [{ id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' }] },
        { id: 'basic', label: '基本の写し', fields: [{ id: 'note', uid: 'uid_note', label: 'メモ', type: 'scalar', valueType: 'text' }] }
      ],
      layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' } }],
      defaultLayoutId: 'cards'
    }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    fireEvent.click(within(panel).getByRole('checkbox', { name: '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示' }))
    expect([
      '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示',
      '1 番目のレイアウト（カード）の 2 番目のセクション（基本の写し）を表示'
    ].map((name) => (within(panel).getByRole('checkbox', { name }) as HTMLInputElement).checked)).toStrictEqual([false, false])
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect(payload?.layouts).toStrictEqual([
      { id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { basic: { show: false } } }
    ])
  })

  it('保存の前に足して隠したまとまりを消すと、そのまとまりと項目の指定を残さずに 1 回だけ保存する', async () => {
    // Test intent: 「追従で Fable が決めたこと」の消す操作と契約 C-30 を、保存前に足したまとまりと項目の指定も直前の画面の状態を前にして除く送信 payload と送信回数で固定する。開いたときからある基本も隠して、その指定を残す（足したまとまりを消すと、ほかに変えたものが無ければ画面の状態が開いたときと同じ形に戻り、署名が保存済みと同じなので自動保存が走らない）。足したまとまりは項目を持つ基本の後ろにあるので、項目の読み上げの名前の位置（2 番目のまとまりの 1 番目の項目）が、まとまりをまたいだ通し番号でなくまとまりの中の位置であること（「隠す設定で Fable が決めたこと」）もこの手順で見る。
    const template: CharacterSheetTemplateEntity = { ...initialTemplate, layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' } }], defaultLayoutId: 'cards' }
    respondLikeServer(template)
    renderEditor(template)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'セクション追加' }), { target: { value: 'extra' } })
    fireEvent.click(within(templatePanel).getByRole('button', { name: '追加' }))
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'フィールド名' }), { target: { value: '追加の項目' } })
    fireEvent.click(within(templatePanel).getByRole('button', { name: 'フィールド追加' }))
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const layoutPanel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(layoutPanel)
    fireEvent.click(within(layoutPanel).getByRole('checkbox', { name: '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示' }))
    fireEvent.click(within(layoutPanel).getByRole('checkbox', { name: '1 番目のレイアウト（カード）の 2 番目のセクション（extra）を表示' }))
    fireEvent.click(within(layoutPanel).getByRole('checkbox', { name: '1 番目のレイアウト（カード）の 2 番目のセクション（extra）の 1 番目の項目（追加の項目）を表示' }))
    fireEvent.click(screen.getByRole('tab', { name: 'テンプレート編集' }))

    const updatedTemplatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    // NOTE: テンプレート編集の「削除」ボタンは、どれも読み上げの名前が「削除」だけで、どのまとまりや項目のものかを名前で見分けられない（見分ける名前は本番に足さない =「追従で Fable が決めたこと」）。まとまりの「削除」は「セクション id」の入力欄と同じ Group、項目の「削除」は「識別子 / 型」の文字と同じ Paper の中で引くので、テンプレート編集の組み方を変えたらこの問い合わせも直す。
    fireEvent.click(within(within(updatedTemplatePanel).getByRole('textbox', { name: 'セクション id' }).closest('.mantine-Group-root') as HTMLElement).getByRole('button', { name: '削除' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { basic: { show: false } } }],
      defaultLayoutId: 'cards'
    })
  })

  it('保存の前に足して隠した項目を消すと、その項目の指定を残さずに 1 回だけ保存する', async () => {
    // Test intent: 「追従で Fable が決めたこと」の消す操作と契約 C-30 を、項目を消す操作でも保存前に足した項目の指定を直前の画面の状態を前にして除く送信 payload と送信回数で固定する。開いたときからある基本も隠して、その指定を残す（足した項目を消すと、ほかに変えたものが無ければ画面の状態が開いたときと同じ形に戻り、署名が保存済みと同じなので自動保存が走らない）。
    const template: CharacterSheetTemplateEntity = { ...initialTemplate, layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' } }], defaultLayoutId: 'cards' }
    respondLikeServer(template)
    renderEditor(template)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'フィールド名' }), { target: { value: 'extra' } })
    fireEvent.click(within(templatePanel).getByRole('button', { name: 'フィールド追加' }))
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const layoutPanel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(layoutPanel)
    fireEvent.click(within(layoutPanel).getByRole('checkbox', { name: '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示' }))
    fireEvent.click(within(layoutPanel).getByRole('checkbox', { name: '1 番目のレイアウト（カード）の 1 番目のセクション（基本）の 2 番目の項目（extra）を表示' }))
    fireEvent.click(screen.getByRole('tab', { name: 'テンプレート編集' }))

    const updatedTemplatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.click(within(within(updatedTemplatePanel).getByText('extra / scalar').closest('.mantine-Paper-root') as HTMLElement).getByRole('button', { name: '削除' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { basic: { show: false } } }],
      defaultLayoutId: 'cards'
    })
  })

  it('項目を消すと、すべての見せ方からその項目の指定だけを消し、ほかの指定と未知の鍵を残して 1 回だけ保存する', async () => {
    // Test intent: 「追従で Fable が決めたこと」の消す操作と契約 C-30・C-11 を、消した項目だけをすべての見せ方から除き、ほかの指定と未知の鍵を残す送信 payload と送信回数で固定する。
    respondLikeServer(templateWithLayoutRefs)
    renderEditor(templateWithLayoutRefs)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.click(within(within(templatePanel).getByText('age / scalar').closest('.mantine-Paper-root') as HTMLElement).getByRole('button', { name: '削除' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'first', name: '1 つ目', base: { pattern: '02' }, sections: { basic: { show: false }, skills: { show: false, futureKnob: 'skills' } }, items: { uid_name: { show: false, futureKnob: 'keep' } }, futureKey: 'keep' },
        { id: 'second', name: '2 つ目', base: { pattern: '02' }, sections: { basic: { show: false } } }
      ],
      defaultLayoutId: 'first'
    })
  })

  it('まとまりを消すと、すべての見せ方からそのまとまりと中の項目の指定を消し、ほかの指定と未知の鍵を残して 1 回だけ保存する', async () => {
    // Test intent: 「追従で Fable が決めたこと」の消す操作と契約 C-30・C-11 を、消したまとまりの上書きと中の項目の調整をすべての見せ方から除き、ほかの指定と未知の鍵を残す送信 payload と送信回数で固定する。
    respondLikeServer(templateWithLayoutRefs)
    renderEditor(templateWithLayoutRefs)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.click(within(within(templatePanel).getByRole('textbox', { name: 'セクション id' }).closest('.mantine-Group-root') as HTMLElement).getByRole('button', { name: '削除' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'first', name: '1 つ目', base: { pattern: '02' }, sections: { skills: { show: false, futureKnob: 'skills' } }, futureKey: 'keep' },
        { id: 'second', name: '2 つ目', base: { pattern: '02' } }
      ],
      defaultLayoutId: 'first'
    })
  })

  it('まとまりの識別子を打ち替えると、すべての見せ方でそのまとまりの指定を新しい識別子へ移し、ほかの指定を残して 1 回だけ保存する', async () => {
    // Test intent: 「追従で Fable が決めたこと」と契約 C-06・U-02・C-11 を、識別子を 2 回打ち替えてもまとまりの指定が新しい識別子へ移り、ほかの指定と未知の鍵を残す送信 payload と送信回数で固定する。移した鍵は元の位置に置くので、鍵の順も見る（toStrictEqual は鍵の順を見ない。順が変わると、識別子を元に戻したときに中身が保存済みと同じでも署名が変わり、自動保存が 1 回走る）。
    respondLikeServer(templateWithLayoutRefs)
    renderEditor(templateWithLayoutRefs)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'セクション id' }), { target: { value: 'prof' } })
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'セクション id' }), { target: { value: 'profile' } })
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'first', name: '1 つ目', base: { pattern: '02' }, sections: { profile: { show: false }, skills: { show: false, futureKnob: 'skills' } }, items: { uid_name: { show: false, futureKnob: 'keep' }, uid_age: { show: false } }, futureKey: 'keep' },
        { id: 'second', name: '2 つ目', base: { pattern: '02' }, sections: { profile: { show: false } }, items: { uid_age: { show: false } } }
      ],
      defaultLayoutId: 'first'
    })
    expect(payload?.layouts.map((layout) => Object.keys(layout.sections ?? {}))).toStrictEqual([['profile', 'skills'], ['profile']])
  })

  it('鍵の順がまとまりの順と違う見せ方でも、識別子を打ち替えたまとまりの指定を元の位置に置いて 1 回だけ保存する', async () => {
    // Test intent: 「追従で Fable が決めたこと」と契約 C-06・U-02 を、移す鍵が先頭でなく、鍵の順がひな形のまとまりの順とも辞書順とも違う見せ方（技能を先に隠した形）で、移した鍵を元の位置に置く送信 payload の鍵の順と送信回数で固定する（識別子を 2 回打ち替える it は移す鍵が先頭なので、先頭へ置く書き換えと鍵を並べ直す書き換えを見分けない）。
    const template: CharacterSheetTemplateEntity = { ...templateWithLayoutRefs, layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { skills: { show: false }, basic: { show: false } }, sectionOrder: ['skills', 'basic'], removedItemUids: ['uid_name'] }], defaultLayoutId: 'cards' }
    respondLikeServer(template)
    renderEditor(template)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'セクション id' }), { target: { value: 'profile' } })
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect(payload?.layouts.map((layout) => Object.keys(layout.sections ?? {}))).toStrictEqual([['skills', 'profile']])
    expect(payload?.layouts[0]).toMatchObject({ sectionOrder: ['skills', 'profile'], removedItemUids: ['uid_name'] })
  })

  it('ほかのまとまりが使う識別子に変えると、元のまとまりの指定を捨て、ほかのまとまりの指定を上書きしない', async () => {
    // Test intent: 「追従で Fable が決めたこと」と契約 C-06・U-02・C-11 を、ほかのまとまりが使う識別子への変更では元の指定だけを捨て、既存の指定と未知の鍵を残す送信 payload と送信回数で固定する。
    respondLikeServer(templateWithLayoutRefs)
    renderEditor(templateWithLayoutRefs)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'セクション id' }), { target: { value: 'skills' } })
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [
        { id: 'first', name: '1 つ目', base: { pattern: '02' }, sections: { skills: { show: false, futureKnob: 'skills' } }, items: { uid_name: { show: false, futureKnob: 'keep' }, uid_age: { show: false } }, futureKey: 'keep' },
        { id: 'second', name: '2 つ目', base: { pattern: '02' }, items: { uid_age: { show: false } } }
      ],
      defaultLayoutId: 'first'
    })
  })

  it('識別子が予約語の間に隠したまとまりも、識別子を直すと指定ごと新しい識別子へ移る', async () => {
    // Test intent: 「追従で Fable が決めたこと」と契約 C-06・U-02・C-11 を、予約語の識別子で parse に通らない間に加えた指定も、識別子を直すと新しい識別子へ移り未知の鍵を残す送信 payload と送信回数で固定する。
    const template: CharacterSheetTemplateEntity = { ...initialTemplate, layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { basic: { futureKnob: 'keep' } } }], defaultLayoutId: 'cards' }
    respondLikeServer(template)
    renderEditor(template)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.change(within(templatePanel).getByRole('textbox', { name: 'セクション id' }), { target: { value: 'constructor' } })
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const layoutPanel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    fireEvent.click(within(layoutPanel).getByRole('checkbox', { name: '1 番目のレイアウト（カード）の 1 番目のセクション（基本）を表示' }))
    fireEvent.click(screen.getByRole('tab', { name: 'テンプレート編集' }))

    const updatedTemplatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    fireEvent.change(within(updatedTemplatePanel).getByRole('textbox', { name: 'セクション id' }), { target: { value: 'basic2' } })
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect({ layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      layouts: [{ id: 'cards', name: 'カード', base: { pattern: '02' }, sections: { basic2: { show: false, futureKnob: 'keep' } } }],
      defaultLayoutId: 'cards'
    })
  })

  it('非推奨版の見せ方は読むだけにし、今の値を選べない状態で見せる', () => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の見せ方の側の項（見せ方を書けるのは下書きと公開済みで、非推奨版はどの経路でも書けない = 契約 C-37）と、「削除と並べ替えで Fable が決めたこと」の読むだけのときは 3 つのボタンを出さない項、「名前と最初に表示する見せ方で Fable が決めたこと」の名前の入力欄の項（読むだけのときは今の名前の文字のまま出す）と選択の項（書けるときに 2 件以上あるときだけ出す）、「カードの設定で Fable が決めたこと」と「隠す設定で Fable が決めたこと」の読むだけのときの項（同じ部品を選べない状態で出し、今の値を見せる）に対し、非推奨版で入力欄と選択を出さず、設定の選択肢と隠す一覧をすべて選べなくし、今の値を選んだ形で見せることを固定する（今の値は先頭の選択肢と違う値にし、値を渡さないときに先頭が選ばれる形と見分ける）。
    const template: CharacterSheetTemplateEntity = {
      ...templateWithLayouts,
      status: 'deprecated',
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02', columns: 4, valueSize: 'large' }, sections: { basic: { show: false } } },
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
      ]
    }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expandSectionCards(panel)
    expect(within(panel).getByText('非推奨版のテンプレートの見せ方は変えられません')).toBeTruthy()
    expect(within(panel).queryByText('公開済みのテンプレートの見せ方は、変えるとすぐに身内のキャラクターの表示へ届きます')).toBeNull()
    expect(within(panel).queryByRole('button', { name: '見せ方を追加' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '1 番目の見せ方を上へ' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '1 番目の見せ方を下へ' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '1 番目の見せ方を削除' })).toBeNull()
    expect(within(panel).queryByRole('textbox', { name: '1 番目のレイアウト名' })).toBeNull()
    expect(within(panel).queryByRole('combobox', { name: '最初に表示する見せ方' })).toBeNull()
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).disabled)).toStrictEqual([true, true, true])
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の値の大きさ' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).disabled)).toStrictEqual([true, true])
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の説明' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).disabled)).toStrictEqual([true, true])
    expect(['1 番目のレイアウト（わたしの卓用）の 1 番目のセクション（基本）を表示', '1 番目のレイアウト（わたしの卓用）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示'].map((name) => (within(panel).getByRole('checkbox', { name }) as HTMLInputElement).disabled)).toStrictEqual([true, true])
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).checked)).toStrictEqual([false, false, true])
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の値の大きさ' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).checked)).toStrictEqual([false, true])
    expect(within(within(panel).getByRole('radiogroup', { name: '1 番目の見せ方の説明' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).checked)).toStrictEqual([false, true])
    expect(['1 番目のレイアウト（わたしの卓用）の 1 番目のセクション（基本）を表示', '1 番目のレイアウト（わたしの卓用）の 1 番目のセクション（基本）の 1 番目の項目（名前）を表示'].map((name) => (within(panel).getByRole('checkbox', { name }) as HTMLInputElement).checked)).toStrictEqual([false, true])
    expect(within(panel).getByText('わたしの卓用')).toBeTruthy()
    expect(within(panel).getByText('あの一覧')).toBeTruthy()
  })

  it('公開済みの見せ方は下書きと同じ操作を出し、変えるとすぐに届くことを知らせる', () => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の見せ方の側の項（見せ方を書けるのは下書きと公開済み = 契約 C-37）と見せ方のタブの注記の項（公開済みは変えるとすぐに届くことを知らせる = 契約 C-22）を、公開済みで追加・上へ・下へ・削除のボタンと名前の入力欄と最初に表示する見せ方の選択が出ること、公開済みの注記が出て非推奨版の注記が出ないことで固定する（設定の選択肢と隠す一覧を選べることは、下書きと公開済みの it.each が見る）。
    const template: CharacterSheetTemplateEntity = { ...templateWithLayouts, status: 'published' }
    respondLikeServer(template)
    renderEditor(template)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect(within(panel).getByText('公開済みのテンプレートの見せ方は、変えるとすぐに身内のキャラクターの表示へ届きます')).toBeTruthy()
    expect(within(panel).queryByText('非推奨版のテンプレートの見せ方は変えられません')).toBeNull()
    expect(within(panel).getByRole('button', { name: '見せ方を追加' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: '1 番目の見せ方を上へ' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: '1 番目の見せ方を下へ' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: '1 番目の見せ方を削除' })).toBeTruthy()
    expect(within(panel).getByRole('textbox', { name: '1 番目のレイアウト名' })).toBeTruthy()
    expect(within(panel).getByRole('combobox', { name: '最初に表示する見せ方' })).toBeTruthy()
  })

  it('下書きでは見せ方のタブに注記を出さない', () => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の見せ方のタブの注記の項（公開済みは変えるとすぐに届くことを知らせ、非推奨版は変えられないことを知らせる）に対し、下書きにはどちらの注記も出さないことを、見せ方を追加できる下書きで固定する（出ない側も見る）。
    respondLikeServer(initialTemplate)
    renderEditor()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    const panel = screen.getByRole('tabpanel', { name: 'シートレイアウト編集' })
    expect(within(panel).getByRole('button', { name: '見せ方を追加' })).toBeTruthy()
    expect(within(panel).queryByText('公開済みのテンプレートの見せ方は、変えるとすぐに身内のキャラクターの表示へ届きます')).toBeNull()
    expect(within(panel).queryByText('非推奨版のテンプレートの見せ方は変えられません')).toBeNull()
  })

  it('server と同じ整形後も自動保存を繰り返さない', async () => {
    // Test intent: 「Fable が決めたこと」の現在の自動保存をそのまま使う決定を、server 応答後の送信回数で固定する。
    respondLikeServer(templateWithoutLayouts)
    renderEditor(templateWithoutLayouts)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '見せ方を追加' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(1)
    expect(screen.getByText('保存しました。')).toBeTruthy()
  })

  it('保存失敗の再試行はシートレイアウト編集を選んだまま使える', async () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の保存エラーを作業タブの外に置く決定を固定する。
    mockedSaveTemplateDraft.mockResolvedValue({
      conflict: false,
      messages: ['一時的に保存できません'],
      retryable: true
    })
    renderEditor()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })
    expect(screen.getByRole('tab', { name: 'シートレイアウト編集', selected: true })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '再試行' }))
    })

    expect(mockedSaveTemplateDraft).toHaveBeenCalledTimes(2)
    expect(mockedSaveTemplateDraft.mock.calls.map(([, intent]) => intent)).toEqual(['save', 'save'])
  })

  it('保存の競合はシートレイアウト編集を選んだままでも再読み込みへ進める', async () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の並びの項（見出し、保存の状態と保存のエラーの表示、2 つのタブの順）に対し、競合の知らせ（文と「再読み込み」は同じ Alert）を作業画面のタブの外に置くことを、隠れたパネルを探さない role の検索で「再読み込み」に届くことから固定する。
    mockedSaveTemplateDraft.mockResolvedValue({ conflict: true, messages: ['draftRevision が競合しました'] })
    renderEditor()
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })

    expect(screen.getByRole('tab', { name: 'シートレイアウト編集', selected: true })).toBeTruthy()
    expect(screen.getByRole('button', { name: '再読み込み' })).toBeTruthy()
  })

  it('プレビューと作業画面を往復しても試入力値を保ち、保存payloadへ混ぜない', async () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の各パネル内の一時状態を消さない決定を固定する。
    respondLikeServer(initialTemplate)
    renderEditor()
    const preview = within(screen.getByRole('tabpanel', { name: '入力プレビュー' }))
    fireEvent.change(preview.getByLabelText('名前'), { target: { value: 'アリス' } })

    fireEvent.click(screen.getByRole('tab', { name: /^プレビュー$/ }))
    const layoutPreview = within(screen.getByRole('tabpanel', { name: /^プレビュー$/ }))
    expect(layoutPreview.getByText('アリス')).toBeTruthy()
    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
    // 自動保存前の設定をプレビューへ渡す。公開やserver応答は不要。
    fireEvent.click(screen.getByRole('button', { name: '1 番目の見せ方を削除' }))
    fireEvent.click(screen.getByRole('button', { name: '見せ方を追加' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getByRole('radio', { name: '4つ' }))
    fireEvent.click(screen.getByRole('tab', { name: /^プレビュー$/ }))
    const previewPanel = screen.getByRole('tabpanel', { name: /^プレビュー$/ })
    expect(previewPanel.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('4')
    expect(within(previewPanel).getByText('アリス')).toBeTruthy()
    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()
    await advanceAutosave()
    const savedPayload = mockedSaveTemplateDraft.mock.calls[0]?.[2]
    expect(savedPayload).toBeDefined()
    expect(JSON.stringify(savedPayload)).not.toContain('アリス')
    expect(savedPayload).not.toHaveProperty('previewValues')

    fireEvent.click(screen.getByRole('tab', { name: 'テンプレート編集' }))

    const restoredPreview = within(screen.getByRole('tabpanel', { name: '入力プレビュー' }))
    expect((restoredPreview.getByLabelText('名前') as HTMLInputElement).value).toBe('アリス')
  })

  it('シートレイアウト編集から検証すると結果が見えるタブへ戻る', () => {
    // Test intent: 「指示書を下書きするときに Fable が決めたこと」の検証時に編集面と検証結果を選ぶ決定を固定する。
    respondLikeServer(validationErrorTemplate)
    renderEditor(validationErrorTemplate)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(screen.getByRole('button', { name: '検証' }))

    expect(screen.getByRole('tab', { name: 'テンプレート編集', selected: true })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '検証結果', selected: true })).toBeTruthy()
    expect(screen.getByText('検証エラー')).toBeTruthy()
  })
})

/**
 * Test intent: layout-s8-decisions-2026-11-03.md の節「S8e の指示書を下書きするときに Fable が決めたこと（2026-11-04）」のうち、下書き以外のときにテンプレート編集を読むだけにする項を固定する。
 * 下の各 it の 1 行目は、この節を「読むだけで Fable が決めたこと」と書き、layout-contract-2026-09-27.md に同じ規則の行があるときだけ契約の番号を足す。
 * 包みは fieldset の disabled で部品をまとめて止めるので、部品の `.disabled` は false のままになる。止まっていることは `matches(':disabled')` で見る（jsdom の :disabled は fieldset の祖先を見る。押しても handler は走るので、押して変わらないことでは見ない）。NumberInput の増減ボタンだけは自分の disabled を持つので `.disabled` で見る。
 */
describe('TemplateEditorV3 template tab when not draft', () => {
  // Invariant: まとまりにブロックとプールを、項目に上限と下限と増減量を持つトラックを置き、NumberInput を使う入力のうち、まとまりのカードとトラックの詳細に出る 5 つ（ブロックの上限予算・プールの予算・トラックの上限・下限・増減量）がすべて描かれる形にする（number scalar の上限はこの詳細に出ないので、別の it で見る）。トラックは最初の項目なので、開いたときに詳細が出る。
  function readOnlyTemplate(status: CharacterSheetTemplateEntity['status']): CharacterSheetTemplateEntity {
    return {
      ...initialTemplate,
      status,
      sections: [
        {
          id: 'basic',
          label: '基本',
          blocks: [{ id: 'combat', label: '戦闘', cap: 10 }],
          pools: [{ id: 'career', label: '職業ポイント', total: 100, partsKey: 'career' }],
          fields: [
            { id: 'hp', uid: 'uid_hp', label: 'HP', type: 'track', max: 10, min: 0, style: 'gauge', role: { kind: 'resource', deltas: [-1] } }
          ]
        }
      ]
    }
  }

  // 包みが止める部品の集め方。見て回る操作（まとまりのタブ・右の列）は包みの外なので数えない。
  function structureControls(): HTMLElement[] {
    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    const rightPanePanels = ['入力プレビュー', '検証結果'].map((name) => {
      const tab = within(templatePanel).getByRole('tab', { name })
      const panelId = tab.getAttribute('aria-controls')
      const panel = panelId === null ? null : document.getElementById(panelId)
      if (panel === null) throw new Error(`${name}の tabpanel が見つかりません`)
      return panel
    })

    return Array.from(templatePanel.querySelectorAll<HTMLElement>('input, textarea, select, button')).filter(
      (control) =>
        control.getAttribute('role') !== 'tab' && rightPanePanels.every((panel) => !panel.contains(control))
    )
  }

  afterEach(cleanup)

  it.each(['published', 'deprecated'] as const)('下書き以外（%s）のとき、テンプレート編集の入力と操作をすべて止める', (status) => {
    // Test intent: 「読むだけで Fable が決めたこと」の包む 3 か所を、テンプレート編集の部品（まとまりのタブと右の列を除く）がすべて :disabled になることで固定する。数は下書きの it と同じ literal で見る（少ない部品の上で「すべて」が空振りしないように）。
    renderEditor(readOnlyTemplate(status))
    const controls = structureControls()

    expect(controls).toHaveLength(66)
    expect(controls.filter((control) => !control.matches(':disabled'))).toEqual([])
  })

  it('下書きのとき、テンプレート編集の部品は自分の disabled のほかでは止まらない', () => {
    // Test intent: 「読むだけで Fable が決めたこと」の包みの条件が下書きを止めないことを、下書き以外の it と同じ部品・同じ数で、:disabled が部品自身の disabled と一致することで固定する（両側で見る。ブロックの上へ・下へのように、下書きでも自分の disabled で止まる部品がある）。
    renderEditor(readOnlyTemplate('draft'))
    const controls = structureControls()

    expect(controls).toHaveLength(66)
    expect(controls.filter((control) => control.matches(':disabled') !== (control as HTMLInputElement).disabled)).toEqual([])
  })

  it('公開済みでも、まとまりのタブ・項目の一覧・右の列は使える', () => {
    // Test intent: 「読むだけで Fable が決めたこと」の包まないもの（見て回る操作）を、公開済みで、まとまりのタブを押すとまとまりが替わり、項目の一覧を押すと詳細が替わり、右の列のタブと入力プレビューの入力が :disabled でないことで固定する。
    const template: CharacterSheetTemplateEntity = { ...initialTemplate, status: 'published', sections: [{ id: 'basic', label: '基本', fields: [{ id: 'name', uid: 'uid_name', label: '名前', type: 'scalar', valueType: 'text' }] }, { id: 'skills', label: '技能', fields: [{ id: 'climb', uid: 'uid_climb', label: '登攀', type: 'scalar', valueType: 'number' }, { id: 'dodge', uid: 'uid_dodge', label: '回避', type: 'scalar', valueType: 'number' }] }] }
    renderEditor(template)

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    // NOTE: 入力プレビューもまとまりをタブで描くので、テンプレート編集のパネルには「技能」のタブが 2 つある。文書の順で先にあるのが左の列のまとまりのタブで、同じ spec の it「section タブ切替時に field 詳細を閉じ、元のタブへ戻ると復元する」と同じ引き方にする。
    const skillsTab = within(templatePanel).getAllByRole('tab', { name: '技能' })[0]!
    expect(skillsTab.matches(':disabled')).toBe(false)
    fireEvent.click(skillsTab)
    expect((within(templatePanel).getByRole('textbox', { name: 'セクション表示名' }) as HTMLInputElement).value).toBe('技能')

    const dodgeRow = within(templatePanel).getByText('dodge / scalar').closest('.mantine-Paper-root')
    expect(dodgeRow).not.toBeNull()
    fireEvent.click(dodgeRow!)
    expect((within(templatePanel).getByRole('textbox', { name: '表示名' }) as HTMLInputElement).value).toBe('回避')

    const inputPreviewTab = within(templatePanel).getByRole('tab', { name: '入力プレビュー' })
    const validationResultsTab = within(templatePanel).getByRole('tab', { name: '検証結果' })
    expect(inputPreviewTab.matches(':disabled')).toBe(false)
    expect(validationResultsTab.matches(':disabled')).toBe(false)
    const inputPreviewPanel = within(templatePanel).getByRole('tabpanel', { name: '入力プレビュー' })
    const previewInputs = within(inputPreviewPanel).getAllByRole('textbox')
    expect(previewInputs.length).toBeGreaterThan(0)
    expect(previewInputs.filter((input) => input.matches(':disabled'))).toEqual([])
  })

  it.each([['draft', false], ['published', true], ['deprecated', true]] as const)('%s のとき、NumberInput の増減ボタンの disabled は %s', (status, disabled) => {
    // Test intent: 「読むだけで Fable が決めたこと」の NumberInput に自分の disabled も渡す項を、readOnlyTemplate が描く、NumberInput を使う 5 つの入力それぞれの増減ボタン（2 つずつ）の .disabled で固定する（fieldset では増減ボタンの pointerdown が止まらず、.disabled も false のまま）。
    renderEditor(readOnlyTemplate(status))

    for (const name of ['ブロック 1 の上限予算', 'プール 1 の予算', '上限', '下限', '増減量 1']) {
      const input = screen.getByRole('textbox', { name })
      const root = input.closest('.mantine-NumberInput-root')
      expect(root).not.toBeNull()
      expect(
        Array.from(root!.querySelectorAll<HTMLButtonElement>('button[data-direction]')).map((button) => button.disabled)
      ).toEqual([disabled, disabled])
    }
  })

  it.each([['draft', false], ['published', true], ['deprecated', true]] as const)('%s のとき、number scalar の上限の増減ボタンの disabled は %s', (status, disabled) => {
    // Test intent: 「読むだけで Fable が決めたこと」の NumberInput に自分の disabled も渡す項を、readOnlyTemplate が描かない number scalar の上限（項目の詳細に出る入力は、選んでいる項目の型で変わる）の増減ボタンの .disabled で固定する。
    renderEditor({ ...templateWithField({ id: 'score', uid: 'uid_score', label: 'score', type: 'scalar', valueType: 'number' }), status })

    const root = screen.getByRole('textbox', { name: '上限' }).closest('.mantine-NumberInput-root')
    expect(root).not.toBeNull()
    expect(Array.from(root!.querySelectorAll<HTMLButtonElement>('button[data-direction]')).map((button) => button.disabled)).toEqual([disabled, disabled])
  })

  it.each([['draft', false], ['published', true], ['deprecated', true]] as const)('%s のとき、「公開する」の disabled は %s', (status, disabled) => {
    // Test intent: 「読むだけで Fable が決めたこと」の「公開する」は下書きのときだけ押せる項を、3 つの状態の .disabled で固定する（server の公開は下書きだけを受ける）。
    renderEditor(readOnlyTemplate(status))

    expect((screen.getByRole('button', { name: '公開する' }) as HTMLButtonElement).disabled).toBe(disabled)
  })

  it.each([['published', '公開済みのテンプレートの項目とメタ情報は変えられません。見せ方は「シートレイアウト編集」で変えられます'], ['deprecated', '非推奨版のテンプレートは変えられません']] as const)('%s のとき、テンプレート編集の先頭に「%s」と出し、包みの外に置く', (status, message) => {
    // Test intent: 「読むだけで Fable が決めたこと」のテンプレート編集の注記を、状態ごとの文と、文がパネルの最初の要素で包み（fieldset）の外にあることで固定する。
    renderEditor(readOnlyTemplate(status))

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    expect(within(templatePanel).getByText(message).closest('fieldset')).toBeNull()
    expect(templatePanel.firstElementChild).toBe(within(templatePanel).getByText(message))
  })

  it('下書きのとき、テンプレート編集に読むだけの注記を出さない', () => {
    // Test intent: 「読むだけで Fable が決めたこと」のテンプレート編集の注記を出すのは下書き以外のときだけであることを、下書きで 2 つの文がどちらも出ないことで固定する（出ない側も見る）。
    renderEditor(readOnlyTemplate('draft'))

    const templatePanel = screen.getByRole('tabpanel', { name: 'テンプレート編集' })
    expect(within(templatePanel).queryByText('公開済みのテンプレートの項目とメタ情報は変えられません。見せ方は「シートレイアウト編集」で変えられます')).toBeNull()
    expect(within(templatePanel).queryByText('非推奨版のテンプレートは変えられません')).toBeNull()
  })
})

/**
 * Test intent: layout-s8-decisions-2026-11-03.md の節「S8e の指示書を下書きするときに Fable が決めたこと（2026-11-04）」と節「S8e-3 の指示書を下書きするときに Fable が決めたこと（2026-11-04）」のうち、ひな形の状態ごとの書き手（公開済みは見せ方だけの保存、下書きは今の保存）と「保存」の項を固定する。
 * 下の各 it の 1 行目は、前の節を「公開済みの見せ方で Fable が決めたこと」、後の節を「配線で Fable が決めたこと」と書き、layout-contract-2026-09-27.md に同じ規則の行があるときだけ契約の番号を足す。
 * 保存中の編集・409・400・再試行・最後の見せ方を消したときの null は、書き手 2 本が共有する送信の状態機械と部品の書き込みの関数の振る舞いで、下書きの it と actions の spec が固定しているので、ここでは見ない（「配線で Fable が決めたこと」）。
 */
describe('TemplateEditorV3 writer by status', () => {
  // Invariant: 見せ方を 2 件持つ公開済みのひな形。1 番目はカードの並べ方で設定が無いので、一段に置く数を変えると、その見せ方の下地に鍵が 1 つ増える。
  const publishedTemplate: CharacterSheetTemplateEntity = {
    ...initialTemplate,
    status: 'published',
    layouts: [
      { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
      { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
    ],
    defaultLayoutId: 'aa_list'
  }

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  // Test prerequisite: 見せ方だけの保存の応答を server と同じ形にする（server の service と repository の updateLayouts）。版が合わなければ競合、合えば見せ方を server と同じ engine の関数で整えて（engine の prepareSheetLayouts と同じ parse → prune → normalize の順。validate と、状態と鍵の検査〔非推奨版の 409・3 キーの 400〕は通さない）版を 1 つ進め、見せ方以外の鍵は payload ではなく server の今の文書から返す（payload を返す mock では、見せ方だけの保存が運ばない編集が応答で消えるずれが見えない）。
  // mockImplementation は clearMocks で消えず、前の it の「server の今の文書」を持ち越すので、見せ方だけの保存を呼ぶ it は render の前に毎回呼ぶ。
  function respondToLayoutsLikeServer(initial: CharacterSheetTemplateEntity) {
    let current = initial
    mockedSaveTemplateLayouts.mockImplementation(async (_templateId, payload) => {
      if (payload.draftRevision !== current.draftRevision) {
        return { conflict: true, messages: ['draftRevision conflict'] }
      }
      const parsed = parseSheetLayouts(payload.layouts)
      if (!parsed.ok) {
        return { conflict: false, messages: parsed.issues.map((issue) => issue.message), retryable: false }
      }

      const merged = { ...current, layouts: payload.layouts, defaultLayoutId: payload.defaultLayoutId }
      const pruned = pruneSheetLayoutRefs(toSheetTemplate(current), toSheetTemplate(merged), parsed.layouts)
      current = { ...merged, layouts: normalizeSheetLayouts(toSheetTemplate(merged), pruned.layouts), draftRevision: current.draftRevision + 1 }
      return { template: current }
    })
  }

  it('公開済みで見せ方を変えると、見せ方だけの保存を 1 回だけ呼び、下書きの保存は呼ばない', async () => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の書き手の項（送信の 1 か所で送る値の status を見て、公開済みは見せ方だけの保存を呼ぶ）と契約 C-14・C-28 を、公開済みで一段に置く数を変えたときの呼び出しの回数・ひな形の id・見せ方の 3 キーで固定し、server と同じ形の応答の後に自動保存を繰り返さないことも見る。
    respondToLayoutsLikeServer(publishedTemplate)
    renderEditor(publishedTemplate)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(within(screen.getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getByRole('radio', { name: '4つ' }))
    await advanceAutosave()
    await advanceAutosave(AUTOSAVE_DEBOUNCE_MS * 2)

    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()
    expect(mockedSaveTemplateLayouts).toHaveBeenCalledTimes(1)
    expect(mockedSaveTemplateLayouts.mock.calls[0]?.[0]).toBe('template-1')
    const payload = mockedSaveTemplateLayouts.mock.calls[0]?.[1]
    expect({ draftRevision: payload?.draftRevision, layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      draftRevision: 1,
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02', columns: 4 } },
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'aa_list'
    })
    expect(screen.getByText('保存しました。')).toBeTruthy()
  })

  it('下書きで見せ方を変えると、今の保存だけを呼び、見せ方だけの保存は呼ばない', async () => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の書き手の項の「下書きは今の PUT の 1 本のまま」を、下書きで一段に置く数を変えたときに今の保存を autosave で 1 回だけ呼び、見せ方だけの保存を呼ばないことで固定する（公開済みの it と両側で見る）。
    const draftTemplate: CharacterSheetTemplateEntity = { ...publishedTemplate, status: 'draft' }
    mockedSaveTemplateDraft.mockImplementation(async (_templateId, _intent, payload) => ({ template: { ...payload, draftRevision: payload.draftRevision + 1 } }))
    renderEditor(draftTemplate)
    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))

    fireEvent.click(within(screen.getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getByRole('radio', { name: '4つ' }))
    await advanceAutosave()

    expect(mockedSaveTemplateLayouts).not.toHaveBeenCalled()
    expect(mockedSaveTemplateDraft.mock.calls.map(([, intent]) => intent)).toStrictEqual(['autosave'])
  })

  it('下書きを公開した直後から、見せ方は見せ方だけの保存で、公開の応答の版で送る', async () => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の書き手の項（送る値の status で選ぶ）と契約 C-26 を、下書きで「公開する」を押してから一段に置く数を変えたとき、テンプレート編集が読むだけになり、見せ方だけの保存が公開の応答の版で 1 回呼ばれることで固定する（開いたときの状態で書き手を選ぶ書き換えを見分ける）。
    const draftTemplate: CharacterSheetTemplateEntity = { ...publishedTemplate, status: 'draft' }
    mockedSaveTemplateDraft.mockImplementationOnce(async (_templateId, _intent, payload) => ({ template: { ...payload, status: 'published', draftRevision: payload.draftRevision + 1 } }))
    respondToLayoutsLikeServer({ ...publishedTemplate, draftRevision: 2 })
    renderEditor(draftTemplate)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '公開する' }))
    })
    expect(within(screen.getByRole('tabpanel', { name: 'テンプレート編集' })).getByRole('textbox', { name: 'テンプレート名' }).matches(':disabled')).toBe(true)

    fireEvent.click(screen.getByRole('tab', { name: 'シートレイアウト編集' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '1 番目の見せ方の一段に置く数' })).getByRole('radio', { name: '4つ' }))
    await advanceAutosave()

    expect(mockedSaveTemplateDraft.mock.calls.map(([, intent]) => intent)).toStrictEqual(['publish'])
    expect(mockedSaveTemplateLayouts.mock.calls.map(([, payload]) => payload.draftRevision)).toStrictEqual([2])
  })

  it('公開済みで「保存」を押すと、変えていなくても見せ方だけの保存を呼ぶ', async () => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の「保存」の項（公開済みでは下書きと同じく今すぐ保存として新しい書き手で送る）を、変えずに「保存」を押したときに見せ方だけの保存が今の 3 キーで 1 回呼ばれ、下書きの保存が呼ばれないことで固定する（intent で書き手を選ぶ書き換えを見分ける）。
    respondToLayoutsLikeServer(publishedTemplate)
    renderEditor(publishedTemplate)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })

    expect(mockedSaveTemplateDraft).not.toHaveBeenCalled()
    expect(mockedSaveTemplateLayouts).toHaveBeenCalledTimes(1)
    const payload = mockedSaveTemplateLayouts.mock.calls[0]?.[1]
    expect({ draftRevision: payload?.draftRevision, layouts: payload?.layouts, defaultLayoutId: payload?.defaultLayoutId }).toStrictEqual({
      draftRevision: 1,
      layouts: [
        { id: 'zz_table', name: 'わたしの卓用', base: { pattern: '02' } },
        { id: 'aa_list', name: 'あの一覧', base: { pattern: '01' } }
      ],
      defaultLayoutId: 'aa_list'
    })
    expect(screen.getByText('保存しました。')).toBeTruthy()
  })

  it.each([['draft', false], ['published', false], ['deprecated', true]] as const)('%s のとき、「保存」の disabled は %s', (status, disabled) => {
    // Test intent: 「公開済みの見せ方で Fable が決めたこと」の「保存」の項（非推奨版のときだけ押せない）と「配線で Fable が決めたこと」の「保存」も見せ方を書けるかの値で止める項と契約 C-37 を、3 つの状態の .disabled で固定する（押せる側も見る）。
    renderEditor({ ...publishedTemplate, status })

    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(disabled)
  })
})
