import type { SheetLayout, SheetTemplate } from '@trpg/sheet-engine'
import { createCardImageDocument } from './card-image-document'

const template: SheetTemplate = {
  templateId: 'fixture',
  name: '試験ひな形',
  version: '1.0.0',
  schemaVersion: 3,
  tags: [],
  visibility: 'private',
  authorDiscordUserId: 'owner-private',
  tables: [],
  settings: { rounding: 'floor' },
  sections: [
    {
      id: 'main',
      label: '能力',
      fields: [
        { type: 'scalar', uid: 'base', id: 'base', label: '非表示の元値', valueType: 'number' },
        {
          type: 'computed',
          uid: 'bonus',
          id: 'bonus',
          label: '補正',
          resultType: 'number',
          formula: '{main.base} - 9'
        },
        {
          type: 'list',
          uid: 'gear',
          id: 'gear',
          label: '持ち物',
          itemFields: [
            { type: 'scalar', uid: 'item', id: 'item', label: '名称', valueType: 'text' },
            { type: 'scalar', uid: 'memo', id: 'memo', label: '備考', valueType: 'text' }
          ]
        }
      ]
    }
  ]
}
const layouts: SheetLayout[] = [
  { id: 'battle', name: '戦闘', base: { pattern: '02', columns: 2 }, items: { base: { show: false } } }
]
const values = {
  base: 7,
  gear: [
    { rowId: 'new-row', item: '秘密の追加行' },
    { rowId: 'original', item: '革の盾', memo: '秘密の列' }
  ]
}
const refs = [{ uid: 'base' }, { uid: 'bonus' }, { uid: 'gear', rowId: 'original', columnUid: 'item' }]

it('完全なシートで計算し、表示する行と列の文字列だけをworkerへ渡す', () => {
  const doc = createCardImageDocument(template, layouts, 'battle', values, refs)
  expect(doc.columns).toBe(2)
  expect(doc.sections).toEqual([
    {
      label: '能力',
      rows: [
        { cells: [{ label: '補正', value: '-2' }] },
        { label: '持ち物', cells: [{ label: '名称', value: '革の盾' }] }
      ]
    }
  ])
  for (const secret of ['秘密', 'owner-private', '{main.base}', '非表示の元値', 'original', 'memo']) {
    expect(JSON.stringify(doc)).not.toContain(secret)
  }
  expect(
    createCardImageDocument(template, layouts, 'battle', { ...values, gear: values.gear.slice(0, 1) }, refs).sections[0]
      .rows
  ).toHaveLength(1)
})

it('参照が失効した見せ方を全件表示に切り替えない', () => {
  expect(() => createCardImageDocument(template, layouts, 'gone', values, refs)).toThrow('layout-unavailable')
})

it('カード順と配置解除を画像へ反映し、外した元値を計算に使う', () => {
  const notes: SheetTemplate['sections'][number] = {
    id: 'notes',
    label: '補足',
    fields: [{ type: 'scalar', uid: 'note', id: 'note', label: 'メモ', valueType: 'text' }]
  }
  const document = createCardImageDocument(
    { ...template, sections: [...template.sections, notes] },
    [{ ...layouts[0], items: undefined, sectionOrder: ['notes', 'main'], removedItemUids: ['base'] }],
    'battle',
    { ...values, note: 'テスト' },
    [...refs, { uid: 'note' }]
  )
  expect(document.sections.map(({ label }) => label)).toEqual(['補足', '能力'])
  expect(document.sections[1].rows[0].cells).toEqual([{ label: '補正', value: '-2' }])
  expect(document.sections[1].rows).toHaveLength(2)
})
