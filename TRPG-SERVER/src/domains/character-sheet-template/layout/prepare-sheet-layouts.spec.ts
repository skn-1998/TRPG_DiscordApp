import type { SheetLayout } from '@trpg/sheet-engine'
import type { CharacterSheetTemplateEntity } from '../models/character-sheet-template.entity'
import { SHEET_LAYOUT_LIMITS, prepareSheetLayoutsForSave } from './prepare-sheet-layouts'

function entity(layouts: SheetLayout[] = [], defaultLayoutId: string | null = null): CharacterSheetTemplateEntity {
  return {
    templateId: 'template-1',
    status: 'draft',
    version: '0.1.0',
    schemaVersion: 3,
    name: 'Template',
    tags: [],
    visibility: 'private',
    authorDiscordUserId: 'user-1',
    sections: [{
      id: 'main',
      label: 'Main',
      fields: [{ id: 'hp', uid: 'uid_hp', label: 'HP', type: 'scalar', valueType: 'number' }]
    }],
    layouts,
    defaultLayoutId,
    tables: [],
    settings: { rounding: 'floor' },
    draftRevision: 1
  }
}

describe('prepareSheetLayoutsForSave', () => {
  it('U-27: 空 object 30 件の shape issue は先頭 20 件と超過件数 1 行だけを返す', () => {
    // Test intent: parse 失敗の応答上限を外し、入力より大きい 400 本文を生成する退行を検出する。
    const candidate = entity(Array.from({ length: 30 }, () => ({})) as SheetLayout[])

    const result = prepareSheetLayoutsForSave(null, candidate)

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid layouts')
    expect(result.issues).toHaveLength(21)
    expect(result.issues[0]).toContain('layouts[0]')
    expect(result.issues[20]).toBe('layouts: 他 70 件の不正')
  })

  it('C-30: before=null は参照を除去せず warnings を空で返す', () => {
    const layout: SheetLayout = {
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      items: { uid_hp: { width: 2 } }
    }

    // Test intent: before=null でも例外にならず、要求内容を保ち warnings が空である退行を検出する。
    const result = prepareSheetLayoutsForSave(null, entity([layout], layout.id))

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.issues.join(', '))
    expect(result.entity.layouts[0].items).toEqual(layout.items)
    expect(result.report.warnings).toEqual([])
  })

  it('U-23: 同じ name の 2 レイアウトは name-duplicate warning を 1 件返す', () => {
    const layouts: SheetLayout[] = [
      { id: 'layout_a', name: 'Duplicate', base: { pattern: 'stack' } },
      { id: 'layout_b', name: 'Duplicate', base: { pattern: 'stack' } }
    ]

    // Test intent: validate の警告を prepare の report に合流しない退行を検出する。
    const result = prepareSheetLayoutsForSave(null, entity(layouts, 'layout_a'))

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.issues.join(', '))
    expect(result.report.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-name-duplicate' })
    ])
  })

  it('U-27: validate 経路の issue も先頭上限と超過件数 1 行だけを返す', () => {
    const layouts: SheetLayout[] = Array.from({ length: 25 }, (_, index) => ({
      id: 'dup',
      name: `Layout ${index}`,
      base: { pattern: 'stack' }
    }))

    // Test intent: validate 失敗だけ応答上限を外し、全 issue を返す退行を検出する。
    const result = prepareSheetLayoutsForSave(null, entity(layouts, 'dup'))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid layouts')
    expect(result.issues).toHaveLength(21)
    expect(result.issues[20]).toBe('layouts: 他 5 件の不正')
  })

  // Test intent: 見せ方の上限が本文の上限以上になり、上限を超えた見せ方が 400 でなく 413 で返る退行（U-21・C-35）を検出する。
  // External contract: server は本文の上限を設定しておらず（main.ts）、body-parser の既定の 102,400 bytes が効く。本文の上限を設定する日は、この値もその定数に合わせる。
  it('U-21: 見せ方の大きさの上限は本文の上限より小さい', () => {
    expect(SHEET_LAYOUT_LIMITS.maxTotalBytes).toBeLessThan(102_400)
  })
})
