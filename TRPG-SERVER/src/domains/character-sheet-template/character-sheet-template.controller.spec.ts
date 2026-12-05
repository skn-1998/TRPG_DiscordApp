import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  INestApplication,
  UnauthorizedException
} from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import type { Request } from 'express'
import request from 'supertest'
import { AppConfigService } from '../../config/config.service'
import { APP_GLOBAL_EXCEPTION_FILTER_PROVIDER } from '../../core/http/global-exception.filter'
import { APP_VALIDATION_PIPE_PROVIDER } from '../../core/http/validation-pipe.provider'
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard'
import { CharacterSheetTemplateController } from './character-sheet-template.controller'
import { CharacterSheetTemplateService } from './character-sheet-template.service'
import { CharacterSheetTemplateEntity, CharacterSheetTemplateSummary } from './models/character-sheet-template.entity'

describe('CharacterSheetTemplateController', () => {
  let controller: CharacterSheetTemplateController
  let service: jest.Mocked<CharacterSheetTemplateService>
  let app: INestApplication

  const user = { discordUserId: 'user-1', username: 'tester' }
  let guardUser: typeof user | null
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
  const saveResponse = { ...template, layoutReport: { warnings: [] } }

  const jwtAuthGuardMock = {
    canActivate: jest.fn((context: ExecutionContext) => {
      const request = context.switchToHttp().getRequest<Request>()
      if (guardUser) {
        request.user = guardUser
      }
      return true
    })
  }

  const requestFromGuard = () => {
    const request = {} as any
    jwtAuthGuardMock.canActivate({
      switchToHttp: () => ({ getRequest: () => request })
    } as unknown as ExecutionContext)
    return request
  }

  beforeEach(async () => {
    guardUser = user
    jwtAuthGuardMock.canActivate.mockClear()

    const serviceMock = {
      create: jest.fn(),
      fork: jest.fn(),
      findSummaries: jest.fn(),
      findOne: jest.fn(),
      resolvePinnedRevision: jest.fn(),
      update: jest.fn(),
      updateLayouts: jest.fn(),
      publish: jest.fn(),
      remove: jest.fn()
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [CharacterSheetTemplateController],
      providers: [
        { provide: CharacterSheetTemplateService, useValue: serviceMock },
        {
          provide: AppConfigService,
          useValue: { get: jest.fn(() => 'test') }
        },
        APP_VALIDATION_PIPE_PROVIDER,
        APP_GLOBAL_EXCEPTION_FILTER_PROVIDER
      ]
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(jwtAuthGuardMock)
      .compile()

    controller = moduleRef.get(CharacterSheetTemplateController)
    service = moduleRef.get(CharacterSheetTemplateService)
    app = moduleRef.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    await app.close()
    jest.clearAllMocks()
  })

  it('POST /sheet-templates は JWT の discordUserId を author として service に渡す', async () => {
    service.create.mockResolvedValue(saveResponse)

    const dto = { name: 'Template', authorDiscordUserId: 'client-user' } as any
    const result = await controller.create(dto, requestFromGuard())

    expect(service.create).toHaveBeenCalledWith(dto, 'user-1')
    expect(result).toBe(saveResponse)
  })

  it('POST /sheet-templates は複数の BadRequest 診断を details に非損失で載せる', async () => {
    service.create.mockRejectedValueOnce(new BadRequestException(['first issue', 'second issue']))

    const response = await request(app.getHttpServer()).post('/sheet-templates').send({ name: 'Template' }).expect(400)

    expect(response.body).toStrictEqual({
      success: false,
      message: 'エラーが発生しました',
      timestamp: expect.any(Number),
      requestId: expect.any(String),
      error: 'first issue, second issue',
      details: [{ message: 'first issue' }, { message: 'second issue' }]
    })
    expect(service.create).toHaveBeenCalledWith({ name: 'Template' }, 'user-1')
  })

  it('POST /sheet-templates/:id/fork は 201 で id と discordUserId を fork に渡す', async () => {
    service.fork.mockResolvedValue(saveResponse)

    const response = await request(app.getHttpServer()).post('/sheet-templates/template-1/fork').expect(201)

    expect(response.body).toStrictEqual(saveResponse)
    expect(service.fork).toHaveBeenCalledWith('template-1', 'user-1')
  })

  it('POST /sheet-templates/:id/fork は body の visibility を無視して 2 引数で service.fork へ委譲する', async () => {
    service.fork.mockResolvedValue(saveResponse)

    await request(app.getHttpServer())
      .post('/sheet-templates/template-1/fork')
      .send({ visibility: 'public' })
      .expect(201)

    expect(service.fork).toHaveBeenCalledWith('template-1', 'user-1')
    expect(service.fork).toHaveBeenCalledTimes(1)
  })

  it('GET /sheet-templates は自分の全テンプレートと system published の summary 一覧を取得する', async () => {
    const summaries: CharacterSheetTemplateSummary[] = [
      {
        templateId: 'own-private',
        status: 'draft',
        version: '0.1.0',
        schemaVersion: 3,
        name: 'Own private',
        tags: [],
        visibility: 'private',
        authorDiscordUserId: 'user-1',
        draftRevision: 1
      },
      {
        templateId: 'system-published',
        status: 'published',
        version: '1.0.0',
        schemaVersion: 3,
        name: 'System published',
        tags: ['legacy'],
        visibility: 'private',
        authorDiscordUserId: 'system',
        draftRevision: 1
      }
    ]
    service.findSummaries.mockResolvedValue(summaries)

    const result = await controller.findSummaries(requestFromGuard())

    expect(result).toBe(summaries)
    expect(service.findSummaries).toHaveBeenCalledWith('user-1')
  })

  it('GET /sheet-templates/:id は所有者チェックを service に委譲する', async () => {
    service.findOne.mockResolvedValue(template)

    await expect(controller.findOne({ id: 'template-1' }, requestFromGuard())).resolves.toBe(template)
    expect(service.findOne).toHaveBeenCalledWith('template-1', 'user-1')
  })

  it('GET /sheet-templates/:id/revisions/:version は id/version/discordUserId を resolvePinnedRevision に渡す', async () => {
    const pinned = { ...template, status: 'published' as const, version: '1.2.0' }
    service.resolvePinnedRevision.mockResolvedValue(pinned)

    await expect(
      controller.findPinnedRevision({ id: 'template-1', version: '1.2.0' }, requestFromGuard())
    ).resolves.toBe(pinned)
    expect(service.resolvePinnedRevision).toHaveBeenCalledWith('template-1', '1.2.0', 'user-1')
  })

  it('GET /sheet-templates/:id/revisions/:version は最新素引きの findOne を経由しない', async () => {
    service.resolvePinnedRevision.mockResolvedValue(template)

    await request(app.getHttpServer()).get('/sheet-templates/template-1/revisions/1.2.0').expect(200)

    expect(service.resolvePinnedRevision).toHaveBeenCalledWith('template-1', '1.2.0', 'user-1')
    expect(service.findOne).not.toHaveBeenCalled()
  })

  // 解決できない version は service の ConflictException が 409 として素通りする。
  // path segment は空になり得ないため、DTO の @IsNotEmpty による 400 は HTTP 経由では踏めない。
  it('GET /sheet-templates/:id/revisions/:version は解決できない version を 409 で返す', async () => {
    service.resolvePinnedRevision.mockRejectedValueOnce(
      new ConflictException('pinned sheet template revision must be published or deprecated at the requested version')
    )

    const response = await request(app.getHttpServer()).get('/sheet-templates/template-1/revisions/9.9.9').expect(409)

    expect(response.body.success).toBe(false)
    expect(service.resolvePinnedRevision).toHaveBeenCalledWith('template-1', '9.9.9', 'user-1')
  })

  it('GET /sheet-templates/:id/revisions/:version は user が無い場合 401', async () => {
    guardUser = null

    await expect(
      controller.findPinnedRevision({ id: 'template-1', version: '1.2.0' }, requestFromGuard())
    ).rejects.toBeInstanceOf(UnauthorizedException)
    expect(service.resolvePinnedRevision).not.toHaveBeenCalled()
  })

  it('PUT /sheet-templates/:id は draftRevision 付き body を service に渡す', async () => {
    const dto = { draftRevision: 1, name: 'Updated' }
    service.update.mockResolvedValue({ ...saveResponse, name: 'Updated' })

    await controller.update({ id: 'template-1' }, dto, requestFromGuard())

    expect(service.update).toHaveBeenCalledWith('template-1', dto, 'user-1')
  })

  it('C-40: PUT /sheet-templates/:id は応答 body に layoutReport を載せる', async () => {
    service.update.mockResolvedValue(saveResponse)

    // Test intent: controller が保存警告を entity 応答から落とす退行を検出する。
    const response = await request(app.getHttpServer())
      .put('/sheet-templates/template-1')
      .send({ draftRevision: 1 })
      .expect(200)

    expect(response.body.layoutReport).toStrictEqual({ warnings: [] })
  })

  it('U-20: PUT は layouts 内の未知キー columns を whitelist で落とさず service に渡す', async () => {
    service.update.mockResolvedValue(saveResponse)
    const dto = {
      draftRevision: 1,
      layouts: [{ id: 'layout_a', name: 'Layout A', base: { pattern: 'stack' }, columns: 3 }],
      defaultLayoutId: 'layout_a'
    }

    // Test intent: DTO の nested validation 導入で未確定語彙を HTTP 境界が削る退行を検出する。
    await request(app.getHttpServer()).put('/sheet-templates/template-1').send(dto).expect(200)

    expect(service.update.mock.calls[0][1].layouts?.[0]).toMatchObject({ columns: 3 })
  })

  it('U-20: PUT の shape 不正は 400 details に layouts path を載せる', async () => {
    service.update.mockRejectedValueOnce(new BadRequestException([
      'layouts[0].name: Invalid sheet layout shape: expected string'
    ]))

    // Test intent: 実 pipe を通った生 JSON の shape 診断を HTTP 応答で失う退行を検出する。
    const response = await request(app.getHttpServer())
      .put('/sheet-templates/template-1')
      .send({ draftRevision: 1, layouts: [{ id: 'a' }], defaultLayoutId: 'a' })
      .expect(400)

    expect(response.body.details).toEqual([
      expect.objectContaining({ message: expect.stringContaining('layouts[0].name') })
    ])
    expect(service.update).toHaveBeenCalledWith(
      'template-1',
      expect.objectContaining({ layouts: [{ id: 'a' }] }),
      'user-1'
    )
  })

  it('C-40: PATCH /sheet-templates/:id/layouts は 3 キーを渡し layoutReport を返す', async () => {
    const dto = {
      draftRevision: 1,
      layouts: [{ id: 'layout_a', name: 'Layout A', base: { pattern: 'stack' } }],
      defaultLayoutId: 'layout_a'
    }
    service.updateLayouts.mockResolvedValue({ ...saveResponse, layouts: dto.layouts, defaultLayoutId: 'layout_a' })

    // Test intent: route の委譲先・認証 user・警告付き応答のいずれかを落とす退行を HTTP 境界で検出する。
    const response = await request(app.getHttpServer())
      .patch('/sheet-templates/template-1/layouts')
      .send(dto)
      .expect(200)

    expect(service.updateLayouts).toHaveBeenCalledWith('template-1', dto, 'user-1')
    expect(response.body.layoutReport).toStrictEqual({ warnings: [] })
  })

  it('T-36/T-35: PATCH は宣言済みキーを service へ渡し、宣言外キーは pipe が落とす', async () => {
    const dto = {
      draftRevision: 1,
      layouts: [{ id: 'layout_a', name: 'Layout A', base: { pattern: 'stack' } }],
      defaultLayoutId: 'layout_a',
      sections: [],
      foo: 'x'
    }
    service.updateLayouts.mockResolvedValue({ ...saveResponse, layouts: dto.layouts, defaultLayoutId: 'layout_a' })

    // Test intent: controller が 3 キーだけを拾う、または PATCH 専用 DTO へ替えて sections を部分適用する退行を検出する。
    await request(app.getHttpServer())
      .patch('/sheet-templates/template-1/layouts')
      .send(dto)
      .expect(200)

    const calls = service.updateLayouts.mock.calls
    expect(calls[0]?.[1]).toEqual(expect.objectContaining({ sections: [] }))
    expect(calls[0]?.[1]).not.toHaveProperty('foo')
  })

  it('PATCH /sheet-templates/:id/layouts は guard が user を載せない場合 401', async () => {
    guardUser = null

    // Test intent: layouts-only route だけ認証 user の抽出を迂回する退行を検出する。
    await request(app.getHttpServer())
      .patch('/sheet-templates/template-1/layouts')
      .send({ draftRevision: 1, layouts: [], defaultLayoutId: null })
      .expect(401)
    expect(service.updateLayouts).not.toHaveBeenCalled()
  })

  it('POST /sheet-templates/:id/publish は publish に委譲する', async () => {
    const published = { ...template, status: 'published' as const, visibility: 'public' as const }
    service.publish.mockResolvedValue(published)

    await expect(controller.publish({ id: 'template-1' }, requestFromGuard())).resolves.toBe(published)
    expect(service.publish).toHaveBeenCalledWith('template-1', 'user-1')
  })

  it('DELETE /sheet-templates/:id は remove に委譲する', async () => {
    const removed = { templateId: 'template-1', status: 'draft' as const, deleted: true as const }
    service.remove.mockResolvedValue(removed)

    await expect(controller.remove({ id: 'template-1' }, requestFromGuard())).resolves.toBe(removed)
    expect(service.remove).toHaveBeenCalledWith('template-1', 'user-1')
  })

  it('user が無い場合は 401', async () => {
    guardUser = null
    await expect(controller.findSummaries(requestFromGuard())).rejects.toBeInstanceOf(UnauthorizedException)
    expect(service.findSummaries).not.toHaveBeenCalled()
  })
})
