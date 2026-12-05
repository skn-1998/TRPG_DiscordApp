import { characterSheetTemplateEntitySchema } from './character-sheet-template.zod'

const entity = {
  templateId: 'template-1',
  status: 'draft' as const,
  version: '1.0.0',
  schemaVersion: 3 as const,
  name: 'Template',
  tags: [],
  visibility: 'private' as const,
  authorDiscordUserId: 'user-1',
  sections: [],
  tables: [],
  settings: { rounding: 'floor' as const },
  draftRevision: 1
}

describe('characterSheetTemplateEntitySchema layouts', () => {
  // Test intent: M-1 の 2 キーが persistence schema の parse で削除・拒否される退行を検出する。
  it('layouts と nullable な defaultLayoutId を受理する', () => {
    const layouts = [{ id: 'table_play', name: '卓用', base: { pattern: '01' } }]

    expect(characterSheetTemplateEntitySchema.parse({ ...entity, layouts, defaultLayoutId: 'table_play' })).toMatchObject({
      layouts,
      defaultLayoutId: 'table_play'
    })
  })

  it.each([
    ['layouts', { ...entity, defaultLayoutId: null }],
    ['defaultLayoutId', { ...entity, layouts: [] }]
  ] as const)('%s だけを省略した永続化入力を拒否する', (missingKey, input) => {
    const result = characterSheetTemplateEntitySchema.safeParse(input)

    // Test intent: 片方でも必須キーが欠けた入力を拒否し、片側だけ schema default が戻る変異を検出する。
    expect(result.success).toBe(false)
    if (result.success) throw new Error(`${missingKey} を省略した入力が受理されました`)
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: [missingKey] }))
  })

  // Test intent: 要素の形を api-contract で確かめ直す退行（U-20）を、engine が保持する形と object でない要素の 2 つで検出する。
  it.each([
    [
      '自前の constructor 鍵が null の見せ方',
      JSON.parse('{"id":"table_play","name":"卓用","base":{"pattern":"01"},"constructor":null}')
    ],
    ['object でない要素', 1]
  ])('U-20: layouts の要素の形を確かめずに受理する（%s）', (_label, element) => {
    const input = { ...entity, layouts: [element], defaultLayoutId: null }

    const result = characterSheetTemplateEntitySchema.safeParse(input)

    expect(result).toEqual({ success: true, data: input })
  })
})
