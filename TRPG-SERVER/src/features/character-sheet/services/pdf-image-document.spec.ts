import type { PdfLayoutRevision, SheetTemplate } from '@trpg/sheet-engine'
import { createPdfImageDocument } from './pdf-image-document'

it('PDFの行番号と現在のrowIdを照合し、選んだ行・列の計算結果だけを配置する', () => {
  const template: SheetTemplate = { templateId: 't', name: 't', version: '1', schemaVersion: 3,
    settings: { rounding: 'floor' }, tags: [], visibility: 'private', authorDiscordUserId: 'owner', tables: [],
    sections: [{ id: 'main', label: '能力', fields: [{ type: 'list', uid: 'moves', id: 'moves', label: '技', itemFields: [
      { type: 'scalar', id: 'base', uid: 'base', label: '秘密', valueType: 'number' },
      { type: 'computed', id: 'power', uid: 'power', label: '威力', resultType: 'number', formula: '{row.base} + 1' }
    ] }] }] }
  const placements = [1,2].map(i => ({ placementId: 'p'+i, number: i, pageIndex: 0,
    rect: { x: 0, y: 1000*i, width: 1000, height: 1000 }, source: { kind: 'manual' as const },
    binding: { kind: 'listCell' as const, listFieldUid: 'moves', columnFieldUid: 'power', rowIndex: i, expectedType: 'computed:number' as const },
    appearance: { kind: 'text' as const, fontSizeAtScale1: 14, minFontSizeAtScale1: 10, multiline: false, align: 'left' as const, overflow: 'shrink' as const } }))
  const values = { moves: [{ rowId: 'new', base: 5000 }, { rowId: 'original', base: 8 }] }
  const revision = { placements } as PdfLayoutRevision
  const refs = [{ uid: 'moves', rowId: 'original', columnUid: 'power' }]
  const { document } = createPdfImageDocument(template, values, refs, revision)
  expect(document.overlays.map(item => [item.text, item.rect.y])).toEqual([['9', 2000]])
  for (const secret of ['5000', '秘密', 'power', 'original', 'binding', 'formula']) expect(JSON.stringify(document)).not.toContain(secret)
  expect(createPdfImageDocument(template, { moves: values.moves.slice(0, 1) }, refs, revision).document.overlays).toEqual([])
})
