import type { SheetTemplate } from '@trpg/sheet-engine'
import { buildSheetDisplayValues } from './form-values'

const template: SheetTemplate = {
  templateId: 'template-1',
  name: '表示値テスト',
  version: '1.0.0',
  schemaVersion: 3,
  tags: [],
  visibility: 'private',
  authorDiscordUserId: 'discord-user-1',
  sections: [{
    id: 'main',
    label: 'メイン',
    fields: [
      { id: 'number', uid: 'main.number', label: '数値', type: 'scalar', valueType: 'number' },
      {
        id: 'computed',
        uid: 'main.computed',
        label: '算出値',
        type: 'computed',
        resultType: 'number',
        formula: '7'
      },
      { id: 'roll', uid: 'main.roll', label: '判定', type: 'roll', notation: '1d100' }
    ]
  }],
  tables: [],
  settings: { rounding: 'floor' }
}

/**
 * Test intent: front AI.md の D-R2 と「テンプレートの見せ方」が TFR を描画の正本とするため、
 * TFR に渡す値の組み立て（評価の失敗の扱い・補填する型・raw の優先）を form-values.ts の Invariant のまま固定する。
 */
describe('buildSheetDisplayValues', () => {
  it('computed・roll 以外の未保存項目は undefined の own key で評価値を覆う', () => {
    const displayValues = buildSheetDisplayValues({ template, values: {} })

    expect(Object.prototype.hasOwnProperty.call(displayValues, 'main.number')).toBe(true)
    expect(displayValues['main.number']).toBeUndefined()
  })

  it('computed と roll は raw 値がなければ評価値を表示する', () => {
    const displayValues = buildSheetDisplayValues({ template, values: {} })

    expect(displayValues['main.computed']).toBe(7)
    expect(displayValues['main.roll']).toBe('1d100')
  })

  it('raw 値は同じ uid の評価値より優先される', () => {
    const displayValues = buildSheetDisplayValues({
      template,
      values: { 'main.computed': 99 }
    })

    expect(displayValues['main.computed']).toBe(99)
  })

  it('評価が失敗しても例外を出さず computed を Error に退化させる', () => {
    const brokenTemplate: SheetTemplate = {
      ...template,
      sections: [{
        ...template.sections[0]!,
        // 自己参照は engine が循環として検出し、評価全体を例外で終わらせる。
        fields: template.sections[0]!.fields.map((field) => field.type === 'computed'
          ? { ...field, formula: '{main.computed}' }
          : field)
      }]
    }

    const displayValues = buildSheetDisplayValues({ template: brokenTemplate, values: {} })

    expect(displayValues['main.computed']).toBe('Error')
    expect(Object.prototype.hasOwnProperty.call(displayValues, 'main.number')).toBe(true)
    expect(displayValues['main.number']).toBeUndefined()
  })
})
