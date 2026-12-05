import { plainToInstance } from 'class-transformer'
import { validate, type ValidationError } from 'class-validator'
import { APP_VALIDATION_PIPE_OPTIONS } from '../../../core/http/validation-pipe.provider'
import { CreateCharacterSheetTemplateDto } from './create-character-sheet-template.dto'
import { UpdateCharacterSheetTemplateDto } from './update-character-sheet-template.dto'

const layouts = [{ id: 'table_play', name: '卓用', base: { pattern: '01' } }]

function validationErrorShape(errors: ValidationError[]): unknown[] {
  return errors.map((error) => ({
    property: error.property,
    constraints: Object.keys(error.constraints ?? {}),
    children: validationErrorShape(error.children ?? [])
  }))
}

describe('character sheet template layout DTOs', () => {
  // Test intent: create の whitelist 境界へ M-1 の 2 キーを追加し忘れる退行を、DTO 単体で検出する。
  it('Create DTO は layouts 配列と defaultLayoutId を受理する', async () => {
    const dto = plainToInstance(CreateCharacterSheetTemplateDto, {
      name: 'Template',
      layouts,
      defaultLayoutId: 'table_play'
    })

    await expect(validate(dto, APP_VALIDATION_PIPE_OPTIONS)).resolves.toEqual([])
    expect(dto.layouts).toEqual(layouts)
    expect(dto.defaultLayoutId).toBe('table_play')
  })

  // Test intent: update の whitelist 境界で null への既定解除と layouts 配列が落ちる退行を検出する。
  it('Update DTO は layouts 配列と null の defaultLayoutId を受理する', async () => {
    const dto = plainToInstance(UpdateCharacterSheetTemplateDto, {
      draftRevision: 1,
      layouts,
      defaultLayoutId: null
    })

    await expect(validate(dto, APP_VALIDATION_PIPE_OPTIONS)).resolves.toEqual([])
    expect(dto.layouts).toEqual(layouts)
    expect(dto.defaultLayoutId).toBeNull()
  })

  // Test intent: 更新の DTO が作成の DTO の鍵の一部を受け付けず、whitelist で黙って落とす退行（C-11）を検出する。
  it('C-11: Update DTO は作成の DTO の 13 キーと draftRevision をすべて受理して残す', async () => {
    const body = {
      name: 'Template',
      version: '1.0.0',
      schemaVersion: 3,
      gameSystemId: 'Cthulhu7th',
      tags: ['coc'],
      visibility: 'public',
      forkedFrom: { templateId: 'template-0', version: '0.9.0' },
      license: 'CC-BY-4.0',
      sections: [{ id: 'main', label: 'Main', fields: [] }],
      layouts,
      defaultLayoutId: 'table_play',
      tables: [{ id: 'damage-bonus', resultType: 'number', rows: [] }],
      settings: { rounding: 'floor' },
      draftRevision: 1
    }
    const dto = plainToInstance(UpdateCharacterSheetTemplateDto, body)

    await expect(validate(dto, APP_VALIDATION_PIPE_OPTIONS)).resolves.toEqual([])
    expect(dto).toEqual(body)
  })

  // Test intent: 更新の DTO が作成の DTO の validator（forkedFrom の入れ子の検査と、入れ子の未知キーを捨てる whitelist）か draftRevision の下限を受け継がず、不正な本文を通す退行を検出する。
  it.each([
    [
      'draftRevision の下限',
      { draftRevision: -1 },
      [{ property: 'draftRevision', constraints: ['min'], children: [] }],
      undefined
    ],
    [
      'forkedFrom の入れ子',
      { draftRevision: 1, forkedFrom: { templateId: 1, version: 1 } },
      [{
        property: 'forkedFrom',
        constraints: [],
        children: [
          { property: 'templateId', constraints: ['isString'], children: [] },
          { property: 'version', constraints: ['isString'], children: [] }
        ]
      }],
      { templateId: 1, version: 1 }
    ],
    [
      'forkedFrom の whitelist',
      { draftRevision: 1, forkedFrom: { templateId: 't', version: '1.0.0', extra: 'x' } },
      [],
      { templateId: 't', version: '1.0.0' }
    ],
    [
      'forkedFrom の空文字',
      { draftRevision: 1, forkedFrom: { templateId: '', version: '' } },
      [{
        property: 'forkedFrom',
        constraints: [],
        children: [
          { property: 'templateId', constraints: ['isNotEmpty'], children: [] },
          { property: 'version', constraints: ['isNotEmpty'], children: [] }
        ]
      }],
      { templateId: '', version: '' }
    ]
  ])('C-11: Update DTO は作成の DTO の validator と draftRevision の下限を受け継ぐ（%s）', async (
    _case,
    body,
    expectedErrors,
    expectedForkedFrom
  ) => {
    const dto = plainToInstance(UpdateCharacterSheetTemplateDto, body)
    const errors = await validate(dto, APP_VALIDATION_PIPE_OPTIONS)

    expect(validationErrorShape(errors)).toEqual(expectedErrors)
    expect(dto.forkedFrom).toEqual(expectedForkedFrom)
  })
})
