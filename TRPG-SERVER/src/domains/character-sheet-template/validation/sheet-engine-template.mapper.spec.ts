import { CharacterSheetTemplateEntity } from '../models/character-sheet-template.entity'
import { toEngineTemplate } from './sheet-engine-template.mapper'

describe('toEngineTemplate layout boundary', () => {
  // Test intent: presentation-only の 2 キーが engine の publish/materialize 入力へ漏れる退行を検出する。
  it('layouts と defaultLayoutId を出力しない', () => {
    const template: CharacterSheetTemplateEntity = {
      templateId: 'template-1',
      status: 'draft',
      version: '1.0.0',
      schemaVersion: 3,
      name: 'Template',
      tags: [],
      visibility: 'private',
      authorDiscordUserId: 'user-1',
      sections: [],
      layouts: [{ id: 'table_play', name: '卓用', base: { pattern: '01' } }],
      defaultLayoutId: 'table_play',
      tables: [],
      settings: { rounding: 'floor' },
      draftRevision: 1
    }

    const engineTemplate = toEngineTemplate(template)

    expect(engineTemplate).not.toHaveProperty('layouts')
    expect(engineTemplate).not.toHaveProperty('defaultLayoutId')
  })
})
