import { getModelToken } from '@nestjs/mongoose'
import { TypedEventService } from '../../core/events/typed-event.service'
import { Test, TestingModule } from '@nestjs/testing'
import { CharacterSheetTemplateService } from './character-sheet-template.service'
import { PdfLayoutService } from './pdf/pdf-layout.service'
import { CharacterSheetTemplateEntity } from './models/character-sheet-template.entity'
import { CHARACTER_SHEET_TEMPLATE_MODEL } from './models/character-sheet-template.model'
import { CharacterSheetTemplateRepository } from './repositories/character-sheet-template.repository'
import { SheetEngineTemplateValidationService } from './validation/sheet-engine-template-validation.service'
import { TEMPLATE_VALIDATION_PORT } from './validation/template-validation.port'

describe('CharacterSheetTemplate legacy read boundary', () => {
  let service: CharacterSheetTemplateService
  let model: any

  const createQuery = (resolveValue: unknown) => {
    const query: any = {}
    query.select = jest.fn().mockReturnValue(query)
    query.lean = jest.fn().mockReturnValue(query)
    query.exec = jest.fn().mockResolvedValue(resolveValue)
    return query
  }

  beforeEach(async () => {
    model = jest.fn()
    model.findOne = jest.fn()
    model.findOneAndUpdate = jest.fn()

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        CharacterSheetTemplateService,
        { provide: TypedEventService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
        { provide: PdfLayoutService, useValue: { validateReferences: jest.fn() } },
        CharacterSheetTemplateRepository,
        SheetEngineTemplateValidationService,
        {
          provide: getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL),
          useValue: model
        },
        {
          provide: TEMPLATE_VALIDATION_PORT,
          useExisting: SheetEngineTemplateValidationService
        }
      ]
    }).compile()

    service = moduleRef.get(CharacterSheetTemplateService)
  })

  it('legacy draft の name だけを更新しても省略したレイアウト既定を $set へ混入しない', async () => {
    const legacyDraft = {
      templateId: 'legacy-template',
      status: 'draft',
      version: '1.0.0',
      schemaVersion: 3,
      name: 'Legacy',
      tags: [],
      visibility: 'private',
      authorDiscordUserId: 'user-1',
      sections: [],
      tables: [],
      settings: { rounding: 'floor' },
      draftRevision: 1
    } as unknown as CharacterSheetTemplateEntity
    model.findOne.mockReturnValue(createQuery(legacyDraft))
    model.findOneAndUpdate.mockReturnValue(createQuery({ ...legacyDraft, name: 'Updated', draftRevision: 2 }))

    // Test intent: legacy 読取の補完を消すと Zod 検査が 400 になり、省略キーを $set に補う変異も完全一致で検出する。
    await expect(
      service.update('legacy-template', { draftRevision: 1, name: 'Updated' }, 'user-1')
    ).resolves.toMatchObject({ name: 'Updated', layouts: [], defaultLayoutId: null })
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { templateId: 'legacy-template', authorDiscordUserId: 'user-1', status: 'draft', draftRevision: 1 },
      { $set: { name: 'Updated' }, $inc: { draftRevision: 1 } },
      { new: true }
    )
  })
})
