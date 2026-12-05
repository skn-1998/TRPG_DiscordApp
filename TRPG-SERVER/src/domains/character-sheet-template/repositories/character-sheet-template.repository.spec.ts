import { Test, TestingModule } from '@nestjs/testing'
import { getModelToken } from '@nestjs/mongoose'
import { Mongoose, type Model } from 'mongoose'
import { CharacterSheetTemplateRepository } from './character-sheet-template.repository'
import {
  CHARACTER_SHEET_TEMPLATE_MODEL,
  CharacterSheetTemplateDocument,
  CharacterSheetTemplateSchema
} from '../models/character-sheet-template.model'
import { CharacterSheetTemplateEntity } from '../models/character-sheet-template.entity'

describe('CharacterSheetTemplateRepository', () => {
  let repository: CharacterSheetTemplateRepository
  let model: any

  const createQuery = (resolveValue: unknown) => {
    const query: any = {}
    query.select = jest.fn().mockReturnValue(query)
    query.lean = jest.fn().mockReturnValue(query)
    query.sort = jest.fn().mockReturnValue(query)
    query.exec = jest.fn().mockResolvedValue(resolveValue)
    return query
  }

  const template: CharacterSheetTemplateEntity = {
    templateId: 'template-1',
    status: 'draft',
    version: '0.1.0',
    schemaVersion: 3,
    name: 'Template',
    tags: [],
    visibility: 'private',
    authorDiscordUserId: 'user-1',
    sections: [],
    layouts: [],
    defaultLayoutId: null,
    tables: [],
    settings: { rounding: 'floor' },
    draftRevision: 1
  }

  const legacyTemplate = {
    templateId: 'template-1',
    status: 'draft',
    version: '0.1.0',
    schemaVersion: 3,
    name: 'Template',
    tags: [],
    visibility: 'private',
    authorDiscordUserId: 'user-1',
    sections: [],
    tables: [],
    settings: { rounding: 'floor' },
    draftRevision: 1
  } as unknown as CharacterSheetTemplateEntity

  const storedLayoutTemplate: CharacterSheetTemplateEntity = {
    ...template,
    layouts: [{ id: 'a', name: 'A', base: { pattern: '01' } }],
    defaultLayoutId: 'a'
  }

  beforeEach(async () => {
    model = jest.fn()
    model.findOne = jest.fn()
    model.find = jest.fn()
    model.findOneAndUpdate = jest.fn()
    model.findOneAndDelete = jest.fn()

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        CharacterSheetTemplateRepository,
        {
          provide: getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL),
          useValue: model
        }
      ]
    }).compile()

    repository = moduleRef.get(CharacterSheetTemplateRepository)
  })

  const fullReadMethods: Array<
    [string, (document: CharacterSheetTemplateEntity) => Promise<CharacterSheetTemplateEntity | null>]
  > = [
    [
      'findById',
      (document) => {
        model.findOne.mockReturnValue(createQuery(document))
        return repository.findById('template-1')
      }
    ],
    [
      'updateDraft',
      (document) => {
        model.findOneAndUpdate.mockReturnValue(createQuery(document))
        return repository.updateDraft('template-1', 'user-1', 1, { name: 'Updated' })
      }
    ],
    [
      'updateLayouts',
      (document) => {
        model.findOneAndUpdate.mockReturnValue(createQuery(document))
        return repository.updateLayouts('template-1', 'user-1', 1, { layouts: [], defaultLayoutId: null })
      }
    ],
    [
      'patchMetadata',
      (document) => {
        model.findOneAndUpdate.mockReturnValue(createQuery(document))
        return repository.patchMetadata('template-1', 'user-1', { name: 'Updated' })
      }
    ],
    [
      'publish',
      (document) => {
        model.findOneAndUpdate.mockReturnValue(createQuery(document))
        return repository.publish('template-1', 'user-1', 1, new Date('2026-07-07T00:00:00.000Z'))
      }
    ],
    [
      'deprecatePublished',
      (document) => {
        model.findOneAndUpdate.mockReturnValue(createQuery(document))
        return repository.deprecatePublished('template-1', 'user-1')
      }
    ],
    [
      'removeDraft',
      (document) => {
        model.findOneAndDelete.mockReturnValue(createQuery(document))
        return repository.removeDraft('template-1', 'user-1')
      }
    ]
  ]

  it('作成時は save 後に toObject() で plain 化して返す', async () => {
    const toObject = jest.fn().mockReturnValue(template)
    const save = jest.fn().mockResolvedValue({ ...template, toObject })
    model.mockImplementation((arg: unknown) => ({ ...(arg as object), save }))

    const result = await repository.create(template)

    expect(model).toHaveBeenCalledWith(template)
    expect(save).toHaveBeenCalledTimes(1)
    expect(toObject).toHaveBeenCalledTimes(1)
    expect(result).toBe(template)
  })

  it.each(fullReadMethods)('%s は FULL 読取で legacy を補完し、保存済みレイアウトを保つ', async (_method, read) => {
    const legacyResult = await read(legacyTemplate)

    expect(legacyResult).toStrictEqual({ ...legacyTemplate, layouts: [], defaultLayoutId: null })

    const storedResult = await read(storedLayoutTemplate)

    // Test intent: 各 FULL 読取から補完を外す変異と、補完が保存値を上書きする変異を検出する。
    expect(storedResult).toStrictEqual(storedLayoutTemplate)
  })

  // Test intent: FULL 読取の補完が見せ方の空の object を消し、保存済みの値を読み直して書く複製と layouts を含まない draft の PUT で保存結果が変わる退行（C-11・C-18）を検出する。
  it.each(fullReadMethods)('C-11: %s は FULL 読取で見せ方の空の object の値を残す', async (_method, read) => {
    const layouts: CharacterSheetTemplateEntity['layouts'] = [{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack', knob: {} },
      sections: { main: { opts: {} } },
      items: { 'uid-hp': { extra: {} } },
      meta: {}
    }]
    const document = { ...template, layouts, defaultLayoutId: 'layout_a' }
    // Why: 経路が入力をその場で書き換えても気付けるよう、期待値は入力と object を共有しない写しにする。
    const expected = JSON.parse(JSON.stringify(layouts))

    const result = await read(document)

    expect(result?.layouts).toEqual(expected)
  })

  it('findById は templateId 条件・明示 select・lean で取得する', async () => {
    const query = createQuery(template)
    model.findOne.mockReturnValue(query)

    const result = await repository.findById('template-1')

    expect(model.findOne).toHaveBeenCalledWith({ templateId: 'template-1' })
    expect(query.select).toHaveBeenCalledWith(
      'templateId status version schemaVersion name gameSystemId tags visibility authorDiscordUserId forkedFrom license sections layouts defaultLayoutId tables settings draftRevision publishedAt createdAt updatedAt'
    )
    expect(query.lean).toHaveBeenCalledTimes(1)
    expect(result).toStrictEqual(template)
  })

  it('findListedSummariesForRequester は一覧へ full 読取のレイアウト既定を補完しない', async () => {
    const summaries = [{ templateId: 'template-1', name: 'Template' }]
    const query = createQuery(summaries)
    model.find.mockReturnValue(query)

    const result = await repository.findListedSummariesForRequester('user-1')

    const listFilter = model.find.mock.calls[0][0]
    expect(listFilter).toStrictEqual({
      $or: [{ authorDiscordUserId: 'user-1' }, { authorDiscordUserId: 'system', status: 'published' }]
    })
    expect(listFilter.$or).not.toContainEqual(expect.objectContaining({ authorDiscordUserId: 'other-user' }))
    expect(listFilter.$or).not.toContainEqual({ authorDiscordUserId: 'system', status: 'draft' })
    expect(listFilter.$or).not.toContainEqual({ authorDiscordUserId: 'system', status: 'deprecated' })
    // Test intent: 一覧で不要な layouts/defaultLayoutId を SUMMARY projection へ混入する退行を検出する。
    expect(query.select).toHaveBeenCalledWith(
      'templateId status version schemaVersion name gameSystemId tags visibility authorDiscordUserId forkedFrom license draftRevision publishedAt createdAt updatedAt -_id'
    )
    expect(query.select.mock.calls[0]?.[0]).not.toContain('layouts')
    expect(query.select.mock.calls[0]?.[0]).not.toContain('defaultLayoutId')
    expect(query.sort).toHaveBeenCalledWith({ updatedAt: -1 })
    expect(query.lean).toHaveBeenCalledTimes(1)
    expect(result).toBe(summaries)
    // Test intent: full entity 専用の補完を SUMMARY 読取へ誤って広げる退行を検出する。
    expect(result[0]).not.toHaveProperty('layouts')
    expect(result[0]).not.toHaveProperty('defaultLayoutId')
  })

  it('updateDraft は draftRevision を条件にして $inc する', async () => {
    const query = createQuery({ ...template, draftRevision: 2 })
    model.findOneAndUpdate.mockReturnValue(query)

    const result = await repository.updateDraft('template-1', 'user-1', 1, { name: 'Updated' })

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { templateId: 'template-1', authorDiscordUserId: 'user-1', status: 'draft', draftRevision: 1 },
      { $set: { name: 'Updated' }, $inc: { draftRevision: 1 } },
      { new: true }
    )
    expect(query.select).toHaveBeenCalledWith(
      'templateId status version schemaVersion name gameSystemId tags visibility authorDiscordUserId forkedFrom license sections layouts defaultLayoutId tables settings draftRevision publishedAt createdAt updatedAt'
    )
    expect(result).toStrictEqual({ ...template, draftRevision: 2 })
  })

  it('T-54: updateLayouts は状態と draftRevision を条件に 2 キーだけを保存して返す', async () => {
    const patch = { layouts: storedLayoutTemplate.layouts, defaultLayoutId: 'a' }
    const updated = { ...storedLayoutTemplate, draftRevision: 2 }
    const query = createQuery(updated)
    model.findOneAndUpdate.mockReturnValue(query)

    const result = await repository.updateLayouts('template-1', 'user-1', 1, patch)

    // Test intent: 状態列挙・CAS・$set 2 キー・版 increment・lean のいずれかを外す変異で赤にする。
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { templateId: 'template-1', authorDiscordUserId: 'user-1', status: { $in: ['draft', 'published'] }, draftRevision: 1 },
      { $set: patch, $inc: { draftRevision: 1 } },
      { new: true }
    )
    expect(query.select).toHaveBeenCalledWith(
      'templateId status version schemaVersion name gameSystemId tags visibility authorDiscordUserId forkedFrom license sections layouts defaultLayoutId tables settings draftRevision publishedAt createdAt updatedAt'
    )
    expect(query.lean).toHaveBeenCalledTimes(1)
    expect(result).toStrictEqual(updated)
  })

  it('patchMetadata は published/deprecated の name/tags のみを $set して返す', async () => {
    const query = createQuery({ ...template, name: 'Published Name' })
    model.findOneAndUpdate.mockReturnValue(query)

    await repository.patchMetadata('template-1', 'user-1', { name: 'Published Name' })

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { templateId: 'template-1', authorDiscordUserId: 'user-1', status: { $in: ['published', 'deprecated'] } },
      { $set: { name: 'Published Name' } },
      { new: true }
    )
    expect(query.lean).toHaveBeenCalledTimes(1)
  })

  it('publish は draftRevision が一致する draft のみを published に遷移する', async () => {
    const publishedAt = new Date('2026-07-07T00:00:00.000Z')
    const query = createQuery({ ...template, status: 'published', publishedAt })
    model.findOneAndUpdate.mockReturnValue(query)

    await repository.publish('template-1', 'user-1', 1, publishedAt)

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { templateId: 'template-1', authorDiscordUserId: 'user-1', status: 'draft', draftRevision: 1 },
      { $set: { status: 'published', publishedAt } },
      { new: true }
    )
  })

  it('deprecatePublished は published のみを deprecated に遷移する', async () => {
    const query = createQuery({ ...template, status: 'deprecated' })
    model.findOneAndUpdate.mockReturnValue(query)

    await repository.deprecatePublished('template-1', 'user-1')

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { templateId: 'template-1', authorDiscordUserId: 'user-1', status: 'published' },
      { $set: { status: 'deprecated' } },
      { new: true }
    )
  })

  it('removeDraft は draft のみを物理削除する', async () => {
    const query = createQuery(template)
    model.findOneAndDelete.mockReturnValue(query)

    const result = await repository.removeDraft('template-1', 'user-1')

    expect(model.findOneAndDelete).toHaveBeenCalledWith({
      templateId: 'template-1',
      authorDiscordUserId: 'user-1',
      status: 'draft'
    })
    expect(query.select).toHaveBeenCalledWith(
      'templateId status version schemaVersion name gameSystemId tags visibility authorDiscordUserId forkedFrom license sections layouts defaultLayoutId tables settings draftRevision publishedAt createdAt updatedAt'
    )
    expect(result).toStrictEqual(template)
  })

  it('mongoose schema は layouts と defaultLayoutId の既定 path を持つ', () => {
    // Test intent: @Prop の片方を落とし、mongoose strict が create/update からキーを削る退行を検出する。
    expect(CharacterSheetTemplateSchema.path('layouts')).toBeDefined()
    expect(CharacterSheetTemplateSchema.path('defaultLayoutId')).toBeDefined()
    expect(CharacterSheetTemplateSchema.path('layouts')?.options.default).toEqual([])
    expect(CharacterSheetTemplateSchema.path('defaultLayoutId')?.options.default).toBeNull()
  })

  // Test intent: 作成の insert に渡す値か作成の戻り値から見せ方の空の object が消え、作成と更新で保存結果が分かれる退行（C-11・C-18）を検出する。
  it('C-11: 作成は見せ方の空の object の値を insert と戻り値の両方に残す', async () => {
    const TemplateModel = new Mongoose().model('CharacterSheetTemplateMinimizeSpec', CharacterSheetTemplateSchema)
    const layouts = [
      {
        id: 'layout_a',
        name: 'A',
        base: { pattern: 'x', knob: {} },
        sections: { main: { opts: {} } },
        items: { uid_hp: { width: 2, extra: {} } },
        meta: {}
      }
    ]
    // Why: 経路が入力をその場で書き換えても気付けるよう、期待値は入力と object を共有しない写しにする。
    const expected = JSON.parse(JSON.stringify(layouts))
    let insertedLayouts: unknown
    TemplateModel.prototype.save = jest.fn(async function () {
      insertedLayouts = this.toBSON().layouts
      return this
    })
    const isolatedRepository = new CharacterSheetTemplateRepository(
      TemplateModel as unknown as Model<CharacterSheetTemplateDocument>
    )

    const created = await isolatedRepository.create({ ...template, layouts })

    expect(insertedLayouts).toEqual(expected)
    expect(created.layouts).toEqual(expected)
  })

  // Test intent: draft の PUT かレイアウト専用の PATCH の $set から見せ方の空の object が消え、作成と更新で保存結果が分かれる退行（C-11・C-18）を検出する。
  it.each([
    [
      'updateDraft',
      (layouts: CharacterSheetTemplateEntity['layouts']) =>
        repository.updateDraft('template-1', 'user-1', 1, { layouts })
    ],
    [
      'updateLayouts',
      (layouts: CharacterSheetTemplateEntity['layouts']) =>
        repository.updateLayouts('template-1', 'user-1', 1, { layouts, defaultLayoutId: null })
    ]
  ] as const)('C-11: %s は見せ方の空の object の値を $set にそのまま渡す', async (_method, update) => {
    const layouts: CharacterSheetTemplateEntity['layouts'] = [{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack', knob: {} },
      sections: { main: { opts: {} } },
      items: { 'uid-hp': { extra: {} } },
      meta: {}
    }]
    // Why: 経路が入力をその場で書き換えても気付けるよう、期待値は入力と object を共有しない写しにする。
    const expected = JSON.parse(JSON.stringify(layouts))
    model.findOneAndUpdate.mockReturnValue(createQuery({ ...template, layouts }))

    await update(layouts)

    expect(model.findOneAndUpdate.mock.calls.map(([, updateData]) => updateData.$set.layouts)).toEqual([expected])
  })
})
