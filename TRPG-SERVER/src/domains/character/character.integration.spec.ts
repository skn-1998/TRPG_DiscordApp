import { CharacterThreadService } from '../../discord/commands/commands-components/character-thread.service'
import { CharacterThreadSelectService } from '../../discord/features/characterThread/services/character-thread-select.service'
import { ThreadOrchestratorService } from '../../discord/features/characterThread/services/thread-orchestrator.service'
import { CryptoUtil } from '../../shared/utils/crypto.util'
import { SplitThreadEvents } from '../../discord/features/characterSheet/services/split-thread-events.service'
import { ExecutionContext, INestApplication, Logger } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import { getModelToken, MongooseModule } from '@nestjs/mongoose'
import { EventEmitterModule } from '@nestjs/event-emitter'
import { Request } from 'express'
import { configureRequestBodyParsers } from '../../core/http/request-body-parsers'
import { SplitGuideWorker } from '../../discord/features/characterSheet/services/split-guide.worker'
import { SplitCleanupWorker } from '../../discord/features/characterSheet/services/split-cleanup.worker'
import { SplitMetadataWorker } from '../../discord/features/characterSheet/services/split-metadata.worker'
import { receiptCapacity } from './repositories/split-interaction'
import { SplitResourceRepository } from './repositories/split-resource.repository'
import { SplitRollRepository } from './repositories/split-roll.repository'
import { CharacterSheetOperationService } from '../../features/character-sheet/services/character-sheet-operation.service'
import { CharacterIdService } from './services/character-id.service'
import { CharacterInstantiationService } from '../../features/character-sheet/services/character-instantiation.service'
import { CHARACTER_INSTANTIATION_USE_CASE, CHARACTER_SHEET_OPERATION_USE_CASE, CharacterSheetController } from '../../features/character-sheet/character-sheet.controller'
import { SheetMaterializerService } from '../../features/character-sheet/services/sheet-materializer.service'
import { DiceExecutionService } from '../dice-roll/services/dice-execution.service'
import { DiceRollModule } from '../dice-roll/dice-roll.module'
import { DiceRollService } from '../dice-roll/dice-roll.service'
import { SplitRollService } from '../../discord/features/characterSheet/services/split-roll.service'
import { Model, mongo } from 'mongoose'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { inspect, promisify } from 'node:util'
import { mkdtemp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import {
  characterSummaryRuntimeKeys,
  expectAllRequiredCharacterRuntimeKeys,
  expectCharacterEntitySchemaWireData,
  expectIsoDateString,
  expectOnlyCharacterRuntimeKeys,
  expectOnlyCharacterSummaryRuntimeKeys,
  expectSuccessEnvelope,
  JsonObject
} from 'test/utils/character-http-contract'
import { requireIsolatedMongoUri } from 'test/testcontainers/mongo-uri'
import { AppConfigService } from '../../config/config.service'
import { ResponseInterceptor } from '../../core/http'
import { APP_GLOBAL_EXCEPTION_FILTER_PROVIDER } from '../../core/http/global-exception.filter'
import { APP_VALIDATION_PIPE_PROVIDER } from '../../core/http/validation-pipe.provider'
import { CharacterService } from './character.service'
import { CharacterRepository } from './repositories/character.repository'
import { CharacterPreviewRepository } from './repositories/character-preview.repository'
import { CharacterPublicationRepository } from './repositories/character-publication.repository'
import { DiscordDeliveryLimitRepository } from './repositories/discord-delivery-limit.repository'
import { SplitPublicationDelivery } from '../../discord/features/characterSheet/services/split-publication-delivery'
import { SplitMessageTransport } from '../../discord/features/characterSheet/adapters/split-message.transport'
import { TypedEventService } from '../../core/events/typed-event.service'
import { Character, CharacterDocument, CharacterSchema, CHARACTER_MODEL } from './models/character.model'
import { CharacterInputDto } from './dto/create-character.dto'
import { v4 as uuidv4 } from 'uuid'
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard'
import { JwtTokenService } from '../auth/token/jwt-token.service'
import { JwtService } from '@nestjs/jwt'
import { CharacterController } from './character.controller'
import { DiscordSheetController } from '../../features/character-sheet/discord-sheet.controller'
import { CharacterSheetTemplateController } from '../character-sheet-template/character-sheet-template.controller'
import { PdfLayoutController } from '../character-sheet-template/pdf/pdf-layout.controller'
import { PdfParserService } from '../character-sheet-template/pdf/pdf-parser.service'
import { PdfLayoutService } from '../character-sheet-template/pdf/pdf-layout.service'
import { RebindTargetService } from '../../features/character-sheet/services/rebind-target.service'
import { DiscordSheetDraftService } from '../../features/character-sheet/services/discord-sheet-draft.service'
import { imageRendererVersions, PreviewInputService } from '../../features/character-sheet/services/preview-input.service'
import { DiscordSheetApplyService } from '../../features/character-sheet/services/discord-sheet-apply.service'
import { PreviewRenderService } from '../../features/character-sheet/services/preview-render.service'
import { PdfStorageRepository } from '../character-sheet-template/pdf/pdf-storage.repository'
import { RollPaletteHandler } from '../../discord/features/characterSheet/handlers/roll-palette.handler'
import { ChannelType, MessageFlags, type ButtonInteraction } from 'discord.js'
import { buildSplitControls, SplitCustomId, splitControlKinds } from '@trpg/sheet-projection'
import { SplitPanelInteractions } from '../../discord/features/characterSheet/handlers/split-panel.handler'
import { DiceRollLogicService } from '../../discord/services/dice/dice-roll-logic.service'
import { CharacterSheetTemplateRepository } from '../character-sheet-template/repositories/character-sheet-template.repository'
import { CharacterSheetTemplateService } from '../character-sheet-template/character-sheet-template.service'
import {
  CHARACTER_SHEET_TEMPLATE_MODEL,
  CharacterSheetTemplateSchema,
  CharacterSheetTemplateDocument
} from '../character-sheet-template/models/character-sheet-template.model'
import { TEMPLATE_VALIDATION_PORT } from '../character-sheet-template/validation/template-validation.port'
import { SheetEngineTemplateValidationService } from '../character-sheet-template/validation/sheet-engine-template-validation.service'

/**
 * Character CRUD 結合テスト（実 MongoDB 使用）
 *
 * 現行 CharacterService の挙動に追従:
 * - create は characterId 必須・直接 DB へ永続化し、作成完了イベントは発行しない
 *   （character.creation.completed は File-based Event Handlers が character.creation.requested を
 *    受けて発行する責務であり、create() 自体は発行しない）
 * - update / updateByChannelId は DB を更新する（過去形 character.updated は廃止済みで emit しない）
 * - remove / removeByChannelId は DB から削除する（過去形 character.deleted は廃止済みで emit しない）
 *
 * よって本テストは「サービス経由の直接 CRUD が DB に正しく反映されること」と
 * 「廃止済みの過去形デッドイベント（character.updated / character.deleted）を emit しないこと」を検証する。
 * findByChannelId.completed / update.completed といった完了イベントの検証は
 * File-based Event Handlers 側の spec が担うため、ここでは扱わない。
 */
describe('Character CRUD Integration Test', () => {
  let module: TestingModule
  let app: INestApplication
  let characterService: CharacterService
  let characterRepository: CharacterRepository
  let typedEventService: TypedEventService
  let characterModel: Model<CharacterDocument>
  let requestGuard: JwtAuthGuard | undefined

  const mongoUri = requireIsolatedMongoUri()
  const authenticatedUser = {
    username: 'character-integration-http-user',
    discordUserId: 'character-integration-http-user-id'
  }

  beforeEach(async () => {
    module = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongoUri),
        DiceRollModule,
        MongooseModule.forFeature([
          { name: CHARACTER_MODEL, schema: CharacterSchema },
          { name: CHARACTER_SHEET_TEMPLATE_MODEL, schema: CharacterSheetTemplateSchema }
        ]),
        EventEmitterModule.forRoot({
          wildcard: false,
          delimiter: '.',
          maxListeners: 10,
          ignoreErrors: false
        })
      ],
      controllers: [CharacterController, CharacterSheetController, DiscordSheetController, CharacterSheetTemplateController, PdfLayoutController],
      providers: [
        CharacterService,
        CharacterRepository,
        CharacterPreviewRepository,
        CharacterPublicationRepository,
        DiscordSheetApplyService,
        DiscordDeliveryLimitRepository,
        SplitPublicationDelivery,
        SplitMetadataWorker,
        { provide: RebindTargetService, useValue: { check: jest.fn().mockResolvedValue('eligible'), canReadHistory: jest.fn().mockResolvedValue(false), canEditInThread: jest.fn().mockResolvedValue(false) } },
        SplitMessageTransport,
        CharacterSheetTemplateRepository,
        CharacterSheetTemplateService,
        CharacterInstantiationService,
        CharacterIdService,
        SheetMaterializerService,
        CharacterSheetOperationService,
        { provide: CHARACTER_INSTANTIATION_USE_CASE, useExisting: CharacterInstantiationService },
        { provide: CHARACTER_SHEET_OPERATION_USE_CASE, useExisting: CharacterSheetOperationService },
        DiscordSheetDraftService,
        PreviewInputService,
        PreviewRenderService,
        PdfStorageRepository,
        PdfLayoutService,
        PdfParserService,
        { provide: TEMPLATE_VALIDATION_PORT, useClass: SheetEngineTemplateValidationService },
        TypedEventService,
        ResponseInterceptor,
        APP_VALIDATION_PIPE_PROVIDER,
        APP_GLOBAL_EXCEPTION_FILTER_PROVIDER,
        {
          provide: 'TYPED_EVENT_EMITTER',
          useFactory: () =>
            new (require('@nestjs/event-emitter').EventEmitter2)({
              wildcard: false,
              delimiter: '.',
              maxListeners: 10,
              ignoreErrors: false
            })
        },
        {
          provide: AppConfigService,
          useValue: {
            get: jest.fn((key: string) => key === 'sheetImage.storageRoot' ? process.env.SHEET_IMAGE_STORAGE_ROOT : key === 'sheetImage.browserPath' ? undefined : key === 'app.frontendUrl' ? 'https://example.invalid' : 'test'),
            getRaw: (key: string) => key === 'PDF_STORAGE_ROOT' ? join(process.env.SHEET_IMAGE_STORAGE_ROOT!, 'assets') : undefined
          }
        }
      ]
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          if (requestGuard) return requestGuard.canActivate(context)
          const req = context.switchToHttp().getRequest<Request>()
          req.user = authenticatedUser
          return true
        }
      })
      .compile()

    characterService = module.get<CharacterService>(CharacterService)
    characterRepository = module.get<CharacterRepository>(CharacterRepository)
    typedEventService = module.get<TypedEventService>(TypedEventService)
    characterModel = module.get<Model<CharacterDocument>>(getModelToken(CHARACTER_MODEL))

    app = module.createNestApplication({ bodyParser: false })
    configureRequestBodyParsers(app)
    await app.init()
    await clearTestDatabase()
  })

  afterEach(async () => {
    await clearTestDatabase()

    if (typedEventService) {
      // 契約外の dead イベント名（E-4a で削除済み）の後始末のため as any で通す
      typedEventService.removeAllListeners('character.updated' as any)
      typedEventService.removeAllListeners('character.deleted' as any)
    }

    await app.close()
  })

  async function clearTestDatabase(): Promise<void> {
    // このスイート専用の使い捨てDB。実削除APIが移管不能を正しく拒否したfixtureも隔離する。
    await Promise.all([characterModel.deleteMany({}), characterModel.db.collection('character_split_rolls').deleteMany({}),
      characterModel.db.collection('discord_bot_delivery_limits').deleteMany({}),
      characterModel.db.collection('character_split_resource_receipts').deleteMany({}),
      characterModel.db.collection('character_publication_cleanup').deleteMany({})])
  }

  async function settledPreview(statusUrl: string) {
    const http = request(app.getHttpServer()), deadline = Date.now() + 12000
    let state = (await http.get(statusUrl).expect(200)).body.data
    while (['queued', 'rendering'].includes(state.state) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 60))
      state = (await http.get(statusUrl).expect(200)).body.data
    }
    return state
  }

  describe('分離表示の掲載・停止・再紐付け', () => {
    it('同一候補の再送はAでの停止を重複させず、403から再開して一度だけBに切り替える', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId, candidateRef = uuidv4()
      const target = { guildId: '1', parentId: '22', threadId: '33' }
      const snapshotId = uuidv4()
      await characterModel.db.collection('character_sheet_image_snapshots').insertOne({ characterId, owner, snapshotId, snapshotNumber: 1,
        previewState: 'current', expiresAt: new Date(Date.now() + 60_000), state: 'failed', failureCode: 'render-budget-exceeded' })
      await characterModel.create({ characterId, characterName: '切替', discordUserId: owner, discordChannelId: '2', discordThreadId: '3', hub: { status: 'active', messageId: '102' },
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'guide',
          publicationVersion: 1, operationFenceVersion: 1, bindingGeneration: 1, actionGeneration: 1, nextSnapshotNumber: 2,
          binding: { guildId: '1', parentId: '2', threadId: '3' }, rebindCandidate: { generation: 1, candidateRef, target },
          viewMessage: { state: 'delivered', opId: 'v', messageId: '101' },
          controlDelivery: { state: 'delivered', opId: 'c', messageId: '102' } } })
      const http = request(app.getHttpServer()), base = '/characters/' + characterId + '/discord-sheet'
      const start = { expectedBindingGeneration: 1, candidateRef }, resume = { expectedBindingGeneration: 1 }
      const stop = jest.spyOn(module.get(SplitMessageTransport), 'withdraw')
        .mockResolvedValueOnce({ state: 'blocked', reason: 'missing-permissions' }).mockResolvedValue({ state: 'missing' })
      try {
        await http.post(base + '/rebind').send({ ...start, candidateRef: uuidv4() }).expect(422)
        await http.post(base + '/rebind').send(start).expect(202)
        await http.post(base + '/rebind').send(start).expect(202)
        await http.post(base + '/rebind').send({ ...start, candidateRef: uuidv4() }).expect(409)
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        await http.get(base + '/previews/' + snapshotId).expect(200)
        const pending = (await http.get(base).expect(200)).body.data
        expect(pending).toMatchObject({ bindingGeneration: 1, threadId: '3', pendingRebind: { candidateRef, view: 'blocked', control: 'confirmed' } })
        await http.post(base + '/rebind/resume').send({ expectedBindingGeneration: 0 }).expect(409)
        await http.post(base + '/rebind/resume').send(resume).expect(202)
        expect((await http.get(base)).body.data.expectedPublicationVersion).toBe(pending.expectedPublicationVersion)
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        expect(stop.mock.calls.map(([thread, message]) => [thread, message])).toEqual([['3','101'], ['3','102'], ['3','101']])
        const done = (await http.get(base)).body.data
        expect(done).toMatchObject({ threadId: '33', parentId: '22', bindingGeneration: 2, pendingRebind: null,
          lastRebindResult: { generation: 1, candidateRef, outcome: 'switched' }, viewMessage: { state: 'none' }, controlDelivery: { state: 'none' } })
        const state = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(state).toMatchObject({ actionGeneration: 3, lastStoppedBinding: { generation: 1, binding: { threadId: '3', parentId: '2' },
          view: { state: 'confirmed', messageId: '101' }, control: { state: 'confirmed', messageId: '102' } } })
        expect((await characterModel.collection.findOne({ characterId }))?.hub?.messageId).toBeUndefined()
        await http.post(base + '/rebind').send(start).expect(200)
        expect((await http.get(base)).body.data.expectedPublicationVersion).toBe(done.expectedPublicationVersion)
      } finally { stop.mockRestore() }
    })
    async function rebindFixture(threadId: string, targetThread: string) {
      const characterId = uuidv4(), candidateRef = uuidv4(), owner = authenticatedUser.discordUserId
      const binding = { guildId: '1', parentId: '2', threadId }, target = { guildId: '1', parentId: '22', threadId: targetThread }
      await characterModel.create({ characterId, discordUserId: owner, characterName: '移動', discordThreadId: threadId, discordChannelId: '2',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), bindingGeneration: 1,
          publicationState: 'guide', publicationVersion: 3, operationFenceVersion: 4, actionGeneration: 2,
          viewMessage: { state: 'none' }, controlDelivery: { state: 'none' }, binding, rebindCandidate: { generation: 1, candidateRef, target } } })
      const path = '/characters/' + characterId + '/discord-sheet', body = { expectedBindingGeneration: 1, candidateRef }
      const http = request(app.getHttpServer())
      return { characterId, owner, path, body, target, start: () => http.post(path + '/rebind').send(body) }
    }

    it.each(['already-bound', 'unresolved-post', 'became-bound'] as const)('再紐付け先に%sがあるときはそのスレッドを新規掲載先にしない', async conflict => {
      const first = await rebindFixture('3', '33'), http = request(app.getHttpServer())
      const worker = module.get(SplitPublicationDelivery), cleanup = characterModel.db.collection('character_publication_cleanup')
      if (conflict === 'became-bound') await first.start().expect(202)
      if (conflict === 'unresolved-post') await cleanup.insertOne({ characterId: first.characterId, binding: first.target,
        view: { state: 'uncertain', opId: 'earlier' }, control: { state: 'confirmed' } })
      else await rebindFixture('33', '44')
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        if (conflict === 'became-bound') {
          await worker.deliver(first.characterId, first.owner)
          expect((await http.get(first.path).expect(200)).body.data).toMatchObject({ threadId: '3', bindingGeneration: 2,
            publicationState: 'withdrawn', lastRebindResult: { outcome: 'ineligible' } })
          await first.start().expect(200)
        } else {
          await first.start().expect(422)
          expect((await http.get(first.path).expect(200)).body.data).toMatchObject({ threadId: '3', bindingGeneration: 1,
            publicationState: 'guide', expectedPublicationVersion: 3, pendingRebind: null })
        }
        expect(wire).not.toHaveBeenCalled()
      } finally { wire.mockRestore() }
    })

    it('二人のキャラが並行して同じスレッドを選んでも移動は一方だけ受け付ける', async () => {
      const left = await rebindFixture('3', '33'), right = await rebindFixture('4', '33')
      const results = await Promise.all([left.start(), right.start()])
      expect(results.map(r => r.status).sort()).toEqual([202, 422])
      const winner = results[0].status === 202 ? left : right
      await module.get(SplitPublicationDelivery).deliver(winner.characterId, winner.owner)
      expect(await characterModel.countDocuments({ 'discordSheet.binding.threadId': '33' })).toBe(1)
      expect((await characterRepository.findDiscordSheetForOwner(winner.characterId, winner.owner))?.publicationState).toBe('unpublished')
    })

    async function readyPreview(path: string, requestId: string, settingsRevision = 1) {
      const http = request(app.getHttpServer())
      const response = await http.post(path + '/previews').send({ requestId, settingsRevision }).expect(202)
      const state = await settledPreview(response.body.data.statusUrl)
      expect(state.state).toBe('ready')
      return (await http.get(state.previewUrl).expect(200)).body.data
    }

    const withPreviewTransactions = process.env.TEST_MONGO_REPLICA_SET === '1' ? it : it.skip
    async function prepareResourceGuide(characterId: string, extraCount = 0) {
      const http = request(app.getHttpServer())
      const extras = Array.from({ length: extraCount }, (_, n) => ({
        id: 'field' + n, uid: 'field' + n, label: '能力' + n, type: 'scalar', valueType: 'number' }))
      const template = (await http.post('/sheet-templates').send({ name: '再掲載', version: '1.0.0', schemaVersion: 3, visibility: 'public',
        layouts: [{ id: 'reading', name: 'カード', base: { pattern: '02' } }], defaultLayoutId: 'reading',
        sections: [{ id: 'main', label: '基本', fields: [{ id: 'hp', uid: 'hp', label: '残り体力', type: 'track', min: 0, max: 20, style: 'gauge', role: { kind: 'resource', deltas: [-1, 1] } }, ...extras] }] }).expect(201)).body
      await http.post('/sheet-templates/' + template.templateId + '/publish').expect(200)
      const ref = { key: 'hp', fieldRef: { uid: 'hp' } }
      await characterModel.updateOne({ characterId }, { $set: { sheet: { templateId: template.templateId, templateVersion: '1.0.0', revision: 1, values: { ...Object.fromEntries(extras.map((f, n) => [f.uid, n])), hp: 8 } },
        palette: [{ ...ref, kind: 'resource', label: '残り体力', group: '基本', deltas: [-1, 1] }],
        'discordSheet.draftSettings': { layoutId: 'reading', imageOutputRefs: [{ uid: 'hp' }, ...extras.map(f => ({ uid: f.uid }))], panelPaletteRefs: [ref] },
        'discordSheet.settingsRevision': 1, 'discordSheet.nextSnapshotNumber': 1,
        'discordSheet.viewMessage': { state: 'delivered', opId: 'guide-view', messageId: '101' },
        'discordSheet.controlDelivery': { state: 'delivered', opId: 'guide-control', messageId: '102' } } })
      return template.templateId as string
    }

    withPreviewTransactions('私有プレビューと掲載操作を所有者とキャラの両方で照合し、不正な組合せを保存しない', async () => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      const another = await rebindFixture('4', '44')
      await prepareResourceGuide(characterId)
      await prepareResourceGuide(another.characterId)
      const http = request(app.getHttpServer()), db = characterModel.db
      const root = await mkdtemp(join(tmpdir(), 'private-preview-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        const stamp = Date.now().toString(16).padStart(12, '0'), id = (n: number) => stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
        const preview = await readyPreview(path, id(1))
        const jwt = new JwtService({ secret: 'synthetic-local-ownership-test-only' })
        requestGuard = new JwtAuthGuard(new JwtTokenService(jwt))
        const ownerToken = 'Bearer ' + jwt.sign({ discordUserId: owner, username: 'fixture owner' })
        const otherToken = 'Bearer ' + jwt.sign({ discordUserId: 'someone-else', username: 'fixture other owner' })
        const baseOf = (character: string) => '/characters/' + character + '/discord-sheet'
        const png = preview.pages[0].url as string
        await http.get(png).set('Authorization', ownerToken).expect(200).expect('Cache-Control', 'private, no-store').expect('Content-Type', /image\/png/)
        const outside = await http.get(png.replace(/\/1$/, '/6')).set('Authorization', ownerToken).expect(404)
        expect(outside.text).toBe('')
        const manifests = db.collection('character_sheet_image_snapshots'), ledger = db.collection('character_publication_requests')
        const conditions = { characterId: { $in: [characterId, another.characterId] } }
        const state = async () => ({
          characters: await characterModel.collection.find(conditions).sort({ characterId: 1 }).toArray(),
          requests: await ledger.find(conditions).sort({ characterId: 1, requestId: 1 }).toArray(),
          images: await manifests.find(conditions).sort({ characterId: 1, snapshotId: 1 }).toArray()
        })
        const before = await state()
        const endpoints = [
          ['get', '', undefined], ['get', '/messages', undefined], ['get', '/requests/' + id(1), undefined],
          ['get', '/previews/' + preview.snapshotId, undefined], ['get', '/previews/' + preview.snapshotId + '/pages/1', undefined],
          ['put', '/draft', { baseSettingsRevision: 1, settings: { layoutId: 'reading', imageOutputRefs: [], panelPaletteRefs: [] } }],
          ['post', '/previews', { requestId: id(2), settingsRevision: 1 }],
          ['post', '/apply', { requestId: id(3), settingsRevision: 1, snapshotId: preview.snapshotId, sourceToken: preview.sourceToken }],
          ['post', '/withdraw', { requestId: id(4), expectedPublicationVersion: 3 }],
          ['post', '/repair', { requestId: id(5), target: 'view' }],
          ['post', '/rebind', { expectedBindingGeneration: 1, candidateRef: uuidv4() }],
          ['post', '/rebind/resume', { expectedBindingGeneration: 1 }]
        ] as const
        const absent = baseOf(uuidv4())
        for (const [method, endpoint, body] of endpoints) {
          const send = (base: string, token?: string) => {
            const req = http[method](base + endpoint)
            if (token) req.set('Authorization', token)
            if (body) req.send(body)
            return req
          }
          const unauthorized = await send(path).expect(401)
          const other = await send(path, otherToken).expect(404)
          const missing = await send(absent, otherToken).expect(404)
          expect(other.body).toMatchObject({ error: missing.body.error, message: missing.body.message })
          for (const response of [unauthorized, other, missing]) {
            expect(response.headers['content-type']).not.toMatch(/image\/png/)
            expect(response.body.data).toBeUndefined()
          }
        }
        expect(await state()).toEqual(before)
        await http.get(another.path + '/requests/' + id(1)).set('Authorization', ownerToken).expect(404)
        await http.get(another.path + '/previews/' + preview.snapshotId).set('Authorization', ownerToken).expect(404)
        await http.get(another.path + '/previews/' + preview.snapshotId + '/pages/1').set('Authorization', ownerToken).expect(404)
        await http.post(another.path + '/apply').set('Authorization', ownerToken).send({
          requestId: id(6), settingsRevision: 1, snapshotId: preview.snapshotId, sourceToken: preview.sourceToken
        }).expect(409)
        expect(await state()).toEqual(before)
        expect(wire).not.toHaveBeenCalled()
      } finally {
        requestGuard = undefined; wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 40_000)

    it('行参照を画像・パネル各512件まで保存でき、上限超過・同時保存の競合で掲載を変えない', async () => {
      const http = request(app.getHttpServer()), owner = authenticatedUser.discordUserId
      const list = uuidv4(), label = uuidv4(), value = uuidv4()
      const template = (await http.post('/sheet-templates').send({ name: '技能一覧', schemaVersion: 3, version: '1.0.0', visibility: 'public',
        layouts: [{ id: 'card', name: '一覧', base: { pattern: '02' } }], defaultLayoutId: 'card',
        sections: [{ id: 'main', label: '技能', fields: [{ id: 'skills', uid: list, label: '技能', type: 'list',
          itemFields: [{ id: 'name', uid: label, label: '名前', type: 'scalar', valueType: 'text' },
            { id: 'value', uid: value, label: '値', type: 'scalar', valueType: 'number' }],
          rowRole: { kind: 'rollable', notation: '1d100<={row.value}', group: '技能', labelSubFieldId: 'name' } }] }] }).expect(201)).body
      await http.post('/sheet-templates/' + template.templateId + '/publish').expect(200)
      const rows = Array.from({ length: 512 }, (_, i) => ({ rowId: uuidv4().replace(/-/g, ''), [label]: '技能' + i, [value]: 50 }))
      const characterId = (await http.post('/character/from-template').send({ characterName: '技能試験', templateId: template.templateId,
        templateVersion: '1.0.0', values: { [list]: rows } }).expect(201)).body.data.characterId
      const path = '/characters/' + characterId + '/discord-sheet', repo = module.get(CharacterPublicationRepository)
      const source = (await repo.source(characterId, owner))!
      const panelPaletteRefs = source.palette!.map(({ key, fieldRef }) => ({ key, fieldRef }))
      expect(panelPaletteRefs).toHaveLength(512)
      const imageOutputRefs = rows.map(({ rowId }) => ({ uid: list, rowId, columnUid: value }))
      const settings = { layoutId: 'card', imageOutputRefs, panelPaletteRefs, pinnedRollRefs: panelPaletteRefs.slice(0, 5) }
      expect(Buffer.byteLength(JSON.stringify(settings))).toBeGreaterThan(100 * 1024)
      const base = source.discordSheet!.settingsRevision
      const put = (revision: number, draft: typeof settings) => http.put(path + '/draft').send({ baseSettingsRevision: revision, settings: draft })
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        await put(base, settings).expect(200)
        await http.put(path + '/draft').send({ padding: 'x'.repeat(1024 * 1024) }).expect(413)
        await http.post(path + '/previews').send({ padding: 'x'.repeat(101 * 1024) }).expect(413)
        for (const invalid of [
          { ...settings, imageOutputRefs: [...imageOutputRefs, { ...imageOutputRefs[0], columnUid: label }] },
          { ...settings, panelPaletteRefs: [...panelPaletteRefs, { ...panelPaletteRefs[0], key: 'extra' }] },
          { ...settings, pinnedRollRefs: panelPaletteRefs.slice(0, 6) }
        ]) await put(base + 1, invalid).expect(422)
        expect((await http.get(path).expect(200)).body.data).toMatchObject({ settingsRevision: base + 1, draftSettings: settings })
        const edits = [settings, { ...settings, pinnedRollRefs: [...settings.pinnedRollRefs].reverse() }]
        const replies = await Promise.all(edits.map(edit => put(base + 1, edit)))
        expect(replies.map(result => result.status).sort()).toEqual([200, 409])
        const winner = edits[replies.findIndex(result => result.status === 200)]
        expect((await http.get(path).expect(200)).body.data).toMatchObject({
          settingsRevision: base + 2, draftSettings: winner
        })
        const after = (await repo.source(characterId, owner))!
        expect(after.sheet).toEqual(source.sheet)
        expect(after.discordSheet).toEqual({ ...source.discordSheet, settingsRevision: base + 2, draftSettings: winner })
        expect(wire).not.toHaveBeenCalled()
      } finally { wire.mockRestore() }
    })

    it.each([false, true])('下書き保存後に接続を切って同じPUTを再送しても確定済みの版を守る（別タブ保存=%s）', async anotherTab => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId, 1)
      const active = { layoutId: 'reading', imageOutputRefs: [{ uid: 'hp' }], panelPaletteRefs: [] }
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.publicationState': 'published',
        'discordSheet.activeSettings': active, 'discordSheet.activeSettingsRevision': 1 } })
      const server = app.getHttpServer(), http = request(server)
      const a = { ...active, imageOutputRefs: [{ uid: 'field0' }] }, b = { ...active, imageOutputRefs: [] }
      const put = (baseSettingsRevision: number, settings: typeof active) => http.put(path + '/draft').send({ baseSettingsRevision, settings })
      let response: import('node:http').ServerResponse
      const capture = (_: unknown, res: typeof response) => { response = res }
      const save = characterRepository.saveDiscordSheetDraft.bind(characterRepository)
      const saved = jest.spyOn(characterRepository, 'saveDiscordSheetDraft').mockImplementationOnce(async (...args) => {
        const committed = await save(...args)
        if (committed) response.destroy()
        return committed
      })
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        server.prependOnceListener('request', capture)
        await expect(put(1, a)).rejects.toMatchObject({ code: 'ECONNRESET' })
        if (anotherTab) await put(2, b).expect(200)
        await put(1, a).expect(409)
        const state = (await http.get(path).expect(200)).body.data
        expect(state).toMatchObject({ settingsRevision: anotherTab ? 3 : 2, draftSettings: anotherTab ? b : a,
          publicationState: 'published', expectedPublicationVersion: 3 })
        const sheet = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(sheet).toMatchObject({ activeSettings: active, activeSettingsRevision: 1,
          viewMessage: { messageId: '101' }, controlDelivery: { messageId: '102' } })
        expect(sheet?.transition).toBeUndefined()
        expect(wire).not.toHaveBeenCalled()
      } finally { server.removeListener('request', capture); saved.mockRestore(); wire.mockRestore() }
    })

    withPreviewTransactions.each(['preview-first', 'preview-first-no-transfer', 'delete-before-preview', 'apply-first', 'delete-before-apply'] as const)(
      '初回描画・承認と削除の競合で受付済みの仕事だけを移管する %s', async order => {
        const { characterId, path, owner } = await rebindFixture('3', '33')
        await prepareResourceGuide(characterId)
        await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.publicationState': 'unpublished',
          'discordSheet.viewMessage': { state: 'none' }, 'discordSheet.controlDelivery': { state: 'none' } } })
        const db = characterModel.db, http = request(app.getHttpServer()), repo = module.get(CharacterPublicationRepository)
        const remove = () => http.delete('/character/' + characterId)
        const jobs = db.collection('character_publication_cleanup'), snapshots = db.collection('character_sheet_image_snapshots')
        const requests = db.collection('character_publication_requests'), renderer = module.get(PreviewRenderService)
        const root = await mkdtemp(join(tmpdir(), 'delete-accept-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
        process.env.SHEET_IMAGE_STORAGE_ROOT = root
        const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
        const preview = () => http.post(path + '/previews').send({ requestId: prefix + '1', settingsRevision: 1 })
        const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord HTTP'))
        try {
          const image = order.includes('apply') ? await readyPreview(path, prefix + '1') : undefined
          const apply = () => http.post(path + '/apply').send({ requestId: prefix + '2', snapshotId: image.snapshotId,
            settingsRevision: 1, sourceToken: image.sourceToken })
          if (order === 'delete-before-preview') {
            const checking = jest.spyOn(renderer, 'available').mockImplementationOnce(async () => { await remove().expect(200); return true })
            try { await preview().expect(404); expect(checking).toHaveBeenCalledTimes(1) } finally { checking.mockRestore() }
            expect(await requests.countDocuments({ characterId })).toBe(0)
            expect(await snapshots.countDocuments({ characterId })).toBe(0)
            expect(await jobs.countDocuments({ characterId })).toBe(0)
          } else if (order === 'delete-before-apply') {
            const accept = repo.acceptApply.bind(repo)
            const committing = jest.spyOn(repo, 'acceptApply').mockImplementationOnce(async (...args) => {
              await remove().expect(200)
              return accept(...args)
            })
            try { await apply().expect(409); expect(committing).toHaveBeenCalledTimes(1) } finally { committing.mockRestore() }
            expect(await requests.findOne({ characterId, kind: 'apply' })).toMatchObject({ state: 'rejected' })
            const job = await jobs.findOne({ characterId })
            expect(job).toMatchObject({ assetIds: [image.snapshotId], view: { state: 'confirmed' }, control: { state: 'confirmed' } })
            expect(await snapshots.findOne({ snapshotId: image.snapshotId })).toMatchObject({ cleanupPublicationId: job!._id })
          } else {
            // Interleave the acceptance after deletion has already read the character and its private asset list.
            const rolls = db.collection('character_split_rolls'), read = rolls.findOne.bind(rolls)
            const wake = jest.spyOn(renderer, 'wake').mockImplementation(() => {})
            const start = db.startSession.bind(db)
            let failTransfer = false, snapshotId: string | undefined, opId: string | undefined
            const session = jest.spyOn(db, 'startSession').mockImplementation((...args) =>
              failTransfer ? Promise.reject(new Error('test: transfer unavailable')) : start(...args))
            const scanning = jest.spyOn(rolls, 'findOne').mockImplementationOnce(async (...args) => {
              const found = await read(...args)
              if (order === 'apply-first') {
                await apply().expect(202)
                const source = (await repo.source(characterId, owner))!
                expect(await repo.claimDelivery(source, 'view')).toBe(true)
                snapshotId = image.snapshotId
                opId = source.discordSheet!.transition!.view.opId
              } else {
                await preview().expect(202)
                snapshotId = (await snapshots.findOne({ characterId }))!.snapshotId
                failTransfer = order === 'preview-first-no-transfer'
              }
              return found
            })
            try {
              if (order === 'preview-first-no-transfer') {
                expect((await remove()).status).toBeGreaterThanOrEqual(400)
                expect((await repo.source(characterId, owner))?.discordSheet?.currentPreview?.snapshotId).toBe(snapshotId)
                expect(await jobs.countDocuments({ characterId })).toBe(0)
                expect((await snapshots.findOne({ snapshotId }))?.cleanupPublicationId).toBeUndefined()
                failTransfer = false
              }
              await remove().expect(200)
              expect(scanning).toHaveBeenCalled()
              const job = await jobs.findOne({ characterId })
              expect(job).toMatchObject({ assetIds: [snapshotId] })
              expect(await snapshots.findOne({ snapshotId })).toMatchObject({ cleanupPublicationId: job!._id, previewState: 'replaced' })
              if (order === 'apply-first') {
                expect(job?.view).toMatchObject({ state: 'uncertain', predecessorOpId: opId })
                expect(await requests.findOne({ characterId, kind: 'apply' })).toMatchObject({ state: 'superseded' })
              } else expect(await requests.countDocuments({ characterId, kind: 'preview' })).toBe(1)
            } finally { scanning.mockRestore(); session.mockRestore(); wake.mockRestore() }
          }
          expect(await characterModel.exists({ characterId })).toBeNull()
          expect(wire).not.toHaveBeenCalled()
        } finally {
          wire.mockRestore()
          await renderer.onModuleDestroy()
          if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
          else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
          await rm(root, { recursive: true, force: true })
        }
      })

    withPreviewTransactions.each([-86_400_000, 300_000])('未知UUIDv7の受付境界とTTL回収後の再送を4操作で検査する（時差=%i ms）', async offset => {
      const day = 86_400_000, http = request(app.getHttpServer()), db = characterModel.db
      const requests = db.collection('character_publication_requests'), snapshots = db.collection('character_sheet_image_snapshots')
      const admin = db.db!.admin(), dbNow = async () => (await admin.command({ hello: 1 })).localTime.getTime() as number
      const root = await mkdtemp(join(tmpdir(), 'request-window-')), previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const idAt = (ms: number) => {
        const hex = ms.toString(16).padStart(12, '0')
        return hex.slice(0, 8) + '-' + hex.slice(8) + '-7' + uuidv4().slice(15)
      }
      const postAt = async (url: string, body: object, time: number) => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(time)
        try { return await http.post(url).send(body) } finally { clock.mockRestore() }
      }
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord HTTP'))
      const notified = jest.spyOn(typedEventService, 'emit')
      const inspect = async (characterId: string) => ({
        sheet: (await characterModel.collection.findOne({ characterId }))!.discordSheet,
        manifests: await snapshots.find({ characterId }).sort({ snapshotNumber: 1 }).toArray(),
        ledger: await requests.find({ characterId }).sort({ requestId: 1 }).toArray()
      })
      const rejected = async (characterId: string, url: string, body: object, time: number) => {
        const before = await inspect(characterId), notices = notified.mock.calls.length
        const reply = await postAt(url, body, time)
        expect(reply.ok).toBe(false)
        expect(reply.body.data?.statusUrl).toBeUndefined()
        expect(await inspect(characterId)).toEqual(before)
        expect(notified.mock.calls.length).toBe(notices)
        expect(wire).not.toHaveBeenCalled()
        return [reply.status, 'errorCode' in reply.body ? reply.body.errorCode : '(absent)']
      }
      const accepted: { characterId: string; route: string; url: string; body: { requestId: string }; time: number }[] = []
      const observed: (string | number | null)[][] = []
      let previousInterval: number | undefined
      try {
        for (const route of ['previews', 'apply', 'repair', 'withdraw'] as const) {
          const { characterId, path } = await rebindFixture(uuidv4(), uuidv4())
          await prepareResourceGuide(characterId)
          const current = await readyPreview(path, idAt(Date.now()))
          const page = current.pages[0].url, png = (await http.get(page).expect(200)).body
          if (route === 'repair') await characterModel.updateOne({ characterId }, { $set: {
            'discordSheet.viewMessage': { state: 'uncertain', opId: 'original' } } })
          const payload = route === 'apply' ? { snapshotId: current.snapshotId, sourceToken: current.sourceToken, settingsRevision: 1 } :
            route === 'repair' ? { target: 'view' } : route === 'withdraw' ? { expectedPublicationVersion: 3 } : { settingsRevision: 1 }
          const time = Date.now(), url = path + '/' + route
          const beyond = { requestId: idAt(time + offset + Math.sign(offset)), ...payload }
          observed.push([route, 'outside', ...await rejected(characterId, url, beyond, time)])
          expect((await http.get(page).expect(200)).body).toEqual(png)
          const body = { requestId: idAt(time + offset), ...payload }
          const before = await dbNow(), response = await postAt(url, body, time)
          expect(response.status).toBe(202)
          const entry = await requests.findOne({ characterId, requestId: body.requestId })
          expect(entry).toMatchObject({ kind: route === 'previews' ? 'preview' : route })
          if (route === 'previews') {
            expect(entry!.expireAt.getTime()).toBe(time + 7 * day)
            expect((await settledPreview(response.body.data.statusUrl)).state).toBe('ready')
          } else {
            expect(entry!.expireAt.getTime()).toBeGreaterThanOrEqual(before + 7 * day)
            expect(entry!.expireAt.getTime()).toBeLessThanOrEqual(await dbNow() + 7 * day)
          }
          accepted.push({ characterId, route, url, body, time })
        }
        // Exercise Mongo's actual TTL index on the private test container.
        const ids = { requestId: { $in: accepted.map(row => row.body.requestId) } }
        previousInterval = (await admin.command({ setParameter: 1, ttlMonitorSleepSecs: 1 })).was
        expect((await requests.updateMany(ids, [{ $set: { expireAt: { $subtract: ['$$NOW', 1] } } }])).modifiedCount).toBe(4)
        const deadline = Date.now() + 75_000
        while (await requests.countDocuments(ids) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100))
        expect(await requests.countDocuments(ids)).toBe(0)
        for (const row of accepted) {
          observed.push([row.route, 'after-ttl', ...await rejected(row.characterId, row.url, row.body, row.time + 8 * day)])
        }
        // Q案-05 leaves the exact status and presence of errorCode open.
        process.stdout.write('補試-21 ' + offset + ' ' + JSON.stringify(observed) + '\n')
      } finally {
        if (previousInterval !== undefined) await admin.command({ setParameter: 1, ttlMonitorSleepSecs: previousInterval })
        wire.mockRestore(); notified.mockRestore()
        await module.get(PreviewRenderService).onModuleDestroy()
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    }, 120_000)

    withPreviewTransactions('画像用の行と列は同名の行に移らず、非表示の元値や欠けた配置を描画へ渡さない', async () => {
      const http = request(app.getHttpServer()), owner = authenticatedUser.discordUserId
      const card = { id: 'card', name: '選択したカード', base: { pattern: '02' }, items: { origin: { show: false }, hidden: { show: false } } }
      const fallback = { id: 'fallback', name: '別のカード', base: { pattern: '02' } }
      const textField = (uid: string, label: string) => ({ id: uid, uid, label, type: 'scalar', valueType: 'text' })
      const template = await http.post('/sheet-templates').send({ name: '選択範囲', schemaVersion: 3, version: '1.0.0', visibility: 'public',
        layouts: [card, fallback], defaultLayoutId: 'card', sections: [{ id: 'main', label: '技能', fields: [
          { id: 'origin', uid: 'origin', label: '元値', type: 'scalar', valueType: 'number' },
          { id: 'bonus', uid: 'bonus', label: '補正', type: 'computed', resultType: 'number', formula: '{main.origin} - 9' },
          textField('hidden', '一時表示だけの項目'), textField('unselected', '未選択の項目'),
          { id: 'gear', uid: 'gear', label: '持ち物', type: 'list', itemFields: [textField('item', '名称'), textField('note', '備考'),
            { id: 'points', uid: 'points', label: '判定値', type: 'scalar', valueType: 'number' }],
          rowRole: { kind: 'rollable', notation: '1d100<={row.points}', group: '技能', labelSubFieldId: 'item' } }
        ] }] })
      expect(template.body).toMatchObject({ templateId: expect.any(String) })
      expect(template.status).toBe(201)
      const templateId = template.body.templateId
      await http.post('/sheet-templates/' + templateId + '/publish').expect(200)
      const selected = { rowId: uuidv4().replace(/-/g, ''), item: '同じ名前の道具', note: '元の許可済み行', points: 18 }
      const adjacent = { rowId: uuidv4().replace(/-/g, ''), item: '同じ名前の道具', note: 'PRIVATE_ADJACENT_ROW', points: 77 }
      const replacement = { rowId: uuidv4().replace(/-/g, ''), item: '同じ名前の道具', note: 'PRIVATE_REPLACEMENT_ROW', points: 99 }
      const secrets = ['PRIVATE_TEMPORARY_DISPLAY', 'PRIVATE_UNSELECTED_FIELD', adjacent.note, replacement.note, '{main.origin}', '1d100', '一時表示だけの項目']
      const characterId = (await http.post('/character/from-template').send({ characterName: 'カード試験', templateId, templateVersion: '1.0.0',
        values: { origin: 7, hidden: secrets[0], unselected: secrets[1], gear: [selected, adjacent] } }).expect(201)).body.data.characterId
      await characterService.recordSplitThread(characterId, owner, { interactionId: 'select', generation: 0, guildId: '1', parentId: '2', threadId: '3' })
      await characterRepository.reserveSplitGuide(characterId, owner, 'select', 0)
      const path = '/characters/' + characterId + '/discord-sheet', repo = module.get(CharacterPublicationRepository)
      const { fieldRef, key } = (await repo.source(characterId, owner))!.palette!.find(entry => entry.fieldRef.rowId === selected.rowId)!
      await http.put(path + '/draft').send({ baseSettingsRevision: 0, settings: { layoutId: 'card',
        imageOutputRefs: [{ uid: 'origin' }, { uid: 'bonus' }, { uid: 'hidden' }, { uid: 'gear', rowId: selected.rowId, columnUid: 'note' }],
        panelPaletteRefs: [{ key, fieldRef }] } }).expect(200)
      const root = await mkdtemp(join(tmpdir(), 'preview-allowlist-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const previews = module.get(CharacterPreviewRepository), claim = previews.claimNext.bind(previews)
      const claimed: NonNullable<Awaited<ReturnType<typeof claim>>>[] = []
      const observe = jest.spyOn(previews, 'claimNext').mockImplementation(async () => {
        const job = await claim()
        if (job) claimed.push(job)
        return job
      })
      const logs = (['error', 'warn', 'log', 'debug', 'verbose'] as const).map(level => jest.spyOn(Logger.prototype, level))
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      const renderedRows = [{ cells: [{ label: '補正', value: '-2' }] }, { label: '持ち物', cells: [{ label: '備考', value: selected.note }] }]
      try {
        const first = await readyPreview(path, prefix + '1')
        expect(first.panel.pinned).toHaveLength(1)
        expect(claimed[0].renderInput?.document).toMatchObject({ kind: 'card', sections: [{ label: '技能', rows: renderedRows }] })
        await characterModel.updateOne({ characterId }, { $set: { 'sheet.values.gear': [replacement, adjacent, selected] }, $inc: { 'sheet.revision': 1 } })
        const reordered = await readyPreview(path, prefix + '2')
        expect(reordered.panel).toEqual(first.panel)
        expect(claimed[1].renderInput?.document).toEqual(claimed[0].renderInput?.document)
        // 行を置換し、表示名や短縮キーが一致しても行IDで認可が外れることを検査する。
        const palette = (await repo.source(characterId, owner))!.palette!
        const old = palette.find(entry => entry.key === key)!
        await characterModel.updateOne({ characterId }, { $set: { 'sheet.values.gear': [replacement, adjacent],
          palette: [...palette.filter(entry => entry.key !== key), { ...old, fieldRef: { ...old.fieldRef, rowId: replacement.rowId } }] },
          $inc: { 'sheet.revision': 1 } })
        const replaced = await readyPreview(path, prefix + '3')
        expect(replaced.panel).toMatchObject({ resources: [], pinned: [], groups: [] })
        expect(claimed[2].renderInput?.document).toMatchObject({ kind: 'card', sections: [{ label: '技能', rows: [renderedRows[0]] }] })
        const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
        await templates.collection.updateOne({ templateId }, { $set: { layouts: [fallback], defaultLayoutId: 'fallback' } })
        const rejected = await http.post(path + '/previews').send({ requestId: prefix + '4', settingsRevision: 1 }).expect(202)
        const failed = await settledPreview(rejected.body.data.statusUrl)
        expect(failed).toMatchObject({ state: 'failed', code: 'layout-unavailable' })
        expect(claimed[3].renderInput).toBeUndefined()
        const observed = inspect({ jobs: claimed.map(job => job.renderInput), first, reordered, replaced, failed, logs: logs.flatMap(log => log.mock.calls) },
          { depth: null, maxArrayLength: null, maxStringLength: null })
        for (const secret of secrets) expect(observed).not.toContain(secret)
        expect(wire).not.toHaveBeenCalled()
      } finally {
        observe.mockRestore(); for (const log of logs) log.mockRestore(); wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 40_000)

    withPreviewTransactions('反映前の画像専用項目とパネル専用項目が承認後も同じ宛先と内容で分離される', async () => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId, 1)
      const http = request(app.getHttpServer())
      await http.put('/character/' + characterId + '/sheet').send({ baseRevision: 1,
        changes: [{ path: { fieldUid: 'field0' }, baseValue: 0, newValue: 417 }] }).expect(200)
      const settings = { layoutId: 'reading', imageOutputRefs: [{ uid: 'field0' }], panelPaletteRefs: [{ key: 'hp', fieldRef: { uid: 'hp' } }] }
      await http.put(path + '/draft').send({ baseSettingsRevision: 1, settings }).expect(200)
      const root = await mkdtemp(join(tmpdir(), 'owner-preview-')), previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const evidence = process.env.SHEET_PREVIEW_EVIDENCE_DIR
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      const previews = module.get(CharacterPreviewRepository), claim = previews.claimNext.bind(previews)
      let imageDocument: unknown, sharedImage: Buffer | undefined, sharedPanel = ''
      const claimed = jest.spyOn(previews, 'claimNext').mockImplementationOnce(async () => {
        const job = await claim()
        imageDocument = job?.renderInput?.document
        return job
      })
      const calls: string[] = []
      const discord = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const id = String(url).split('/').pop()!, form = init?.body instanceof FormData ? init.body : null
        const body = JSON.parse(String(form ? form.get('payload_json') : init?.body))
        calls.push((init?.method ?? 'GET') + ' ' + new URL(String(url)).pathname)
        if (id === '102') sharedPanel = JSON.stringify(body)
        const file = form?.get('files[0]')
        if (file && typeof file !== 'string') sharedImage = Buffer.from(await file.arrayBuffer())
        return Response.json({ id, channel_id: '3', attachments: file && typeof file !== 'string' ? [{ id: '789', filename: file.name, size: file.size }] : [] })
      })
      try {
        const requestId = prefix + '1'
        const preview = await readyPreview(path, requestId, 2)
        expect(imageDocument).toMatchObject({ sections: [{ label: '基本', rows: [{ cells: [{ label: '能力0', value: '417' }] }] }] })
        expect(preview.panel.resources).toEqual([{ label: '残り体力', value: '8 / 20' }])
        expect(JSON.stringify(preview.panel)).not.toContain('能力0')
        expect(preview.pages).toHaveLength(1)
        const png = (await http.get(preview.pages[0].url).expect(200)).body
        expect(calls).toEqual([])
        if (evidence) {
          await mkdir(evidence, { recursive: true })
          await app.listen(0, '127.0.0.1')
          const deliver = () => module.get(SplitPublicationDelivery).deliver(characterId, owner)
          typedEventService.on('discord.sheet.publication.accepted', deliver)
          try {
            await promisify(execFile)(process.execPath, [join(__dirname, '../../../test/acceptance/confirm-discord-preview.cjs'),
              await app.getUrl(), characterId, requestId, evidence], { timeout: 55_000 })
          } finally { typedEventService.off('discord.sheet.publication.accepted', deliver) }
        } else {
          await http.post(path + '/apply').send({ requestId: prefix + '2', snapshotId: preview.snapshotId,
            sourceToken: preview.sourceToken, settingsRevision: 2 }).expect(202)
        }
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        expect(calls).toEqual(['PATCH /api/v10/channels/3/messages/101', 'PATCH /api/v10/channels/3/messages/102'])
        expect(sharedImage).toEqual(png)
        const panel = JSON.parse(sharedPanel)
        expect(panel.embeds[0].description.split('\n').slice(2)).toEqual(['残り体力 8 / 20'])
        expect(sharedPanel).not.toContain('能力0')
        const buttons = panel.components.flatMap((row: { components: { label?: string; custom_id?: string }[] }) => row.components)
        const handler = new SplitPanelInteractions(module.get(CharacterPublicationRepository), module.get(AppConfigService), {} as SplitRollService, module.get(CharacterSheetOperationService))
        const ledger = characterModel.db.collection('character_publication_requests'), snapshots = characterModel.db.collection('character_sheet_image_snapshots')
        const requestsBeforeButtons = await ledger.countDocuments({ characterId }), snapshotsBeforeButtons = await snapshots.countDocuments({ characterId })
        expect(snapshotsBeforeButtons).toBe(evidence ? 3 : 1)
        expect(requestsBeforeButtons).toBe(snapshotsBeforeButtons + 1)
        const privateReplies: { actor: string; button: string; visibility: string; reply: unknown }[] = []
        for (const actor of ['owner', 'guest']) {
          for (const label of ['表示設定', '画像を更新']) {
            const customId = buttons.find((button: { label?: string }) => button.label === label)?.custom_id
            expect(customId).toEqual(expect.any(String))
            const interaction = { customId, id: actor + label, user: { id: actor === 'owner' ? owner : 'guest' }, channelId: '3', guildId: '1',
              channel: { isThread: () => true, parentId: '2' }, applicationId: 'test', message: { id: '102', author: { id: 'test' }, flags: { has: () => false } },
              reply: jest.fn(), editReply: jest.fn() }
            await handler.execute(interaction as unknown as ButtonInteraction)
            expect(interaction.reply).toHaveBeenCalledWith({ content: '確認中…', flags: MessageFlags.Ephemeral })
            expect(interaction.editReply).toHaveBeenCalledTimes(1)
            const [reply] = interaction.editReply.mock.calls[0]
            if (actor === 'owner') {
              expect(reply.content).toContain(label === '画像を更新' ? 'プレビュー' : '表示設定')
              expect(reply.components[0].components[0].url).toBe('https://example.invalid/user/character/' + characterId + '/discord-sheet')
            } else {
              expect(reply.content).toBe('この設定を開けるのはキャラクターの所有者です。')
              expect(reply.components ?? []).toEqual([])
            }
            privateReplies.push({ actor, button: label, visibility: 'ephemeral', reply })
          }
        }
        const accepted = await ledger.findOne({ characterId, kind: 'apply' })
        expect((await http.get(path + '/requests/' + accepted!.requestId).expect(200)).body.data).toMatchObject({
          kind: 'apply', state: 'delivered', snapshotId: preview.snapshotId })
        expect(await ledger.countDocuments({ characterId })).toBe(requestsBeforeButtons)
        expect(await snapshots.countDocuments({ characterId })).toBe(snapshotsBeforeButtons)
        expect(calls).toHaveLength(2)
        if (evidence) {
          await writeFile(join(evidence, 'panel-button-replies.json'), JSON.stringify(privateReplies, null, 2) + '\n')
          await writeFile(join(evidence, 'published-image.png'), sharedImage!)
          await writeFile(join(evidence, 'published-panel.json'), JSON.stringify(JSON.parse(sharedPanel), null, 2) + '\n')
        }
      } finally {
        await module.get(PreviewRenderService).onModuleDestroy()
        claimed.mockRestore(); discord.mockRestore()
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    }, 90_000)

    withPreviewTransactions.each([true, false])('プレビューcommit応答を失っても同じIDは一組だけ受け付け、旧版の失効は成立時だけ（成立=%s）', async committed => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId)
      const root = await mkdtemp(join(tmpdir(), 'preview-commit-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const http = request(app.getHttpServer()), stamp = Date.now().toString(16).padStart(12, '0')
      const prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      const id = prefix + '2', post = () => http.post(path + '/previews').send({ requestId: id, settingsRevision: 1 })
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots'), ledger = characterModel.db.collection('character_publication_requests')
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      try {
        const old = await readyPreview(path, prefix + '1')
        const oldBytes = (await http.get(old.pages[0].url).expect(200)).body
        const startSession = characterModel.db.startSession.bind(characterModel.db)
        let reached!: () => void, release!: () => void
        const lost = new Promise<void>(resolve => { reached = resolve }), wait = new Promise<void>(resolve => { release = resolve })
        const session = jest.spyOn(characterModel.db, 'startSession').mockImplementationOnce(async (...args) => {
          const scoped = await startSession(...args), commit = scoped.commitTransaction.bind(scoped)
          jest.spyOn(scoped, 'commitTransaction').mockImplementationOnce(async () => {
            if (committed) await commit()
            else await scoped.abortTransaction()
            reached()
            await wait
            throw Object.assign(new Error('test: commit acknowledgement lost'), { hasErrorLabel: (label: string) => label === 'UnknownTransactionCommitResult' })
          })
          return scoped
        })
        const first = post().then(response => response)
        try {
          await Promise.race([
            lost,
            first.then(response => { throw new Error('Preview request returned before commit fault was injected: ' + response.status) })
          ])
          expect(await ledger.countDocuments({ characterId, requestId: id })).toBe(committed ? 1 : 0)
          expect(await snapshots.countDocuments({ characterId })).toBe(committed ? 2 : 1)
          const prior = await snapshots.findOne({ snapshotId: old.snapshotId })
          expect(prior?.previewState).toBe(committed ? 'replaced' : 'current')
          const png = await http.get(old.pages[0].url).expect(committed ? 410 : 200)
          if (!committed) expect(png.body).toEqual(oldBytes)
        } finally { release(); session.mockRestore() }
        const initial = await first
        if (committed) expect(initial.status).toBe(202)
        else expect(initial.status).toBeGreaterThanOrEqual(500)
        const results = await Promise.all([post().expect(202), post().expect(202)])
        expect(results[0].body.data).toEqual(results[1].body.data)
        if (committed) expect(initial.body.data).toEqual(results[0].body.data)
        expect(await ledger.countDocuments({ characterId, requestId: id })).toBe(1)
        expect(await snapshots.countDocuments({ characterId })).toBe(2)
        const current = (await source())!.currentPreview!
        expect(current.generation).toBe(2)
        expect(await ledger.findOne({ characterId, requestId: id })).toMatchObject({ snapshotId: current.snapshotId })
        expect(await snapshots.findOne({ characterId, snapshotId: current.snapshotId })).toMatchObject({ snapshotNumber: 2, previewState: 'current' })
        expect((await snapshots.findOne({ snapshotId: old.snapshotId }))?.previewState).toBe('replaced')
        await http.get(old.pages[0].url).expect(410)
      } finally {
        await module.get(PreviewRenderService).onModuleDestroy()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 40_000)

    withPreviewTransactions.each(['unpublished', 'published'] as const)('描画中の削除は遅れて書かれたPNGまで片付ける %s', async state => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId)
      const published = state === 'published'
      const original = (await characterRepository.findDiscordSheetForOwner(characterId, owner))!
      const before = published ? { 'discordSheet.activeSettingsRevision': 1, 'discordSheet.activeSettings': original.draftSettings,
        'discordSheet.publishedImage': { snapshotId: uuidv4(), attemptId: uuidv4(), snapshotNumber: 1, sheetRevision: 1, createdAt: new Date() } } :
        { 'discordSheet.viewMessage': { state: 'none' }, 'discordSheet.controlDelivery': { state: 'none' } }
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.publicationState': state, ...before } })
      const root = await mkdtemp(join(tmpdir(), 'delete-while-rendering-')), previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const http = request(app.getHttpServer()), previews = module.get(CharacterPreviewRepository), renderer = module.get(PreviewRenderService)
      const worker = (images: PreviewRenderService) => new SplitCleanupWorker(characterRepository, module.get(SplitMessageTransport), images, module.get(RebindTargetService))
      const stamp = Date.now().toString(16).padStart(12, '0'), requestId = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001'
      const jobs = characterModel.db.collection('character_publication_cleanup'), snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      let resume!: () => void, cleanupStarted!: () => void
      const hold = new Promise<void>(resolve => { resume = resolve }), checking = new Promise<void>(resolve => { cleanupStarted = resolve })
      const claim = previews.claimNext.bind(previews)
      let claimed!: (job: NonNullable<Awaited<ReturnType<typeof claim>>>) => void
      const attempt = new Promise<NonNullable<Awaited<ReturnType<typeof claim>>>>(resolve => { claimed = resolve })
      const claiming = jest.spyOn(previews, 'claimNext').mockImplementationOnce(async () => {
        const job = await claim()
        if (job) { claimed(job); await hold }
        return job
      })
      let latePng: Buffer | undefined, becameReady: boolean | undefined
      const finish = previews.finishAttempt.bind(previews)
      const finishing = jest.spyOn(previews, 'finishAttempt').mockImplementationOnce(async (id, run, result) => {
        latePng = await readFile(join(root, id, run, '1.png'))
        if (published) throw new Error('render completion lost after writing the PNG')
        becameReady = await finish(id, run, result)
        return becameReady
      })
      const collect = renderer.collectDeleted.bind(renderer)
      const collecting = jest.spyOn(renderer, 'collectDeleted').mockImplementationOnce((...args) => {
        cleanupStarted()
        return collect(...args)
      })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, opts) => Response.json({
        ...JSON.parse(String(opts?.body)), id: String(url).split('/').pop(), channel_id: '3' }))
      const cleanupRecord = jest.spyOn(previews, 'finishCleanup')
      let cleanup: Promise<void> | undefined
      try {
        await http.post(path + '/previews').send({ requestId, settingsRevision: 1 }).expect(202)
        const job = await attempt
        await http.delete('/character/' + characterId).expect(200)
        cleanup = worker(renderer).run(characterId)
        await Promise.race([checking, cleanup.then(() => { throw new Error('cleanup ended before checking assets') })])
        expect(await jobs.countDocuments({ characterId })).toBe(1)
        expect(await snapshots.findOne({ snapshotId: job.snapshotId })).toMatchObject({
          previewState: 'replaced', state: 'rendering', attemptId: job.attemptId, cleanupPublicationId: original.publicationId })
        await http.get(path + '/previews/' + job.snapshotId + '/pages/1').expect(404)
        // After a restart the final scan still has to remove the snapshot even if the writer and the cleanup acknowledgement were lost.
        if (published) cleanupRecord.mockRejectedValueOnce(new Error('cleanup interrupted after file removal'))
        resume()
        if (published) await expect(cleanup).rejects.toThrow('cleanup interrupted')
        else await cleanup
        expect(latePng?.subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'))
        expect(becameReady).toBe(published ? undefined : false)
        await renderer.onModuleDestroy()
        if (published) {
          expect(await jobs.countDocuments({ characterId })).toBe(1)
          const fresh = new PreviewRenderService(previews, module.get(AppConfigService), module.get(PdfStorageRepository))
          await worker(fresh).run(characterId)
        }
        expect(await jobs.countDocuments({ characterId })).toBe(0)
        expect(await snapshots.countDocuments({ snapshotId: job.snapshotId })).toBe(0)
        await expect(readFile(join(root, job.snapshotId, job.attemptId!, '1.png'))).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(readdir(join(root, job.snapshotId))).rejects.toMatchObject({ code: 'ENOENT' })
        expect(wire.mock.calls.map(([url, opts]) => [String(url).split('/').pop(), opts?.method])).toEqual(published ? [['101', 'PATCH'], ['102', 'PATCH']] : [])
      } finally {
        resume()
        await cleanup?.catch(() => {})
        await renderer.onModuleDestroy()
        wire.mockRestore(); collecting.mockRestore(); finishing.mockRestore(); claiming.mockRestore(); cleanupRecord.mockRestore()
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    })

    async function missingControlFixture() {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId)
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner), initial = (await source())!
      const image = { snapshotId: uuidv4(), attemptId: uuidv4(), sourceToken: 'a'.repeat(64), snapshotNumber: 1,
        pages: [{ bytes: 24, sha256: 'b'.repeat(64) }], createdAt: new Date(), characterName: '移動', layoutName: 'カード', sheetRevision: 1 }
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.publicationState': 'awaitingRepair',
        'discordSheet.publishedImage': image, 'discordSheet.activeSettings': initial.draftSettings, 'discordSheet.activeSettingsRevision': 1, 'discordSheet.deliveredPanelRevision': 1,
        'discordSheet.controlDelivery': { state: 'missing', opId: 'old-control', messageId: '102', missingGeneration: 3 } } })
      return { characterId, owner, path, source }
    }

    withPreviewTransactions.each(['live', 'lost-cas-ack', 'periodic', 'restart'] as const)(
      '反映・修復・停止の仮受付を照合し、確定済みの結果を待機中の再送に返す %s', async phase => {
        const http = request(app.getHttpServer()), db = characterModel.db, repo = module.get(CharacterPublicationRepository)
        const service = module.get(DiscordSheetApplyService), delivery = module.get(SplitPublicationDelivery)
        const ledger = db.collection('character_publication_requests')
        const root = await mkdtemp(join(tmpdir(), 'publication-receipt-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
        process.env.SHEET_IMAGE_STORAGE_ROOT = root
        function barrier() {
          let open!: () => void
          const wait = new Promise<void>(resolve => { open = resolve })
          return { wait, open }
        }
        async function until(check: () => boolean | Promise<boolean>, limit = 4000, condition = 'observable condition') {
          const deadline = Date.now() + limit
          while (!await check()) {
            if (Date.now() >= deadline) throw new Error(condition + ' did not arrive within ' + limit + ' ms')
            await new Promise(resolve => setTimeout(resolve, 15))
          }
        }
        const reservation = barrier(), transfer = barrier(), network = barrier()
        const restarted: DiscordSheetApplyService[] = []
        const requests: Promise<number>[] = [], sends: Promise<void>[] = [], results: number[] = []
        const references: { requestId: string; statusUrl: string }[] = []
        const observedRequests = new Set<string>(), reserved = new Set<string>(), copying = new Set<string>()
        const reserve = repo.reserve.bind(repo), reconcile = repo.reconcile.bind(repo)
        const acceptBeforeTransfer = phase === 'live' || phase === 'lost-cas-ack'
        const capture = jest.spyOn(repo, 'reserve').mockImplementation(async input => {
          const row = await reserve(input)
          if (row && observedRequests.has(row.requestId)) { reserved.add(row.requestId); await reservation.wait }
          return row
        })
        const copyingRows = jest.spyOn(repo, 'reconcile').mockImplementation(async (row, ended) => {
          if (acceptBeforeTransfer && ended && observedRequests.has(row.requestId)) {
            copying.add(row.requestId)
            await transfer.wait
          }
          return reconcile(row, ended)
        })
        const submitting = jest.spyOn(service, 'submit')
        const onAccepted = ({ characterId, owner }: { characterId: string; owner: string }) => {
          sends.push(delivery.deliver(characterId, owner))
        }
        const wire = jest.spyOn(global, 'fetch').mockImplementation(async () => { await network.wait; throw new Error('test: Discord response lost') })
        const acceptApply = repo.acceptApply.bind(repo), acceptRepair = repo.acceptRepair.bind(repo), acceptStop = repo.acceptWithdrawal.bind(repo)
        const loseReply = async (operation: Promise<boolean>) => {
          const accepted = await operation
          if (accepted && phase === 'lost-cas-ack') throw new Error('test: character CAS committed but acknowledgement lost')
          return accepted
        }
        const applyCas = jest.spyOn(repo, 'acceptApply').mockImplementation((...args) => loseReply(acceptApply(...args)))
        const repairCas = jest.spyOn(repo, 'acceptRepair').mockImplementation((...args) => loseReply(acceptRepair(...args)))
        const stopCas = jest.spyOn(repo, 'acceptWithdrawal').mockImplementation((...args) => loseReply(acceptStop(...args)))
        typedEventService.on('discord.sheet.publication.accepted', onAccepted)
        try {
          const apply = await rebindFixture('4', '44'), repair = await missingControlFixture(), stop = await rebindFixture('5', '55')
          await prepareResourceGuide(apply.characterId); await prepareResourceGuide(stop.characterId)
          const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
          const image = await readyPreview(apply.path, prefix + '0')
          const cases = [
            { ...apply, action: 'apply', body: { requestId: prefix + '1', settingsRevision: 1, sourceToken: image.sourceToken, snapshotId: image.snapshotId } },
            { ...repair, action: 'repair', body: { requestId: prefix + '2', target: 'control' as const, missingGeneration: 3 } },
            { ...stop, action: 'withdraw', body: { requestId: prefix + '3', expectedPublicationVersion: 3 } }
          ]
          for (const c of cases) observedRequests.add(c.body.requestId)
          const initial = await Promise.all(cases.map(async c => (await repo.source(c.characterId, c.owner))!.discordSheet!))
          const restart = () => {
            const fresh = new DiscordSheetApplyService(new CharacterPublicationRepository(characterModel), module.get(CharacterPreviewRepository),
              module.get(PreviewInputService), module.get(AppConfigService), typedEventService)
            fresh.onApplicationBootstrap()
            restarted.push(fresh)
            return fresh
          }
          const ids = { requestId: { $in: cases.map(c => c.body.requestId) } }
          const sendAll = () => {
            for (const c of cases) requests.push(http.post(c.path + '/' + c.action).send(c.body).then(r => {
              results.push(r.status)
              if (r.status === 202) references.push(r.body.data)
              return r.status
            }))
          }
          sendAll()
          await until(() => reserved.size === 3)
          sendAll()
          await until(() => submitting.mock.calls.length === 6)
          for (const c of cases) {
            expect((await http.get(c.path + '/requests/' + c.body.requestId).expect(200)).body.data.state).toBe('checking')
            const row = (await repo.byId(c.characterId, c.body.requestId))!
            expect(row.deadline.getTime()).toBeGreaterThan(Date.now())
            expect(row.expireAt.getTime() - row.deadline.getTime()).toBe(7 * 86_400_000 - 30_000)
          }
          expect(results).toEqual([])
          expect(wire).not.toHaveBeenCalled()
          if (acceptBeforeTransfer) {
            reservation.open()
            try {
              await until(() => copying.size === cases.length, 4000, 'receipt transfer')
            } catch (error) {
              const details = await Promise.all(cases.map(async c => {
                const row = await repo.byId(c.characterId, c.body.requestId)
                const state = (await repo.source(c.characterId, c.owner))?.discordSheet
                return { operation: c.action, copying: copying.has(c.body.requestId), ledger: row?.state,
                  phase: state?.publicationState, receipt: state?.acceptedOperations?.find(receipt => receipt.requestId === c.body.requestId)?.state }
              }))
              throw new Error(inspect({ error, details, results, sent: wire.mock.calls.length }))
            }
            await until(() => new Set(wire.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/channels/')[1]?.split('/')[0])).size === 3)
            expect(wire.mock.calls.map(([url, options]) => [new URL(String(url)).pathname, options?.method])).toEqual(expect.arrayContaining([
              ['/api/v10/channels/4/messages/101', 'PATCH'], ['/api/v10/channels/3/messages', 'POST'], ['/api/v10/channels/5/messages/101', 'PATCH']
            ]))
            expect(await ledger.countDocuments({ ...ids, state: 'checking' })).toBe(3)
            for (const c of cases) expect((await repo.source(c.characterId, c.owner))?.discordSheet?.acceptedOperations)
              .toEqual(expect.arrayContaining([expect.objectContaining({ requestId: c.body.requestId, state: 'accepted' })]))
            await until(() => results.length === 6)
            expect(results).toEqual(Array(6).fill(202))
            for (const c of cases) {
              const ref = { requestId: c.body.requestId, statusUrl: c.path + '/requests/' + c.body.requestId }
              expect(references.filter(r => r.requestId === ref.requestId)).toEqual([ref, ref])
            }
            if (phase === 'lost-cas-ack') {
              const versions = await Promise.all(cases.map(async c => (await repo.source(c.characterId, c.owner))!.discordSheet!.publicationVersion))
              const fresh = restart()
              await until(async () => await ledger.countDocuments({ ...ids, state: 'accepted' }) === 3)
              for (const [n, c] of cases.entries()) {
                expect(await fresh.submit(c.characterId, c.owner, c.body)).toBe(true)
                const state = (await repo.source(c.characterId, c.owner))!.discordSheet!
                expect(state.publicationVersion).toBe(versions[n])
                expect(state.acceptedOperations ?? []).toHaveLength(0)
              }
              expect(sends).toHaveLength(3)
            }
            transfer.open()
            await until(async () => await ledger.countDocuments({ ...ids, state: 'accepted' }) === 3)
            network.open()
            await Promise.all(sends)
            const repairPosts = () => wire.mock.calls.filter(([url, options]) => String(url).endsWith('/channels/3/messages') && options?.method === 'POST').length
            expect(repairPosts()).toBe(1)
            await delivery.recoverSends()
            for (const c of cases) await delivery.deliver(c.characterId, c.owner)
            expect(repairPosts()).toBe(1)
          } else {
            if (phase === 'periodic') {
              // The worker reads the elapsed DB deadline. The paused caller still holds its original future deadline.
              await ledger.updateMany(ids, [{ $set: { deadline: { $subtract: ['$$NOW', 1] } } }])
              await until(async () => await ledger.countDocuments({ ...ids, state: 'rejected' }) === 3, 15_000)
              await until(() => results.length === 6)
            } else {
              const fresh = restart()
              await until(async () => await ledger.countDocuments({ ...ids, state: 'rejected' }) === 3)
              for (const c of cases) expect(await fresh.submit(c.characterId, c.owner, c.body)).toBe(false)
            }
            for (const c of cases) {
              const url = c.path + '/requests/' + c.body.requestId
              for (let n = 0; n < 2; n++) expect((await http.get(url).expect(200)).body.data.state).toBe('rejected')
              const source = (await repo.source(c.characterId, c.owner))!.discordSheet!
              expect(source).toMatchObject({ publicationVersion: 3, operationFenceVersion: 5 })
              expect(source.acceptedOperations ?? []).toHaveLength(0)
            }
            reservation.open()
            expect(await Promise.all(requests)).toEqual(Array(6).fill(409))
            await service.onModuleDestroy()
            for (const [n, c] of cases.entries()) {
              await http.post(c.path + '/' + c.action).send(c.body).expect(409)
              const state = (await repo.source(c.characterId, c.owner))!.discordSheet!
              expect({ ...state, acceptedOperations: state.acceptedOperations ?? [] }).toEqual({
                ...initial[n], operationFenceVersion: initial[n].operationFenceVersion + 1, acceptedOperations: [] })
            }
            expect(sends).toHaveLength(0)
            expect(wire).not.toHaveBeenCalled()
          }
          for (const cas of [applyCas, repairCas, stopCas]) expect(cas).toHaveBeenCalledTimes(1)
        } finally {
          reservation.open(); transfer.open(); network.open()
          await Promise.allSettled(requests); await service.onModuleDestroy(); await Promise.allSettled(sends)
          for (const fresh of restarted) await fresh.onModuleDestroy()
          typedEventService.off('discord.sheet.publication.accepted', onAccepted)
          capture.mockRestore(); copyingRows.mockRestore(); submitting.mockRestore(); wire.mockRestore()
          applyCas.mockRestore(); repairCas.mockRestore(); stopCas.mockRestore()
          await module.get(PreviewRenderService).onModuleDestroy()
          if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
          else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
          await rm(root, { recursive: true, force: true })
        }
      }, 30_000)

    for (const outcome of ['response-lost', 'process-restart', 'peer-deleted', 'withdraw', 'owner-check', 'rebind', 'delete', 'delete-during-probe'] as const) {
      const deleting = outcome === 'delete' || outcome === 'delete-during-probe'
      const runTest = deleting ? withPreviewTransactions : it
      runTest('修復リンクの送達不明を元の投稿で確認する ' + outcome, async () => {
        const { characterId, owner, path, source } = await missingControlFixture()
        const http = request(app.getHttpServer()), worker = module.get(SplitPublicationDelivery)
        const transport = module.get(SplitMessageTransport), permissions = module.get(RebindTargetService)
        const cleanup = new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService))
        const repo = module.get(CharacterPublicationRepository), observe = repo.observeRepair.bind(repo)
        const saving = jest.spyOn(repo, 'observeRepair').mockImplementation(async (previous, part, next, seen) => {
          if (outcome === 'process-restart' && part === 'peer' && next.state === 'confirmed') return
          return observe(previous, part, next, seen)
        })
        const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
        const calls: string[] = []
        let evidence = 'other-author', components: unknown[] = [], patchedPanel: unknown
        const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
          const method = init?.method ?? 'GET', id = method === 'POST' ? '201' : new URL(String(url)).pathname.split('/').pop()
          calls.push(method + ' ' + id)
          if (method === 'GET') {
            if (evidence === 'missing') return Response.json({ code: 10008 }, { status: 404 })
            return Response.json({ id, channel_id: '3', author: { id: evidence === 'other-author' ? 'other' : 'test', bot: true },
              components: evidence === 'old-link' ? [{ type: 1, components: [{ type: 2, style: 5, url: 'https://discord.com/channels/1/3/102' }] }] : components })
          }
          const body = JSON.parse(String(init?.body))
          if (method === 'PATCH' && id === '201') patchedPanel = body
          if (method === 'PATCH' && id === '101' && body.components?.length) {
            components = body.components
            if (outcome !== 'process-restart') throw new TypeError('link PATCH accepted before connection closed')
          }
          return Response.json({ ...body, id, channel_id: '3' })
        })
        const previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
        const root = deleting ? await mkdtemp(join(tmpdir(), 'repair-link-')) : undefined
        if (root) process.env.SHEET_IMAGE_STORAGE_ROOT = root
        const read = jest.mocked(permissions.canReadHistory)
        let deleted = false
        const tick = () => deleted ? cleanup.run(characterId) : worker.deliver(characterId, owner)
        try {
          await http.post(path + '/repair').send({ requestId: prefix + '1', target: 'control', missingGeneration: 3 }).expect(202)
          await worker.deliver(characterId, owner)
          expect(calls).toEqual(['POST 201','PATCH 101'])
          expect((await source())?.repair?.peer.state).toBe(outcome === 'process-restart' ? 'sending' : 'uncertain')
          saving.mockRestore()
          await worker.recoverSends()
          expect((await source())?.repair?.peer.state).toBe('uncertain')
          if (outcome === 'withdraw' || outcome === 'owner-check' || outcome === 'delete-during-probe') {
            await http.post(path + '/withdraw').send({ requestId: prefix + '2', expectedPublicationVersion: (await source())!.publicationVersion }).expect(202)
          } else if (outcome === 'rebind') {
            await http.post(path + '/rebind').send({ expectedBindingGeneration: 1, candidateRef: (await source())!.rebindCandidate!.candidateRef }).expect(202)
          } else if (outcome === 'delete') {
            await characterRepository.removeForOwner(characterId, owner)
            deleted = true
            expect(await source()).toBeNull()
          }
          const stopping = ['withdraw', 'owner-check', 'rebind', 'delete', 'delete-during-probe'].includes(outcome)
          const writes = stopping ? ['POST 201','PATCH 101','PATCH 201'] : ['POST 201','PATCH 101']
          await tick()
          expect(calls).toEqual(writes)
          read.mockResolvedValue(true)
          for (const invalid of ['other-author','old-link']) {
            evidence = invalid
            const count = calls.length
            await tick()
            expect(calls.slice(count)).toEqual(['GET 101'])
            if (!stopping) expect((await source())?.repair?.peer.state).toBe('uncertain')
          }
          evidence = outcome === 'peer-deleted' ? 'missing' : 'matched'
          if (outcome === 'owner-check') {
            await http.post(path + '/repair').send({ requestId: prefix + '3', target: 'view', candidateMessageId: '999' }).expect(202)
          }
          if (outcome === 'delete-during-probe') {
            const inspect = transport.inspectPeerLink.bind(transport)
            jest.spyOn(transport, 'inspectPeerLink').mockImplementationOnce(async (...args) => {
              const seen = await inspect(...args)
              expect(seen).toBe('matched')
              await characterRepository.removeForOwner(characterId, owner)
              deleted = true
              read.mockResolvedValue(false)
              return seen
            })
          }
          const count = calls.length
          await tick()
          if (outcome === 'owner-check') {
            expect((await http.get(path + '/requests/' + prefix + '3').expect(200)).body.data.state).toBe('delivered')
          }
          await tick()
          const finalCalls = calls.slice(count)
          if (outcome === 'peer-deleted') {
            expect(finalCalls).toEqual(['GET 101', 'PATCH 201'])
            expect(patchedPanel).toBeDefined()
            expect(JSON.stringify(patchedPanel)).not.toContain('/1/3/101')
          } else expect(finalCalls).toEqual(stopping ? ['GET 101','PATCH 101'] : ['GET 101'])
          if (deleting) {
            expect(await characterModel.db.collection('character_publication_cleanup').countDocuments({ characterId })).toBe(0)
          } else {
            const current = (await source())!
            if (outcome === 'withdraw' || outcome === 'owner-check') expect(current.publicationState).toBe('withdrawn')
            else if (outcome === 'rebind') expect(current).toMatchObject({ binding: { threadId: '33' }, publicationState: 'unpublished' })
            else {
              expect(current.repair).toBeUndefined()
              expect(current.controlDelivery).toMatchObject({ messageId: '201' })
              if (outcome === 'peer-deleted') {
                expect(current.viewMessage).toMatchObject({ state: 'missing', messageId: '101' })
                if (current.controlDelivery.state !== 'delivered') throw new Error('repaired panel expected')
                expect(current.controlDelivery.linkedMessageId).toBeUndefined()
              }
              else expect(current).toMatchObject({ publicationState: 'published', viewMessage: { messageId: '101', linkedMessageId: '201' } })
            }
          }
        } finally {
          saving.mockRestore(); wire.mockRestore(); read.mockResolvedValue(false)
          if (root) {
            if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
            else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
            await rm(root, { recursive: true, force: true })
          }
        }
      })
    }

    it.each(['present', 'missing'])('再作成後の相方リンクが403で止まっても新規POSTを増やさず、既存投稿の%sを照合する', async actual => {
      const { characterId, owner, path, source } = await missingControlFixture()
      const http = request(app.getHttpServer()), worker = module.get(SplitPublicationDelivery), permissions = module.get(RebindTargetService)
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-0000000000'
      const requestRepair = (n: number, generation: number) => http.post(path + '/repair').send({ requestId: prefix + String(n).padStart(2, '0'),
        target: 'control', missingGeneration: generation })
      const messages = new Map<string, Record<string, unknown>>([['101', { content: '既存の画像本文', attachments: [{ id: '901' }],
        components: [{ type: 1, components: [{ type: 2, url: 'https://discord.com/channels/1/3/102' }] }] }]])
      const calls: string[] = []
      let created = 0, forbidden = true
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const method = init?.method ?? 'GET', id = method === 'POST' ? String(201 + created++) : new URL(String(url)).pathname.split('/').pop()!
        calls.push(method + ' ' + id)
        if (method === 'PATCH' && forbidden) return Response.json({ code: 50013 }, { status: 403 })
        if (method !== 'POST' && !messages.has(id)) return Response.json({ code: 10008 }, { status: 404 })
        if (method !== 'GET') messages.set(id, { ...messages.get(id), ...JSON.parse(String(init?.body)) })
        return Response.json({ ...messages.get(id), id, channel_id: '3', author: { id: 'test', bot: true } })
      })
      try {
        await requestRepair(1, 3).expect(202)
        await worker.deliver(characterId, owner)
        expect(calls).toEqual(['POST 201','PATCH 101'])
        expect((await source())?.repair?.peer).toMatchObject({ state: 'blocked', reason: 'discord-403' })
        expect((await http.get(path + '/requests/' + prefix + '01').expect(200)).body.data).toMatchObject({
          kind: 'repair', state: 'accepted', peerLink: { target: 'view', state: 'blocked', reason: 'discord-403' } })
        await worker.recoverSends()
        await requestRepair(1, 3).expect(202)
        await worker.deliver(characterId, owner)
        expect(calls).toHaveLength(2)
        forbidden = false
        if (actual === 'missing') messages.delete('101')
        jest.mocked(permissions.canEditInThread).mockResolvedValue(true)
        jest.mocked(permissions.canReadHistory).mockResolvedValue(true)
        await worker.deliver(characterId, owner)
        const repaired = (await source())!
        expect(repaired.repair).toBeUndefined()
        expect(repaired.controlDelivery).toMatchObject({ state: 'delivered', messageId: '201' })
        if (actual === 'present') {
          expect(calls).toEqual(['POST 201','PATCH 101','GET 101','PATCH 101'])
          expect(messages.get('101')).toMatchObject({ content: '既存の画像本文', attachments: [{ id: '901' }] })
          expect(JSON.stringify(messages.get('101')?.components)).toContain('/1/3/201')
          expect(JSON.stringify(messages.get('201')?.components)).toContain('/1/3/101')
          expect(repaired.publicationState).toBe('published')
          expect(repaired.viewMessage).toMatchObject({ messageId: '101', linkedMessageId: '201' })
          expect(repaired.controlDelivery).toMatchObject({ messageId: '201', linkedMessageId: '101' })
          // Same side deleted a second time requires the newly observed generation.
          messages.delete('201')
          const checked = (await http.get(path + '/messages').expect(200)).body.data
          expect(checked.controlDelivery.missingGeneration).toBeGreaterThan(3)
          const before = [...calls]
          await requestRepair(2, 3).expect(409)
          expect((await source())?.repair).toBeUndefined()
          expect(calls).toEqual(before)
          await requestRepair(3, checked.controlDelivery.missingGeneration).expect(202)
          await worker.deliver(characterId, owner)
          expect(calls.slice(before.length)).toEqual(['POST 202','PATCH 101'])
          expect(JSON.stringify(messages.get('101')?.components)).toContain('/1/3/202')
        } else {
          expect(calls).toEqual(['POST 201','PATCH 101','GET 101'])
          expect(repaired.publicationState).toBe('awaitingRepair')
          expect(repaired.viewMessage).toMatchObject({ state: 'missing', messageId: '101', missingGeneration: repaired.publicationVersion })
          expect((await http.get(path + '/requests/' + prefix + '01').expect(200)).body.data.state).toBe('awaitingRepair')
        }
      } finally {
        wire.mockRestore()
        jest.mocked(permissions.canReadHistory).mockResolvedValue(false)
        jest.mocked(permissions.canEditInThread).mockResolvedValue(false)
      }
    })

    withPreviewTransactions.each(['queued', 'rendering'] as const)('旧プレビューが%s中に新しい要求を受け付けても旧描画が新版に混入しない', async before => {
      const { characterId, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId)
      const http = request(app.getHttpServer()), previews = module.get(CharacterPreviewRepository), renderer = module.get(PreviewRenderService)
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      const root = await mkdtemp(join(tmpdir(), 'overlap-preview-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      let resume!: () => void, reached!: () => void
      const hold = new Promise<void>(resolve => { resume = resolve }), writing = new Promise<void>(resolve => { reached = resolve })
      const finish = previews.finishAttempt.bind(previews)
      let oldCommitted: boolean | undefined, oldBytes: Buffer | undefined
      const saving = jest.spyOn(previews, 'finishAttempt')
      if (before === 'rendering') saving.mockImplementationOnce(async (id, attempt, result) => {
        oldBytes = await readFile(join(root, id, attempt, '1.png'))
        reached(); await hold
        oldCommitted = await finish(id, attempt, result)
        return oldCommitted
      })
      const wake = jest.spyOn(renderer, 'wake')
      if (before === 'queued') wake.mockImplementationOnce(() => {})
      try {
        const post = (n: number) => http.post(path + '/previews').send({ requestId: prefix + n, settingsRevision: 1 }).expect(202)
        const first = await post(1)
        if (before === 'rendering') await writing
        const old = await snapshots.findOne({ characterId, snapshotNumber: 1 })
        expect(old?.state).toBe(before)
        await http.put('/character/' + characterId + '/sheet').send({ baseRevision: 1,
          changes: [{ path: { fieldUid: 'hp' }, baseValue: 8, newValue: 9 }] }).expect(200)
        const second = await post(2)
        await http.get(first.body.data.statusUrl).expect(410)
        await http.get(path + '/previews/' + old!.snapshotId + '/pages/1').expect(410)
        resume()
        const current = await settledPreview(second.body.data.statusUrl)
        expect(current.state).toBe('ready')
        const preview = (await http.get(current.previewUrl).expect(200)).body.data
        expect(preview.snapshotNumber).toBe(2)
        expect(preview.panel.resources[0].value).toBe('9 / 20')
        const bytes = (await http.get(preview.pages[0].url).expect(200)).body
        expect(saving.mock.calls.map(([id]) => id)).toEqual(before === 'rendering' ? [old!.snapshotId, current.snapshotId] : [current.snapshotId])
        if (before === 'rendering') {
          expect(oldCommitted).toBe(false)
          expect(bytes).not.toEqual(oldBytes)
          await expect(readFile(join(root, old!.snapshotId, old!.attemptId, '1.png'))).rejects.toMatchObject({ code: 'ENOENT' })
        }
        expect(await snapshots.findOne({ characterId, snapshotNumber: 1 })).toMatchObject({ previewState: 'replaced' })
        expect(await snapshots.findOne({ characterId, snapshotNumber: 2 })).toMatchObject({ previewState: 'current', state: 'ready' })
      } finally {
        resume(); await renderer.onModuleDestroy()
        saving.mockRestore(); wake.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    })

    withPreviewTransactions.each(['429', 'uncertain'] as const)('承認済みS1の画像POSTが%s中に私有S2が失敗しても元の配信を完了する', async condition => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId)
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.viewMessage': { state: 'none' } } })
      const http = request(app.getHttpServer()), previews = module.get(CharacterPreviewRepository), renderer = module.get(PreviewRenderService)
      const delivery = module.get(SplitPublicationDelivery), source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      const root = await mkdtemp(join(tmpdir(), 'pending-approved-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      const waiting = condition === '429', posts: string[] = [], imageBytes: Buffer[] = [], writes: string[] = []
      let published: Record<string, unknown> | undefined
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const method = init?.method ?? 'GET', location = new URL(String(url)).pathname
        if (method === 'GET') {
          expect(location).toBe('/api/v10/channels/3/messages/201')
          return Response.json(published)
        }
        writes.push(method + ' ' + location)
        const form = init?.body instanceof FormData ? init.body : undefined
        const body = JSON.parse(String(form ? form.get('payload_json') : init?.body))
        const file = form?.get('files[0]')
        if (file && typeof file !== 'string') imageBytes.push(Buffer.from(await file.arrayBuffer()))
        if (method === 'POST') {
          posts.push(body.nonce)
          if (waiting && posts.length === 1) return Response.json({ retry_after: 120 }, { status: 429 })
        }
        const id = method === 'POST' ? '201' : location.split('/').pop()!
        const message = { ...body, id, author: { id: 'test', bot: true }, channel_id: '3',
          attachments: file && typeof file !== 'string' ? [{ id: '990', filename: file.name, size: file.size }] : [] }
        if (id === '201') published = message
        if (!waiting && method === 'POST' && posts.length === 1) throw new TypeError('response lost after delivery')
        return Response.json(message)
      })
      const claim = previews.claimNext.bind(previews), claiming = jest.spyOn(previews, 'claimNext')
      let reached!: () => void, release!: () => void
      const started = new Promise<void>(resolve => { reached = resolve }), gate = new Promise<void>(resolve => { release = resolve })
      const limitRows = characterModel.db.collection<{ _id: string; until?: Date }>('discord_bot_delivery_limits')
      const limitKey = 'local:POST /channels/:channel/messages:3'
      try {
        const s1 = await readyPreview(path, prefix + '1'), png = (await http.get(s1.pages[0].url).expect(200)).body
        const approval = { requestId: prefix + '2', snapshotId: s1.snapshotId, settingsRevision: 1, sourceToken: s1.sourceToken }
        await http.post(path + '/apply').send(approval).expect(202)
        await delivery.deliver(characterId, owner)
        expect(posts).toHaveLength(1)
        const pending = (await source())!.transition!
        expect(pending).toMatchObject({ snapshotId: s1.snapshotId, requestId: approval.requestId, view: { state: waiting ? 'reserved' : 'uncertain', opId: posts[0] } })
        if (waiting) expect(+pending.view.retryAt!).toBeGreaterThan(Date.now())
        claiming.mockImplementation(async () => {
          const job = await claim()
          if (job?.snapshotNumber !== 2) return job
          reached(); await gate
          return { ...job, failureCode: 'image-budget-exceeded' }
        })
        const s2 = await http.post(path + '/previews').send({ requestId: prefix + '3', settingsRevision: 1 }).expect(202)
        await started
        const before = [...writes]
        for (const phase of ['rendering', 'failed']) {
          if (phase === 'failed') { release(); await settledPreview(s2.body.data.statusUrl) }
          expect((await http.get(s2.body.data.statusUrl).expect(200)).body.data.state).toBe(phase)
          for (const url of [path + '/requests/' + prefix + '1', path + '/previews/' + s1.snapshotId, s1.pages[0].url]) {
            const expired = await http.get(url).expect(410)
            expect(expired.headers['content-type']).not.toMatch(/image\/png/)
          }
          await http.post(path + '/apply').send({ ...approval, requestId: prefix + (phase === 'failed' ? '5' : '4') }).expect(409)
          await http.post(path + '/apply').send(approval).expect(202)
          await delivery.recoverSends()
          await delivery.deliver(characterId, owner)
          expect((await source())!.transition).toEqual(pending)
          expect(writes).toEqual(before)
        }
        await renderer.collectExpired(root)
        expect(await readFile(join(root, s1.snapshotId, pending.attemptId, '1.png'))).toEqual(png)
        if (waiting) {
          const past = new Date(Date.now() - 1)
          expect((await limitRows.findOne({ _id: limitKey }))?.until).toBeInstanceOf(Date)
          await limitRows.updateMany({ _id: { $in: [limitKey, 'major:3'] } }, { $set: { until: past, unknownUntil: past } })
          await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.transition.view.retryAt': past, 'discordSheet.transition.control.retryAt': past } })
        } else {
          await http.post(path + '/repair').send({ requestId: prefix + '6', target: 'view', candidateMessageId: '201' }).expect(202)
          await delivery.deliver(characterId, owner)
        }
        await delivery.deliver(characterId, owner)
        expect(posts).toEqual(waiting ? [pending.view.opId, pending.view.opId] : [pending.view.opId])
        expect(imageBytes.length).toBeGreaterThanOrEqual(posts.length)
        for (const image of imageBytes) expect(image).toEqual(png)
        expect((await http.get(path + '/requests/' + approval.requestId).expect(200)).body.data).toMatchObject({ state: 'delivered', snapshotId: s1.snapshotId })
        expect(await source()).toMatchObject({ publishedImage: { snapshotId: s1.snapshotId, pages: pending.pages }, publicationState: 'published',
          binding: { threadId: '3' }, currentPreview: { generation: 2 }, viewMessage: { messageId: '201' } })
      } finally {
        release(); await renderer.onModuleDestroy()
        claiming.mockRestore(); wire.mockRestore()
        await limitRows.deleteOne({ _id: limitKey })
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    })

    withPreviewTransactions('3枚から2枚への画像編集で応答を失い、既知IDの添付とパネルの反映を照合する', async () => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId, 80)
      const http = request(app.getHttpServer()), worker = module.get(SplitPublicationDelivery)
      const editPermission = jest.mocked(module.get(RebindTargetService).canEditInThread)
      const root = await mkdtemp(join(tmpdir(), 'replace-sheet-pages-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const stamp = Date.now().toString(16).padStart(12, '0'), id = (n: number) => stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      type Attachment = { id: string; filename: string; size: number; url: string }
      type Embed = { image?: { url: string }; footer?: { text: string }; title?: string; description?: string }
      type Message = { id: string; channel_id: string; author: { id: string; bot: boolean }; embeds: Embed[]; attachments: Attachment[] }
      const posts = new Map<string, Message>(), calls: string[] = [], transferred: Buffer[][] = []
      let serial = 5000, lost = false, forbidPanel = false
      let evidence: 'extra-attachment' | 'wrong-embed' | 'wrong-version' | 'matched' = 'extra-attachment'
      let oldFile: Attachment
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const messageId = new URL(String(url)).pathname.split('/').pop()!, method = init?.method ?? 'GET'
        calls.push(method + ' ' + messageId)
        if (method === 'GET') {
          const post = posts.get(messageId)!
          if (messageId === '101' && evidence === 'extra-attachment') return Response.json({ ...post, attachments: [...post.attachments, oldFile] })
          if (messageId === '101' && evidence === 'wrong-embed') return Response.json({ ...post,
            embeds: [post.embeds[0], { ...post.embeds[1], image: { url: oldFile.url } }] })
          if (messageId === '101' && evidence === 'wrong-version') return Response.json({ ...post,
            embeds: [{ ...post.embeds[0], description: post.embeds[0].description!.replace('S2', 'S1') }, post.embeds[1]] })
          return Response.json(post)
        }
        expect(method).toBe('PATCH')
        if (messageId === '102' && forbidPanel) return Response.json({ code: 50013 }, { status: 403 })
        const form = init?.body instanceof FormData ? init.body : undefined
        const body = JSON.parse(String(form ? form.get('payload_json') : init?.body))
        const files = form ? [...form.values()].filter((part): part is File => typeof part !== 'string') : []
        const attachments = files.map(file => {
          const id = String(++serial)
          return { id, filename: file.name, size: file.size, url: 'https://cdn.discordapp.com/attachments/3/' + id + '/' + file.name }
        })
        expect(body.attachments.map((entry: { filename?: string }) => entry.filename)).toEqual(files.map(file => file.name))
        const embeds = (body.embeds as Embed[]).map(embed => {
          if (!embed.image) return embed
          const attachment = attachments.find(item => 'attachment://' + item.filename === embed.image!.url)
          expect(attachment).toBeDefined()
          return { ...embed, image: { url: attachment!.url } }
        })
        const post = { ...body, id: messageId, channel_id: '3', author: { id: 'test', bot: true }, attachments, embeds }
        posts.set(messageId, post)
        if (files.length) transferred.push(await Promise.all(files.map(file => file.arrayBuffer().then(Buffer.from))))
        if (files[0]?.name === 'S2-1.png' && !lost) { lost = true; throw new Error('image edit applied before response was lost') }
        return Response.json(post)
      })
      try {
        const apply = (p: { snapshotId: string; sourceToken: string }, n: number, settingsRevision: number) =>
          http.post(path + '/apply').send({ requestId: id(n), snapshotId: p.snapshotId, sourceToken: p.sourceToken, settingsRevision }).expect(202)
        const s1 = await readyPreview(path, id(1))
        expect(s1.pages).toHaveLength(3)
        await apply(s1, 2, 1)
        await worker.deliver(characterId, owner)
        expect((await source())?.publicationState).toBe('published')
        const oldIds = posts.get('101')!.attachments.map(file => file.id)
        oldFile = posts.get('101')!.attachments[2]
        const draft = (await source())!.draftSettings!
        await http.put(path + '/draft').send({ baseSettingsRevision: 1, settings: { ...draft, imageOutputRefs: draft.imageOutputRefs.slice(0, 53) } }).expect(200)
        const s2 = await readyPreview(path, id(3), 2)
        expect(s2.pages).toHaveLength(2)
        const approved = await Promise.all(s2.pages.map(async ({ url }: { url: string }) => (await http.get(url).expect(200)).body))
        const accepted = await apply(s2, 4, 2)
        const status = async () => (await http.get(accepted.body.data.statusUrl).expect(200)).body.data.state
        await worker.deliver(characterId, owner)
        expect(lost).toBe(true)
        expect((await source())?.transition?.view).toMatchObject({ state: 'uncertain', messageId: '101' })
        expect(await status()).toBe('accepted')
        const reconcile = async (n: number) => {
          const request = await http.post(path + '/repair').send({ requestId: id(n), target: 'view' }).expect(202)
          await worker.deliver(characterId, owner)
          return (await http.get(request.body.data.statusUrl).expect(200)).body.data.state
        }
        for (const [n, variant] of (['extra-attachment', 'wrong-embed', 'wrong-version'] as const).entries()) {
          evidence = variant
          const count = calls.length
          expect(await reconcile(5 + n)).toBe('awaitingRepair')
          await worker.deliver(characterId, owner)
          expect(calls.slice(count)).toEqual(['GET 101'])
          expect((await source())?.publishedImage?.snapshotNumber).toBe(1)
          expect(await status()).toBe('accepted')
        }
        evidence = 'matched'
        expect(await reconcile(8)).toBe('delivered')
        forbidPanel = true
        await worker.deliver(characterId, owner)
        expect((await source())?.transition).toMatchObject({ view: { state: 'confirmed', messageId: '101' },
          control: { state: 'blocked', messageId: '102' } })
        expect(await status()).toBe('accepted')
        expect((await source())?.publishedImage?.snapshotNumber).toBe(1)
        forbidPanel = false
        editPermission.mockResolvedValue(true)
        await worker.deliver(characterId, owner)
        expect(await status()).toBe('delivered')
        expect((await source())).toMatchObject({ publicationState: 'published', publishedImage: { snapshotId: s2.snapshotId },
          viewMessage: { messageId: '101' }, controlDelivery: { messageId: '102' } })
        const final = posts.get('101')!
        expect(final.attachments.map(file => file.filename)).toEqual(['S2-1.png', 'S2-2.png'])
        expect(final.attachments.every(file => !oldIds.includes(file.id))).toBe(true)
        expect(final.embeds.map(embed => embed.image?.url)).toEqual(final.attachments.map(file => file.url))
        expect(transferred[transferred.length - 1]).toEqual(approved)
        expect(calls.every(call => ['GET 101', 'GET 102', 'PATCH 101', 'PATCH 102'].includes(call))).toBe(true)
      } finally {
        editPermission.mockResolvedValue(false); wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 40_000)

    withPreviewTransactions('同じ値から再描画したPNGも、承認した版と全ページの順序が復元されて初めて掲載できる', async () => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId, 52)
      const worker = module.get(SplitPublicationDelivery), http = request(app.getHttpServer())
      const root = await mkdtemp(join(tmpdir(), 'restore-preview-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const time = Date.now().toString(16).padStart(12, '0'), id = (n: number) => time.slice(0, 8) + '-' + time.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      const bytes = async (pages: { url: string }[]): Promise<Buffer[]> => Promise.all(pages.map(async page => (await http.get(page.url).expect(200)).body))
      let started!: () => void, release!: () => void, active: Promise<void> | undefined
      const sending = new Promise<void>(resolve => { started = resolve }), hold = new Promise<void>(resolve => { release = resolve })
      const images: Buffer[][] = []
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const messageId = new URL(String(url)).pathname.split('/').pop(), form = init?.body instanceof FormData ? init.body : undefined
        const files = form ? [...form.entries()].flatMap(([key, file]) => key.startsWith('files[') && typeof file !== 'string' ? [file] : []) : []
        if (files.length) {
          images.push(await Promise.all(files.map(async f => Buffer.from(await f.arrayBuffer()))))
          if (images.length === 2) { started(); await hold }
        }
        return Response.json({ id: messageId, channel_id: '3',
          attachments: files.map((f, index) => ({ id: String(100 + index), filename: f.name, size: f.size })) })
      })
      try {
        const s1 = await readyPreview(path, id(1)), first = await bytes(s1.pages)
        const apply = (p: { snapshotId: string; sourceToken: string }, n: number) =>
          http.post(path + '/apply').send({ requestId: id(n), snapshotId: p.snapshotId, sourceToken: p.sourceToken, settingsRevision: 1 })
        await apply(s1, 2).expect(202)
        await worker.deliver(characterId, owner)
        expect(images).toEqual([first])
        const s2 = await readyPreview(path, id(3)), second = await bytes(s2.pages)
        expect(second.length).toBeGreaterThan(1)
        expect(second).toHaveLength(first.length)
        expect(second[0]).not.toEqual(first[0])
        const snapshot = await characterModel.db.collection('character_sheet_image_snapshots').findOne({ characterId, snapshotId: s2.snapshotId })
        const pagePath = (index: number) => join(root, s2.snapshotId, snapshot!.attemptId, (index + 1) + '.png')
        const bad = Buffer.from(second[0]); bad[bad.length - 1] ^= 1
        const swapped = [second[1], second[0], ...second.slice(2)]
        wire.mockClear()
        for (const [index, replacement] of [[bad, ...second.slice(1)], first, swapped].entries()) {
          await Promise.all(replacement.map((page, i) => writeFile(pagePath(i), page)))
          await http.get(s2.pages[0].url).expect(409)
          await apply(s2, 4 + index).expect(409)
          await worker.deliver(characterId, owner)
          expect(await source()).toMatchObject({ publicationState: 'published', publishedImage: { snapshotId: s1.snapshotId } })
          expect(wire).not.toHaveBeenCalled()
        }
        await Promise.all(second.map((page, i) => writeFile(pagePath(i), page)))
        expect(await bytes(s2.pages)).toEqual(second)
        await apply(s2, 7).expect(202)
        await writeFile(pagePath(0), bad)
        await worker.deliver(characterId, owner)
        expect(await source()).toMatchObject({ publicationState: 'applying', publishedImage: { snapshotId: s1.snapshotId },
          transition: { view: { state: 'blocked', reason: 'preview-image-unavailable', attempts: 0 } } })
        expect(images).toEqual([first])
        const before = wire.mock.calls.length
        expect((await http.get(path).expect(200)).body.data).toMatchObject({
          publishedImage: { snapshotNumber: 1 }, viewMessage: { state: 'blocked', reason: 'preview-image-unavailable' }
        })
        const status = (n: number) => http.get(path + '/requests/' + id(n)).expect(200)
        expect((await status(7)).body.data).toMatchObject({
          kind: 'apply', state: 'accepted', snapshotId: s2.snapshotId, viewReason: 'preview-image-unavailable'
        })
        expect((await status(2)).body.data).not.toHaveProperty('viewReason')
        await writeFile(pagePath(0), first[0])
        await worker.recoverSends()
        await worker.deliver(characterId, owner)
        expect(wire).toHaveBeenCalledTimes(before)
        await writeFile(pagePath(0), second[0])
        active = worker.deliver(characterId, owner)
        await Promise.race([sending, active.then(() => { throw new Error('restored image was not sent') })])
        expect(await source()).toMatchObject({ publicationState: 'applying', publishedImage: { snapshotId: s1.snapshotId },
          transition: { snapshotId: s2.snapshotId, view: { state: 'sending' } } })
        release(); await active
        expect(images).toEqual([first, second])
        const completed = (await status(7)).body.data
        expect(completed).toMatchObject({ state: 'delivered', snapshotId: s2.snapshotId })
        expect(completed).not.toHaveProperty('viewReason')
        expect(await source()).toMatchObject({ publicationState: 'published', publishedImage: { snapshotId: s2.snapshotId } })
      } finally {
        release(); await active; wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 40_000)

    it('案内POSTと相互リンクPATCHは再起動後も実送信だけを数え、相方の待機で回数を増やさない', async () => {
      const { characterId, owner } = await rebindFixture('3', '33')
      await characterModel.updateOne({ characterId }, { $set: {
        'discordSheet.viewMessage': { state: 'reserved', opId: 'view' }, 'discordSheet.controlDelivery': { state: 'reserved', opId: 'panel' }
      } })
      const config = module.get(AppConfigService)
      const worker = () => {
        const transport = new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel))
        return new SplitGuideWorker(characterRepository, transport, config, module.get(SplitPublicationDelivery), typedEventService,
          new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      }
      const time = Date.now(), calls: string[] = []
      jest.useFakeTimers({ now: time, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
        'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const body = JSON.parse(String(init?.body)), post = init?.method === 'POST'
        const key: string = post ? body.nonce : new URL(String(url)).pathname.split('/').pop()
        calls.push(key)
        const count = calls.filter(sent => sent === key).length
        if ((key === 'view' && count <= 2) || (key === '101' && count === 1)) return Response.json({ retry_after: 10 }, { status: 429 })
        return Response.json({ id: post ? key === 'view' ? '101' : '102' : key, channel_id: '3' })
      })
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      try {
        for (let n = 1; n <= 2; n++) {
          const run = worker()
          await run.deliver(characterId, owner)
          const waiting = { state: 'reserved', retryAt: new Date(time + n * 10000) }
          expect(await source()).toMatchObject({ viewMessage: { ...waiting, attempts: n }, controlDelivery: { ...waiting, attempts: 0 } })
          jest.setSystemTime(time + n * 10000 - 1)
          await worker().deliver(characterId, owner)
          expect(calls).toEqual(Array(n).fill('view'))
          jest.setSystemTime(time + n * 10000)
        }
        await worker().deliver(characterId, owner)
        expect(await source()).toMatchObject({ viewMessage: { state: 'delivered', attempts: 3, linkAttempts: 1, linkRetryAt: new Date(time + 30000) },
          controlDelivery: { state: 'delivered', attempts: 1, linkedMessageId: '101' } })
        jest.setSystemTime(time + 29999)
        await worker().deliver(characterId, owner)
        expect(calls).toEqual(['view', 'view', 'view', 'panel', '101'])
        jest.setSystemTime(time + 30000)
        await worker().deliver(characterId, owner)
        expect(await source()).toMatchObject({ viewMessage: { state: 'delivered', attempts: 3, linkAttempts: 2, linkedMessageId: '102' } })
        expect(calls).toEqual(['view', 'view', 'view', 'panel', '101', '101'])
      } finally { jest.useRealTimers(); wire.mockRestore() }
    })

    withPreviewTransactions('停止の429中にキャラを削除しても片付け先が元の期限と実送信回数から続ける', async () => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await characterModel.updateOne({ characterId }, { $set: {
        'discordSheet.viewMessage': { state: 'delivered', opId: 'v', messageId: '101' },
        'discordSheet.controlDelivery': { state: 'delivered', opId: 'c', messageId: '102' }
      } })
      const time = Date.now(), stamp = time.toString(16).padStart(12, '0'), http = request(app.getHttpServer())
      const id = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001'
      await http.post(path + '/withdraw').send({ requestId: id, expectedPublicationVersion: 3 }).expect(202)
      jest.useFakeTimers({ now: time, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
        'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] })
      const calls: string[] = []
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const messageId = new URL(String(url)).pathname.split('/').pop()!
        calls.push(messageId)
        if (calls.length <= 2) return Response.json({ retry_after: 10, global: true }, { status: 429 })
        return Response.json({ ...JSON.parse(String(init?.body)), id: messageId, channel_id: '3' })
      })
      const resume = () => new SplitCleanupWorker(characterRepository, new SplitMessageTransport(module.get(AppConfigService),
        new DiscordDeliveryLimitRepository(characterModel)), module.get(PreviewRenderService), module.get(RebindTargetService)).run(characterId)
      try {
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        const stop = (await characterRepository.findDiscordSheetForOwner(characterId, owner))!.withdrawal!
        expect(stop).toMatchObject({ view: { state: 'reserved', attempts: 1, retryAt: new Date(time + 10000) },
          control: { state: 'reserved', attempts: 0, retryAt: new Date(time + 10000) } })
        await http.delete('/character/' + characterId).expect(200)
        const jobs = () => characterRepository.cleanup.byCharacter(characterId)
        expect((await jobs())[0]).toMatchObject({ view: stop.view, control: stop.control })
        jest.setSystemTime(time + 9999)
        await resume()
        expect(calls).toEqual(['101'])
        jest.setSystemTime(time + 10000)
        await resume()
        expect((await jobs())[0]).toMatchObject({ view: { attempts: 2, retryAt: new Date(time + 20000) },
          control: { attempts: 0, retryAt: new Date(time + 20000) } })
        jest.setSystemTime(time + 20000)
        await resume()
        expect(calls).toEqual(['101', '101', '101', '102'])
        expect(await jobs()).toEqual([])
      } finally { jest.useRealTimers(); wire.mockRestore() }
    })

    it('修復投稿・相方リンク・通常HP編集はそれぞれの実送信回数と期限から再開する', async () => {
      const { characterId, owner, path, source } = await missingControlFixture()
      const published = (await module.get(CharacterPublicationRepository).source(characterId, owner))!
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.actionScope': { templateId: published.sheet!.templateId,
        templateVersion: published.sheet!.templateVersion, bindingGeneration: published.discordSheet!.bindingGeneration } } })
      const http = request(app.getHttpServer()), time = Date.now(), stamp = time.toString(16).padStart(12, '0')
      await http.post(path + '/repair').send({ target: 'control', missingGeneration: 3,
        requestId: stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001' }).expect(202)
      const config = module.get(AppConfigService)
      const run = () => new SplitPublicationDelivery(new CharacterPublicationRepository(characterModel),
        new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel)), module.get(PreviewInputService), config,
        module.get(RebindTargetService)).deliver(characterId, owner)
      const calls: string[] = [], nonces: string[] = [], panels: string[] = []
      jest.useFakeTimers({ now: time, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
        'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const body = JSON.parse(String(init?.body)), post = init?.method === 'POST'
        const id = post ? 'create' : new URL(String(url)).pathname.split('/').pop()!
        calls.push(id)
        if (post) nonces.push(body.nonce)
        if (id === '222') panels.push(body.embeds[0].description)
        if (calls.filter(c => c === id).length <= (id === '101' ? 1 : 2)) return Response.json({ retry_after: 10 }, { status: 429 })
        return Response.json({ ...body, id: post ? '222' : id, attachments: [], channel_id: '3' })
      })
      try {
        for (let n = 1; n <= 2; n++) {
          await run()
          expect((await source())?.repair?.message).toMatchObject({ state: 'reserved', attempts: n, retryAt: new Date(time + n * 10000) })
          jest.setSystemTime(time + n * 10000 - 1)
          await run()
          expect(calls).toEqual(Array(n).fill('create'))
          jest.setSystemTime(time + n * 10000)
        }
        await run()
        expect((await source())?.repair).toMatchObject({ message: { state: 'confirmed', attempts: 3, messageId: '222' },
          peer: { state: 'reserved', attempts: 1, retryAt: new Date(time + 30000) } })
        jest.setSystemTime(time + 29999)
        await run()
        expect(calls).toEqual(['create', 'create', 'create', '101'])
        jest.setSystemTime(time + 30000)
        await run()
        expect((await source())?.publicationState).toBe('published')
        await http.put('/character/' + characterId + '/sheet').send({ baseRevision: 1, changes: [
          { path: { fieldUid: 'hp' }, baseValue: 8, newValue: 9 }] }).expect(200)
        for (let n = 1; n <= 2; n++) {
          await run()
          const until = time + (3 + n) * 10000
          expect((await source())?.panelSync).toMatchObject({ state: 'waiting', attempts: n, retryAt: new Date(until) })
          jest.setSystemTime(until - 1)
          await run()
          expect(calls.filter(c => c === '222')).toHaveLength(n)
          jest.setSystemTime(until)
        }
        await run()
        expect((await source())?.deliveredPanelRevision).toBe(2)
        expect((await source())?.panelSync).toBeUndefined()
        expect(calls).toEqual(['create', 'create', 'create', '101', '101', '222', '222', '222'])
        expect(new Set(nonces).size).toBe(1)
        expect(panels).toEqual(Array(3).fill(expect.stringContaining('残り体力 9')))
      } finally { jest.useRealTimers(); wire.mockRestore() }
    })

    async function scopeChangeFixture(destination = { guildId: '1', parentId: '2', threadId: '3', viewId: '101', panelId: '102' }, pendingGuide = false) {
      const http = request(app.getHttpServer()), owner = authenticatedUser.discordUserId
      const rollField = (uid: string) => ({ id: uid, uid, label: uid, type: 'scalar', valueType: 'number',
        role: { kind: 'rollable', notation: '2d6+{value}', group: '基本' } })
      const track = (uid: string) => ({ id: uid, uid, label: uid.toUpperCase(), type: 'track',
        min: 0, max: 20, style: 'gauge', role: { kind: 'resource', deltas: [-1, 1] } })
      const template = (await http.post('/sheet-templates').send({ name: '公開範囲', schemaVersion: 3, version: '1.0.0', visibility: 'public',
        layouts: [{ id: 'reading', name: 'カード', base: { pattern: '02' } }], defaultLayoutId: 'reading',
        sections: [{ id: 'main', label: '基本', fields: [rollField('a'), track('hp'), track('mp'), rollField('c')] }] }).expect(201)).body
      await http.post('/sheet-templates/' + template.templateId + '/publish').expect(200)
      const characterId = (await http.post('/character/from-template').send({ characterName: '範囲切替', templateId: template.templateId,
        templateVersion: '1.0.0', values: { hp: 8, mp: 4, a: 1, c: 2 } }).expect(201)).body.data.characterId
      const { guildId, parentId, threadId, viewId, panelId } = destination
      await characterService.recordSplitThread(characterId, owner, { interactionId: 'select', generation: 0, guildId, parentId, threadId })
      if (!pendingGuide) {
        await characterRepository.reserveSplitGuide(characterId, owner, 'select', 0)
        await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.viewMessage': { state: 'delivered', messageId: viewId },
          'discordSheet.controlDelivery': { state: 'delivered', messageId: panelId } } })
      }
      const path = '/characters/' + characterId + '/discord-sheet', publications = module.get(CharacterPublicationRepository)
      const source = async () => (await publications.source(characterId, owner))!
      const stamp = Date.now().toString(16).padStart(12, '0'), requestId = (n: number) => stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
      async function approve(base: number, uids: string[]) {
        const palette = (await source()).palette!
        const ref = (uid: string) => { const { key, fieldRef } = palette.find(i => i.fieldRef.uid === uid)!; return { key, fieldRef } }
        const settings = { layoutId: 'reading', imageOutputRefs: [{ uid: 'hp' }], panelPaletteRefs: uids.map(ref) }
        const saved = await http.put(path + '/draft').send({ baseSettingsRevision: base, settings }).expect(200)
        const revision = saved.body.data.settingsRevision
        const p = await readyPreview(path, requestId(base * 2 + 1), revision)
        await http.post(path + '/apply').send({ requestId: requestId(base * 2 + 2), snapshotId: p.snapshotId, settingsRevision: revision, sourceToken: p.sourceToken }).expect(202)
        const state = (await source()).discordSheet!
        const controls = await buildSplitControls({ publicationKey: state.publicationId, generation: state.actionGeneration, palette, panelRefs: settings.panelPaletteRefs })
        const buttons = controls.groupBrowser(1).options.flatMap(group => controls.groupPage(group.value, 1, true).actions)
        return (uid: string) => buttons.find(button => {
          const action = controls.targets.get(SplitCustomId.parse(button.customId)!.actionKey)
          return action && action.kind !== 'group' && action.fieldRef.uid === uid && (action.kind === 'roll' || action.delta === 1)
        })!.customId
      }
      const config = module.get(AppConfigService), rolls = new SplitRollRepository(characterModel)
      const roll = jest.fn().mockResolvedValue({ success: true, total: 8, details: '2D6 ＞ 8' })
      const transport = module.get(SplitMessageTransport)
      const dice = new SplitRollService(rolls, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, module.get(DiceRollService), transport)
      const handler = new SplitPanelInteractions(publications, config, dice, module.get(CharacterSheetOperationService))
      let sequence = 0
      const click = async (customId: string) => {
        const privateButton = SplitCustomId.parse(customId)?.kind === splitControlKinds.resourceDelta
        const interaction = { id: (((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(++sequence)).toString(), customId,
          channelId: '3', guildId: '1', user: { id: owner }, channel: { isThread: () => true, parentId: '2' }, applicationId: 'test',
          message: { id: privateButton ? 'private-result' : '102', author: { id: 'test' },
            flags: { has: () => privateButton } }, reply: jest.fn(), editReply: jest.fn() }
        await handler.execute(interaction as unknown as ButtonInteraction)
        return interaction.editReply.mock.lastCall?.[0]?.content
      }
      return { http, owner, characterId, path, config, source, approve, click, roll, requestId, templateId: template.templateId as string }
    }

    const liveDiscord = process.env.TEST_DISCORD_G5_TOKEN && process.env.TEST_MONGO_REPLICA_SET === '1' ? it : it.skip
    liveDiscord('G5 実Discordで判定・所有者設定・修復のいずれかを操作する', async () => {
      const { Client, Events, GatewayIntentBits, PermissionFlagsBits } = jest.requireActual<typeof import('discord.js')>('discord.js')
      const token = process.env.TEST_DISCORD_G5_TOKEN!
      const [guildId, parentId, threadId, viewId, panelId, actor] = (process.env.TEST_DISCORD_G5_TARGET ?? '').split('/')
      expect([guildId, parentId, threadId, viewId, panelId, actor].every(value => /^\d{17,20}$/.test(value ?? ''))).toBe(true)
      const asParticipant = process.env.TEST_DISCORD_G5_PARTICIPANT === '1'
      const settingsOnly = process.env.TEST_DISCORD_G5_BUTTON === 'settings'
      const repairOnly = process.env.TEST_DISCORD_G5_BUTTON === 'repair'
      const owner = asParticipant ? '000000000000000000' : actor
      const previousOwner = authenticatedUser.discordUserId, previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      const root = await mkdtemp(join(tmpdir(), 'g5-preview-'))
      authenticatedUser.discordUserId = owner
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const client = new Client({ intents: [GatewayIntentBits.Guilds] })
      const config = module.get(AppConfigService), get = jest.mocked(config.get)
      const priorConfig = get.getMockImplementation()!
      const historyService = module.get(DiceRollService), rolls = new SplitRollRepository(characterModel)
      const begin = jest.spyOn(rolls, 'begin')
      const transport = module.get(SplitMessageTransport)
      const dice = new SplitRollService(rolls, new DiceRollLogicService(historyService, characterService, module.get(DiceExecutionService)), historyService, transport)
      const handler = new SplitPanelInteractions(module.get(CharacterPublicationRepository), config, dice, module.get(CharacterSheetOperationService))
      let readinessTimeout: NodeJS.Timeout | undefined
      const clickTimeouts: NodeJS.Timeout[] = []
      try {
        const ready = new Promise<void>((resolve, reject) => {
          readinessTimeout = setTimeout(() => reject(new Error('Discord Gateway did not become ready within 15 seconds')), 15_000)
          client.once(Events.ClientReady, () => resolve())
        })
        await Promise.all([client.login(token), ready])
        clearTimeout(readinessTimeout)
        const thread = await client.channels.fetch(threadId)
        if (!thread?.isThread() || thread.parentId !== parentId || thread.guildId !== guildId) throw new Error('G5 thread binding mismatch')
        const [image, panel] = await Promise.all([thread.messages.fetch(viewId), thread.messages.fetch(panelId)])
        expect([image, panel].every(message => message.author.id === client.user!.id)).toBe(true)
        get.mockImplementation((key) => key === 'discord.token' ? token : key === 'discord.applicationId' ? client.user!.id :
          key === 'security.discordTokenEncryptionKey' ? root : priorConfig(key))
        const { characterId, approve, source, http, path, requestId } = await scopeChangeFixture({ guildId, parentId, threadId, viewId, panelId })
        await approve(0, ['a', 'hp'])
        const waitForButton = (kind: typeof splitControlKinds.roll | typeof splitControlKinds.settings) => {
          const clicked = new Promise<ButtonInteraction>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('G5 button was not clicked: ' + kind)), 85_000)
            clickTimeouts.push(timeout)
            const listener = (interaction: import('discord.js').Interaction) => {
              if (!interaction.isButton() || interaction.guildId !== guildId || interaction.channelId !== threadId ||
                interaction.message.id !== panelId || interaction.user.id !== actor ||
                SplitCustomId.parse(interaction.customId)?.kind !== kind) return
              clearTimeout(timeout)
              client.off(Events.InteractionCreate, listener)
              void handler.execute(interaction).then(() => resolve(interaction), reject)
            }
            client.on(Events.InteractionCreate, listener)
          })
          // Publication may fail before awaiting either button.
          void clicked.catch(() => undefined)
          return clicked
        }
        const settingsClicked = !repairOnly && (asParticipant || settingsOnly) ? waitForButton(splitControlKinds.settings) : undefined
        const clicked = settingsOnly || repairOnly ? undefined : waitForButton(splitControlKinds.roll)
        const publication = module.get(SplitPublicationDelivery)
        await publication.deliver(characterId, owner)
        expect((await source()).discordSheet?.publicationState).toBe('published')
        if (repairOnly) {
          const missingId = '1000000000000000000'
          await expect(thread.messages.fetch({ message: missingId, force: true })).rejects.toMatchObject({ code: 10008 })
          const canReadHistory = thread.permissionsFor(client.user!)?.has(PermissionFlagsBits.ReadMessageHistory) === true
          expect(canReadHistory).toBe(true)
          const history = jest.mocked(module.get(RebindTargetService).canReadHistory)
          const previousHistory = history.getMockImplementation()!
          history.mockResolvedValue(canReadHistory)
          try {
            const before = await thread.messages.fetch({ limit: 100 })
            await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.controlDelivery.messageId': missingId } })
            const checked = (await http.get(path + '/messages').expect(200)).body.data
            expect(checked).toMatchObject({ viewMessage: { state: 'delivered', messageId: viewId },
              controlDelivery: { state: 'missing', missingGeneration: expect.any(Number) } })
            const repair = { requestId: requestId(3), target: 'control', missingGeneration: checked.controlDelivery.missingGeneration }
            const ack = await http.post(path + '/repair').send(repair).expect(202)
            await publication.deliver(characterId, owner)
            expect((await http.get(ack.body.data.statusUrl).expect(200)).body.data).toMatchObject({ kind: 'repair', state: 'delivered' })
            const repaired = (await source()).discordSheet!
            expect(repaired).toMatchObject({ publicationState: 'published', viewMessage: { state: 'delivered', messageId: viewId },
              controlDelivery: { state: 'delivered', messageId: expect.any(String) } })
            if (repaired.controlDelivery.state !== 'delivered') throw new Error('G5 repaired control message ID missing')
            const newPanelId = repaired.controlDelivery.messageId
            await http.post(path + '/repair').send(repair).expect(202)
            await publication.deliver(characterId, owner)
            const [updatedImage, newPanel, oldPanel, after] = await Promise.all([
              thread.messages.fetch({ message: viewId, force: true }),
              thread.messages.fetch({ message: newPanelId, force: true }),
              thread.messages.fetch({ message: panelId, force: true }),
              thread.messages.fetch({ limit: 100 })
            ])
            expect(after.filter(message => message.author.id === client.user!.id && !before.has(message.id)).map(message => message.id)).toEqual([newPanelId])
            expect(oldPanel.id).toBe(panelId)
            expect(JSON.stringify(updatedImage.components)).toContain(newPanel.url)
            expect(JSON.stringify(newPanel.components)).toContain(updatedImage.url)
            process.stdout.write('G5_REPAIR ' + updatedImage.url + ' ' + newPanel.url + '\n')
          } finally {
            history.mockImplementation(previousHistory)
          }
          return
        }
        process.stdout.write('G5_READY ' + panel.url + '\n')
        if (settingsClicked) {
          const settings = await settingsClicked
          const reply = await settings.fetchReply()
          expect(reply.flags.has(MessageFlags.Ephemeral)).toBe(true)
          expect(await rolls.find(settings.id, characterId)).toBeNull()
          if (asParticipant) {
            expect(reply.content).toBe('この設定を開けるのはキャラクターの所有者です。')
            expect(reply.components).toHaveLength(0)
            process.stdout.write('G5_SETTINGS_DENIED\n')
          } else {
            const expectedUrl = new URL('/user/character/' + encodeURIComponent(characterId) + '/discord-sheet', config.get('app.frontendUrl')).href
            expect(reply.content).toBe('所有者画面で表示設定を開けます。')
            expect(reply.components.map(row => row.toJSON())).toEqual([
              expect.objectContaining({ components: [expect.objectContaining({ label: 'Discord表示設定を開く', url: expectedUrl })] })
            ])
            process.stdout.write('G5_OWNER_SETTINGS_LINK_VERIFIED\n')
          }
        }
        if (!clicked) return
        const interaction = await clicked
        await dice.onModuleDestroy()
        const receipt = await rolls.find(interaction.id, characterId)
        const reply = await interaction.fetchReply()
        if (!receipt) {
          throw new Error('G5 roll receipt missing: ' + JSON.stringify({
            reply: reply.content, acknowledged: interaction.replied,
            hasThread: interaction.channel?.isThread() ?? false,
            parentMatches: interaction.channel?.isThread() && interaction.channel.parentId === parentId,
            applicationMatches: interaction.message.author.id === interaction.applicationId,
            ageMs: Date.now() - interaction.createdTimestamp, beginCalls: begin.mock.calls.length,
            beginKind: (await begin.mock.results[0]?.value)?.kind
          }))
        }
        expect(receipt).toMatchObject({ actorId: actor, parentId, delivery: 'delivered', historySaved: true })
        const history = await historyService.findSplitRoll(interaction.id)
        expect(history).toMatchObject({ discordChannelId: parentId, result: receipt?.result?.total, resultDetails: receipt?.result?.details })
        expect(reply.flags.has(MessageFlags.Ephemeral)).toBe(true)
        const parent = await client.channels.fetch(parentId)
        if (!parent?.isTextBased()) throw new Error('G5 parent is not text based')
        const messages = await parent.messages.fetch({ limit: 10 })
        const matching = messages.filter(message => message.author.id === client.user!.id &&
          message.createdTimestamp >= interaction.createdTimestamp && message.content === receipt?.result?.details)
        expect(matching.size).toBe(1)
        process.stdout.write('G5_ROLL ' + matching.first()!.url + ' ' + receipt.result?.details + ' 履歴1件・本人向け応答\n')
      } finally {
        clearTimeout(readinessTimeout)
        clickTimeouts.forEach(clearTimeout)
        await client.destroy()
        get.mockImplementation(priorConfig)
        authenticatedUser.discordUserId = previousOwner
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    }, 125_000)

    withPreviewTransactions('長いテンプレート名と多数の値があってもパネルに掲載版・残件数・導線が残る', async () => {
      const http = request(app.getHttpServer()), owner = authenticatedUser.discordUserId
      const resources = Array.from({ length: 40 }, (_, i) => ({ id: 'hp' + i, uid: 'hp' + i,
        label: '部位' + i + ' ' + '耐久値'.repeat(40), type: 'track', min: 0, max: 20, style: 'gauge',
        role: { kind: 'resource', group: '基本', deltas: [-1, 1] } }))
      const rolls = Array.from({ length: 6 }, (_, i) => ({ id: 'roll' + i, uid: 'roll' + i, label: '判定' + i,
        type: 'scalar', valueType: 'number', role: { kind: 'rollable', notation: '2d6+{value}', group: '基本' } }))
      const template = (await http.post('/sheet-templates').send({ name: '長いテンプレート名'.repeat(600), schemaVersion: 3,
        version: '1.0.0', visibility: 'public', layouts: [{ id: 'reading', name: 'カード', base: { pattern: '02' } }], defaultLayoutId: 'reading',
        sections: [{ id: 'main', label: '基本', fields: [
          { id: 'secret', uid: 'secret', label: '画像専用の識別子', type: 'scalar', valueType: 'number' }, ...resources, ...rolls
        ] }] }).expect(201)).body
      await http.post('/sheet-templates/' + template.templateId + '/publish').expect(200)
      const characterId = (await http.post('/character/from-template').send({ characterName: '長いパネル', templateId: template.templateId, templateVersion: '1.0.0',
        values: { secret: 438, ...Object.fromEntries([...resources, ...rolls].map(field => [field.uid, 8])) } }).expect(201)).body.data.characterId
      await characterService.recordSplitThread(characterId, owner, { interactionId: 'select', generation: 0, guildId: '1', parentId: '2', threadId: '3' })
      await characterRepository.reserveSplitGuide(characterId, owner, 'select', 0)
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.viewMessage': { state: 'delivered', messageId: '101' },
        'discordSheet.controlDelivery': { state: 'delivered', messageId: '102' } } })
      const path = '/characters/' + characterId + '/discord-sheet', source = () => module.get(CharacterPublicationRepository).source(characterId, owner)
      const entries = (await source())!.palette!
      const ref = ({ key, fieldRef }: typeof entries[number]) => ({ key, fieldRef })
      const selectedPins = ['roll5', 'roll3', 'roll1'].map(uid => entries.find(entry => entry.fieldRef.uid === uid)!)
      await http.put(path + '/draft').send({ baseSettingsRevision: 0, settings: { layoutId: 'reading',
        imageOutputRefs: [{ uid: 'secret' }], panelPaletteRefs: entries.map(ref), pinnedRollRefs: selectedPins.map(ref) } }).expect(200)
      const root = await mkdtemp(join(tmpdir(), 'panel-budget-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      type Panel = { embeds: { description: string }[]; components: { components: { label?: string; custom_id?: string; url?: string }[] }[] }
      let panel: Panel | undefined
      const calls: string[] = []
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const id = new URL(String(url)).pathname.split('/').pop()!, form = init?.body instanceof FormData ? init.body : undefined
        calls.push(init?.method + ' ' + id)
        if (id === '102') {
          panel = JSON.parse(String(init?.body))
          if (panel!.embeds[0].description.length > 4096) return Response.json({ code: 50035 }, { status: 400 })
        }
        const files = form ? [...form.values()].filter((part): part is File => typeof part !== 'string') : []
        return Response.json({ id, channel_id: '3', attachments: files.map((file, i) => ({ id: String(i + 1), filename: file.name, size: file.size })) })
      })
      try {
        const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
        const preview = await readyPreview(path, prefix + '1')
        expect(preview.panel.resources).toHaveLength(resources.length)
        const request = await http.post(path + '/apply').send({ requestId: prefix + '2', settingsRevision: 1,
          snapshotId: preview.snapshotId, sourceToken: preview.sourceToken }).expect(202)
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        expect(panel).toBeDefined()
        const description = panel!.embeds[0].description
        expect(description.length).toBeLessThanOrEqual(4096)
        expect(description.split('\n')[0]).toContain('… · 1.0.0')
        expect(description).toContain('S1')
        expect(description).toContain('JST 作成')
        expect(description).not.toContain('画像専用の識別子')
        const rows = description.split('\n').filter(line => line.startsWith('部位'))
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.length).toBeLessThan(resources.length)
        expect(description.split('\n')).toContain('ほか' + (resources.length - rows.length) + '件')
        const controls = panel!.components
        expect(controls).toHaveLength(3)
        expect(controls[0].components.map(button => button.label)).toEqual(selectedPins.map(entry => entry.label.trim()))
        const navigation = controls[2].components
        expect(navigation.map(button => button.label)).toEqual(['シート画像へ', '画像を更新', '表示設定'])
        expect(navigation[0].url).toBe('https://discord.com/channels/1/3/101')
        expect((await http.get(request.body.data.statusUrl).expect(200)).body.data.state).toBe('delivered')
        expect(calls).toEqual(['PATCH 101', 'PATCH 102'])
      } finally {
        wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

    withPreviewTransactions('キャラ名・固定版の意味・カード描画版が変われば古い画像の承認を拒否し、キー順だけなら承認できる', async () => {
      const { http, owner, characterId, templateId, path, source, approve, requestId } = await scopeChangeFixture()
      const root = await mkdtemp(join(tmpdir(), 'preview-source-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const worker = module.get(SplitPublicationDelivery)
      const writes: { method: string | undefined; id: string; hashes: string[] }[] = []
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const id = new URL(String(url)).pathname.split('/').pop()!, form = init?.body
        const files = form instanceof FormData ? [...form.values()].filter((part): part is File => typeof part !== 'string') : []
        const hashes = await Promise.all(files.map(async file => createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex')))
        writes.push({ method: init?.method, id, hashes })
        return Response.json({ id, channel_id: '3', attachments: files.map((file, i) => ({ id: String(i + 1), filename: file.name, size: file.size })) })
      })
      try {
        await approve(0, ['hp'])
        await worker.deliver(characterId, owner)
        const baseline = (await source()).discordSheet!
        expect(baseline).toMatchObject({ publicationState: 'published', publishedImage: { snapshotNumber: 1 } })
        writes.length = 0
        const next = await readyPreview(path, requestId(3))
        const hashes = await Promise.all(next.pages.map(async ({ url }: { url: string }) =>
          createHash('sha256').update((await http.get(url).expect(200)).body).digest('hex')))
        const apply = (n: number) => http.post(path + '/apply').send({ requestId: requestId(n),
          snapshotId: next.snapshotId, settingsRevision: 1, sourceToken: next.sourceToken })
        const name = (await source()).characterName
        await http.put('/character/' + characterId).send({ characterName: '確認後に変更した名前' }).expect(200)
        await apply(4).expect(409)
        await http.put('/character/' + characterId).send({ characterName: name }).expect(200)
        const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL)).collection
        // 固定版の参照先だけが変わった場合を再現する。
        await templates.updateOne({ templateId }, { $set: { 'sections.0.fields.1.max': 21 } })
        expect((await source()).sheet?.revision).toBe(1)
        await apply(5).expect(409)
        await worker.deliver(characterId, owner)
        expect(writes).toEqual([])
        expect((await source()).discordSheet).toMatchObject({ publicationState: 'published', publicationVersion: baseline.publicationVersion,
          publishedImage: baseline.publishedImage, viewMessage: baseline.viewMessage, controlDelivery: baseline.controlDelivery })
        await templates.updateOne({ templateId }, { $set: { 'sections.0.fields.1.max': 20 } })
        const renderer = jest.replaceProperty(imageRendererVersions, 'card', 'card-upgraded-in-test')
        try {
          await apply(6).expect(409)
          await worker.deliver(characterId, owner)
          expect(writes).toEqual([])
          expect((await source()).discordSheet).toMatchObject({ publicationState: 'published', publicationVersion: baseline.publicationVersion,
            publishedImage: baseline.publishedImage, viewMessage: baseline.viewMessage, controlDelivery: baseline.controlDelivery })
        } finally { renderer.restore() }
        const layout = (await templates.findOne({ templateId }))!.layouts![0]
        const reordered = Object.fromEntries(Object.entries(layout).reverse())
        await templates.updateOne({ templateId }, { $set: { layouts: [reordered as typeof layout] } })
        expect(Object.keys((await templates.findOne({ templateId }))!.layouts![0])).toEqual(Object.keys(layout).reverse())
        await apply(7).expect(202)
        await worker.deliver(characterId, owner)
        expect(writes).toEqual([{ method: 'PATCH', id: '101', hashes }, { method: 'PATCH', id: '102', hashes: [] }])
        expect((await source()).discordSheet).toMatchObject({ publicationState: 'published',
          publishedImage: { snapshotNumber: 2, snapshotId: next.snapshotId } })
      } finally {
        wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

    withPreviewTransactions('Webの公開設定を往復させてもDiscordの掲載範囲と投稿は変わらない', async () => {
      const { http, characterId, owner, templateId, source, approve } = await scopeChangeFixture()
      const root = await mkdtemp(join(tmpdir(), 'sheet-visibility-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const worker = module.get(SplitPublicationDelivery), metadata = module.get(SplitMetadataWorker)
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const id = new URL(String(url)).pathname.split('/').pop()!
        const form = init?.body instanceof FormData ? init.body : undefined
        const files = form ? [...form.values()].filter((part): part is File => typeof part !== 'string') : []
        return Response.json({ id, channel_id: '3', attachments: files.map((file, i) => ({ id: String(700 + i), filename: file.name, size: file.size })) })
      })
      try {
        await approve(0, ['hp', 'a'])
        await worker.deliver(characterId, owner)
        expect(wire).toHaveBeenCalledTimes(2)
        const before = (await source()).discordSheet!
        expect(before).toMatchObject({ publicationState: 'published', publishedImage: { snapshotNumber: 1 },
          viewMessage: { messageId: '101' }, controlDelivery: { messageId: '102' } })
        wire.mockClear()
        const jwt = new JwtService({ secret: 'synthetic-local-sheet-visibility-test' })
        requestGuard = new JwtAuthGuard(new JwtTokenService(jwt))
        const ownerToken = jwt.sign({ discordUserId: owner, username: 'owner' })
        const otherToken = jwt.sign({ discordUserId: 'other-user', username: 'other' })
        const ownerPath = '/character/' + characterId
        for (const visibility of ['private', 'public', 'private'] as const) {
          await http.put(ownerPath + '/sheet/visibility').auth(ownerToken, { type: 'bearer' }).send({ visibility }).expect(200)
          const sheet = (await http.get(ownerPath).auth(ownerToken, { type: 'bearer' }).expect(200)).body.data.sheet
          expect(sheet).toMatchObject({ visibility, revision: 1, values: { hp: 8, mp: 4, a: 1, c: 2 } })
          await http.get(ownerPath).auth(otherToken, { type: 'bearer' }).expect(404)
          await metadata.check(templateId)
          await worker.deliver(characterId, owner)
          const after = (await source()).discordSheet!
          expect(after).toMatchObject({ publicationState: 'published', publicationVersion: before.publicationVersion,
            actionGeneration: before.actionGeneration, activeSettings: before.activeSettings, effectivePanelRefs: before.effectivePanelRefs,
            publishedImage: before.publishedImage, viewMessage: before.viewMessage, controlDelivery: before.controlDelivery })
          expect(after.controlMetadataRevision).toBe(before.controlMetadataRevision)
          expect(wire).not.toHaveBeenCalled()
        }
      } finally {
        requestGuard = undefined; wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

    withPreviewTransactions('先行HP編集の応答が遅れても同じパネルに最新値とレイアウト変更後の鮮度が残る', async () => {
      const { characterId, owner, templateId, source, approve, click } = await scopeChangeFixture()
      const root = await mkdtemp(join(tmpdir(), 'panel-freshness-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const worker = module.get(SplitPublicationDelivery), metadata = module.get(SplitMetadataWorker)
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      const initialEdits: { id: string; description: string }[] = []
      let started!: () => void, release!: () => void, active: Promise<void> | undefined
      const sending = new Promise<void>(resolve => { started = resolve }), hold = new Promise<void>(resolve => { release = resolve })
      let pause = false
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const id = new URL(String(url)).pathname.split('/').pop()!
        expect(init?.method).toBe('PATCH')
        const form = init?.body instanceof FormData ? init.body : undefined
        const body = JSON.parse(String(form ? form.get('payload_json') : init?.body))
        initialEdits.push({ id, description: body.embeds[0]?.description })
        if (id === '102' && pause) { pause = false; started(); await hold }
        const files = form ? [...form.values()].filter((entry): entry is File => typeof entry !== 'string') : []
        return Response.json({ id, channel_id: '3', attachments: files.map((file, i) => ({ id: String(700 + i), filename: file.name, size: file.size })) })
      })
      try {
        const buttons = await approve(0, ['hp', 'mp'])
        await worker.deliver(characterId, owner)
        const initial = (await source()).discordSheet!
        expect(initial.publicationState).toBe('published')
        const base = initial.controlMetadataRevision ?? 0
        initialEdits.length = 0
        expect(await click(buttons('hp'))).toContain('8 → 9')
        pause = true
        active = worker.deliver(characterId, owner)
        await Promise.race([sending, active.then(() => { throw new Error('HP edit did not start') })])
        expect(await click(buttons('hp'))).toContain('9 → 10')
        await metadata.check()
        const updatedValue = await source()
        expect(updatedValue.sheet!.revision).toBe(3)
        expect(updatedValue.discordSheet?.controlMetadataRevision ?? 0).toBe(base)
        expect(updatedValue.discordSheet?.imageFreshnessReason).toBeUndefined()
        const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
        // 通知を受け取らなかったケースを定期走査と同じ入口で検査する。
        await templates.collection.updateOne({ templateId }, { $set: { 'layouts.0.name': '改訂した見せ方' } })
        await metadata.check()
        const afterLayout = await source()
        expect(afterLayout.sheet!.revision).toBe(3)
        expect(afterLayout.discordSheet).toMatchObject({ controlMetadataRevision: base + 1, imageFreshnessReason: 'image-source-changed',
          actionGeneration: initial.actionGeneration, publishedImage: initial.publishedImage })
        await worker.deliver(characterId, owner)
        expect(initialEdits).toHaveLength(1)
        expect(initialEdits[0].description).toContain('HP 9 / 20')
        release()
        await active
        expect((await source()).discordSheet?.deliveredPanelRevision).toBe(2)
        await worker.deliver(characterId, owner)
        expect(initialEdits.map(edit => edit.id)).toEqual(['102', '102'])
        expect(initialEdits[1].description).toContain('HP 10 / 20')
        expect(initialEdits[1].description).toContain('S1')
        expect(initialEdits[1].description).toContain('画像作成後に表示内容が変更されています')
        expect((await source()).discordSheet).toMatchObject({ appliedControlMetadataRevision: base + 1, deliveredPanelRevision: 3,
          actionGeneration: initial.actionGeneration, publishedImage: initial.publishedImage })
        expect(await snapshots.countDocuments({ characterId })).toBe(1)
        await metadata.check()
        await worker.deliver(characterId, owner)
        expect(initialEdits).toHaveLength(2)
        await templates.collection.updateOne({ templateId }, { $unset: { 'sections.0.fields.2.max': '' } })
        // 保存済みの値が現在の上限を超えているケースを再現する。
        await characterModel.updateOne({ characterId }, { $set: { 'sheet.values.hp': 21, 'sheet.values.mp': -3 }, $inc: { 'sheet.revision': 1 } })
        await metadata.check()
        await worker.deliver(characterId, owner)
        expect(initialEdits[2].id).toBe('102')
        expect(initialEdits[2].description.split('\n')).toEqual(expect.arrayContaining(['HP (10) 21 / 20', 'MP (4) -3']))
        expect((await source()).sheet?.values).toMatchObject({ hp: 21, mp: -3 })
        expect(await snapshots.countDocuments({ characterId })).toBe(1)
      } finally {
        release(); await active; wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    })

    withPreviewTransactions.each(['separate', 'shared', 'global', 'stop'] as const)('公開範囲A,BからB,Cへの切替で%s制限と新旧ボタンを同じ配信で検証する', async limit => {
      const { http, owner, characterId, templateId, path, config, source, approve, click, roll, requestId } = await scopeChangeFixture()
      const independent = limit === 'separate' || limit === 'stop'
      const root = await mkdtemp(join(tmpdir(), 'scope-switch-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const edits: { id: string; at: number; description: string; buttons: string[]; stopped: boolean }[] = []
      let limited = false, parentPosts = 0
      let holdFinal = false, started!: () => void, release!: () => void, pending: Promise<void> | undefined
      const sending = new Promise<void>(resolve => { started = resolve }), hold = new Promise<void>(resolve => { release = resolve })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const location = new URL(String(url)).pathname
        if (location === '/api/v10/channels/2/messages' && init?.method === 'POST') {
          parentPosts++; return Response.json({ id: '999', channel_id: '2' })
        }
        if (init?.method !== 'PATCH' || !location.startsWith('/api/v10/channels/3/messages/')) throw new Error('unexpected request: ' + location)
        const id = location.split('/').pop()!, form = init.body instanceof FormData ? init.body : undefined
        const body = JSON.parse(String(form ? form.get('payload_json') : init.body))
        const file = form?.get('files[0]'), page = file && typeof file !== 'string' ? file : undefined
        const headers = { 'x-ratelimit-bucket': independent ? id : 'edits' }
        if (body.content === 'このキャラクターのDiscord掲載は停止しました。') {
          expect(body).toMatchObject({ embeds: [], components: [], attachments: [] })
        }
        edits.push({ id, at: Date.now(), description: body.embeds[0]?.description ?? '',
          stopped: body.content === 'このキャラクターのDiscord掲載は停止しました。',
          buttons: body.components.flatMap((r: { components: { custom_id?: string }[] }) => r.components.map(b => b.custom_id).filter(Boolean)) })
        if (!limited && page?.name === 'S2-1.png') {
          limited = true
          return Response.json({ retry_after: 30, global: limit === 'global' }, { status: 429, headers })
        }
        if (id === '102' && holdFinal) { holdFinal = false; started(); await hold }
        return Response.json({ ...body, id, channel_id: '3', attachments: page ? [{ id: '777', filename: page.name, size: page.size }] : [] }, { headers })
      })
      try {
        let worker = module.get(SplitPublicationDelivery)
        const old = await approve(0, ['a', 'hp'])
        await worker.deliver(characterId, owner)
        expect(edits[edits.length - 1]?.buttons).toContain(old('a'))
        const current = await approve(1, ['hp', 'c'])
        const time = Date.now()
        jest.useFakeTimers({ now: time, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
          'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] })
        expect(await click(old('a'))).toContain('開き直し')
        expect(await click(old('hp'))).toContain('8 → 9')
        expect(await click(current('c'))).toContain('反映完了後')
        await worker.deliver(characterId, owner)
        const partial = (await source()).discordSheet!
        expect(partial).toMatchObject({ publicationState: 'applying', transition: { phase: 'apply', view: { state: 'reserved',
          attempts: 1, retryAt: new Date(time + 30000) }, control: { state: independent ? 'confirmed' : 'reserved', attempts: independent ? 1 : 0 } } })
        if (independent) expect(edits[edits.length - 1]?.buttons).toContain(current('c'))
        expect(await click(old('hp'))).toContain('開き直し')
        expect(await click(current('hp'))).toContain('9 → 10')
        expect(await click(current('c'))).toContain('反映完了後')
        expect(roll).not.toHaveBeenCalled()
        const start = edits.length
        worker = new SplitPublicationDelivery(new CharacterPublicationRepository(characterModel),
          new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel)), module.get(PreviewInputService), config, module.get(RebindTargetService))
        await worker.recoverSends()
        jest.setSystemTime(time + 29999)
        await worker.deliver(characterId, owner)
        const before = edits.slice(start)
        expect((await source()).discordSheet?.transition?.view).toMatchObject({ attempts: 1, retryAt: new Date(time + 30000) })
        expect(before.map(e => e.id)).toEqual(independent ? ['102'] : [])
        if (before.length) expect(before[0].description).toContain('HP 10')
        expect(await click(current('c'))).toContain('反映完了後')
        const last = edits.length
        jest.setSystemTime(time + 30000)
        holdFinal = true
        pending = worker.deliver(characterId, owner)
        await Promise.race([sending, pending.then(() => { throw new Error('final panel edit did not start') })])
        expect((await source()).discordSheet?.transition?.view).toMatchObject({ state: 'confirmed', attempts: 2 })
        expect(edits.slice(last).map(e => [e.id, e.at])).toEqual([['101', time + 30000], ['102', time + 30000]])
        expect(edits[edits.length - 1]?.description).toContain('HP 10')
        expect(edits[edits.length - 1]?.buttons).toContain(current('c'))
        expect(await click(current('c'))).toContain('反映完了後')
        if (limit === 'stop') {
          const latest = await http.get(path).expect(200)
          const stopVersion = latest.body.data.expectedPublicationVersion
          const withdrawal = await http.post(path + '/withdraw').send({ requestId: requestId(8), expectedPublicationVersion: stopVersion }).expect(202)
          const withdrawing = (await source()).discordSheet!
          expect(withdrawing).toMatchObject({ publicationState: 'withdrawing', publicationVersion: stopVersion + 1, effectivePanelRefs: [] })
          const templateRepository = module.get(CharacterSheetTemplateRepository)
          const template = (await templateRepository.findById(templateId))!
          await http.patch('/sheet-templates/' + templateId + '/layouts').send({
            layouts: template.layouts.map(layout => ({ ...layout, name: '停止中に変更したレイアウト' })),
            defaultLayoutId: template.defaultLayoutId, draftRevision: template.draftRevision
          }).expect(200)
          const metadata = module.get(SplitMetadataWorker)
          await metadata.check(templateId)
          const afterNotice = (await source()).discordSheet!
          expect(afterNotice).toMatchObject({ publicationState: 'withdrawing', publicationVersion: stopVersion + 1,
            effectivePanelRefs: [], withdrawal: withdrawing.withdrawal })
          expect(afterNotice.controlMetadataRevision).toBe(withdrawing.controlMetadataRevision)
          expect(afterNotice.observedImageSource).toBe(withdrawing.observedImageSource)
          expect(afterNotice.imageFreshnessReason).toBe(withdrawing.imageFreshnessReason)
          expect(edits).toHaveLength(last + 2)
          expect(await click(old('hp'))).toContain('開き直し')
          expect(await click(current('hp'))).toContain('開き直し')
          expect(await click(current('c'))).toContain('開き直し')
          release(); await pending
          await worker.deliver(characterId, owner)
          expect(edits.slice(last + 2).map(e => [e.id, e.stopped])).toEqual([['101', true], ['102', true]])
          const withdrawn = (await source()).discordSheet!
          expect(withdrawn).toMatchObject({ publicationState: 'withdrawn', publicationVersion: stopVersion + 2, effectivePanelRefs: [] })
          expect(withdrawn.publishedImage).toBeUndefined()
          expect((await http.get(withdrawal.body.data.statusUrl).expect(200)).body.data.state).toBe('delivered')
          await metadata.check(templateId)
          await worker.deliver(characterId, owner)
          expect((await source()).discordSheet?.publicationVersion).toBe(stopVersion + 2)
          expect(edits).toHaveLength(last + 4)
          expect(await click(current('c'))).toContain('開き直し')
          expect(roll).not.toHaveBeenCalled()
          expect(parentPosts).toBe(0)
          return
        }
        release(); await pending
        const published = (await source()).discordSheet!
        expect(published).toMatchObject({ publicationState: 'published', activeSettingsRevision: 2 })
        expect(published.effectivePanelRefs?.map(ref => ref.fieldRef.uid)).toEqual(['hp', 'c'])
        expect(await click(old('a'))).toContain('開き直し')
        expect(await click(current('c'))).toContain('送りました')
        expect(await click(current('hp'))).toContain('10 → 11')
        expect(roll).toHaveBeenCalledTimes(1)
        expect(parentPosts).toBe(1)
      } finally {
        release(); await pending; jest.useRealTimers(); wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 40_000)

    withPreviewTransactions.each(['forbidden', 'lost', 'global'] as const)(
      '既知投稿の照会が%sでも公開範囲の縮小を受け付け、再確認後に元の投稿を編集する', async outage => {
      const { http, path, owner, characterId, source, config, approve, click, roll } = await scopeChangeFixture()
      const root = await mkdtemp(join(tmpdir(), 'publication-read-outage-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const worker = module.get(SplitPublicationDelivery), limits = module.get(DiscordDeliveryLimitRepository)
      const history = jest.mocked(module.get(RebindTargetService).canReadHistory)
      history.mockResolvedValue(true)
      const calls: string[] = []
      let blocked = false
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const location = new URL(String(url)).pathname
        const id = location.split('/').pop()!, method = init?.method ?? 'GET'
        if (method === 'POST' && location === '/api/v10/channels/2/messages') return Response.json({ id: '999', channel_id: '2' })
        expect(location).toMatch(/\/channels\/3\/messages\/(101|102)$/)
        calls.push(method + ' ' + id)
        if (method === 'GET' && blocked && outage === 'forbidden') return Response.json({ code: 50013 }, { status: 403 })
        if (method === 'GET' && blocked && outage === 'lost') throw new Error('lost Discord read response')
        const form = init?.body instanceof FormData ? init.body : undefined
        const files = form ? [...form.values()].filter((part): part is File => typeof part !== 'string') : []
        return Response.json({ id, channel_id: '3', author: { id: 'test', bot: true },
          attachments: files.map((file, i) => ({ id: String(i + 1), filename: file.name, size: file.size })) })
      })
      try {
        const original = await approve(0, ['a', 'hp'])
        await worker.deliver(characterId, owner)
        const before = (await source()).discordSheet!
        expect(before.publicationState).toBe('published')
        calls.length = 0
        if (outage === 'global') await limits.observe('POST /channels/:channel/messages', 'unrelated-channel', new Headers(), 120, true)
        blocked = true
        const inspected = (await http.get(path + '/messages').expect(200)).body.data
        expect(inspected).toMatchObject({ publicationState: 'published', observations: { view: 'unconfirmed', control: 'unconfirmed' },
          viewMessage: { state: 'delivered', messageId: '101' }, controlDelivery: { state: 'delivered', messageId: '102' } })
        expect(inspected.unconfirmedMessageReads).toBeUndefined()
        expect(calls).toEqual(outage === 'global' ? [] : ['GET 101', 'GET 102'])
        const next = await approve(1, ['hp', 'c'])
        const accepted = (await source()).discordSheet!
        expect(accepted).toMatchObject({ publicationState: 'applying', publishedImage: before.publishedImage })
        expect(await click(original('a'))).toContain('開き直して')
        expect(await click(original('hp'))).toContain('8 → 9')
        expect(await click(next('c'))).toContain('反映完了後')
        await worker.deliver(characterId, owner)
        expect((await source()).discordSheet).toMatchObject({ publicationState: 'applying', publishedImage: before.publishedImage,
          viewMessage: { state: 'delivered', messageId: '101' }, controlDelivery: { state: 'delivered', messageId: '102' } })
        expect(calls).toEqual(outage === 'global' ? [] : ['GET 101', 'GET 102', 'GET 101', 'GET 102'])
        expect(roll).not.toHaveBeenCalled()
        calls.length = 0
        blocked = false
        await characterModel.db.collection<{ _id: string; until: Date }>('discord_bot_delivery_limits')
          .updateOne({ _id: 'global' }, { $set: { until: new Date(0) } })
        const restarted = new SplitPublicationDelivery(new CharacterPublicationRepository(characterModel),
          new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel)), module.get(PreviewInputService), config, module.get(RebindTargetService))
        await restarted.recoverSends()
        await restarted.deliver(characterId, owner)
        const after = (await source()).discordSheet!
        expect(after).toMatchObject({ publicationState: 'published', publishedImage: { snapshotNumber: 2 },
          viewMessage: { state: 'delivered', messageId: '101' }, controlDelivery: { state: 'delivered', messageId: '102' } })
        expect(after.effectivePanelRefs?.map(ref => ref.fieldRef.uid)).toEqual(['hp', 'c'])
        expect(calls.indexOf('GET 101')).toBeLessThan(calls.indexOf('PATCH 101'))
        expect(calls.indexOf('GET 102')).toBeLessThan(calls.indexOf('PATCH 102'))
        expect(calls).toEqual(expect.arrayContaining(['GET 101', 'GET 102', 'PATCH 101', 'PATCH 102']))
        expect(calls.some(call => call.startsWith('POST'))).toBe(false)
        expect(after.unconfirmedMessageReads?.view).toBeUndefined()
        expect(after.unconfirmedMessageReads?.control).toBeUndefined()
        expect(await click(original('a'))).toContain('開き直して')
        await click(next('c'))
        expect(roll).toHaveBeenCalledTimes(1)
      } finally {
        history.mockResolvedValue(false); wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

    withPreviewTransactions.each(['field-ref', 'template-version', 'delayed-save'] as const)('公開範囲A,BからB,Cへの切替中は%sの旧操作に副作用がない', async condition => {
      const { owner, characterId, source, approve, click, roll, templateId } = await scopeChangeFixture()
      const root = await mkdtemp(join(tmpdir(), 'scope-meaning-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const delivery = module.get(SplitPublicationDelivery), transport = module.get(SplitMessageTransport)
      const send = jest.spyOn(transport, 'publish').mockImplementation(async (_thread, id) => ({ state: 'delivered', messageId: id! }))
      let release!: () => void, started!: () => void, pending: ReturnType<typeof click> | undefined
      const hold = new Promise<void>(resolve => { release = resolve }), saving = new Promise<void>(resolve => { started = resolve })
      const save = characterRepository.saveSheetMaterialized.bind(characterRepository)
      const writes = jest.spyOn(characterRepository, 'saveSheetMaterialized')
      try {
        const old = await approve(0, ['a', 'hp'])
        await delivery.deliver(characterId, owner)
        if (condition === 'field-ref') {
          // 同じpalette keyの参照先だけを別の実在するリソースに付け替えた正本。
          const entries = (await source()).palette!, key = entries.find(e => e.fieldRef.uid === 'hp')!.key
          await characterModel.updateOne({ characterId }, { $set: { palette: entries.filter(e => e.fieldRef.uid !== 'hp')
            .map(e => e.fieldRef.uid === 'mp' ? { ...e, key } : e) } })
        }
        if (condition === 'template-version') {
          const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
          await templates.collection.updateOne({ templateId }, { $set: { version: '1.0.1' } })
          await characterModel.updateOne({ characterId }, { $set: { 'sheet.templateVersion': '1.0.1' } })
        }
        const uid = condition === 'field-ref' ? 'mp' : 'hp'
        const current = await approve(1, [uid, 'c'])
        const initial = (await source()).sheet!
        expect(await click(old('a'))).toContain('開き直し')
        if (condition === 'delayed-save') {
          writes.mockImplementationOnce(async (...args) => { started(); await hold; return save(...args) })
          pending = click(old('hp'))
          await Promise.race([saving, pending.then(() => { throw new Error('old button did not reach save') })])
          await delivery.deliver(characterId, owner)
          release()
          expect(await pending).toContain('開き直し')
        } else {
          expect((await source()).discordSheet?.effectivePanelRefs).toEqual([])
          expect(await click(old('hp'))).toContain('開き直し')
          expect(await click(current(uid))).toContain('反映完了後')
          expect(writes).not.toHaveBeenCalled()
          await delivery.deliver(characterId, owner)
        }
        expect((await source()).discordSheet?.publicationState).toBe('published')
        expect(await click(old('hp'))).toContain('開き直し')
        expect((await source()).sheet).toEqual(initial)
        expect(roll).not.toHaveBeenCalled()
      } finally {
        release(); await pending; send.mockRestore(); writes.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 40_000)

    withPreviewTransactions('初回案内は私有プレビューの失敗後も維持し、両投稿確認後にだけ承認した操作を受け付ける', async () => {
      const { http, path, owner, characterId, source, config, requestId, approve, click, roll } = await scopeChangeFixture(undefined, true)
      const root = await mkdtemp(join(tmpdir(), 'first-publication-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const worker = module.get(SplitPublicationDelivery), transport = module.get(SplitMessageTransport)
      const guide = new SplitGuideWorker(characterRepository, transport, config, worker, typedEventService,
        new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      const sent: { method: string; id: string; payload: string; files: number }[] = []
      let waiting!: () => void, release!: () => void, delivery: Promise<void> | undefined
      const panelSending = new Promise<void>(resolve => { waiting = resolve }), hold = new Promise<void>(resolve => { release = resolve })
      let applying = false
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const method = init?.method ?? 'GET', form = init?.body instanceof FormData ? init.body : undefined
        const payload = String(form ? form.get('payload_json') : init?.body)
        const id = method === 'POST' ? sent.length === 0 ? '101' : '102' : new URL(String(url)).pathname.split('/').pop()!
        const files = form ? [...form.values()].filter((part): part is File => typeof part !== 'string') : []
        sent.push({ method, id, payload, files: files.length })
        if (applying && id === '102') { waiting(); await hold }
        return Response.json({ id, channel_id: '3', attachments: files.map((file, i) => ({ id: String(i + 1), filename: file.name, size: file.size })) })
      })
      try {
        await guide.wake(characterId, owner)
        const notice = (await source()).discordSheet!
        expect(notice).toMatchObject({ publicationState: 'guide', viewMessage: { messageId: '101', linkedMessageId: '102' },
          controlDelivery: { messageId: '102', linkedMessageId: '101' } })
        expect(sent.map(({ method, id }) => [method, id])).toEqual([['POST', '101'], ['POST', '102'], ['PATCH', '101']])
        for (const call of sent) {
          expect(call.files).toBe(0)
          expect(call.payload).toContain('所有者用')
          expect(call.payload).not.toMatch(/custom_id|範囲切替/)
        }
        sent.length = 0
        const hidden = (await source()).palette!.find(item => item.fieldRef.uid === 'c')!
        await http.put(path + '/draft').send({ baseSettingsRevision: 0, settings: { layoutId: 'reading',
          imageOutputRefs: [{ uid: 'c' }], panelPaletteRefs: [{ key: hidden.key, fieldRef: hidden.fieldRef }] } }).expect(200)
        const previews = module.get(CharacterPreviewRepository), claim = previews.claimNext.bind(previews)
        const fail = jest.spyOn(previews, 'claimNext').mockImplementationOnce(async () => {
          const job = await claim()
          return job && { ...job, failureCode: 'image-budget-exceeded' }
        })
        try {
          const accepted = await http.post(path + '/previews').send({ requestId: requestId(1), settingsRevision: 1 }).expect(202)
          expect(await settledPreview(accepted.body.data.statusUrl)).toMatchObject({ state: 'failed', code: 'image-budget-exceeded' })
        } finally { fail.mockRestore() }
        await guide.wake(characterId, owner)
        expect(sent).toEqual([])
        expect((await source()).discordSheet).toMatchObject({ publicationState: 'guide',
          viewMessage: notice.viewMessage, controlDelivery: notice.controlDelivery })
        const button = (await approve(1, ['hp']))('hp')
        expect(sent).toEqual([])
        applying = true
        delivery = worker.deliver(characterId, owner)
        await Promise.race([panelSending, delivery.then(() => { throw new Error('initial panel edit did not start') })])
        const partial = (await source()).discordSheet!
        expect(partial).toMatchObject({ publicationState: 'applying', transition: {
          view: { state: 'confirmed', messageId: '101' }, control: { state: 'sending', messageId: '102' } } })
        expect(partial.activeSettingsRevision).toBeUndefined()
        expect(await click(button)).toContain('反映完了後に使えます')
        expect((await source()).sheet?.values.hp).toBe(8)
        expect(roll).not.toHaveBeenCalled()
        release()
        await delivery
        expect(sent.map(({ method, id, files }) => [method, id, files])).toEqual([['PATCH', '101', 1], ['PATCH', '102', 0]])
        const published = (await source()).discordSheet!
        expect(published).toMatchObject({ publicationState: 'published', activeSettingsRevision: 2, publishedImage: { snapshotNumber: 2 } })
        expect(published.effectivePanelRefs?.map(ref => ref.fieldRef.uid)).toEqual(['hp'])
        expect(await click(button)).toContain('8 → 9')
        expect((await source()).sheet).toMatchObject({ revision: 2, values: { hp: { parts: { base: 8, other: 1 } } } })
      } finally {
        release(); await delivery; await guide.onModuleDestroy(); wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

    withPreviewTransactions('画像場所の初回拒否・描画停止・掲載画像の欠落でも操作パネルを維持する', async () => {
      const { http, path, owner, characterId, source, config, requestId, approve, click, roll } = await scopeChangeFixture(undefined, true)
      const root = await mkdtemp(join(tmpdir(), 'image-outage-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const renderer = module.get(PreviewRenderService), worker = module.get(SplitPublicationDelivery), transport = module.get(SplitMessageTransport)
      const guide = new SplitGuideWorker(characterRepository, transport, config, worker, typedEventService,
        new SplitCleanupWorker(characterRepository, transport, renderer, module.get(RebindTargetService)))
      const requests: { method: string; channel: string; id: string; body: string }[] = []
      let pausePanel = false, started!: () => void, release!: () => void, syncing: Promise<void> | undefined
      const panelSending = new Promise<void>(resolve => { started = resolve }), hold = new Promise<void>(resolve => { release = resolve })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const method = init?.method ?? 'GET', [, channel, messageId] = new URL(String(url)).pathname.match(/\/channels\/([^/]+)\/messages(?:\/([^/]+))?$/)!
        const form = init?.body instanceof FormData ? init.body : undefined
        const body = String(form ? form.get('payload_json') : init?.body)
        const isGuideImage = method === 'POST' && body.includes('シート画像は未投稿')
        const id = messageId ?? (channel === '2' ? '999' : form || isGuideImage ? '101' : '102')
        requests.push({ method, channel, id, body })
        if (isGuideImage) return Response.json({ code: 50013 }, { status: 403 })
        if (method === 'GET' && id === '101') return Response.json({ code: 10008 }, { status: 404 })
        if (pausePanel && id === '102' && method === 'PATCH') { pausePanel = false; started(); await hold }
        const files = form ? [...form.values()].filter((part): part is File => typeof part !== 'string') : []
        return Response.json({ id, channel_id: channel, author: { id: 'test', bot: true },
          attachments: files.map((file, i) => ({ id: String(i + 1), filename: file.name, size: file.size })) })
      })
      const writes = () => requests.map(({ method, channel, id }) => [method, channel, id])
      try {
        await guide.wake(characterId, owner)
        expect(writes()).toEqual([['POST', '3', '101'], ['POST', '3', '102']])
        expect((await source()).discordSheet).toMatchObject({ publicationState: 'guide',
          viewMessage: { state: 'none', reason: 'discord-403' }, controlDelivery: { state: 'delivered', messageId: '102' } })
        expect(requests[1].body).toContain('/user/character/' + characterId + '/discord-sheet')
        expect(requests[1].body).not.toMatch(/custom_id|\/1\/3\/101/)
        requests.length = 0
        const buttons = await approve(0, ['a', 'hp'])
        expect(requests).toEqual([])
        await guide.wake(characterId, owner)
        expect(writes()).toEqual([['POST', '3', '101'], ['PATCH', '3', '102']])
        expect(requests[0].body).toContain('/1/3/102')
        expect(requests[1].body).toContain('/1/3/101')
        const published = (await source()).discordSheet!
        expect(published).toMatchObject({ publicationState: 'published', activeSettingsRevision: 1, publishedImage: { snapshotNumber: 1 } })
        requests.length = 0
        const get = jest.mocked(config.get), original = get.getMockImplementation()!
        get.mockImplementation(key => key === 'sheetImage.browserPath' ? join(root, 'browser-unavailable') : original(key))
        try {
          await http.post(path + '/previews').send({ requestId: requestId(3), settingsRevision: 1 }).expect(503)
          expect(requests).toEqual([])
          await click(buttons('a'))
          expect(roll).toHaveBeenCalledTimes(1)
          expect(await click(buttons('hp'))).toContain('8 → 9')
          await guide.wake(characterId, owner)
        } finally { get.mockImplementation(original) }
        expect(writes()).toEqual([['POST', '2', '999'], ['PATCH', '3', '102']])
        expect(requests[0].body).toContain('2D6 ＞ 8')
        expect(requests[1].body).toContain('HP 9 / 20')
        expect((await source()).discordSheet).toMatchObject({ publishedImage: published.publishedImage, deliveredPanelRevision: 2 })
        jest.mocked(module.get(RebindTargetService).canReadHistory).mockResolvedValueOnce(true)
        await http.get(path + '/messages').expect(200)
        const missing = (await source()).discordSheet!
        expect(missing).toMatchObject({ publicationState: 'awaitingRepair', viewMessage: { state: 'missing', messageId: '101' },
          controlDelivery: { state: 'delivered', messageId: '102' } })
        requests.length = 0
        expect((await characterRepository.guideWorkCandidates()).map(row => row.characterId)).toContain(characterId)
        pausePanel = true
        syncing = guide.wake(characterId, owner)
        await Promise.race([panelSending, syncing.then(() => { throw new Error('panel link removal did not start') })])
        if (missing.viewMessage.state !== 'missing') throw new Error('missing image generation expected')
        await http.post(path + '/repair').send({ requestId: requestId(4), target: 'view', missingGeneration: missing.viewMessage.missingGeneration }).expect(409)
        release()
        await syncing
        expect(writes()).toEqual([['PATCH', '3', '102']])
        expect(requests[0].body).toContain('HP 9 / 20')
        expect(requests[0].body).not.toContain('/1/3/101')
        expect(await click(buttons('hp'))).toContain('9 → 10')
        await guide.wake(characterId, owner)
        await guide.wake(characterId, owner)
        expect(writes()).toEqual([['PATCH', '3', '102'], ['PATCH', '3', '102']])
        expect(requests[1].body).toContain('HP 10 / 20')
        expect(requests[1].body).not.toContain('/1/3/101')
        expect((await source()).discordSheet).toMatchObject({ viewMessage: missing.viewMessage, publishedImage: published.publishedImage,
          actionGeneration: published.actionGeneration, deliveredPanelRevision: 3 })
      } finally {
        release(); await syncing; await guide.onModuleDestroy(); wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

    withPreviewTransactions.each(['403', '429', 'uncertain'] as const)('初回S1のパネルが%sでも現在版で停止し、両側の除去確認まで完了しない', async fault => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId)
      const http = request(app.getHttpServer()), worker = module.get(SplitPublicationDelivery)
      const root = await mkdtemp(join(tmpdir(), 'withdraw-initial-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      const writes: string[] = []
      let panel: Record<string, unknown> | undefined, waiting!: () => void, release!: () => void
      const lastStop = new Promise<void>(resolve => { waiting = resolve }), hold = new Promise<void>(resolve => { release = resolve })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const id = new URL(String(url)).pathname.split('/').pop()!, method = init?.method ?? 'GET'
        if (method === 'GET') return Response.json({ ...panel, id, channel_id: '3', author: { id: 'test', bot: true } })
        const form = init?.body instanceof FormData ? init.body : undefined
        const body = JSON.parse(String(form ? form.get('payload_json') : init?.body))
        const stop = body.content === 'このキャラクターのDiscord掲載は停止しました。'
        writes.push(method + ' ' + id + (stop ? ' stop' : ' apply'))
        if (id === '102' && !stop) {
          panel = body
          if (fault === 'uncertain') throw new Error('test: lost response after panel edit')
          return fault === '429' ? Response.json({ retry_after: 120 }, { status: 429 }) : Response.json({}, { status: 403 })
        }
        if (stop && id === '102') { waiting(); await hold }
        const file = form?.get('files[0]')
        return Response.json({ ...body, id, channel_id: '3', attachments: file && typeof file !== 'string' ?
          [{ id: '987', filename: file.name, size: file.size }] : [] })
      })
      let running: Promise<void> | undefined
      try {
        const preview = await readyPreview(path, prefix + '1', 1)
        const startVersion = (await http.get(path).expect(200)).body.data.expectedPublicationVersion
        const apply = await http.post(path + '/apply').send({ requestId: prefix + '2', snapshotId: preview.snapshotId,
          sourceToken: preview.sourceToken, settingsRevision: 1 }).expect(202)
        await worker.deliver(characterId, owner)
        const partial = await source()
        expect(partial?.publicationState).toBe('applying')
        expect(partial?.activeSettingsRevision).toBeUndefined()
        expect(partial?.transition).toMatchObject({ view: { state: 'confirmed', messageId: '101' },
          control: { state: fault === '429' ? 'reserved' : fault === '403' ? 'blocked' : 'uncertain', messageId: '102' } })
        const currentVersion = (await http.get(path).expect(200)).body.data.expectedPublicationVersion
        const stop = (n: number, expectedPublicationVersion: number) => http.post(path + '/withdraw').send({ requestId: prefix + n, expectedPublicationVersion })
        await stop(3, startVersion).expect(409)
        expect((await source())?.transition).toEqual(partial?.transition)
        const accepted = await stop(4, currentVersion).expect(202), status = () => http.get(accepted.body.data.statusUrl).expect(200)
        expect((await source())?.effectivePanelRefs).toEqual([])
        expect((await http.get(apply.body.data.statusUrl).expect(200)).body.data.state).toBe('superseded')
        const initial = ['PATCH 101 apply', 'PATCH 102 apply']
        expect(writes).toEqual(initial)
        if (fault === '429') {
          await worker.deliver(characterId, owner)
          expect(writes).toEqual(initial)
          const past = new Date(Date.now() - 1)
          await characterModel.db.collection('discord_bot_delivery_limits').updateMany({ until: { $exists: true } }, { $set: { until: past, unknownUntil: past } })
          await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.withdrawal.view.retryAt': past, 'discordSheet.withdrawal.control.retryAt': past } })
        } else if (fault === 'uncertain') {
          await worker.deliver(characterId, owner)
          expect(writes).toEqual([...initial, 'PATCH 101 stop'])
          expect((await status()).body.data.state).toBe('accepted')
          await http.post(path + '/repair').send({ requestId: prefix + '5', target: 'control', candidateMessageId: '102' }).expect(202)
          await worker.deliver(characterId, owner)
        }
        running = worker.deliver(characterId, owner)
        await Promise.race([lastStop, running.then(() => { throw new Error('control stop did not start') })])
        expect((await status()).body.data.state).toBe('accepted')
        expect((await source())?.publicationState).toBe('withdrawing')
        release(); await running
        await worker.deliver(characterId, owner)
        expect((await status()).body.data.state).toBe('delivered')
        expect((await source())?.publicationState).toBe('withdrawn')
        expect(writes).toEqual([...initial, 'PATCH 101 stop', 'PATCH 102 stop'])
      } finally {
        release(); await running; wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

    withPreviewTransactions('私有S2の描画失敗とGC後に、所有者が元のS1の全ページを同じ順で一度だけ復元できる', async () => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      await prepareResourceGuide(characterId, 52)
      const http = request(app.getHttpServer()), worker = module.get(SplitPublicationDelivery)
      const previews = module.get(CharacterPreviewRepository), renderer = module.get(PreviewRenderService)
      const root = await mkdtemp(join(tmpdir(), 'restore-approved-')), previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      const calls: string[] = [], postedPages: string[] = []
      let missing = false, panelComponents = ''
      const reading = jest.mocked(module.get(RebindTargetService).canReadHistory)
      reading.mockResolvedValue(true)
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const { pathname } = new URL(String(url)), method = init?.method ?? 'GET'
        const id = method === 'POST' ? '201' : pathname.split('/').pop()!
        calls.push(method + ' ' + pathname)
        if (method === 'GET') {
          if (missing && id === '101') return Response.json({ code: 10008 }, { status: 404 })
          return Response.json({ id, channel_id: '3', author: { id: 'test', bot: true } })
        }
        const form = init?.body instanceof FormData ? init.body : undefined
        const body = JSON.parse(String(form ? form.get('payload_json') : init?.body))
        const files = form ? [...form.entries()].flatMap(([key, file]) => key.startsWith('files[') && typeof file !== 'string' ? [file] : []) : []
        if (method === 'POST') {
          for (const file of files) postedPages.push(createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex'))
          expect(JSON.stringify(body.components)).toContain('/1/3/102')
        }
        if (id === '102') panelComponents = JSON.stringify(body.components)
        return Response.json({ ...body, id, channel_id: '3', attachments: files.map((file, index) => ({ id: String(index + 1), filename: file.name, size: file.size })) })
      })
      try {
        const s1 = await readyPreview(path, prefix + '1'), hashes: string[] = []
        for (const page of s1.pages) hashes.push(createHash('sha256').update((await http.get(page.url).expect(200)).body).digest('hex'))
        expect(hashes.length).toBeGreaterThan(1)
        const approval = { requestId: prefix + '2', snapshotId: s1.snapshotId, sourceToken: s1.sourceToken, settingsRevision: 1 }
        await http.post(path + '/apply').send(approval).expect(202)
        await worker.deliver(characterId, owner)
        expect((await http.get(path).expect(200)).body.data.publicationState).toBe('published')
        const claim = previews.claimNext.bind(previews)
        const fail = jest.spyOn(previews, 'claimNext').mockImplementationOnce(async () => {
          const job = await claim()
          return job ? { ...job, failureCode: 'image-budget-exceeded' } : null
        })
        try {
          const s2 = await http.post(path + '/previews').send({ requestId: prefix + '3', settingsRevision: 1 }).expect(202)
          await renderer.onModuleDestroy()
          expect((await http.get(s2.body.data.statusUrl).expect(200)).body.data.state).toBe('failed')
        } finally { fail.mockRestore() }
        await renderer.collectExpired(root)
        for (const page of s1.pages) await http.get(page.url).expect(410)
        calls.length = 0
        await http.post(path + '/apply').send({ ...approval, requestId: prefix + '4' }).expect(409)
        expect(calls).toEqual([])
        missing = true
        const state = (await http.get(path + '/messages').expect(200)).body.data
        expect(state.viewMessage.state).toBe('missing')
        calls.length = 0
        const repair = { requestId: prefix + '5', target: 'view', missingGeneration: state.viewMessage.missingGeneration }
        await http.post(path + '/repair').send(repair).expect(202)
        await worker.deliver(characterId, owner)
        await http.post(path + '/repair').send(repair).expect(202)
        await worker.deliver(characterId, owner)
        expect(postedPages).toEqual(hashes)
        expect(calls).toEqual(['POST /api/v10/channels/3/messages', 'PATCH /api/v10/channels/3/messages/102'])
        expect(panelComponents).toContain('/1/3/201')
        expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({ publicationState: 'published',
          publishedImage: { snapshotId: s1.snapshotId }, viewMessage: { messageId: '201' }, controlDelivery: { messageId: '102' } })
      } finally {
        wire.mockRestore(); reading.mockResolvedValue(false)
        await renderer.onModuleDestroy()
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    })

    withPreviewTransactions.each([
      { before: 'published', missing: ['view'], loseResponse: false },
      { before: 'guide', missing: ['control'], loseResponse: false },
      { before: 'withdrawn', missing: ['view', 'control'], loseResponse: false },
      { before: 'published', missing: ['view', 'control'], loseResponse: true }
    ])('再掲載は承認した全ページ・現在値・相互リンクを届ける $before $missing 応答喪失=$loseResponse', async ({ before, missing, loseResponse }) => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      const http = request(app.getHttpServer()), delivery = module.get(SplitPublicationDelivery)
      await prepareResourceGuide(characterId, loseResponse ? 52 : 0)
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      const root = await mkdtemp(join(tmpdir(), 'sheet-restore-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const time = Date.now().toString(16).padStart(12, '0'), id = (n: number) => time.slice(0, 8) + '-' + time.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
      const approval = (preview: { snapshotId: string; sourceToken: string }, n: number) => ({
        requestId: id(n), snapshotId: preview.snapshotId, sourceToken: preview.sourceToken, settingsRevision: 1 })
      type Message = { id: string; channel_id: string; author: { id: string; bot: boolean }; components: unknown[]; embeds: unknown[] }
      const posts = new Map<string, Message>(), transmitted = new Map<string, string[]>(), created: string[] = []
      const original = { view: '101', control: '102' }, writes: string[] = []
      for (const key of Object.values(original)) posts.set(key, { id: key, channel_id: '3', author: { id: 'test', bot: true }, embeds: [], components: [] })
      const historyAccess = jest.mocked(module.get(RebindTargetService).canReadHistory)
      historyAccess.mockResolvedValue(true)
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const key = new URL(String(url)).pathname.split('/').pop()!, method = init?.method ?? 'GET'
        if (method === 'GET' || method === 'PATCH' && !posts.has(key)) {
          return posts.has(key) ? Response.json(posts.get(key)) : Response.json({ code: 10008 }, { status: 404 })
        }
        const form = init?.body instanceof FormData ? init.body : undefined
        const payload = JSON.parse(String(form ? form.get('payload_json') : init?.body))
        const messageId = method === 'POST' ? String(201 + created.length) : key
        if (method === 'POST') created.push(messageId)
        writes.push(method + ' ' + messageId)
        const files = form ? [...form.entries()].flatMap(([k, file]) => k.startsWith('files[') && typeof file !== 'string' ? [file] : []) : []
        const attachments = files.map((f, i) => ({ id: String(900 + i), filename: f.name, size: f.size }))
        if (files.length) transmitted.set(messageId, await Promise.all(files.map(async f => createHash('sha256').update(Buffer.from(await f.arrayBuffer())).digest('hex'))))
        const post = { ...payload, attachments, id: messageId, channel_id: '3', author: { id: 'test', bot: true } }
        posts.set(messageId, post)
        if (loseResponse && method === 'POST' && created.length === 1) throw new TypeError('response lost after accepted POST')
        return Response.json(post)
      })
      try {
        const first = await readyPreview(path, id(1))
        const previousPng = (await http.get(first.pages[0].url).expect(200)).body
        if (before !== 'guide') {
          await http.post(path + '/apply').send(approval(first, 2)).expect(202)
          await delivery.deliver(characterId, owner)
          const sheet = (await source())!
          expect(sheet.publicationState).toBe('published')
          const image = sheet.publishedImage!
          // Same length, different bytes: a file-existence check alone cannot satisfy the original approval.
          await writeFile(join(root, image.snapshotId, image.attemptId, '1.png'), Buffer.alloc(image.pages[0].bytes))
          if (before === 'withdrawn') {
            await http.post(path + '/withdraw').send({ requestId: id(3), expectedPublicationVersion: sheet.publicationVersion }).expect(202)
            await delivery.deliver(characterId, owner)
            expect((await source())?.publicationState).toBe('withdrawn')
          }
        }
        const previousVersion = (await http.get(path).expect(200)).body.data.expectedPublicationVersion
        for (const side of missing) posts.delete(original[side as keyof typeof original])
        const observed = (await http.get(path + '/messages').expect(200)).body.data
        expect(observed.expectedPublicationVersion).toBe(previousVersion + missing.length)
        expect((await http.get(path + '/messages').expect(200)).body.data.expectedPublicationVersion).toBe(observed.expectedPublicationVersion)
        const choices = missing.map(target => ({ target, missingGeneration: (target === 'view' ? observed.viewMessage : observed.controlDelivery).missingGeneration }))
        expect(choices.every(c => Number.isInteger(c.missingGeneration))).toBe(true)
        writes.length = 0
        await http.post(path + '/repair').send({ requestId: id(4), ...choices[0] }).expect(409)
        await http.put('/character/' + characterId + '/sheet').send({ baseRevision: 1,
          changes: [{ path: { fieldUid: 'hp' }, baseValue: 8, newValue: 9 }] }).expect(200)
        const second = await readyPreview(path, id(5))
        const hashes: string[] = []
        for (const page of second.pages) hashes.push(createHash('sha256').update((await http.get(page.url).expect(200)).body).digest('hex'))
        if (loseResponse) expect(hashes.length).toBeGreaterThan(1)
        expect(second.snapshotNumber).toBe(2)
        expect(hashes[0]).not.toBe(createHash('sha256').update(previousPng).digest('hex'))
        await http.post(path + '/apply').send(approval(second, 6)).expect(409)
        await http.post(path + '/apply').send({ ...approval(second, 7), restoreMissing: choices.map(c => ({ ...c, missingGeneration: c.missingGeneration + 1 })) }).expect(409)
        if (choices.length === 2) {
          for (const [i, choice] of choices.entries()) await http.post(path + '/apply').send({ ...approval(second, 8 + i), restoreMissing: [choice] }).expect(409)
        }
        expect(writes).toEqual([])
        const approved = { ...approval(second, 10), restoreMissing: choices }
        await http.post(path + '/apply').send(approved).expect(202)
        await http.post(path + '/apply').send(approved).expect(202)
        if (before !== 'published') expect((await source())?.effectivePanelRefs ?? []).toEqual([])
        await delivery.deliver(characterId, owner)
        if (loseResponse) {
          expect((await source())?.viewMessage.state).toBe('uncertain')
          const count = created.length
          await delivery.recoverSends()
          await delivery.deliver(characterId, owner)
          expect(created).toHaveLength(count)
          await http.post(path + '/repair').send({ requestId: id(11), target: 'view', candidateMessageId: created[0] }).expect(202)
          await delivery.deliver(characterId, owner)
          await delivery.deliver(characterId, owner)
        }
        const final = (await http.get(path).expect(200)).body.data, view = final.viewMessage.messageId, control = final.controlDelivery.messageId
        expect(final.publicationState).toBe('published')
        expect(created).toHaveLength(missing.length)
        for (const [target, actual] of [['view', view], ['control', control]] as const) {
          if (missing.includes(target)) expect(created).toContain(actual)
          else expect(actual).toBe(original[target])
        }
        expect(transmitted.get(view)).toEqual(hashes)
        expect(JSON.stringify(posts.get(view)?.components)).toContain('/1/3/' + control)
        expect(JSON.stringify(posts.get(control)?.components)).toContain('/1/3/' + view)
        expect(JSON.stringify(posts.get(control)?.embeds)).toContain('残り体力 9')
        expect(JSON.stringify(posts.get(control)?.embeds)).toContain('S2')
        const prior = [...writes]
        await http.post(path + '/apply').send(approved).expect(202)
        await delivery.deliver(characterId, owner)
        expect(writes).toEqual(prior)
      } finally {
        wire.mockRestore()
        historyAccess.mockResolvedValue(false)
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    })

    withPreviewTransactions.each([false, true])('掲載版は配信中の進捗で変わらず、終端だけが停止に使える版を進める（先に完了=%s）', async finishFirst => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      const templateId = await prepareResourceGuide(characterId)
      const http = request(app.getHttpServer()), delivery = module.get(SplitPublicationDelivery)
      const get = async () => (await http.get(path).expect(200)).body.data
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      const root = await mkdtemp(join(tmpdir(), 'sheet-stop-version-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const time = Date.now().toString(16).padStart(12, '0'), id = (n: number) => time.slice(0, 8) + '-' + time.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
      const send = jest.spyOn(module.get(SplitMessageTransport), 'publish').mockImplementation(async (_thread, messageId) => ({
        state: 'delivered', messageId: messageId! }))
      try {
        const preview = await readyPreview(path, id(1))
        const approval = { settingsRevision: 1, sourceToken: preview.sourceToken, snapshotId: preview.snapshotId }
        await http.post(path + '/apply').send({ ...approval, requestId: id(2) }).expect(202)
        await delivery.deliver(characterId, owner)
        expect((await get()).publicationState).toBe('published')
        await http.post(path + '/apply').send({ ...approval, requestId: id(3) }).expect(202)
        const version = (await get()).expectedPublicationVersion, retryAt = new Date(Date.now() + 60000)
        let started!: () => void, release!: () => void
        const sending = new Promise<void>(resolve => { started = resolve }), hold = new Promise<void>(resolve => { release = resolve })
        send.mockImplementationOnce(async () => { started(); await hold; return { state: 'waiting', retryAt } })
        const pending = delivery.deliver(characterId, owner)
        try {
          await sending
          expect((await source())?.transition?.view.state).toBe('sending')
          expect((await get()).expectedPublicationVersion).toBe(version)
        } finally { release(); await pending }
        expect((await source())?.transition).toMatchObject({ view: { state: 'reserved', retryAt }, control: { state: 'confirmed' } })
        expect((await get()).expectedPublicationVersion).toBe(version)
        await http.put('/character/' + characterId + '/sheet').send({ baseRevision: 1,
          changes: [{ path: { fieldUid: 'hp' }, baseValue: 8, newValue: 9 }] }).expect(200)
        await delivery.deliver(characterId, owner)
        expect((await source())?.transition?.control.valueRevision).toBe(2)
        expect((await get()).expectedPublicationVersion).toBe(version)
        const active = (await source())!
        const input = { characterId, actorId: owner, publicationId: active.publicationId, threadId: '3', parentId: '2',
          guildId: '1', templateId, templateVersion: '1.0.0', controlId: '102', bindingGeneration: active.bindingGeneration, generation: active.actionGeneration,
          interactionId: ((BigInt(Date.now()) - 1420070400000n) << 22n).toString(), paletteKey: 'hp', fieldRef: { uid: 'hp' }, delta: -1 }
        expect(await characterRepository.resourceReceipts.allowed(input)).toBe(true)
        const withdraw = (n: number, expectedPublicationVersion: number) => http.post(path + '/withdraw').send({ requestId: id(n), expectedPublicationVersion })
        if (finishFirst) {
          jest.useFakeTimers({ now: +retryAt + 1, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
            'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] })
          try { await delivery.deliver(characterId, owner) } finally { jest.useRealTimers() }
          expect((await get()).expectedPublicationVersion).toBe(version + 1)
          const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
          await templates.collection.updateOne({ templateId }, { $set: { 'layouts.0.name': '名前を変更' } })
          await module.get(SplitMetadataWorker).check(templateId)
          expect((await source())?.imageFreshnessReason).toBe('image-source-changed')
          expect((await get()).expectedPublicationVersion).toBe(version + 1)
          await withdraw(4, version).expect(409)
          expect(await characterRepository.resourceReceipts.allowed(input)).toBe(true)
          await withdraw(5, version + 1).expect(202)
        } else {
          await withdraw(4, version).expect(202)
        }
        expect((await get()).publicationState).toBe('withdrawing')
        const result = await module.get(CharacterSheetOperationService).applySplitResourceDelta(input)
        expect(result.state).toBe('rejected')
        expect((await characterModel.findOne({ characterId }).lean())?.sheet?.values.hp).toBe(9)
      } finally {
        send.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    })

    withPreviewTransactions.each([false, true])('切替後の初掲載はBの新しい承認と投稿IDだけを使う（パネル応答喪失=%s）', async loseResponse => {
      const { characterId, owner, path, start } = await rebindFixture('3', '33')
      const http = request(app.getHttpServer()), delivery = module.get(SplitPublicationDelivery)
      const template = (await http.post('/sheet-templates').send({ name: '移動するシート', version: '1.0.0', schemaVersion: 3, visibility: 'public',
        layouts: [{ id: 'reading', name: 'カード', base: { pattern: '02' } }], defaultLayoutId: 'reading',
        sections: [{ id: 'main', label: '基本', fields: [{ id: 'hp', uid: 'hp', label: 'HP', type: 'scalar', valueType: 'number' }] }] }).expect(201)).body
      await http.post('/sheet-templates/' + template.templateId + '/publish').expect(200)
      const draft = { layoutId: 'reading', imageOutputRefs: [{ uid: 'hp' }], panelPaletteRefs: [] }
      await characterModel.updateOne({ characterId }, { $set: { sheet: { templateId: template.templateId, templateVersion: '1.0.0', revision: 1, values: { hp: 8 } },
        'discordSheet.draftSettings': draft, 'discordSheet.settingsRevision': 1, 'discordSheet.nextSnapshotNumber': 1,
        'discordSheet.viewMessage': { state: 'delivered', opId: 'a-view', messageId: '101' },
        'discordSheet.controlDelivery': { state: 'delivered', opId: 'a-control', messageId: '102' } } })
      const root = await mkdtemp(join(tmpdir(), 'sheet-binding-')), previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const stamp = Date.now().toString(16).padStart(12, '0')
      const id = (n: number) => stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
      const preview = (n: number) => readyPreview(path, id(n))
      const apply = (n: number, p: { snapshotId: string; sourceToken: string }) => http.post(path + '/apply').send({
        requestId: id(n), snapshotId: p.snapshotId, sourceToken: p.sourceToken, settingsRevision: 1 })
      type Post = { id: string; channel_id: string; author: { id: string; bot: boolean }; embeds?: object[]; components?: object[] }
      const posts = new Map<string, Post>([['33/199', { id: '199', channel_id: '33', author: { id: 'participant', bot: false } }]])
      const calls: string[] = []
      let next = 200
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
        const match = new URL(String(url)).pathname.match(/channels\/(\d+)\/messages(?:\/(\d+))?$/)
        if (!match) throw new Error('unexpected route')
        const [, thread, existing] = match, method = options?.method ?? 'GET'
        calls.push([method, thread, existing ?? 'messages'].join(' '))
        if (method === 'GET') return Response.json(existing ? posts.get(thread + '/' + existing) : [...posts.values()].filter(p => p.channel_id === thread))
        const form = options?.body instanceof FormData ? options.body : undefined
        const payload = JSON.parse(String(form ? form.get('payload_json') : options?.body))
        const attachments = form ? [...form.entries()].flatMap(([key, file]) => key.startsWith('files[') && typeof file !== 'string'
          ? [{ id: '900', filename: file.name, size: file.size }] : []) : []
        const messageId = existing ?? String(++next)
        const message = { ...payload, id: messageId, channel_id: thread, author: { id: 'test', bot: true }, attachments }
        posts.set(thread + '/' + messageId, message)
        if (loseResponse && method === 'POST' && messageId === '202') throw new TypeError('test: response lost after delivery')
        return Response.json(message)
      })
      try {
        const old = await preview(1)
        expect(old).toMatchObject({ threadId: '3', parentId: '2', bindingGeneration: 1 })
        await apply(2, old).expect(202)
        await delivery.deliver(characterId, owner)
        expect((await http.get(path)).body.data.publicationState).toBe('published')
        expect(calls).toEqual(['PATCH 3 101', 'PATCH 3 102'])
        await start().expect(202)
        await delivery.deliver(characterId, owner)
        const switched = (await http.get(path).expect(200)).body.data
        expect(switched).toMatchObject({ publicationState: 'unpublished', threadId: '33', parentId: '22', draftSettings: draft,
          viewMessage: { state: 'none' }, controlDelivery: { state: 'none' } })
        expect(switched.activeSettingsRevision).toBeUndefined()
        expect(calls.some(call => call.split(' ')[1] === '33')).toBe(false)
        calls.length = 0
        await apply(3, old).expect(409)
        await http.put('/character/' + characterId + '/sheet').send({ baseRevision: 1,
          changes: [{ path: { fieldUid: 'hp' }, baseValue: 8, newValue: 9 }] }).expect(200)
        await characterRepository.recoverGuideSends()
        await delivery.recoverSends()
        await delivery.deliver(characterId, owner)
        const fresh = await preview(4)
        expect(fresh).toMatchObject({ threadId: '33', parentId: '22', bindingGeneration: 2, snapshotNumber: 2 })
        expect(calls).toEqual([])
        await apply(5, fresh).expect(202)
        await delivery.deliver(characterId, owner)
        expect(calls.slice(0, 2)).toEqual(['POST 33 messages', 'POST 33 messages'])
        if (loseResponse) {
          await delivery.recoverSends()
          await delivery.deliver(characterId, owner)
          expect(calls).toHaveLength(2)
          const unknown = (await http.get(path)).body.data
          expect(unknown.controlDelivery.state).toBe('uncertain')
          await http.post(path + '/repair').send({ requestId: id(6), target: 'control', candidateMessageId: '202' }).expect(202)
          await delivery.deliver(characterId, owner)
          await delivery.deliver(characterId, owner)
          expect(calls).toContain('GET 33 202')
        }
        expect((await http.get(path)).body.data.publicationState).toBe('published')
        expect(calls.filter(call => call.startsWith('POST'))).toHaveLength(2)
        expect(calls.every(call => call.split(' ')[1] === '33')).toBe(true)
        expect(JSON.stringify(posts.get('33/201')?.components)).toContain('https://discord.com/channels/1/33/202')
        expect(JSON.stringify(posts.get('33/202')?.components)).toContain('https://discord.com/channels/1/33/201')
        expect((await characterModel.collection.findOne({ characterId }))?.hub?.messageId).toBe('202')
        expect(posts.get('33/199')).toEqual({ id: '199', channel_id: '33', author: { id: 'participant', bot: false } })
      } finally {
        wire.mockRestore()
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    })

    it.each([false, true])('Aで台帳だけを確保した反映・修復・停止は切替後の宛先で成立しない（Aへ戻る=%s）', async returnToA => {
      const { characterId, owner, path, start } = await rebindFixture('3', '33')
      const repo = module.get(CharacterPublicationRepository), delivery = module.get(SplitPublicationDelivery), http = request(app.getHttpServer())
      const snapshotId = uuidv4(), attemptId = uuidv4(), templateId = uuidv4(), expiresAt = new Date(Date.now() + 60_000)
      await module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL)).collection.insertOne({
        templateId, authorDiscordUserId: owner, version: '1', status: 'published', schemaVersion: 3, name: '切替競合',
        sections: [], tables: [], settings: { rounding: 'floor' }, layouts: [{ id: 'layout', name: '基本', base: { pattern: '02' } }] })
      const draft = { layoutId: 'layout', imageOutputRefs: [], panelPaletteRefs: [] }
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z+xkAAAAASUVORK5CYII=', 'base64')
      const pages = [{ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }]
      await characterModel.updateOne({ characterId }, { $set: {
        sheet: { templateId, templateVersion: '1', revision: 1, values: {} }, 'discordSheet.publicationState': 'awaitingRepair',
        'discordSheet.activeSettings': draft, 'discordSheet.activeSettingsRevision': 1, 'discordSheet.settingsRevision': 1, 'discordSheet.draftSettings': draft,
        'discordSheet.publishedImage': { snapshotId, attemptId, pages, snapshotNumber: 1, createdAt: new Date(), sheetRevision: 1, characterName: '移動', layoutName: '基本' },
        'discordSheet.currentPreview': { snapshotId, generation: 1, expiresAt }, 'discordSheet.nextSnapshotNumber': 2,
        'discordSheet.controlDelivery': { state: 'missing', opId: 'lost', missingGeneration: 77 } } })
      const source = (await repo.source(characterId, owner))!
      const input = await module.get(PreviewInputService).prepare(source)
      if (!('sourceToken' in input) || !input.sourceToken) throw new Error('fixture has no source token')
      const root = await mkdtemp(join(tmpdir(), 'sheet-binding-cas-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      let resume!: () => void, allReserved!: () => void
      const gate = new Promise<void>(r => { resume = r }), held = new Promise<void>(r => { allReserved = r })
      const reserve = repo.reserve.bind(repo), captured: string[] = []
      const pause = jest.spyOn(repo, 'reserve').mockImplementation(async row => {
        const saved = await reserve(row)
        captured.push(row.requestId)
        if (captured.length === 3) allReserved()
        await gate
        return saved
      })
      const apply = jest.spyOn(repo, 'acceptApply'), repair = jest.spyOn(repo, 'acceptRepair'), withdraw = jest.spyOn(repo, 'acceptWithdrawal')
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      const sent: Promise<number>[] = []
      try {
        await mkdir(join(root, snapshotId, attemptId), { recursive: true })
        await writeFile(join(root, snapshotId, attemptId, '1.png'), bytes)
        await characterModel.db.collection('character_sheet_image_snapshots').insertOne({ characterId, owner, snapshotId, attemptId, pages, expiresAt,
          settingsRevision: 1, bindingGeneration: 1, snapshotNumber: 1, previewState: 'current', state: 'ready',
          createdAt: new Date(), threadId: '3', channelId: '2', sourceToken: input.sourceToken })
        const stamp = Date.now().toString(16).padStart(12, '0'), baseId = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
        const submit = (action: string, body: object, n: number) => http.post(path + '/' + action).send({ requestId: baseId + n, ...body }).then(r => r.status)
        sent.push(submit('apply', { settingsRevision: 1, snapshotId, sourceToken: input.sourceToken, restoreMissing: [{ target: 'control', missingGeneration: 77 }] }, 1),
          submit('repair', { target: 'control', missingGeneration: 77 }, 2), submit('withdraw', { expectedPublicationVersion: 3 }, 3))
        await Promise.race([held, ...sent.map(r => r.then(status => { throw new Error('request returned before reservation: ' + status) }))])
        await start().expect(202)
        await delivery.deliver(characterId, owner)
        if (returnToA) {
          await characterRepository.selectRebindTarget(characterId, owner, { guildId: '1', parentId: '2', threadId: '3' }, true)
          const state = (await http.get(path)).body.data
          await http.post(path + '/rebind').send({ expectedBindingGeneration: 2, candidateRef: state.rebindCandidate.candidateRef }).expect(202)
          await delivery.deliver(characterId, owner)
        }
        const switched = (await http.get(path).expect(200)).body.data
        expect(switched).toMatchObject({ threadId: returnToA ? '3' : '33', bindingGeneration: returnToA ? 3 : 2, publicationState: 'unpublished' })
        const current = (await repo.source(characterId, owner))!.discordSheet!
        for (const id of captured) {
          const row = await repo.byId(characterId, id)
          expect(row).toMatchObject({ state: 'checking', fence: 4, bindingGeneration: 1 })
          expect(row!.deadline.getTime()).toBeGreaterThan(Date.now())
          expect(row!.fence).toBeLessThan(current.operationFenceVersion)
        }
        resume()
        expect(await Promise.all(sent)).toEqual([409, 409, 409])
        for (const cas of [apply, repair, withdraw]) expect(cas).toHaveBeenCalledTimes(1)
        for (const id of captured) expect((await repo.byId(characterId, id))?.state).toBe('rejected')
        await delivery.deliver(characterId, owner)
        expect((await http.get(path)).body.data).toEqual(switched)
        expect(wire).not.toHaveBeenCalled()
      } finally {
        resume(); await Promise.allSettled(sent)
        pause.mockRestore(); apply.mockRestore(); repair.mockRestore(); withdraw.mockRestore(); wire.mockRestore()
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    })

    it.each(['cancel', 'ineligible'] as const)('切替が%sで終わればAを保持し旧世代を閉じる', async outcome => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId, candidateRef = uuidv4()
      const target = { guildId: '1', parentId: '22', threadId: '33' }, base = '/characters/' + characterId + '/discord-sheet'
      const start = { expectedBindingGeneration: 8, candidateRef }, http = request(app.getHttpServer())
      await characterModel.create({ characterId, characterName: '切替終了', discordUserId: owner, discordThreadId: '3',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'guide',
          bindingGeneration: 8, publicationVersion: 3, operationFenceVersion: 6, actionGeneration: 2, nextSnapshotNumber: 1,
          binding: { guildId: '1', parentId: '2', threadId: '3' }, rebindCandidate: { candidateRef, generation: 8, target },
          viewMessage: { state: 'delivered', opId: 'old-view', messageId: '101' }, controlDelivery: { state: 'none' } } })
      const validation = jest.mocked(module.get(RebindTargetService).check)
      validation.mockResolvedValueOnce('eligible').mockResolvedValueOnce('unavailable').mockResolvedValueOnce('ineligible')
      const stop = jest.spyOn(module.get(SplitMessageTransport), 'withdraw').mockResolvedValue(outcome === 'cancel' ?
        { state: 'blocked', reason: 'discord-403' } : { state: 'delivered', messageId: '101' })
      try {
        await http.post(base + '/rebind').send(start).expect(202)
        const worker = module.get(SplitPublicationDelivery)
        await worker.deliver(characterId, owner)
        if (outcome === 'cancel') {
          const stamp = Date.now().toString(16).padStart(12, '0'), requestId = stamp.slice(0,8) + '-' + stamp.slice(8) + '-7000-8000-000000000009'
          await http.post(base + '/withdraw').send({ expectedPublicationVersion: 4, requestId }).expect(202)
          expect((await http.get(base)).body.data).toMatchObject({ expectedPublicationVersion: 5, withdrawal: { view: 'blocked' } })
          await http.post(base + '/rebind').send({ ...start, expectedBindingGeneration: 9, candidateRef: uuidv4() }).expect(409)
          const repo = module.get(CharacterPublicationRepository)
          await repo.confirmThreadDeletion('other-guild', '3')
          await worker.deliver(characterId, owner)
          expect((await http.get(base)).body.data.withdrawal.view).toBe('blocked')
          await repo.confirmThreadDeletion('1', '3')
          await worker.deliver(characterId, owner)
          expect((await http.get(base)).body.data).toMatchObject({ publicationState: 'withdrawn', expectedPublicationVersion: 6 })
        } else {
          expect((await http.get(base)).body.data).toMatchObject({ pendingRebind: { reason: 'candidate-check-unavailable' } })
          await http.post(base + '/rebind/resume').send({ expectedBindingGeneration: 8 }).expect(202)
          await worker.deliver(characterId, owner)
        }
        const result = (await http.get(base)).body.data
        expect(result).toMatchObject({ threadId: '3', bindingGeneration: 9, pendingRebind: null,
          lastRebindResult: { candidateRef, outcome: outcome === 'cancel' ? 'cancelled' : 'ineligible' } })
        await http.post(base + '/rebind').send(start).expect(200)
        await http.post(base + '/rebind/resume').send({ expectedBindingGeneration: 8 }).expect(409)
        expect(stop).toHaveBeenCalledTimes(1)
      } finally { stop.mockRestore(); validation.mockReset().mockResolvedValue('eligible') }
    })

    it('案内だけのAで切替を取り消すとBの予約だけを解放し、A停止完了後にCへ移動できる', async () => {
      const { characterId, owner, path, start, body } = await rebindFixture('3', '33')
      const http = request(app.getHttpServer()), delivery = module.get(SplitPublicationDelivery)
      const permissions = module.get(RebindTargetService), validation = jest.mocked(permissions.check)
      const template = (await http.post('/sheet-templates').send({ name: '停止中のHP', version: '1.0.0', schemaVersion: 3, visibility: 'public',
        sections: [{ id: 'main', label: '基本', fields: [{ uid: 'hp', id: 'hp', type: 'scalar', label: 'HP', valueType: 'number' }] }] }).expect(201)).body
      await http.post('/sheet-templates/' + template.templateId + '/publish').expect(200)
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.viewMessage': { state: 'delivered', messageId: '101', opId: 'guide-a' },
        'discordSheet.reservedThreadIds': ['3'], sheet: { templateId: template.templateId, templateVersion: '1.0.0', revision: 1, values: { hp: 8 } } } })
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      const choose = async (threadId: string) => {
        expect(await characterRepository.selectRebindTarget(characterId, owner, { guildId: '1', parentId: '2', threadId }, true)).toBe(true)
        const candidate = (await source())!.rebindCandidate!
        return http.post(path + '/rebind').send({ candidateRef: candidate.candidateRef, expectedBindingGeneration: candidate.generation })
      }
      const stamp = Date.now().toString(16).padStart(12, '0')
      const withdraw = (version: number, n: number) => http.post(path + '/withdraw').send({ expectedPublicationVersion: version,
        requestId: stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-' + String(n).padStart(12, '0') })
      const transport = module.get(SplitMessageTransport)
      const stop = jest.spyOn(transport, 'withdraw').mockResolvedValueOnce({ state: 'blocked', reason: 'discord-403' })
        .mockResolvedValue({ state: 'delivered', messageId: '101' })
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord post'))
      const saveAndRecover = async (revision: number) => {
        await http.put('/character/' + characterId + '/sheet').send({ baseRevision: revision, changes: [
          { path: { fieldUid: 'hp' }, baseValue: 7 + revision, newValue: 8 + revision }] }).expect(200)
        await characterRepository.recoverGuideSends()
        await delivery.recoverSends()
        await delivery.deliver(characterId, owner)
        await http.post(path + '/rebind/resume').send({ expectedBindingGeneration: 1 }).expect(409)
      }
      try {
        await start().expect(202)
        expect((await source())?.reservedThreadIds).toEqual(['3', '33'])
        validation.mockResolvedValue('ineligible')
        await start().expect(202)
        await http.post(path + '/rebind').send({ ...body, candidateRef: uuidv4() }).expect(409)
        await delivery.deliver(characterId, owner)
        const view = (await http.get(path).expect(200)).body.data
        await withdraw(3, 1).expect(409)
        await withdraw(view.expectedPublicationVersion, 2).expect(202)
        expect((await source())?.reservedThreadIds).toEqual(['3'])
        await start().expect(200)
        for (const thread of ['44', '3']) expect((await choose(thread)).status).toBe(409)
        await saveAndRecover(1)
        expect(stop).toHaveBeenCalledTimes(1)

        jest.mocked(permissions.canEditInThread).mockResolvedValue(true)
        const events = new SplitThreadEvents({} as never, module.get(CharacterPublicationRepository), transport,
          { wake: () => delivery.deliver(characterId, owner) } as never, permissions)
        await events.accessChanged('1', '3')
        expect((await source())?.publicationState).toBe('withdrawn')
        expect(stop).toHaveBeenCalledTimes(2)
        await saveAndRecover(2)
        expect((await choose('3')).status).toBe(422)
        validation.mockResolvedValue('eligible')
        expect((await choose('44')).status).toBe(202)
        await delivery.deliver(characterId, owner)
        expect(await source()).toMatchObject({ binding: { threadId: '44' }, reservedThreadIds: ['44'] })
        expect(stop).toHaveBeenCalledTimes(2)
        expect(wire).not.toHaveBeenCalled()
      } finally {
        stop.mockRestore()
        wire.mockRestore()
        validation.mockResolvedValue('eligible')
        jest.mocked(permissions.canEditInThread).mockResolvedValue(false)
      }
    })

    it('既知IDへの編集結果は所有者が別の候補を送っても元の投稿で照合する', async () => {
      const { characterId, owner, path } = await rebindFixture('3', '33')
      const operation = 'uncertain-edit', http = request(app.getHttpServer()), delivery = module.get(SplitPublicationDelivery)
      await characterModel.updateOne({ characterId }, { $set: {
        'discordSheet.viewMessage': { state: 'uncertain', messageId: '101', opId: operation } } })
      const time = Date.now().toString(16).padStart(12, '0'), prefix = time.slice(0, 8) + '-' + time.slice(8) + '-7000-8000-00000000000'
      let originalConfirmed = false
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async url => {
        const messageId = new URL(String(url)).pathname.split('/').pop()
        return Response.json({ id: messageId, channel_id: '3', author: { id: 'test', bot: true },
          embeds: [{ footer: { text: messageId === '999' || originalConfirmed ? operation : 'previous' } }] })
      })
      try {
        await http.post(path + '/repair').send({ target: 'view', requestId: prefix + '1', candidateMessageId: '999' }).expect(202)
        await delivery.deliver(characterId, owner)
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.viewMessage).toMatchObject({ state: 'uncertain', messageId: '101' })
        expect((await http.get(path).expect(200)).body.data.viewMessage).toMatchObject({ state: 'uncertain', messageId: '101' })
        originalConfirmed = true
        await http.post(path + '/repair').send({ target: 'view', requestId: prefix + '2' }).expect(202)
        await delivery.deliver(characterId, owner)
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.viewMessage).toMatchObject({ state: 'delivered', messageId: '101' })
        expect(wire.mock.calls.map(([url, init]) => [new URL(String(url)).pathname.split('/').pop(), init?.method ?? 'GET']))
          .toEqual([['101', 'GET'], ['101', 'GET']])
      } finally { wire.mockRestore() }
    })

    it('掲載中の現宛先を新規指定すると422で投稿と掲載状態を維持する', async () => {
      const { characterId, owner, path, start } = await rebindFixture('3', '3')
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.publicationState': 'published',
        'discordSheet.activeSettingsRevision': 1, 'discordSheet.viewMessage': { state: 'delivered', messageId: '101', opId: 'view' },
        'discordSheet.controlDelivery': { state: 'delivered', messageId: '102', opId: 'control' } } })
      const http = request(app.getHttpServer()), previous = (await http.get(path).expect(200)).body.data
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord post'))
      try {
        await start().expect(422)
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        expect((await http.get(path).expect(200)).body.data).toEqual(previous)
        expect(wire).not.toHaveBeenCalled()
      } finally { wire.mockRestore() }
    })

    it('旧側の停止中は新規preview・apply・repairをすべて409にし、台帳と描画予約を増やさない', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '切替試験', discordUserId: owner,
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22),
          publicationState: 'withdrawing', settingsRevision: 1, publicationVersion: 1, operationFenceVersion: 1,
          bindingGeneration: 1, binding: { guildId: '1', parentId: '2', threadId: '3' },
          pendingRebind: { generation: 1, candidateRef: uuidv4(), target: { guildId: '1', parentId: '2', threadId: '4' } },
          draftSettings: { layoutId: 'card', imageOutputRefs: [], panelPaletteRefs: [] },
          viewMessage: { state: 'none' }, controlDelivery: { state: 'none' } } })
      const http = request(app.getHttpServer()), base = '/characters/' + characterId + '/discord-sheet'
      const stamp = Date.now().toString(16).padStart(12, '0')
      const prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-'
      await http.post(base + '/previews').send({ requestId: prefix + '000000000001', settingsRevision: 1 }).expect(409)
      await http.post(base + '/apply').send({ requestId: prefix + '000000000002', settingsRevision: 1, snapshotId: uuidv4(), sourceToken: 'a'.repeat(64) }).expect(409)
      await http.post(base + '/repair').send({ requestId: prefix + '000000000003', target: 'view', missingGeneration: 1 }).expect(409)
      expect(await characterModel.db.collection('character_publication_requests').countDocuments({ characterId })).toBe(0)
      expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.currentPreview).toBeUndefined()
    })
  })

  describe('分離表示の削除', () => {
    it('生存キャラの失効画像を回収し、掲載画像は参照終了後24時間保護する', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId, root = await mkdtemp(join(tmpdir(), 'sheet-retention-'))
      const privateId = uuidv4(), publishedId = uuidv4(), attemptId = uuidv4(), day = 86_400_000
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      const previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      try {
        await characterModel.create({ characterId, characterName: '保管', discordUserId: owner, discordSheet: { schemaVersion: 1,
          publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'published', publishedImage: { snapshotId: publishedId } } })
        for (const [index, snapshotId] of [privateId, publishedId].entries()) {
          await mkdir(join(root, snapshotId, attemptId), { recursive: true })
          await writeFile(join(root, snapshotId, attemptId, '1.png'), 'png')
          await snapshots.insertOne({ characterId, owner, snapshotId, attemptId, snapshotNumber: index + 1, state: 'ready',
            previewState: 'current', expiresAt: new Date(Date.now() - 2 * day), createdAt: new Date(Date.now() - 3 * day) })
        }
        const renderer = module.get(PreviewRenderService), page = (id: string) => readFile(join(root, id, attemptId, '1.png'), 'utf8')
        await renderer.collectExpired(root)
        await expect(page(privateId)).rejects.toMatchObject({ code: 'ENOENT' })
        expect(await page(publishedId)).toBe('png')
        const databaseTime = async () => (await snapshots.aggregate<{ now: Date }>([
          { $match: { snapshotId: publishedId } }, { $project: { now: '$$NOW' } }
        ]).next())!.now.getTime()
        const beforeRelease = await databaseTime()
        await characterModel.updateOne({ characterId }, { $unset: { 'discordSheet.publishedImage': '' } })
        await snapshots.updateOne({ snapshotId: publishedId }, { $unset: { gcAfter: '' } })
        await renderer.collectExpired(root)
        expect(await page(publishedId)).toBe('png')
        const retainUntil = (await snapshots.findOne({ snapshotId: publishedId }))!.retainUntil.getTime()
        expect(retainUntil).toBeGreaterThanOrEqual(beforeRelease + day)
        expect(retainUntil).toBeLessThanOrEqual(await databaseTime() + day)
        await snapshots.updateOne({ snapshotId: publishedId }, [{ $set: { retainUntil: { $subtract: ['$$NOW', 1] }, gcAfter: { $subtract: ['$$NOW', 1] } } }])
        await renderer.collectExpired(root)
        await expect(page(publishedId)).rejects.toMatchObject({ code: 'ENOENT' })
        await request(app.getHttpServer()).get('/characters/' + characterId + '/discord-sheet/previews/' + privateId).expect(410)
      } finally {
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    })
    it.each(['replace', 'stop'] as const)('掲載画像の24時間はGC再開ではなく操作完了から数える %s', async operation => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId, oldId = uuidv4(), nextId = uuidv4()
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      const attemptId = uuidv4(), day = 86_400_000, root = await mkdtemp(join(tmpdir(), 'release-time-'))
      const page = join(root, oldId, attemptId, '1.png'), bytes = Buffer.from('approved image')
      const digest = createHash('sha256').update(bytes).digest('hex')
      const dbTime = async () => (await characterModel.db.db!.admin().command({ hello: 1 })).localTime.getTime() as number
      const view = { state: 'confirmed', opId: 'view', messageId: '11', linkedMessageId: '12' }
      const control = { state: 'confirmed', opId: 'control', messageId: '12', linkedMessageId: '11', valueRevision: 1, imageConfirmed: true }
      try {
        await mkdir(join(root, oldId, attemptId), { recursive: true })
        await writeFile(page, bytes)
        await snapshots.insertOne({ characterId, owner, snapshotId: oldId, attemptId, snapshotNumber: 1, previewState: 'replaced',
          state: 'ready', usedForPublication: true, expiresAt: new Date(Date.now() - day), pages: [{ sha256: digest, bytes: bytes.length }] })
        await characterModel.create({ characterId, characterName: '保管期限', discordUserId: owner,
          sheet: { templateId: 'tpl', templateVersion: '1', revision: 1, values: {} },
          discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22),
            publicationState: operation === 'replace' ? 'applying' : 'withdrawing', publicationVersion: 2, operationFenceVersion: 2,
            viewMessage: { state: 'delivered', messageId: '11' }, controlDelivery: { state: 'delivered', messageId: '12' },
            publishedImage: { snapshotId: oldId }, ...(operation === 'replace' ? {
              transition: { phase: 'apply', snapshotId: nextId, settingsRevision: 1, settings: { panelPaletteRefs: [] },
                view, control, requestId: uuidv4(), requestAttemptId: uuidv4(), payloadDigest: digest }
            } : { withdrawal: { view, control, requestId: uuidv4(), attemptId: uuidv4(), payloadDigest: digest } }) } })
        const pendingId = uuidv4(), pendingCharacter = uuidv4(), pendingDir = join(root, pendingId, attemptId)
        await characterModel.create({ characterId: pendingCharacter, characterName: '送信確認中', discordUserId: owner,
          discordSheet: { schemaVersion: 1, publicationState: 'applying', transition: { snapshotId: pendingId, view: { state: 'uncertain' } } } })
        await mkdir(pendingDir, { recursive: true })
        await writeFile(join(pendingDir, '1.png'), bytes)
        await snapshots.insertOne({ characterId: pendingCharacter, owner, snapshotId: pendingId, attemptId, snapshotNumber: 1,
          previewState: 'replaced', state: 'ready', usedForPublication: true, expiresAt: new Date(Date.now() - day),
          retainUntil: new Date(Date.now() - 1), pages: [{ sha256: digest, bytes: bytes.length }] })
        const repo = module.get(CharacterPublicationRepository), source = (await repo.source(characterId, owner))!
        const before = await dbTime()
        if (operation === 'replace') expect(await repo.advance(source)).toBe(true)
        else await repo.finishStop(source)
        const after = await dbTime()
        expect((await repo.source(characterId, owner))!.discordSheet?.publicationState).toBe(operation === 'replace' ? 'published' : 'withdrawn')
        // Wait until Mongo's clock distinguishes completion from the first collection pass.
        while (await dbTime() <= after) await new Promise(resolve => setTimeout(resolve, 5))
        const renderer = module.get(PreviewRenderService)
        await renderer.collectExpired(root)
        const manifest = await snapshots.findOne({ snapshotId: oldId })
        expect(manifest!.retainUntil.getTime()).toBeGreaterThanOrEqual(before + day)
        expect(manifest!.retainUntil.getTime()).toBeLessThanOrEqual(after + day)
        expect(createHash('sha256').update(await readFile(page)).digest('hex')).toBe(digest)
        await snapshots.updateOne({ snapshotId: oldId }, [{ $set: { retainUntil: '$$NOW', gcAfter: '$$NOW' } }])
        await snapshots.updateOne({ snapshotId: pendingId }, { $unset: { gcAfter: '' } })
        await renderer.collectExpired(root)
        await expect(readFile(page)).rejects.toMatchObject({ code: 'ENOENT' })
        expect(createHash('sha256').update(await readFile(join(pendingDir, '1.png'))).digest('hex')).toBe(digest)
        expect(await snapshots.findOne({ snapshotId: pendingId })).toMatchObject({ pages: [{ sha256: digest, bytes: bytes.length }] })
        expect(await snapshots.findOne({ snapshotId: oldId })).toMatchObject({ assetsCollectedAt: expect.any(Date) })
      } finally { await rm(root, { recursive: true, force: true }) }
    })

    it.each(['owner', 'internal'] as const)('削除と片付け移管はtransaction開始不能時に同じ状態から再試行できる %s', async entry => {
      const db = characterModel.db, owner = authenticatedUser.discordUserId
      const snapshots = db.collection('character_sheet_image_snapshots'), cleanup = db.collection('character_publication_cleanup')
      const replica = !!(await db.db!.admin().command({ hello: 1 })).setName
      const root = await mkdtemp(join(tmpdir(), 'delete-transfer-')), previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z+xkAAAAASUVORK5CYII=', 'base64')
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        for (const stage of ['draft', 'private', 'stopped', 'guide'] as const) {
          const characterId = uuidv4(), publicationId = uuidv4().replace(/-/g, '').slice(0, 22), snapshotId = uuidv4()
          const deadline = new Date(Date.now() + 86_400_000), hasImage = stage === 'private' || stage === 'stopped'
          await characterModel.create({ characterId, discordUserId: owner, discordChannelId: '2', characterName: '片付け',
            discordSheet: { schemaVersion: 1, publicationId, bindingGeneration: 1, binding: { guildId: '1', parentId: '2', threadId: '3' },
              publicationState: stage === 'guide' ? 'guide' : stage === 'stopped' ? 'withdrawn' : 'unpublished',
              draftSettings: { layoutId: 'card', imageOutputRefs: [], panelPaletteRefs: [] },
              viewMessage: stage === 'guide' ? { state: 'delivered', messageId: '101', opId: 'guide' } : { state: 'none' },
              controlDelivery: stage === 'guide' ? { state: 'sending', opId: 'panel' } : { state: 'none' },
              ...(stage === 'private' && { currentPreview: { snapshotId, generation: 1, expiresAt: deadline } }) } })
          const attemptId = uuidv4(), directory = join(root, snapshotId, attemptId), page = join(directory, '1.png')
          if (hasImage) {
            await mkdir(directory, { recursive: true })
            await writeFile(page, png)
            await snapshots.insertOne({ characterId, owner, snapshotId, snapshotNumber: 1, state: 'ready', attemptId,
              pages: [{ bytes: png.length, sha256: createHash('sha256').update(png).digest('hex') }],
              expiresAt: deadline, previewState: stage === 'private' ? 'current' : 'replaced',
              ...(stage === 'stopped' && { usedForPublication: true, retainUntil: deadline }) })
          }
          const read = async () => [await characterModel.collection.findOne({ characterId }), await snapshots.find({ characterId }).toArray(),
            await cleanup.find({ characterId }).toArray()]
          const previous = await read()
          const remove = () => characterRepository.remove(characterId)
          const httpDelete = () => request(app.getHttpServer()).delete('/character/' + characterId)
          const disabled = jest.spyOn(db, 'startSession').mockRejectedValue(new Error('test: transaction start unavailable'))
          try {
            if (stage === 'draft') {
              if (entry === 'owner') await httpDelete().expect(200)
              else expect(await remove()).toMatchObject({ characterId })
              expect(disabled).not.toHaveBeenCalled()
              expect(await read()).toEqual([null, [], []])
              continue
            }
            if (entry === 'owner') {
              const response = await httpDelete()
              expect(response.status).toBeGreaterThanOrEqual(400)
              expect(response.body.errorCode).not.toBe('preview-transaction-unavailable')
              process.stdout.write('補試-11 ' + stage + ' ' + JSON.stringify([response.status, 'errorCode' in response.body ? response.body.errorCode : '(absent)']) + '\n')
            } else await expect(remove()).rejects.toThrow('transaction start unavailable')
            expect(disabled).toHaveBeenCalledTimes(1)
            expect(await read()).toEqual(previous)
            if (hasImage) expect(await readFile(page)).toEqual(png)
          } finally { disabled.mockRestore() }
          if (!replica) continue
          if (entry === 'owner') await httpDelete().expect(200)
          else expect(await remove()).toMatchObject({ characterId })
          expect(await characterModel.exists({ characterId })).toBeNull()
          expect(await cleanup.countDocuments({ characterId })).toBe(1)
          const job = await cleanup.findOne({ characterId })
          expect(job).toMatchObject({ publicationId, owner, binding: { threadId: '3' } })
          if (hasImage) expect(await snapshots.findOne({ snapshotId })).toMatchObject({ cleanupPublicationId: publicationId, previewState: 'replaced' })
          if (stage === 'guide') expect(job).toMatchObject({ view: { state: 'reserved', messageId: '101' }, control: { state: 'uncertain', predecessorOpId: 'panel' } })
        }
        expect(wire).not.toHaveBeenCalled()
      } finally {
        wire.mockRestore()
        await module.get(PreviewRenderService).onModuleDestroy()
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    })

    it.each(['owner', 'internal', 'channel'])('案内だけのキャラ削除は%s入口でも旧宛先と未確認操作を同一transactionで移管する', async entry => {
      const characterId = uuidv4(), publicationId = uuidv4().replace(/-/g, '').slice(0, 22), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '片付け試験', discordUserId: owner, discordThreadId: 'old-thread', discordChannelId: 'old-parent',
        discordSheet: { schemaVersion: 1, publicationId, publicationState: 'guide', bindingGeneration: 1,
          binding: { guildId: 'guild', threadId: 'old-thread', parentId: 'old-parent' },
          viewMessage: { state: 'delivered', opId: 'posted', messageId: '101' }, controlDelivery: { state: 'sending', opId: 'unconfirmed' } } })
      const cleanup = characterModel.db.collection('character_publication_cleanup')
      expect(await characterRepository.removeForOwner(characterId, 'another-owner')).toBeNull()
      const remove = () => entry === 'owner' ? characterRepository.removeForOwner(characterId, owner) :
        entry === 'internal' ? characterRepository.remove(characterId) : characterRepository.removeByChannelId('old-parent')
      if (process.env.TEST_MONGO_REPLICA_SET === '1') {
        await remove()
        expect(await characterModel.exists({ characterId })).toBeNull()
        expect(await cleanup.findOne({ characterId })).toMatchObject({ characterId, owner, publicationId,
          binding: { threadId: 'old-thread', parentId: 'old-parent' }, view: { state: 'reserved', messageId: '101' },
          control: { state: 'uncertain', predecessorOpId: 'unconfirmed' } })
      } else {
        await expect(remove()).rejects.toThrow()
        expect(await characterModel.exists({ characterId })).toBeTruthy()
        expect(await cleanup.countDocuments({ characterId })).toBe(0)
      }
    })
    const replicaTest = process.env.TEST_MONGO_REPLICA_SET === '1' ? it : it.skip
    replicaTest.each(['waiting','late-429','uncertain','late-success','late-403'] as const)('判定受付後のキャラ削除は%sの証拠を引き継ぎ、親への待機を再開しない', async condition => {
      const characterId = uuidv4(), publicationId = uuidv4().replace(/-/g, '').slice(0,22), owner = authenticatedUser.discordUserId
      const interactionId = ((BigInt(Date.now()) - 1420070400000n) << 22n).toString()
      const result = { total: 7, details: '2D6 ＞ 7' }, retryAt = new Date(Date.now() - 100)
      await characterModel.create({ characterId, characterName: '判定中', discordUserId: owner,
        discordSheet: { schemaVersion: 1, publicationId, publicationState: 'unpublished', viewMessage: { state: 'none' }, controlDelivery: { state: 'none' } } })
      const repo = new SplitRollRepository(characterModel)
      const rows = characterModel.db.collection<import('./repositories/split-roll.repository').SplitRollRecord>('character_split_rolls')
      await rows.insertOne({ _id: interactionId, characterId, publicationId, actorId: 'guest', parentId: 'parent', threadId: 'thread',
        createdAt: new Date(), attemptId: uuidv4(), notation: '2d6', label: '剣', state: 'rolled', result,
        ...(condition === 'waiting' && { delivery: 'waiting', attempts: 1, retryAt }), ...(condition === 'uncertain' && { delivery: 'uncertain' }) })
      const before = (await repo.find(interactionId))!
      await characterRepository.removeForOwner(characterId, owner)
      if (condition === 'late-429') await repo.delivery(interactionId, 'waiting', 1, undefined, retryAt)
      if (condition === 'late-success') await repo.delivery(interactionId, 'delivered', 1, '99')
      if (condition === 'late-403') await repo.delivery(interactionId, 'failed', 1)
      expect(await repo.claimWaiting(before)).toBe(false)
      const expected = condition === 'uncertain' ? 'uncertain' : condition === 'late-success' ? 'delivered' : 'failed'
      expect(await repo.find(interactionId)).toMatchObject({ delivery: expected, result, ...(condition === 'late-success' && { messageId: '99' }) })
      const roll = jest.fn(), http = jest.spyOn(global, 'fetch').mockImplementation(async () => { throw new Error('unexpected parent POST') })
      const history = module.get(DiceRollService)
      const worker = new SplitRollService(repo, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, history, module.get(SplitMessageTransport))
      try {
        worker.onApplicationBootstrap()
        await worker.onModuleDestroy()
        expect(await history.findSplitRoll(interactionId)).toMatchObject({ result: 7, characterId, userId: 'guest', discordChannelId: 'parent' })
        const response = await worker.previous(interactionId, 'guest', publicationId, 'thread', 'parent')
        expect(response).toContain(expected === 'uncertain' ? '送達は未確認' : expected === 'failed' ? '送れませんでした' : '送りました')
        expect(roll).not.toHaveBeenCalled()
        expect(http).not.toHaveBeenCalled()
      } finally { http.mockRestore() }
    })

    replicaTest('削除後に判明した案内IDへ停止編集し、最後の私有PNGと未完ダイスの引継ぎ確認まで記録を保持する', async () => {
      const characterId = uuidv4(), publicationId = uuidv4().replace(/-/g, '').slice(0, 22), owner = authenticatedUser.discordUserId
      const snapshotId = uuidv4(), attemptId = uuidv4(), root = await mkdtemp(join(tmpdir(), 'cleanup-fixture-'))
      const previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      const ctx = { state: 'sending', opId: 'original-post' }
      const diceId = uuidv4()
      await characterModel.create({ characterId, characterName: '移管', discordUserId: owner, discordThreadId: 'old-thread',
        discordSheet: { schemaVersion: 1, publicationId, publicationState: 'guide', bindingGeneration: 3,
          binding: { guildId: 'guild', threadId: 'old-thread', parentId: 'parent' }, viewMessage: ctx, controlDelivery: { state: 'none' },
          pendingRolls: [{ _id: diceId, characterId, publicationId, actorId: 'guest', threadId: 'old-thread', parentId: 'parent', state: 'accepted',
            attemptId: uuidv4(), label: '判定', notation: '2d6', createdAt: new Date() }] } })
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      await snapshots.insertOne({ characterId, snapshotId, attemptId, state: 'rendering', owner, previewState: 'current' })
      await mkdir(join(root, snapshotId, attemptId), { recursive: true })
      await writeFile(join(root, snapshotId, attemptId, '1.png.tmp'), 'partial-png')
      const jobs = characterModel.db.collection('character_publication_cleanup')
      const fetch = jest.spyOn(global, 'fetch').mockImplementation(async (url, opt) => new Response(JSON.stringify({
        id: String(url).split('/').pop(), channel_id: 'old-thread', ...JSON.parse(String(opt?.body)) })))
      try {
        await characterRepository.removeForOwner(characterId, owner)
        expect(await snapshots.findOne({ snapshotId })).toMatchObject({ cleanupPublicationId: publicationId, previewState: 'replaced' })
        expect(await module.get(CharacterPreviewRepository).finishAttempt(snapshotId, attemptId, { pages: [], diagnostics: [] })).toBe(false)
        const worker = new SplitCleanupWorker(characterRepository, module.get(SplitMessageTransport), module.get(PreviewRenderService), module.get(RebindTargetService))
        await worker.run(characterId)
        expect(fetch).not.toHaveBeenCalled()
        expect(await jobs.findOne({ characterId })).toBeTruthy()
        await characterRepository.finishGuideSide(characterId, 3, 'viewMessage', ctx.opId, { state: 'delivered', opId: ctx.opId, messageId: '987' })
        fetch.mockRejectedValueOnce(new Error('停止PATCHの応答を喪失'))
        await worker.run(characterId)
        expect(fetch.mock.calls.map(([url, opts]) => [String(url), opts?.method])).toEqual([['https://discord.com/api/v10/channels/old-thread/messages/987', 'PATCH']])
        expect((await jobs.findOne({ characterId }))?.view.state).toBe('uncertain')
        fetch.mockResolvedValueOnce(new Response(JSON.stringify({ id: '987', channel_id: 'old-thread', author: { id: 'test', bot: true },
          content: 'このキャラクターのDiscord掲載は停止しました。', attachments: [], components: [], embeds: [] })))
        await worker.run(characterId)
        expect((await jobs.findOne({ characterId }))?.view.state).toBe('confirmed')
        expect(fetch.mock.calls.map(([, options]) => options?.method ?? 'GET')).toEqual(['PATCH', 'GET'])
        await expect(readFile(join(root, snapshotId, attemptId, '1.png.tmp'))).rejects.toMatchObject({ code: 'ENOENT' })
        expect(await jobs.findOne({ characterId })).toBeTruthy()
        const rolls = characterModel.db.collection<{ _id: string; state: string }>('character_split_rolls')
        expect(await rolls.findOne({ _id: diceId })).toMatchObject({ state: 'accepted', publicationId })
        await rolls.updateOne({ _id: diceId }, { $set: { state: 'unknown' } })
        await worker.run(characterId)
        expect(await jobs.countDocuments({ characterId })).toBe(0)
        expect(fetch).toHaveBeenCalledTimes(2)
      } finally {
        fetch.mockRestore()
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    })
    it('外部投稿・予約・私有資産のない下書きはtransactionなしで削除できる', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '下書き', discordUserId: owner, discordChannelId: 'draft-parent',
        discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', publicationState: 'unpublished', draftSettings: {},
          viewMessage: { state: 'none' }, controlDelivery: { state: 'none' }, nextSnapshotNumber: 1 } })
      await request(app.getHttpServer()).delete('/character/' + characterId).expect(200)
      expect(await characterModel.db.collection('character_publication_cleanup').countDocuments({ characterId })).toBe(0)
    })
  })

  describe('Character Creation', () => {
    const replicaTest = process.env.TEST_MONGO_REPLICA_SET === '1' ? it : it.skip
    it.each(['normal', 'missed-initialization', 'lost-view', 'refused-view'])('/create-character-threadからの初回案内を復旧する %s', async condition => {
      const http = request(app.getHttpServer()), owner = authenticatedUser.discordUserId, characterId = uuidv4(), oldId = uuidv4()
      await characterModel.create({ characterId, characterName: '新しい案内', discordUserId: owner,
        sheet: { templateId: 'guide', templateVersion: '1', revision: 1, values: { hp: 19 } },
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'unpublished', bindingGeneration: 0,
          publicationVersion: 0, operationFenceVersion: 0, actionGeneration: 0, viewMessage: { state: 'none' }, controlDelivery: { state: 'none' } } })
      await characterModel.create({ characterId: oldId, characterName: '旧データ', discordUserId: owner })
      const transport = module.get(SplitMessageTransport), publications = module.get(SplitPublicationDelivery)
      const startWorker = () => new SplitGuideWorker(characterRepository, transport, module.get(AppConfigService), publications, typedEventService,
        new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      let worker = startWorker()
      const manager = { createCharacterThread: jest.fn().mockResolvedValue({ success: true, threadId: '33' }) }
      const orchestrator = new ThreadOrchestratorService(manager as never, {} as never, {} as never, characterService, worker)
      const listener = orchestrator.handleThreadCreateRequest.bind(orchestrator)
      typedEventService.on('discord.thread.create.requested', listener)
      const command = new CharacterThreadService(characterService, typedEventService), selection = new CharacterThreadSelectService(typedEventService, characterService)
      const common = { user: { id: owner }, guild: { id: '1' }, channel: { id: '2' } }
      const menu = { ...common, commandName: 'create-character-thread', isChatInputCommand: () => true, deferReply: jest.fn(), editReply: jest.fn() }
      const choose = { ...common, id: 'selection', customId: 'character-thread-create-select', isStringSelectMenu: () => true,
        values: [] as string[], deferUpdate: jest.fn(), editReply: jest.fn() }
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      type Post = { id: string; embeds: { footer: { text: string } }[]; components: { components: { url: string }[] }[] }
      const posts = new Map<string, Post>(), writes: string[] = []
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const method = init?.method ?? 'GET', path = new URL(String(url)).pathname
        expect(path).toContain('/channels/33/messages')
        if (method === 'GET') return Response.json(posts.get(path.split('/').pop()!))
        const payload = JSON.parse(String(init?.body)), isView = payload.embeds[0].description.includes('シート画像は未投稿')
        const id = method === 'POST' ? (isView ? '101' : '102') : path.split('/').pop()!
        writes.push(method + ' ' + id)
        if (condition === 'refused-view' && id === '101') return Response.json({ code: 50013 }, { status: 403 })
        const post = { ...payload, id, channel_id: '33', author: { id: 'test', bot: true } }
        posts.set(id, post)
        if (condition === 'lost-view' && method === 'POST' && id === '101') throw new TypeError('response lost')
        return Response.json(post)
      })
      const lost = condition === 'missed-initialization'
      const reserve = jest.spyOn(characterRepository, 'reserveSplitGuide')
      const wake = jest.spyOn(worker, 'wake')
      if (lost) { reserve.mockResolvedValueOnce(false); wake.mockResolvedValueOnce(undefined) }
      try {
        await command.execute(menu as never)
        const builder = menu.editReply.mock.calls[0][0].components[0].addComponents.mock.calls[0][0]
        const options = builder.addOptions.mock.calls[0][0]
        choose.customId = builder.setCustomId.mock.calls[0][0]
        expect(options.map((o: { value: string }) => o.value)).toEqual(['split:' + characterId])
        expect(menu.deferReply).toHaveBeenCalledTimes(1)
        choose.values = [options[0].value]
        await selection.execute(choose as never)
        await worker.settleActive(characterId)
        expect(choose.deferUpdate).toHaveBeenCalledTimes(1)
        expect(manager.createCharacterThread).toHaveBeenCalledTimes(1)
        if (lost) {
          expect(await source()).toMatchObject({ publicationVersion: 0, pendingInitialization: { interactionId: 'selection' } })
          expect(writes).toEqual([])
        }
        await worker.onModuleDestroy()
        worker = startWorker()
        await worker.onApplicationBootstrap()
        const deadline = Date.now() + 5000
        while ((await source())?.controlDelivery.state !== 'delivered' && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        await worker.settleActive(characterId)
        await worker.onModuleDestroy()
        worker = startWorker()
        expect((await source())?.publicationVersion).toBe(1)
        expect(await characterService.recordSplitThread(characterId, owner,
          { interactionId: 'selection', generation: 0, guildId: '1', parentId: '2', threadId: '33' })).toBe(false)
        if (condition === 'lost-view') {
          expect((await source())?.viewMessage.state).toBe('uncertain')
          const events = new SplitThreadEvents({ getClient: () => ({ user: { id: 'test' } }) } as never, module.get(CharacterPublicationRepository),
            transport, worker, module.get(RebindTargetService))
          const event = { guild_id: '1', channel_id: '33', id: '101', author: { id: 'test', bot: true }, embeds: posts.get('101')!.embeds }
          await events.messageCreated(event)
          await events.messageCreated(event)
        }
        await worker.deliver(characterId, owner)
        const result = (await http.get('/characters/' + characterId + '/discord-sheet').expect(200)).body.data
        expect(result).toMatchObject({ publicationState: 'guide', expectedPublicationVersion: 1, threadId: '33', controlDelivery: { state: 'delivered', messageId: '102' } })
        expect((await source())?.effectivePanelRefs ?? []).toEqual([])
        expect(writes.filter(w => w.startsWith('POST'))).toEqual(['POST 101', 'POST 102'])
        if (condition === 'refused-view') expect(result.viewMessage).toMatchObject({ state: 'none', reason: 'discord-403' })
        else {
          expect(result.viewMessage).toMatchObject({ state: 'delivered', messageId: '101' })
          expect(posts.get('101')?.components[0].components.map(b => b.url)).toContain('https://discord.com/channels/1/33/102')
          expect(posts.get('102')?.components[0].components.map(b => b.url)).toContain('https://discord.com/channels/1/33/101')
        }
        const settled = [...writes]
        await worker.deliver(characterId, owner)
        expect(writes).toEqual(settled)
        expect(await characterRepository.findDiscordSheetForOwner(oldId, owner)).toBeNull()
      } finally {
        await worker.onModuleDestroy()
        typedEventService.off('discord.thread.create.requested', listener)
        wire.mockRestore(); reserve.mockRestore(); wake.mockRestore()
      }
    })

    it.each(['withdraw', 'rebind'])('未初期化の案内は別所有者・旧世代と%s先行で投稿されない', async first => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId, http = request(app.getHttpServer())
      await characterModel.create({ characterId, discordUserId: owner, characterName: '初期化前',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'unpublished',
          publicationVersion: 0, operationFenceVersion: 0, bindingGeneration: 0, actionGeneration: 0,
          viewMessage: { state: 'none' }, controlDelivery: { state: 'none' } } })
      const path = '/characters/' + characterId + '/discord-sheet'
      expect(await characterRepository.bindNewSplitThread(characterId, owner, {
        interactionId: 'selection', generation: 0, guildId: '1', parentId: '2', threadId: '33' })).toBe(true)
      const reserve = (actor: string, generation: number) => characterRepository.reserveSplitGuide(characterId, actor, 'selection', generation)
      const source = () => characterRepository.findDiscordSheetForOwner(characterId, owner)
      const original = await source()
      expect(await reserve('other', 0)).toBe(false)
      expect(await reserve(owner, 1)).toBe(false)
      expect(await source()).toEqual(original)
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        let statusUrl: string | undefined
        if (first === 'withdraw') {
          const stamp = Date.now().toString(16).padStart(12, '0')
          const accepted = await http.post(path + '/withdraw').send({ expectedPublicationVersion: 0,
            requestId: stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001' }).expect(202)
          statusUrl = accepted.body.data.statusUrl
          expect((await http.get(accepted.body.data.statusUrl).expect(200)).body.data.state).toBe('accepted')
        } else {
          await characterRepository.selectRebindTarget(characterId, owner, { guildId: '1', parentId: '2', threadId: '44' }, true)
          await http.post(path + '/rebind').send({ expectedBindingGeneration: 0, candidateRef: (await source())!.rebindCandidate!.candidateRef }).expect(202)
        }
        const before = await source()
        expect(before?.pendingInitialization).toBeUndefined()
        expect(await reserve(owner, 0)).toBe(false)
        expect(await source()).toEqual(before)
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        if (statusUrl) expect((await http.get(statusUrl).expect(200)).body.data.state).toBe('delivered')
        const after = await source()
        expect(after).toMatchObject({ publicationState: first === 'withdraw' ? 'withdrawn' : 'unpublished',
          binding: { threadId: first === 'withdraw' ? '33' : '44' } })
        expect(await reserve(owner, after!.bindingGeneration)).toBe(false)
        expect(await source()).toEqual(after)
        expect((await characterRepository.guideWorkCandidates()).map(c => c.characterId)).not.toContain(characterId)
        expect(wire).not.toHaveBeenCalled()
      } finally { wire.mockRestore() }
    })

    it.each(['present', 'missing'])('案内リンク編集が403の後は元のIDの%sを確認してから再開する', async actual => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, discordUserId: owner, characterName: '残りのリンク', discordThreadId: '33',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0,22), publicationState: 'guide',
          publicationVersion: 1, operationFenceVersion: 1, bindingGeneration: 0, actionGeneration: 0, binding: { guildId: '1', parentId: '2', threadId: '33' },
          viewMessage: { state: 'delivered', opId: 'view', messageId: '101', linkedMessageId: '102' },
          controlDelivery: { state: 'delivered', opId: 'control', messageId: '102' } } })
      const http = request(app.getHttpServer()), get = async () => (await http.get('/characters/' + characterId + '/discord-sheet').expect(200)).body.data
      const permissions = module.get(RebindTargetService), transport = module.get(SplitMessageTransport)
      const guide = new SplitGuideWorker(characterRepository, transport, module.get(AppConfigService), module.get(SplitPublicationDelivery),
        typedEventService, new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      const history = jest.mocked(permissions.canReadHistory), edit = jest.mocked(permissions.canEditInThread)
      const ops: string[] = []
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        expect(new URL(String(url)).pathname).toMatch(/channels\/33\/messages\/102$/)
        ops.push(init?.method ?? 'GET')
        if (ops.length === 1) return Response.json({ code: 50013 }, { status: 403 })
        if (actual === 'missing') return Response.json({ code: 10008 }, { status: 404 })
        return Response.json({ id: '102', channel_id: '33', author: { id: 'test', bot: true } })
      })
      try {
        await guide.deliver(characterId, owner)
        expect((await get()).controlDelivery).toMatchObject({ state: 'blocked', reason: 'discord-403', messageId: '102' })
        await guide.deliver(characterId, owner)
        expect(ops).toEqual(['PATCH'])
        edit.mockResolvedValue(true)
        if (actual === 'missing') {
          await guide.deliver(characterId, owner)
          expect((await get()).controlDelivery.state).toBe('blocked')
          expect(ops).toEqual(['PATCH', 'GET'])
        }
        history.mockResolvedValue(true)
        await guide.deliver(characterId, owner)
        await guide.deliver(characterId, owner)
        expect(ops).toEqual(actual === 'present' ? ['PATCH','GET','PATCH'] : ['PATCH','GET','GET'])
        const status = await get()
        expect(status.controlDelivery).toMatchObject(actual === 'present' ? { state: 'delivered', messageId: '102' } : { state: 'missing', missingGeneration: 2 })
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.actionGeneration).toBe(actual === 'present' ? 0 : 1)
        expect(status.expectedPublicationVersion).toBe(actual === 'present' ? 1 : 2)
      } finally {
        history.mockResolvedValue(false); edit.mockResolvedValue(false); wire.mockRestore(); await guide.onModuleDestroy()
      }
    })

    it('初回案内のリンク編集中も停止を受け付け、同じ投稿への停止編集は先行応答を待つ', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, discordUserId: owner, characterName: '案内の停止', discordThreadId: '33',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'guide',
          publicationVersion: 1, operationFenceVersion: 1, bindingGeneration: 0, binding: { guildId: '1', parentId: '2', threadId: '33' },
          viewMessage: { state: 'delivered', opId: 'first-view', messageId: '101' },
          controlDelivery: { state: 'delivered', opId: 'first-control', messageId: '102', linkedMessageId: '101' } } })
      const transport = module.get(SplitMessageTransport), delivery = module.get(SplitPublicationDelivery)
      const guide = new SplitGuideWorker(characterRepository, transport, module.get(AppConfigService), delivery, typedEventService,
        new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      let started!: () => void, release!: () => void
      const editing = new Promise<void>(resolve => { started = resolve }), wait = new Promise<void>(resolve => { release = resolve })
      const applied: string[] = []
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        const id = new URL(String(url)).pathname.split('/').pop(), body = JSON.parse(String(init?.body))
        const isLink = body.components.length > 0
        if (isLink) { started(); await wait }
        applied.push((isLink ? 'link ' : 'stop ') + id)
        return Response.json({ ...body, id, channel_id: '33' })
      })
      const run = guide.deliver(characterId, owner)
      try {
        await editing
        const prefix = Date.now().toString(16).padStart(12, '0'), requestId = prefix.slice(0, 8) + '-' + prefix.slice(8) + '-7000-8000-000000000001'
        await request(app.getHttpServer()).post('/characters/' + characterId + '/discord-sheet/withdraw')
          .send({ expectedPublicationVersion: 1, requestId }).expect(202)
        await delivery.deliver(characterId, owner)
        expect(applied).toEqual(['stop 102'])
        release()
        await run
        await delivery.deliver(characterId, owner)
        expect(applied).toEqual(['stop 102', 'link 101', 'stop 101'])
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.publicationState).toBe('withdrawn')
      } finally { release(); await run; wire.mockRestore(); await guide.onModuleDestroy() }
    })

    replicaTest('通常のテンプレート保存・公開、Web新規作成、初回紐付けから私有PNGを取得する', async () => {
      const http = request(app.getHttpServer()), owner = authenticatedUser.discordUserId
      const template = (await http.post('/sheet-templates').send({ name: '小さなシート', schemaVersion: 3, version: '1.0.0', visibility: 'public',
        layouts: [{ id: 'reading', name: '閲覧用', base: { pattern: '02' } }], defaultLayoutId: 'reading',
        sections: [{ id: 'main', label: '基本', fields: [{ id: 'hp', uid: 'uid-hp', label: '体力', type: 'scalar', valueType: 'number' }] }]
      }).expect(201)).body
      await http.post('/sheet-templates/' + template.templateId + '/publish').expect(200)
      const created = await http.post('/character/from-template').send({ characterName: '新規のルカ', templateId: template.templateId,
        templateVersion: '1.0.0', values: { 'uid-hp': 10 } }).expect(201)
      const characterId = created.body.data.characterId
      expect((await characterRepository.threadCreationChoices(owner)).map(choice => choice.characterId)).toContain(characterId)
      const binding = { interactionId: 'selection', generation: 0, guildId: 'guild', parentId: 'parent', threadId: 'thread' }
      expect(await characterService.recordSplitThread(characterId, owner, binding)).toBe(true)
      expect(await characterService.recordSplitThread(characterId, owner, binding)).toBe(false)
      expect(await characterModel.findOne({ characterId }).lean()).toMatchObject({ discordChannelId: 'parent', discordThreadId: 'thread' })
      const path = '/characters/' + characterId + '/discord-sheet'
      const saved = await http.put(path + '/draft').send({ baseSettingsRevision: 0, settings: {
        layoutId: 'reading', imageOutputRefs: [{ uid: 'uid-hp' }], panelPaletteRefs: [] } }).expect(200)
      const root = await mkdtemp(join(tmpdir(), 'sheet-entrypoint-')), previous = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      try {
        const time = Date.now().toString(16).padStart(12, '0')
        const requestId = time.slice(0, 8) + '-' + time.slice(8) + '-7000-8000-000000000001'
        const accepted = await http.post(path + '/previews').send({ requestId, settingsRevision: saved.body.data.settingsRevision }).expect(202)
        let status = (await http.get(accepted.body.data.statusUrl).expect(200)).body.data
        const deadline = Date.now() + 10_000
        while (['queued', 'rendering'].includes(status.state) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50))
          status = (await http.get(accepted.body.data.statusUrl).expect(200)).body.data
        }
        expect(status.state).toBe('ready')
        const preview = (await http.get(status.previewUrl).expect(200)).body.data
        expect(preview).toMatchObject({ snapshotNumber: 1, parentId: 'parent', threadId: 'thread' })
        const png = await http.get(preview.pages[0].url).expect(200)
        expect(png.body.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')

        const approval = { requestId: requestId.slice(0, -1) + '2', settingsRevision: saved.body.data.settingsRevision,
          snapshotId: preview.snapshotId, sourceToken: preview.sourceToken }
        const repo = module.get(CharacterPublicationRepository)
        const guide = (await characterRepository.findDiscordSheetForOwner(characterId, owner))!
        await http.post(path + '/apply').send(approval).expect(409)
        expect((await repo.byId(characterId, approval.requestId))?.state).toBe('rejected')
        expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({
          publicationVersion: guide.publicationVersion, viewMessage: guide.viewMessage, controlDelivery: guide.controlDelivery
        })
        const transport = module.get(SplitMessageTransport), renderer = module.get(PreviewRenderService)
        const delivery = module.get(SplitPublicationDelivery)
        const guides = new SplitGuideWorker(characterRepository, transport, module.get(AppConfigService), delivery, typedEventService,
          new SplitCleanupWorker(characterRepository, transport, renderer, module.get(RebindTargetService)))
        const sent: string[] = []
        const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
          const method = options?.method ?? 'GET'
          sent.push(method)
          const id = method === 'POST' ? String(110 + sent.length) : String(url).split('/').pop()
          return new Response(JSON.stringify({ id, channel_id: 'thread' }))
        })
        try {
          await guides.deliver(characterId, owner)
          expect(sent).toEqual(['POST','POST','PATCH'])
          wire.mockClear()
          const applyId = requestId.slice(0, -1) + '3', secondId = requestId.slice(0, -1) + '4'
          const accept = repo.acceptApply.bind(repo)
          const queued = jest.spyOn(renderer, 'wake').mockImplementation(() => undefined)
          const cas = jest.spyOn(repo, 'acceptApply').mockImplementationOnce(async (row, source, transition) => {
            expect((await repo.byId(characterId, applyId))?.state).toBe('checking')
            const next = await http.post(path + '/previews').send({ requestId: secondId, settingsRevision: approval.settingsRevision }).expect(202)
            expect((await http.get(next.body.data.statusUrl).expect(200)).body.data.state).toBe('queued')
            return accept(row, source, transition)
          })
          try {
            await http.post(path + '/apply').send({ ...approval, requestId: applyId }).expect(409)
            expect(cas).toHaveBeenCalledTimes(1)
            expect((await repo.byId(characterId, applyId))?.state).toBe('rejected')
            await http.get(preview.pages[0].url).expect(410)
            const current = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            expect(current).toMatchObject({ publicationState: 'guide', publicationVersion: guide.publicationVersion, currentPreview: { generation: 2 } })
            expect(current?.currentPreview?.snapshotId).not.toBe(preview.snapshotId)
            expect(current?.transition).toBeUndefined()
            await delivery.deliver(characterId, owner)
            expect(wire).not.toHaveBeenCalled()
          } finally { cas.mockRestore(); queued.mockRestore() }
        } finally { wire.mockRestore() }
      } finally {
        if (previous === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previous
        await rm(root, { recursive: true, force: true })
      }
    })
    async function verifyInFlightPlacementEdit(characterId: string, templateId: string,
      revision: Awaited<ReturnType<PdfStorageRepository['putRevision']>>) {
      const http = request(app.getHttpServer()), path = '/characters/' + characterId + '/discord-sheet'
      const route = '/sheet-templates/' + templateId, previews = module.get(CharacterPreviewRepository)
      const stamp = Date.now().toString(16).padStart(12, '0')
      const id = (n: number) => stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-' + String(n).padStart(12, '0')
      const start = (n: number) => http.post(path + '/previews').send({ requestId: id(n), settingsRevision: 1 }).expect(202)
      const claim = previews.claimNext.bind(previews)
      const jobs: NonNullable<Awaited<ReturnType<typeof claim>>>[] = []
      let started!: () => void, release!: () => void
      const rendering = new Promise<void>(resolve => { started = resolve }), hold = new Promise<void>(resolve => { release = resolve })
      const paused = jest.spyOn(previews, 'claimNext').mockImplementation(async () => {
        const job = await claim()
        if (job?.renderInput) {
          jobs.push(job)
          if (jobs.length === 1) { started(); await hold }
        }
        return job
      })
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        const first = await start(1)
        await rendering
        const job = jobs[0], url = path + '/previews/' + job.snapshotId
        expect((await http.get(first.body.data.statusUrl).expect(200)).body.data.state).toBe('rendering')
        await http.get(url + '/pages/1').expect(404)
        const input = job.renderInput!
        expect(input.document).toMatchObject({ kind: 'pdf', overlays: [{ pageIndex: 0, text: '-2', rect: revision.placements[0].rect }] })
        const moved = (await http.post(route + '/pdf-layout-revisions').send({ requestId: uuidv4(), draft: {
          assetId: revision.assetId, basePdfRevisionId: revision.pdfRevisionId, schemaVersion: 1, coordinateSpace: 'page-view-v1',
          nextPlacementNumber: revision.nextPlacementNumber, ignoredWidgetIds: [], placements: [{ ...revision.placements[0], pageIndex: 3 }]
        } }).expect(201)).body.data
        const current = (await module.get(CharacterSheetTemplateRepository).findById(templateId))!
        await http.patch(route + '/layouts').send({ draftRevision: current.draftRevision, defaultLayoutId: 'card',
          layouts: [{ id: 'card', name: 'PDFの原本', base: { pattern: 'pdf', pdfRevisionId: moved.pdfRevisionId } }] }).expect(200)
        release()
        expect((await settledPreview(first.body.data.statusUrl)).state).toBe('ready')
        const original = (await http.get(url).expect(200)).body.data
        const header = { characterName: input.characterName, layoutName: input.layoutName, snapshotNumber: job.snapshotNumber,
          snapshotId: job.snapshotId, createdAt: job.createdAt.toISOString() }
        const runner = `import { renderSheet } from './render.mjs'; import { readFile } from 'node:fs/promises';
          const [header, doc] = process.argv.slice(1).map(arg => JSON.parse(arg));
          const pdf = await readFile('fixtures/geometry.pdf');
          const output = await renderSheet(header, doc, undefined, pdf); console.log(JSON.stringify(output.pages.map(p => p.sha256)))`
        const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify(header), JSON.stringify(input.document)],
          { cwd: join(require.resolve('@trpg/sheet-image-worker/entry'), '..'), timeout: 30_000 })
        const actual = await Promise.all(original.pages.map(async (page: { url: string }) =>
          createHash('sha256').update((await http.get(page.url).expect(200).expect('Content-Type', /image\/png/)).body).digest('hex')))
        expect(actual).toEqual(JSON.parse(stdout))
        await http.post(path + '/apply').send({ requestId: id(2), snapshotId: job.snapshotId, sourceToken: original.sourceToken, settingsRevision: 1 }).expect(409)
        expect((await http.get(path).expect(200)).body.data.publicationState).toBe('guide')
        const second = await start(3)
        const next = await settledPreview(second.body.data.statusUrl)
        expect(next.state).toBe('ready')
        expect(jobs[1].renderInput!.document).toMatchObject({ kind: 'pdf', overlays: [{ pageIndex: 3, text: '-2' }] })
        const changed = (await http.get(next.previewUrl).expect(200)).body.data
        expect(changed.snapshotNumber).toBe(2)
        expect(changed.sourceToken).not.toBe(original.sourceToken)
        await http.get(url + '/pages/1').expect(410)
        expect(wire).not.toHaveBeenCalled()
      } finally { release(); paused.mockRestore(); wire.mockRestore() }
    }

    replicaTest.each(['card', 'pdf', 'pdf-edit'])('%sのpreview受付から所有者のPNGまで実Chromiumで到達する', async kind => {
      const owner = authenticatedUser.discordUserId
      const characterId = uuidv4(), templateId = uuidv4()
      const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
      await templates.collection.insertOne({ templateId, authorDiscordUserId: owner, version: '1.0.0', status: 'published',
        schemaVersion: 3, draftRevision: 1, name: '試験用', settings: { rounding: 'floor' }, tables: [], layouts: [{ id: 'card', name: '基本', base: { pattern: '02' } }],
        sections: [{ id: 'main', label: '能力', fields: [{ type: 'scalar', id: 'hp', uid: 'hp', label: '体力', valueType: 'number' }] }] })
      await characterModel.create({ characterId, characterName: 'ルカ', discordUserId: owner, discordChannelId: 'parent', discordThreadId: 'thread',
        sheet: { templateId, templateVersion: '1.0.0', revision: 7, values: { hp: -2 } },
        palette: [
          { key: 'hp', fieldRef: { uid: 'hp' }, kind: 'resource', label: '残り体力', group: '戦闘', deltas: [-1, 1] },
          { key: 'secret', fieldRef: { uid: 'secret' }, kind: 'roll', label: '未許可の判定名', group: '隠し', notation: '1d6' }
        ],
        discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', bindingGeneration: 1, settingsRevision: 1,
          publicationVersion: 2, operationFenceVersion: 2, actionGeneration: 0, publicationState: 'guide',
          binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' },
          viewMessage: { state: 'delivered', opId: 'guide-image', messageId: '11' },
          controlDelivery: { state: 'delivered', opId: 'guide-panel', messageId: '12' },
          nextSnapshotNumber: 1, draftSettings: { layoutId: 'card', imageOutputRefs: [{ uid: 'hp' }], panelPaletteRefs: [{ key: 'hp', fieldRef: { uid: 'hp' } }] } } })
      const root = await mkdtemp(join(tmpdir(), 'sheet-live-render-'))
      const previousRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      try {
        if (kind !== 'card') {
          const storage = module.get(PdfStorageRepository)
          const bytes = await readFile(require.resolve('@trpg/sheet-image-worker/entry').replace(/entry\.mjs$/, 'fixtures/geometry.pdf'))
          const pages = ([0, 90, 180, 270] as const).map((rotation, index) => ({
            rotation, pageIndex: index, widthAtScale1: [600, 1440, 540, 720][index], heightAtScale1: [800,1080,720,540][index],
            cropBox: (index === 0 ? [0,0,600,800] : [30,40,570,760]) as [number,number,number,number], userUnit: index === 1 ? 2 : 1
          }))
          const asset = await storage.putAsset(owner, templateId, uuidv4(), bytes, { pages, widgets: [], detectorVersion: 'fixture' })
          const revision = await storage.putRevision(owner, templateId, uuidv4(), {
            assetId: asset.assetId, basePdfRevisionId: null, schemaVersion: 1, coordinateSpace: 'page-view-v1',
            nextPlacementNumber: 2, ignoredWidgetIds: [], placements: [{ placementId: 'hp', number: 1, pageIndex: 0,
              rect: { x: 100000, y: 300000, width: 200000, height: 50000 }, source: { kind: 'manual' },
              binding: { kind: 'field', fieldUid: 'hp', expectedType: 'scalar:number' },
              appearance: { kind: 'text', fontSizeAtScale1: 14, minFontSizeAtScale1: 10, multiline: false, align: 'left', overflow: 'shrink' } }]
          })
          await templates.updateOne({ templateId }, { $set: { layouts: [{ id: 'card', name: 'PDFの原本', base: { pattern: 'pdf', pdfRevisionId: revision.pdfRevisionId } }] } })
          const web = request(app.getHttpServer()), route = '/sheet-templates/' + templateId
          expect((await web.get(route + '/pdf-layout-revisions/' + revision.pdfRevisionId).expect(200)).body.data.assetId).toBe(asset.assetId)
          expect((await web.get(route + '/pdf-assets/' + asset.assetId + '/metadata').expect(200)).body.data.sha256).toBe(asset.sha256)
          const pdfResponse = await web.get(route + '/pdf-assets/' + asset.assetId).expect(200)
          expect(pdfResponse.headers['cache-control']).toBe('private, no-store')
          expect(pdfResponse.body).toEqual(bytes)
          const otherTemplate = uuidv4()
          await templates.collection.insertOne({ templateId: otherTemplate, version: '1.0.0', authorDiscordUserId: 'another-owner' })
          await web.get('/sheet-templates/' + otherTemplate + '/pdf-assets/' + asset.assetId).expect(403)
          if (kind === 'pdf') {
            const sibling = (await web.post('/sheet-templates').send({ name: '別のテンプレート', schemaVersion: 3, version: '1.0.0',
              layouts: [{ id: 'card', name: 'カード', base: { pattern: '02' } }], defaultLayoutId: 'card' }).expect(201)).body
            const wrongRoute = '/sheet-templates/' + sibling.templateId
            const pdfPaths = ['/pdf-assets/' + asset.assetId, '/pdf-assets/' + asset.assetId + '/metadata', '/pdf-layout-revisions/' + revision.pdfRevisionId]
            const pdfRows = () => Promise.all(['pdf_assets', 'pdf_layout_revisions', 'pdf_storage_requests'].map(name =>
              characterModel.db.collection(name).countDocuments()))
            const before = await pdfRows()
            for (const endpoint of pdfPaths) {
              const wrong = await web.get(wrongRoute + endpoint).expect(404)
              expect(wrong.headers['content-type']).not.toMatch(/application\/pdf/)
              expect(wrong.body.data).toBeUndefined()
            }
            const jwt = new JwtService({ secret: 'synthetic-local-pdf-ownership-test' })
            requestGuard = new JwtAuthGuard(new JwtTokenService(jwt))
            const otherToken = 'Bearer ' + jwt.sign({ discordUserId: 'another-owner', username: 'fixture other owner' })
            try {
              for (const endpoint of pdfPaths) {
                const forbidden = await web.get(route + endpoint).set('Authorization', otherToken).expect(403)
                await web.get(route + endpoint).expect(401)
                expect(forbidden.headers['content-type']).not.toMatch(/application\/pdf/)
                expect(forbidden.body.data).toBeUndefined()
              }
            } finally { requestGuard = undefined }
            await web.post(wrongRoute + '/pdf-layout-revisions').send({ requestId: uuidv4(), draft: {
              assetId: asset.assetId, basePdfRevisionId: null, schemaVersion: 1, coordinateSpace: 'page-view-v1',
              nextPlacementNumber: revision.nextPlacementNumber, ignoredWidgetIds: [], placements: revision.placements
            } }).expect(404)
            const prior = await templates.findOne({ templateId: sibling.templateId }).lean().exec()
            await web.patch(wrongRoute + '/layouts').send({ draftRevision: prior!.draftRevision, defaultLayoutId: 'card',
              layouts: [{ id: 'card', name: '別テンプレートの原本', base: { pattern: 'pdf', pdfRevisionId: revision.pdfRevisionId } }]
            }).expect(400)
            expect(await templates.findOne({ templateId: sibling.templateId }).lean().exec()).toEqual(prior)
            expect(await pdfRows()).toEqual(before)
          }
          if (kind === 'pdf-edit') {
            await verifyInFlightPlacementEdit(characterId, templateId, revision)
            return
          }
        }
        const stamp = Date.now().toString(16).padStart(12, '0')
        const requestId = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001'
        const http = request(app.getHttpServer())
        const accepted = await http.post('/characters/' + characterId + '/discord-sheet/previews').send({ requestId, settingsRevision: 1 }).expect(202)
        let status = (await http.get(accepted.body.data.statusUrl).expect(200)).body.data
        const deadline = Date.now() + 10_000
        while (['queued', 'rendering'].includes(status.state) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 100))
          status = (await http.get(accepted.body.data.statusUrl).expect(200)).body.data
        }
        expect(status).toMatchObject({ state: 'ready' })
        const preview = (await http.get(status.previewUrl).expect(200)).body.data
        expect(preview).toMatchObject({ threadId: 'thread', parentId: 'parent', snapshotNumber: 1, sourceToken: expect.stringMatching(/^[0-9a-f]{64}$/) })
        expect(preview).toMatchObject({ requiresPdfBackgroundConfirmation: kind === 'pdf',
          panel: { resources: [{ label: '残り体力', value: '-2' }], pinned: [], groups: [{ label: '戦闘', actions: ['残り体力'] }] } })
        expect(JSON.stringify(preview)).not.toContain('未許可の判定名')
        if (kind === 'pdf') expect(preview.pages.length).toBeGreaterThanOrEqual(4)
        const png = await http.get(preview.pages[0].url).expect(200).expect('Content-Type', /image\/png/)
        expect(png.body.readUInt32BE(16)).toBe(1200)
        if (kind === 'card') {
          const config = module.get(AppConfigService)
          const get = jest.spyOn(config, 'get')
          const original = get.getMockImplementation()!
          get.mockImplementation(key => key === 'sheetImage.browserPath' ? join(root, 'browser-missing') : original(key))
          const newId = requestId.slice(0, -1) + '2'
          const endpoint = '/characters/' + characterId + '/discord-sheet/previews'
          await http.post(endpoint).send({ requestId: newId, settingsRevision: 1 }).expect(503)
          await http.post(endpoint).send({ requestId, settingsRevision: 1 }).expect(202)
          await http.get(preview.pages[0].url).expect(200)
          expect(await characterModel.db.collection('character_publication_requests').countDocuments({ characterId })).toBe(1)
          get.mockImplementation(original)
        }
        const path = '/characters/' + characterId + '/discord-sheet/apply'
        const body = { requestId: requestId.slice(0, -1) + '3', snapshotId: preview.snapshotId, sourceToken: preview.sourceToken, settingsRevision: 1 }
        await characterModel.updateOne({ characterId }, { $inc: { 'sheet.revision': 1 } })
        await http.post(path).send(body).expect(409)
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.publicationState).toBe('guide')
        await characterModel.updateOne({ characterId }, { $inc: { 'sheet.revision': -1 } })
        if (kind === 'pdf') {
          const assets = join(root, 'assets'), offline = join(root, 'offline-assets')
          await rename(assets, offline)
          try {
            await http.post(path).send({ ...body, requestId: requestId.slice(0, -1) + 'c' }).expect(409)
            expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.publicationState).toBe('guide')
          } finally { await rename(offline, assets) }
          const renderer = jest.replaceProperty(imageRendererVersions, 'pdf', 'pdf-upgraded-in-test')
          const outbound = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
          try {
            await http.post(path).send({ ...body, requestId: requestId.slice(0, -1) + 'd' }).expect(409)
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            expect(outbound).not.toHaveBeenCalled()
            expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({
              publicationState: 'guide', publicationVersion: 2, viewMessage: { messageId: '11' }, controlDelivery: { messageId: '12' }
            })
          } finally { outbound.mockRestore(); renderer.restore() }
        }
        const valid = { ...body, requestId: requestId.slice(0, -1) + '4' }
        const [first, second] = await Promise.all([http.post(path).send(valid).expect(202), http.post(path).send(valid).expect(202)])
        expect(second.body.data).toEqual(first.body.data)
        expect((await http.get(first.body.data.statusUrl).expect(200)).body.data).toMatchObject({ kind: 'apply', state: 'accepted' })
        await http.post(path).send({ ...valid, settingsRevision: 9 }).expect(409)
        const publication = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(publication).toMatchObject({ publicationVersion: 3, publicationState: 'applying',
          transition: { requestId: valid.requestId, snapshotId: preview.snapshotId, pages: expect.arrayContaining([{ bytes: png.body.length,
            sha256: createHash('sha256').update(png.body).digest('hex') }]) },
          viewMessage: { messageId: '11' }, controlDelivery: { messageId: '12' } })
        let nextPreview: typeof preview | undefined
        let expectedPng: Buffer = png.body
        if (kind === 'card') {
          await characterModel.updateOne({ characterId }, { $inc: { 'sheet.revision': 1 }, $set: { 'sheet.values.hp': 13 } })
          const newer = await http.post('/characters/' + characterId + '/discord-sheet/previews')
            .send({ requestId: requestId.slice(0, -1) + '5', settingsRevision: 1 }).expect(202)
          await http.get(preview.pages[0].url).expect(410)
          await http.post(path).send({ ...valid, requestId: requestId.slice(0, -1) + '6' }).expect(409)
          const timeout = Date.now() + 12_000
          let current = (await http.get(newer.body.data.statusUrl).expect(200)).body.data
          while (['queued', 'rendering'].includes(current.state) && Date.now() < timeout) {
            await new Promise(resolve => setTimeout(resolve, 100))
            current = (await http.get(newer.body.data.statusUrl).expect(200)).body.data
          }
          expect(current.state).toBe('ready')
          nextPreview = (await http.get(current.previewUrl).expect(200)).body.data
        }
        function responseAttachments(body: RequestInit['body']) {
          if (!(body instanceof FormData)) return []
          return Array.from(body.entries()).flatMap(([key, part], index) => key.startsWith('files[') && typeof part !== 'string' ?
            [{ id: String(5000 + index), filename: part.name, size: part.size }] : [])
        }
        const outbound = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
          const messageId = String(url).split('/').pop()
          expect(options?.method).toBe('PATCH')
          if (messageId === '11') {
            const data = options?.body as FormData
            const file = data.get('files[0]') as Blob
            expect(Buffer.from(await file.arrayBuffer())).toEqual(expectedPng)
            expect(JSON.parse(String(data.get('payload_json'))).attachments).toHaveLength(preview.pages.length)
          } else {
            expect(messageId).toBe('12')
            expect(String(options?.body)).not.toContain('未許可の判定名')
            expect(String(options?.body)).toContain('残り体力')
          }
          return new Response(JSON.stringify({ id: messageId, channel_id: 'thread', attachments: responseAttachments(options?.body) }))
        })
        try {
          await module.get(SplitPublicationDelivery).deliver(characterId, owner)
          const completed = await characterRepository.findDiscordSheetForOwner(characterId, owner)
          expect(completed).toMatchObject({ publicationState: 'published', publicationVersion: 4,
            publishedImage: { snapshotId: preview.snapshotId }, activeSettingsRevision: 1 })
          expect((await http.get(first.body.data.statusUrl).expect(200)).body.data.state).toBe('delivered')
          expect(outbound).toHaveBeenCalledTimes(2)
          const panelSource = await module.get(CharacterPublicationRepository).byPublicationId(completed!.publicationId)
          expect(panelSource).toMatchObject({ discordUserId: owner, discordSheet: { effectivePanelRefs: [{ key: 'hp' }],
            controlDelivery: { state: 'delivered', messageId: '12' } }, sheet: { templateVersion: '1.0.0' } })
          expect(panelSource!.sheet).not.toHaveProperty('values')
          await http.post(path).send(valid).expect(202)
          await module.get(SplitPublicationDelivery).deliver(characterId, owner)
          expect(outbound).toHaveBeenCalledTimes(2)
          if (kind === 'pdf') {
            const metadata = module.get(SplitMetadataWorker), worker = module.get(SplitPublicationDelivery)
            outbound.mockClear()
            await metadata.check(templateId)
            await worker.deliver(characterId, owner)
            expect(outbound).not.toHaveBeenCalled()
            const current = await module.get(CharacterSheetTemplateRepository).findById(templateId)
            const edited = await http.patch('/sheet-templates/' + templateId + '/layouts').send({
              layouts: current!.layouts.map(layout => ({ ...layout, name: '改訂した見せ方' })),
              defaultLayoutId: 'card', draftRevision: current!.draftRevision
            }).expect(200)
            expect(edited.body.layouts[0].name).toBe('改訂した見せ方')
            await metadata.check(templateId)
            await worker.deliver(characterId, owner)
            expect(outbound).toHaveBeenCalledTimes(1)
            const [[url, options]] = outbound.mock.calls
            expect([String(url).split('/').pop(), options?.method]).toEqual(['12', 'PATCH'])
            expect(String(options?.body)).toContain('画像作成後に表示内容が変更されています')
            const latest = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            expect(latest).toMatchObject({ publicationVersion: completed!.publicationVersion, controlMetadataRevision: 1,
              appliedControlMetadataRevision: 1, publishedImage: { snapshotId: preview.snapshotId } })
            await metadata.check(templateId)
            await worker.deliver(characterId, owner)
            expect(outbound).toHaveBeenCalledTimes(1)
            // A pinned version can disappear while its already approved image still exists.
            await templates.updateOne({ templateId }, { $set: { version: '2.0.0' } })
            outbound.mockImplementationOnce(async (url, options) => {
              expect([String(url).split('/').pop(), options?.method]).toEqual(['12', 'PATCH'])
              const payload = JSON.parse(String(options?.body))
              expect(payload.embeds[0].description).toContain('確認できません')
              expect(JSON.stringify(payload)).not.toContain('残り体力')
              expect(JSON.stringify(payload.components)).not.toContain('custom_id')
              return new Response(JSON.stringify({ id: '12', channel_id: 'thread', attachments: [] }))
            })
            await metadata.check(templateId)
            await worker.deliver(characterId, owner)
            expect(outbound).toHaveBeenCalledTimes(2)
            await templates.updateOne({ templateId }, { $set: { version: '1.0.0' } })
          }
          if (nextPreview) {
            expectedPng = (await http.get(nextPreview.pages[0].url).expect(200)).body
            expect(expectedPng).not.toEqual(png.body)
            const update = { ...valid, requestId: requestId.slice(0, -1) + '7', snapshotId: nextPreview.snapshotId, sourceToken: nextPreview.sourceToken }
            const publications = module.get(CharacterPublicationRepository)
            await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.panelSync': { state: 'sending', opId: 'earlier-panel' } } })
            const previousPanel = await publications.source(characterId, owner)
            const sentBefore = outbound.mock.calls.length
            let started!: () => void, finish!: () => void
            const checking = new Promise<void>(resolve => { started = resolve })
            const hold = new Promise<void>(resolve => { finish = resolve })
            const inspect = jest.spyOn(module.get(SplitMessageTransport), 'inspectKnownMessage').mockResolvedValue('present')
              .mockImplementationOnce(async () => { started(); await hold; return 'missing' })
            const pendingCheck = http.get('/characters/' + characterId + '/discord-sheet/messages').expect(200).then(response => response.body.data)
            try {
              await checking
              await http.post(path).send(update).expect(202)
            } finally { finish(); await pendingCheck.finally(() => inspect.mockRestore()) }
            expect(await pendingCheck).toMatchObject({ publicationState: 'applying', viewMessage: { state: 'delivered', messageId: '11' } })
            const delivery = module.get(SplitPublicationDelivery)
            await delivery.deliver(characterId, owner)
            expect(outbound.mock.calls.length - sentBefore).toBe(0)
            expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({ publicationState: 'applying' })
            await publications.recordPanel(previousPanel!, 'earlier-panel', 'delivered')
            // Observe both public surfaces after Discord accepts the image and before Mongo records delivery.
            const record = publications.recordDelivery.bind(publications)
            let pendingStatus: string | undefined, pendingPublication: string | undefined, sharedImage: Buffer | undefined
            const paused = jest.spyOn(publications, 'recordDelivery').mockImplementationOnce(async (...args) => {
              const imageEdit = outbound.mock.calls.slice(sentBefore).find(([url, options]) =>
                String(url).endsWith('/11') && options?.method === 'PATCH')
              const sentImage = (imageEdit?.[1]?.body as FormData | undefined)?.get('files[0]') as Blob | undefined
              if (sentImage) sharedImage = Buffer.from(await sentImage.arrayBuffer())
              const base = '/characters/' + characterId + '/discord-sheet'
              pendingPublication = (await http.get(base).expect(200)).body.data.publicationState
              pendingStatus = (await http.get(base + '/requests/' + update.requestId).expect(200)).body.data.state
              return record(...args)
            })
            try { await delivery.deliver(characterId, owner) } finally { paused.mockRestore() }
            expect(sharedImage).toEqual(expectedPng)
            expect(pendingPublication).toBe('applying')
            expect(pendingStatus).toBe('accepted')
            expect((await http.get('/characters/' + characterId + '/discord-sheet/requests/' + update.requestId).expect(200)).body.data.state).toBe('delivered')
            expect(outbound.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['11', '12', '11', '12'])
            expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({
              publishedImage: { snapshotId: nextPreview.snapshotId }, actionGeneration: completed!.actionGeneration
            })
            const missing = { ...update, requestId: first.body.data.requestId.slice(0, -1) + '8' }
            await http.post(path).send(missing).expect(202)
            outbound.mockResolvedValueOnce(new Response(JSON.stringify({ code: 10008 }), { status: 404 }))
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            const damaged = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            expect(damaged).toMatchObject({ publicationState: 'awaitingRepair', viewMessage: { state: 'missing' } })
            expect(outbound.mock.calls.map(([, opts]) => opts?.method)).not.toContain('POST')
            if (damaged?.viewMessage.state !== 'missing') throw new Error('missing generation')
            const sheetBase = '/characters/' + characterId + '/discord-sheet'
            const sentBeforeRepair = outbound.mock.calls.length
            await http.post(sheetBase + '/repair').send({ requestId: requestId.slice(0, -2) + '14',
              target: 'view', missingGeneration: damaged.viewMessage.missingGeneration }).expect(409)
            expect(outbound.mock.calls).toHaveLength(sentBeforeRepair)
            expect((await http.get(sheetBase).expect(200)).body.data.requiresPreviewApproval).toBe(true)
            const restore = { ...update, requestId: first.body.data.requestId.slice(0, -1) + '9' }
            await http.post(path).send(restore).expect(409)
            await http.post(path).send({ ...restore, requestId: restore.requestId.slice(0, -1) + 'a',
              restoreMissing: [{ target: 'view', missingGeneration: damaged.viewMessage.missingGeneration + 1 }] }).expect(409)
            // 途中で空まで絞った範囲を保存。直近の完了版には旧操作がある。
            expect(damaged.approvedActionKeys?.length).toBeGreaterThan(0)
            await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.effectivePanelRefs': [], 'discordSheet.transition.commonActionKeys': [] } })
            await http.post(path).send({ ...restore, requestId: restore.requestId.slice(0, -1) + 'b',
              restoreMissing: [{ target: 'view', missingGeneration: damaged.viewMessage.missingGeneration }] }).expect(202)
            expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({
              publicationState: 'applying', effectivePanelRefs: [], transition: { commonActionKeys: [] }
            })
            outbound.mockImplementation(async (url, opts) => new Response(JSON.stringify({
              id: opts?.method === 'POST' ? '21' : String(url).split('/').pop(), channel_id: 'thread', attachments: responseAttachments(opts?.body) })))
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            const repaired = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            expect(repaired).toMatchObject({ publicationState: 'published', viewMessage: { messageId: '21' }, controlDelivery: { messageId: '12' } })
            expect(outbound.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1)
            outbound.mockClear()
            await characterModel.updateOne({ characterId }, { $inc: { 'sheet.revision': 1 }, $set: { 'sheet.values.hp': 9 } })
            const dirty = await characterRepository.guideWorkCandidates()
            expect(dirty.map(character => character.characterId)).toContain(characterId)
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            expect(outbound.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['12'])
            expect(String(outbound.mock.calls[0][1]?.body)).toContain('残り体力 9')
            expect(String(outbound.mock.calls[0][1]?.body)).toContain('画像作成後に値が変更')
            const refreshed = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            expect(refreshed?.publishedImage).toEqual(repaired?.publishedImage)
            expect(refreshed?.actionGeneration).toBe(repaired?.actionGeneration)
            // 通常のシート保存から欠落を検出し、定期走査と再起動を経ても明示修復を待つ。
            const transport = module.get(SplitMessageTransport), config = module.get(AppConfigService)
            const createWorker = () => new SplitGuideWorker(characterRepository, transport, config, delivery, typedEventService,
              new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
            const worker = createWorker()
            const scan = worker as unknown as { scan(): void; sweep?: Promise<void> }
            outbound.mockClear()
            outbound.mockResolvedValueOnce(new Response(JSON.stringify({ code: 10008 }), { status: 404 }))
            try {
              await worker.onApplicationBootstrap()
              await scan.sweep
              expect(outbound).not.toHaveBeenCalled()
              await http.put('/character/' + characterId + '/sheet').send({ baseRevision: refreshed!.deliveredPanelRevision,
                changes: [{ path: { fieldUid: 'hp' }, baseValue: 9, newValue: 10 }] }).expect(200)
              await worker.settleActive(characterId)
              expect(outbound.mock.calls.map(([url, opts]) => [opts?.method, String(url).split('/').pop()])).toEqual([['PATCH', '12']])
              expect((await characterModel.collection.findOne({ characterId }))?.sheet.values.hp).toBe(10)
              expect(JSON.parse(String(outbound.mock.calls[0][1]?.body)).embeds[0].description).toContain('画像作成後に値が変更されています')
              scan.scan()
              await scan.sweep
              await worker.wake(characterId, owner)
            } finally { await worker.onModuleDestroy() }
            const restarted = createWorker()
            try {
              await restarted.onApplicationBootstrap()
              await (restarted as unknown as { sweep?: Promise<void> }).sweep
              await restarted.wake(characterId, owner)
            } finally { await restarted.onModuleDestroy() }
            expect(outbound.mock.calls.map(([url, opts]) => [opts?.method, String(url).split('/').pop()])).toEqual([['PATCH', '12']])
            const damagedControl = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            if (damagedControl?.controlDelivery.state !== 'missing') throw new Error('expected deleted control')
            const sheetUrl = '/characters/' + characterId + '/discord-sheet'
            const version = async () => (await http.get(sheetUrl).expect(200)).body.data.expectedPublicationVersion
            expect(await version()).toBe(refreshed!.publicationVersion + 1)
            const repairUrl = sheetUrl + '/repair'
            const repair = { requestId: requestId.slice(0, -2) + '10', target: 'control', missingGeneration: damagedControl.controlDelivery.missingGeneration }
            await http.post(repairUrl).send({ target: 'control', requestId: repair.requestId }).expect(422)
            await http.post(repairUrl).send({ ...repair, requestId: requestId.slice(0, -2) + '11', missingGeneration: repair.missingGeneration - 1 }).expect(409)
            expect(await version()).toBe(damagedControl.publicationVersion)
            const [repairAck] = await Promise.all([http.post(repairUrl).send(repair).expect(202), http.post(repairUrl).send(repair).expect(202)])
            expect(await version()).toBe(damagedControl.publicationVersion + 1)
            await http.post(sheetUrl + '/withdraw').send({ requestId: requestId.slice(0, -2) + '13',
              expectedPublicationVersion: damagedControl.publicationVersion }).expect(409)
            outbound.mockClear()
            outbound.mockImplementation(async (url, opts) => new Response(JSON.stringify({
              id: opts?.method === 'POST' ? '22' : String(url).split('/').pop(), channel_id: 'thread', attachments: responseAttachments(opts?.body) })))
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            expect(outbound.mock.calls.map(([url, opts]) => [opts?.method, String(url).split('/').pop()])).toEqual([['POST', 'messages'], ['PATCH', '21']])
            const linkOnly = JSON.parse(String(outbound.mock.calls[1][1]?.body))
            expect(linkOnly.components[0].components.some((link: { url: string }) => link.url.endsWith('/22'))).toBe(true)
            expect(linkOnly.attachments).toBeUndefined()
            expect((await http.get(repairAck.body.data.statusUrl).expect(200)).body.data).toMatchObject({ kind: 'repair', state: 'delivered' })
            expect(await version()).toBe(damagedControl.publicationVersion + 2)
            const restoredControl = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            expect(restoredControl).toMatchObject({ publicationState: 'published', publishedImage: refreshed!.publishedImage,
              viewMessage: { messageId: '21' }, controlDelivery: { messageId: '22' } })
            const withdrawUrl = '/characters/' + characterId + '/discord-sheet/withdraw'
            const stop = { requestId: requestId.slice(0, -1) + 'd', expectedPublicationVersion: restoredControl!.publicationVersion }
            await http.post(withdrawUrl).send({ ...stop, requestId: requestId.slice(0, -1) + 'e', expectedPublicationVersion: stop.expectedPublicationVersion - 1 }).expect(409)
            const [stopping] = await Promise.all([http.post(withdrawUrl).send(stop).expect(202), http.post(withdrawUrl).send(stop).expect(202)])
            const revoked = await characterRepository.findDiscordSheetForOwner(characterId, owner)
            expect(revoked).toMatchObject({ publicationState: 'withdrawing', effectivePanelRefs: [], actionGeneration: restoredControl!.actionGeneration + 1 })
            await http.get(nextPreview.pages[0].url).expect(410)
            outbound.mockImplementation(async (url, opts) => new Response(JSON.stringify({ id: String(url).split('/').pop(),
              channel_id: 'thread', ...JSON.parse(String(opts?.body)) })))
            outbound.mockClear()
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            await module.get(SplitPublicationDelivery).deliver(characterId, owner)
            expect(outbound.mock.calls.map(([url]) => String(url).split('/').pop()).sort()).toEqual(['21', '22'])
            for (const [, opts] of outbound.mock.calls) {
              expect(opts?.method).toBe('PATCH')
              expect(JSON.parse(String(opts?.body))).toMatchObject({ components: [], attachments: [], embeds: [] })
            }
            expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({ publicationState: 'withdrawn',
              publicationVersion: stop.expectedPublicationVersion + 2, effectivePanelRefs: [] })
            expect((await http.get(stopping.body.data.statusUrl).expect(200)).body.data).toMatchObject({ kind: 'withdraw', state: 'delivered' })
          }
        } finally { outbound.mockRestore() }
      } finally {
        if (previousRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = previousRoot
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)
    it('既存PNGの承認はtransactionを使わず、未受付で途切れたIDは遅延CASで復活しない', async () => {
      const owner = authenticatedUser.discordUserId, characterId = uuidv4(), snapshotId = uuidv4(), attemptId = uuidv4()
      const expiresAt = new Date(Date.now() + 60_000), templateId = uuidv4()
      const tpl = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
      await tpl.collection.insertOne({ templateId, authorDiscordUserId: owner, version: '1', status: 'published', schemaVersion: 3,
        name: '受付比較用', sections: [], tables: [], settings: { rounding: 'floor' }, layouts: [{ id: 'layout', name: '基本', base: { pattern: '02' } }] })
      const draft = { layoutId: 'layout', imageOutputRefs: [], panelPaletteRefs: [] }
      await characterModel.create({ characterId, characterName: 'テスト', discordUserId: owner, discordChannelId: '2', discordThreadId: '3',
        sheet: { templateId, templateVersion: '1', revision: 1, values: {} },
        discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', publicationState: 'guide', bindingGeneration: 0,
          publicationVersion: 1, operationFenceVersion: 1, actionGeneration: 0, settingsRevision: 1, draftSettings: draft,
          viewMessage: { state: 'delivered', messageId: '11', opId: 'image' }, controlDelivery: { state: 'delivered', messageId: '12', opId: 'panel' },
          binding: { guildId: '1', parentId: '2', threadId: '3' }, currentPreview: { snapshotId, generation: 1, expiresAt } } })
      const repo = module.get(CharacterPublicationRepository)
      const source = (await repo.source(characterId, owner))!
      const input = await module.get(PreviewInputService).prepare(source)
      if (!('sourceToken' in input) || !input.sourceToken) throw new Error('fixture has no source token')
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z+xkAAAAASUVORK5CYII=', 'base64')
      const pages = [{ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }]
      const root = await mkdtemp(join(tmpdir(), 'sheet-apply-')), original = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      try {
        await mkdir(join(root, snapshotId, attemptId), { recursive: true })
        await writeFile(join(root, snapshotId, attemptId, '1.png'), bytes)
        await characterModel.db.collection('character_sheet_image_snapshots').insertOne({ characterId, owner, snapshotId, attemptId, pages,
          settingsRevision: 1, bindingGeneration: 0, snapshotNumber: 1, previewState: 'current', state: 'ready', createdAt: new Date(),
          threadId: '3', channelId: '2', sourceToken: input.sourceToken, expiresAt })
        const stamp = Date.now().toString(16).padStart(12, '0')
        const first = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001'
        const body = { requestId: first, settingsRevision: 1, snapshotId, sourceToken: input.sourceToken }
        const payloadDigest = createHash('sha256').update(JSON.stringify([snapshotId, input.sourceToken, 1])).digest('hex')
        const beforeCrash = await repo.reserve({ characterId, owner, requestId: first, kind: 'apply', attemptId: uuidv4(),
          payloadDigest, snapshotId, fence: 1, bindingGeneration: 0 })
        const http = request(app.getHttpServer()), path = '/characters/' + characterId + '/discord-sheet'
        expect((await http.get(path + '/requests/' + first).expect(200)).body.data.state).toBe('rejected')
        await http.post(path + '/apply').send(body).expect(409)
        if (process.env.TEST_MONGO_REPLICA_SET !== '1') {
          await http.post(path + '/previews').send({ requestId: first.slice(0, -1) + '3', settingsRevision: 1 }).expect(503)
          const manifest = await http.get(path + '/previews/' + snapshotId).expect(200)
          expect((await http.get(manifest.body.data.pages[0].url).expect(200)).body).toEqual(bytes)
        }
        const next = { ...body, requestId: first.slice(0, -1) + '2' }
        const accepted = await http.post(path + '/apply').send(next).expect(202)
        expect((await http.get(accepted.body.data.statusUrl).expect(200)).body.data.state).toBe('accepted')
        const state = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(state).toMatchObject({ publicationVersion: 2, operationFenceVersion: 3, publicationState: 'applying' })
        expect(await repo.acceptApply(beforeCrash!, source, { ...state!.transition!, requestId: first })).toBe(false)
      } finally {
        if (original === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = original
        await rm(root, { recursive: true, force: true })
      }
    })
    it('新キャラのパレットは旧ボタン・旧ハブの初回投稿予約から使えない', async () => {
      const characterId = uuidv4()
      await characterModel.create({
        characterId, characterName: 'split', discordChannelId: '123', discordUserId: authenticatedUser.discordUserId,
        palette: [{ key: 'test', fieldRef: { uid: 'private' }, kind: 'roll', label: '未許可', notation: '1D6' }],
        discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv' }, hub: { status: 'none' }
      })
      const dice = { executeCustomDiceRoll: jest.fn().mockResolvedValue({ success: false }) }
      const interaction = { customId: 'roll_123_test', deferUpdate: jest.fn(), followUp: jest.fn() }
      const handler = new RollPaletteHandler(characterService, dice as unknown as DiceRollLogicService)
      await handler.execute(interaction as unknown as ButtonInteraction)
      expect(dice.executeCustomDiceRoll).not.toHaveBeenCalled()
      expect(await characterRepository.setHubState(characterId, { status: 'none' }, { status: 'publishing', threadId: '456', opId: 'first' })).toBeNull()
      expect((await characterModel.collection.findOne({ characterId }))?.hub?.status).toBe('none')
    })
    it('私有previewの一覧・PNGを所有者にだけ返し、置換・期限切れはページ番号にかかわらず410', async () => {
      const characterId = uuidv4(), snapshotId = uuidv4(), attemptId = uuidv4()
      const owner = authenticatedUser.discordUserId
      const expiresAt = new Date(Date.now() + 3600_000)
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z+xkAAAAASUVORK5CYII=', 'base64')
      const root = await mkdtemp(join(tmpdir(), 'sheet-page-'))
      const originalRoot = process.env.SHEET_IMAGE_STORAGE_ROOT
      process.env.SHEET_IMAGE_STORAGE_ROOT = root
      try {
        await mkdir(join(root, snapshotId, attemptId), { recursive: true })
        await writeFile(join(root, snapshotId, attemptId, '1.png'), bytes)
        await characterModel.create({ characterId, characterName: '閲覧用', discordUserId: owner,
          discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', currentPreview: { snapshotId, generation: 1, expiresAt } } })
        await snapshots.insertOne({ characterId, snapshotId, owner, attemptId, state: 'ready', snapshotNumber: 1, settingsRevision: 2,
          createdAt: new Date(), expiresAt, previewState: 'current', sourceToken: 'a'.repeat(64), diagnostics: [],
          pages: [{ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }] })
        const url = '/characters/' + characterId + '/discord-sheet/previews/' + snapshotId
        const get = (path: string) => request(app.getHttpServer()).get(path)
        const manifest = await get(url).expect(200)
        expect(manifest.body.data).toMatchObject({ snapshotId, sourceToken: 'a'.repeat(64), pages: [{ page: 1, url: url + '/pages/1' }] })
        expect(JSON.stringify(manifest.body)).not.toContain(attemptId)
        const png = await get(manifest.body.data.pages[0].url).expect(200).expect('Content-Type', /image\/png/)
        expect(png.body).toEqual(bytes)
        expect(png.headers['cache-control']).toContain('no-store')
        const absent = await get(url + '/pages/2').expect(404)
        expect(absent.text).toBe('')
        await writeFile(join(root, snapshotId, attemptId, '1.png'), Buffer.alloc(bytes.length))
        await get(url + '/pages/1').expect(409)
        await snapshots.updateOne({ snapshotId }, { $set: { expiresAt: new Date(0) } })
        await get(url).expect(410)
        await get(url + '/pages/2').expect(410)
        await snapshots.updateOne({ snapshotId }, { $set: { expiresAt, previewState: 'replaced' } })
        await get(url + '/pages/1').expect(410)
        await characterModel.updateOne({ characterId }, { $set: { discordUserId: 'other' } })
        await get(url).expect(404)
        await get(url + '/pages/1').expect(404)
      } finally {
        if (originalRoot === undefined) delete process.env.SHEET_IMAGE_STORAGE_ROOT
        else process.env.SHEET_IMAGE_STORAGE_ROOT = originalRoot
        await rm(root, { recursive: true, force: true })
      }
    })
    it('キャラを跨ぐ同一bucket・majorとglobalの停止を新しい送信元でも読める', async () => {
      const limits = module.get(DiscordDeliveryLimitRepository)
      const afterRestart = new DiscordDeliveryLimitRepository(characterModel)
      const records = characterModel.db.collection('discord_bot_delivery_limits')
      await records.deleteMany({})
      try {
        const bucket = new Headers({ 'x-ratelimit-bucket': 'shared' })
        await limits.observe('PATCH', 'channel-A', bucket)
        await limits.observe('POST', 'channel-A', bucket, 20)
        expect(await afterRestart.waitUntil('PATCH', 'channel-A')).toBeInstanceOf(Date)
        expect(await afterRestart.waitUntil('PATCH', 'channel-B')).toBeNull()
        await limits.observe('PATCH', 'channel-B', new Headers(), 20, true)
        expect(await afterRestart.waitUntil('another route', 'channel-C')).toBeInstanceOf(Date)
      } finally { await records.deleteMany({}) }
    })
    it.each(['global', 'shared', 'different-bucket', 'different-major', 'headerless', 'unknown-origin', 'unknown-sender'] as const)(
      'キャラ間のHTTP制限を再起動後も適用し、独立した宛先は送信できる %s', async condition => {
        const config = module.get(AppConfigService), limits = module.get(DiscordDeliveryLimitRepository)
        const rows = characterModel.db.collection('discord_bot_delivery_limits')
        const a = module.get(SplitMessageTransport)
        const post = 'POST /channels/:channel/messages', patch = 'PATCH /channels/:channel/messages/:message'
        const bucket = (name: string) => new Headers({ 'x-ratelimit-bucket': name })
        const major = condition === 'different-major' ? '102' : '101'
        const separate = condition === 'different-major' || condition === 'different-bucket'
        const headerless = condition === 'headerless' || condition === 'unknown-origin'
        const base = Date.now(), clock = jest.spyOn(Date, 'now').mockReturnValue(base)
        const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
          const parts = new URL(String(url)).pathname.split('/')
          const channel = parts[4], isPatch = init?.method === 'PATCH'
          return Response.json({ id: isPatch ? parts[6] : '987', channel_id: channel })
        })
        try {
          if (condition !== 'unknown-sender') await limits.observe(post, major, bucket(condition === 'different-bucket' ? 'other' : 'shared'))
          if (condition === 'headerless') await limits.observe(patch, '101', bucket('shared'), undefined, false, '901')
          wire.mockResolvedValueOnce(Response.json({ retry_after: 30, global: condition === 'global' },
            { status: 429, headers: headerless ? {} : bucket('shared') }))
          expect(await a.publish('101', '901', 'a', {})).toMatchObject({ state: 'waiting' })
          const b = new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel))
          const edit = () => b.publish(major, '902', 'b', {})
          const parentPost = async () => {
            const parent = await b.prepareParentPost(major)
            return parent.retryAt ? { state: 'waiting', retryAt: parent.retryAt } : parent.send('roll-b', '出目 8')
          }
          clock.mockReturnValue(base + 29999)
          expect((await edit()).state).toBe(condition === 'different-major' ? 'delivered' : 'waiting')
          expect((await parentPost()).state).toBe(separate ? 'delivered' : 'waiting')
          expect(wire.mock.calls.map(([, init]) => init?.method)).toEqual(['PATCH',
            ...(condition === 'different-major' ? ['PATCH'] : []), ...(separate ? ['POST'] : [])])
          wire.mockClear()
          clock.mockReturnValue(base + 30000)
          expect((await edit()).state).toBe('delivered')
          expect((await parentPost()).state).toBe('delivered')
          expect(wire.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
            ['/api/v10/channels/' + major + '/messages/902', 'PATCH'], ['/api/v10/channels/' + major + '/messages', 'POST']])
        } finally { wire.mockRestore(); clock.mockRestore(); await rows.deleteMany({}) }
      })
    it.each(['separate', 'shared', 'unknown'] as const)('同じスレッドの画像とパネルのPATCHは実際に観測したbucketで待機する %s', async grouping => {
      const config = module.get(AppConfigService), sender = module.get(SplitMessageTransport)
      let throttled = false
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async url => {
        const id = new URL(String(url)).pathname.split('/').pop()!
        if (throttled && id === '901') return Response.json({ retry_after: 30 }, { status: 429 })
        return Response.json({ id, channel_id: '101' }, { headers: grouping === 'unknown' && id === '902' ? {} :
          { 'x-ratelimit-bucket': grouping === 'separate' && id === '902' ? 'panel' : 'image' } })
      })
      try {
        expect((await sender.publish('101', '901', 'image', {})).state).toBe('delivered')
        expect((await sender.publish('101', '902', 'panel', {})).state).toBe('delivered')
        throttled = true
        expect((await sender.publish('101', '901', 'image', {})).state).toBe('waiting')
        wire.mockClear()
        const restarted = new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel))
        expect((await restarted.publish('101', '901', 'image', {})).state).toBe('waiting')
        expect((await restarted.publish('101', '902', 'panel', {})).state).toBe(grouping === 'separate' ? 'delivered' : 'waiting')
        expect(wire.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(grouping === 'separate' ? ['/api/v10/channels/101/messages/902'] : [])
      } finally { wire.mockRestore() }
    })
    it('明示選択した所有者・世代でのみ初回案内を予約し、並列起動でも各側の作成権は一回', async () => {
      const owner = authenticatedUser.discordUserId, id = uuidv4()
      await characterModel.create({ characterId: id, characterName: '初回案内', discordUserId: owner, discordChannelId: 'linked',
        discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', bindingGeneration: 0,
          publicationState: 'unpublished', publicationVersion: 0, operationFenceVersion: 0,
          viewMessage: { state: 'none' }, controlDelivery: { state: 'none' } } })
      const bind = (actor: string, generation: number) => characterRepository.bindNewSplitThread(id, actor, {
        interactionId: 'interaction', generation, guildId: 'guild', threadId: 'new-thread', parentId: 'real-parent' })
      expect(await bind('other', 0)).toBe(false)
      expect(await bind(owner, 1)).toBe(false)
      expect(await bind(owner, 0)).toBe(true)
      expect(await bind(owner, 0)).toBe(false)
      expect(await characterRepository.updateForOwner(id, owner, { discordThreadId: 'another-thread' })).toBeNull()
      expect(await characterRepository.updateByChannelId('linked', { discordChannelId: 'other' })).toBeNull()
      const init = () => characterRepository.reserveSplitGuide(id, owner, 'interaction', 0)
      const results = await Promise.all([init(), init()])
      expect(results.sort()).toEqual([false, true])
      const doc = await characterModel.collection.findOne({ characterId: id })
      expect(doc?.discordSheet).toMatchObject({ publicationState: 'guide', publicationVersion: 1, operationFenceVersion: 1,
        binding: { threadId: 'new-thread', parentId: 'real-parent', guildId: 'guild' },
        viewMessage: { state: 'reserved' }, controlDelivery: { state: 'reserved' } })
      expect(doc?.discordSheet).not.toHaveProperty('pendingInitialization')
      expect(doc?.discordSheet?.viewMessage).not.toEqual(doc?.discordSheet?.controlDelivery)
      const view = doc!.discordSheet!.viewMessage
      if (view.state !== 'reserved') throw new Error('missing reservation')
      const claim = () => characterRepository.claimGuideSide(id, 0, 'viewMessage', view.opId)
      expect((await Promise.all([claim(), claim()])).sort()).toEqual([false, true])
      await characterRepository.finishGuideSide(id, 0, 'viewMessage', view.opId, { state: 'uncertain', opId: view.opId })
      expect(await claim()).toBe(false)
      expect((await characterRepository.findDiscordSheetForOwner(id, owner))?.controlDelivery.state).toBe('reserved')
    })
    it('送達不明の所有者照合は元スレッド・Bot作者・opIdが一致した候補IDだけを採用し、候補へ投稿しない', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '照合試験', discordUserId: owner, discordThreadId: 'thread', discordChannelId: 'parent',
        discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', publicationState: 'guide', settingsRevision: 0, bindingGeneration: 0,
          publicationVersion: 1, operationFenceVersion: 1, actionGeneration: 0, nextSnapshotNumber: 1, binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' },
          viewMessage: { state: 'uncertain', opId: 'unconfirmed' }, controlDelivery: { state: 'none' } } })
      const http = request(app.getHttpServer()), base = '/characters/' + characterId + '/discord-sheet'
      const stamp = Date.now().toString(16).padStart(12, '0')
      const prefix = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-00000000000'
      const valid = { id: '15', author: { id: 'test', bot: true }, channel_id: 'thread', embeds: [{ footer: { text: 'unconfirmed' } }] }
      const call = jest.spyOn(global, 'fetch')
      try {
        for (const [i, candidate] of [{ ...valid, author: { id: 'other', bot: true } }, { ...valid, channel_id: 'elsewhere' },
          { ...valid, embeds: [] }, valid].entries()) {
          call.mockResolvedValueOnce(new Response(JSON.stringify(candidate)))
          const ack = await http.post(base + '/repair').send({ target: 'view', requestId: prefix + i, candidateMessageId: '15' }).expect(202)
          await module.get(SplitPublicationDelivery).deliver(characterId, owner)
          expect((await http.get(ack.body.data.statusUrl).expect(200)).body.data.state).toBe(i === 3 ? 'delivered' : 'awaitingRepair')
        }
        expect(call).toHaveBeenCalledTimes(4)
        expect(call.mock.calls.every(([url, opts]) => String(url).endsWith('/thread/messages/15') && (opts?.method ?? 'GET') === 'GET')).toBe(true)
        expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({ viewMessage: { state: 'delivered', messageId: '15' } })
      } finally { call.mockRestore() }
    })

    it.each(['matched', 'absent', 'unconfirmed', 'restore'] as const)('修復中に所有者が停止した後は%sの証拠を元の投稿の片付けだけに使う', async outcome => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId, restore = outcome === 'restore'
      const binding = { guildId: '1', threadId: 'thread', parentId: 'parent' }
      await characterModel.create({ characterId, characterName: '照合中に停止', discordUserId: owner, discordThreadId: binding.threadId,
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 1, values: {} },
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), bindingGeneration: 1, binding,
          publicationState: 'awaitingRepair', publicationVersion: 3, operationFenceVersion: 3, actionGeneration: 2,
          activeSettingsRevision: 1, activeSettings: { layoutId: 'old', imageOutputRefs: [], panelPaletteRefs: [] },
          publishedImage: { snapshotId: uuidv4(), snapshotNumber: 1, createdAt: new Date(), sheetRevision: 1 },
          viewMessage: { state: 'none' }, controlDelivery: restore ? { state: 'missing', opId: 'original', missingGeneration: 3 } :
            { state: 'uncertain', opId: 'original', ...(outcome === 'absent' && { closedPost: true }) } } })
      const http = request(app.getHttpServer()), base = '/characters/' + characterId + '/discord-sheet'
      const version = async () => (await http.get(base).expect(200)).body.data.expectedPublicationVersion
      const stamp = Date.now().toString(16).padStart(12, '0'), prefix = stamp.slice(0,8) + '-' + stamp.slice(8) + '-7000-8000-'
      const initial = await version()
      const repair = { requestId: prefix + '000000000001', target: 'control', ...(restore && { missingGeneration: 3 }) }
      const accepted = await http.post(base + '/repair').send(repair).expect(202)
      const repairing = await version()
      expect(repairing).toBe(initial + 1)
      await http.post(base + '/withdraw').send({ requestId: prefix + '000000000002', expectedPublicationVersion: initial }).expect(409)
      const stop = { requestId: prefix + '000000000003', expectedPublicationVersion: repairing }
      const evidence = { id: '15', channel_id: binding.threadId, author: { id: 'test', bot: true }, embeds: [{ footer: { text: 'original' } }] }
      jest.mocked(module.get(RebindTargetService).canReadHistory).mockResolvedValue(true)
      let stopped: number | undefined
      const outbound = jest.spyOn(global, 'fetch').mockImplementationOnce(async () => {
        stopped = (await http.post(base + '/withdraw').send(stop)).status
        return new Response(JSON.stringify(restore ? { ...evidence, attachments: [] } : outcome === 'matched' ? [evidence] : []))
      }).mockImplementation(async (_, opts) => new Response(JSON.stringify({
        id: '15', channel_id: binding.threadId, ...JSON.parse(String(opts?.body))
      })))
      try {
        const worker = module.get(SplitPublicationDelivery)
        await worker.deliver(characterId, owner)
        expect(stopped).toBe(202)
        expect(await version()).toBe(repairing + 1)
        expect((await http.get(accepted.body.data.statusUrl).expect(200)).body.data.state).toBe('superseded')
        await worker.deliver(characterId, owner)
        await worker.deliver(characterId, owner)
        const state = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(state).toMatchObject({ publicationState: outcome === 'unconfirmed' ? 'withdrawing' : 'withdrawn', effectivePanelRefs: [] })
        expect(state?.actionScope).toBeUndefined()
        expect(await version()).toBe(repairing + (outcome === 'unconfirmed' ? 1 : 2))
        expect(outbound.mock.calls.map(([, opts]) => opts?.method ?? 'GET')).toEqual(restore ? ['POST', 'PATCH'] :
          outcome === 'matched' ? ['GET', 'PATCH'] : ['GET'])
        if (restore || outcome === 'matched') expect(String(outbound.mock.calls[1][0])).toMatch(/\/thread\/messages\/15$/)
      } finally { outbound.mockRestore() }
    })

    it.each(['unique', 'multiple', 'no-history-access'] as const)(
      '再起動を挟む履歴照合では全ページで一意の投稿だけを採用し、制限済みの認可を広げない %s', async outcome => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '履歴照合', discordUserId: owner, discordThreadId: 'thread',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0,22), bindingGeneration: 1,
          publicationState: 'awaitingRepair', publicationVersion: 3, operationFenceVersion: 3, actionGeneration: 2,
          binding: { guildId: '1', threadId: 'thread', parentId: 'parent' }, effectivePanelRefs: [],
          activeSettings: { layoutId: 'old', imageOutputRefs: [], panelPaletteRefs: [{ key: 'removed', fieldRef: { uid: 'old' } }] },
          viewMessage: { state: 'uncertain', opId: 'image-operation' }, controlDelivery: { state: 'delivered', opId: 'buttons', messageId: '17' } } })
      const http = request(app.getHttpServer()), base = '/characters/' + characterId + '/discord-sheet'
      const stamp = Date.now().toString(16).padStart(12, '0'), requestId = stamp.slice(0,8) + '-' + stamp.slice(8) + '-7000-8000-000000000123'
      const evidence = { id: '15', channel_id: 'thread', author: { id: 'test', bot: true }, embeds: [{ footer: { text: 'image-operation' } }] }
      const firstPage = Array.from({ length: 100 }, (_, i) => ({ ...evidence, id: String(300 - i),
        author: i === 0 && outcome !== 'unique' ? evidence.author : { id: 'someone-else', bot: false } }))
      const version = async () => (await http.get(base).expect(200)).body.data.expectedPublicationVersion
      const calls = jest.spyOn(global, 'fetch').mockResolvedValueOnce(Response.json(firstPage))
        .mockImplementationOnce(async () => {
          expect(await version()).toBe(4)
          return outcome === 'no-history-access' ? Response.json({ code: 50013 }, { status: 403 }) : Response.json([evidence])
        })
      try {
        expect(await version()).toBe(3)
        const ack = await http.post(base + '/repair').send({ requestId, target: 'view' }).expect(202)
        await http.post(base + '/repair').send({ requestId, target: 'view' }).expect(202)
        expect(await version()).toBe(4)
        const worker = module.get(SplitPublicationDelivery)
        await worker.deliver(characterId, owner)
        expect(await characterRepository.findDiscordSheetForOwner(characterId, owner)).toMatchObject({
          viewMessage: { state: 'uncertain', opId: 'image-operation' },
          repair: { message: { state: 'reserved', historyBefore: '201',
            ...(outcome !== 'unique' && { historyMatch: '300' }) } } })
        const config = module.get(AppConfigService)
        const restarted = new SplitPublicationDelivery(new CharacterPublicationRepository(characterModel),
          new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel)), module.get(PreviewInputService), config, module.get(RebindTargetService))
        await restarted.recoverSends()
        await restarted.deliver(characterId, owner)
        expect((await http.get(ack.body.data.statusUrl).expect(200)).body.data.state).toBe(outcome === 'unique' ? 'delivered' : 'awaitingRepair')
        expect(await version()).toBe(5)
        await http.post(base + '/withdraw').send({ requestId: requestId.slice(0, -1) + '4', expectedPublicationVersion: 4 }).expect(409)
        await restarted.deliver(characterId, owner)
        expect(calls.mock.calls.map(([url, init]) => [init?.method ?? 'GET', String(url).split('/thread/')[1]]))
          .toEqual([['GET', 'messages?limit=100'], ['GET', 'messages?limit=100&before=201']])
        const final = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(final).toMatchObject({ publicationState: 'awaitingRepair', actionGeneration: 2, effectivePanelRefs: [] })
        expect(final?.viewMessage).toEqual(outcome === 'unique' ? { state: 'delivered', opId: 'image-operation', messageId: '15' } :
          { state: 'uncertain', opId: 'image-operation' })
      } finally { calls.mockRestore() }
    })

    it.each([
      { closed: true, authorized: true, missing: true },
      { closed: false, authorized: true, missing: false },
      { closed: true, authorized: false, missing: false }
    ])('空の全履歴による欠落確定はHTTP終端=$closed・閲覧権限=$authorizedで判定する', async ({ closed, authorized, missing }) => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, discordUserId: owner, discordThreadId: 'thread', characterName: '欠落照合',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0,22), bindingGeneration: 1,
          publicationState: 'guide', publicationVersion: 3, operationFenceVersion: 3, actionGeneration: 0,
          binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' }, viewMessage: { state: 'uncertain', opId: 'unknown', ...(closed && { closedPost: true }) },
          controlDelivery: { state: 'none' } } })
      const stamp = Date.now().toString(16).padStart(12, '0'), requestId = stamp.slice(0,8) + '-' + stamp.slice(8) + '-7000-8000-000000000123'
      const http = request(app.getHttpServer()), base = '/characters/' + characterId + '/discord-sheet'
      const accepted = await http.post(base + '/repair').send({ target: 'view', requestId }).expect(202)
      jest.mocked(module.get(RebindTargetService).canReadHistory).mockResolvedValue(authorized)
      const outbound = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('[]'))
      try {
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        expect((await http.get(accepted.body.data.statusUrl).expect(200)).body.data.state).toBe(missing ? 'delivered' : 'awaitingRepair')
        const seen = (await characterRepository.findDiscordSheetForOwner(characterId, owner))!.viewMessage
        expect(seen.state).toBe(missing ? 'missing' : 'uncertain')
        if (missing) expect(seen).toMatchObject({ missingGeneration: expect.any(Number) })
        expect(outbound.mock.calls.every(([, options]) => (options?.method ?? 'GET') === 'GET')).toBe(true)
        expect(outbound).toHaveBeenCalledTimes(closed && !authorized ? 0 : 1)
      } finally { outbound.mockRestore() }
    })

    it.each([true, false])('既知ID=%s のUnknown Messageを照合し、所有者が示した候補だけでは欠落確定しない', async known => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, discordUserId: owner, characterName: 'ID照合', discordThreadId: '200',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0,22), bindingGeneration: 1,
          publicationState: 'awaitingRepair', publicationVersion: 3, operationFenceVersion: 3, actionGeneration: 1,
          binding: { guildId: '100', threadId: '200', parentId: '300' },
          viewMessage: { state: 'uncertain', opId: 'edit', ...(known && { messageId: '111' }) }, controlDelivery: { state: 'none' } } })
      const stamp = Date.now().toString(16).padStart(12, '0'), requestId = stamp.slice(0,8) + '-' + stamp.slice(8) + '-7000-8000-000000000123'
      const base = '/characters/' + characterId + '/discord-sheet'
      await request(app.getHttpServer()).post(base + '/repair').send({ target: 'view', requestId, candidateMessageId: '111' }).expect(202)
      jest.mocked(module.get(RebindTargetService).canReadHistory).mockResolvedValue(true)
      const outbound = jest.spyOn(global, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ code: 10008 }), { status: 404 }))
      try {
        await module.get(SplitPublicationDelivery).deliver(characterId, owner)
        const seen = (await characterRepository.findDiscordSheetForOwner(characterId, owner))!.viewMessage
        expect(seen.state).toBe(known ? 'missing' : 'uncertain')
        if (known) expect(seen).toMatchObject({ messageId: '111', missingGeneration: expect.any(Number) })
        expect(outbound).toHaveBeenCalledTimes(1)
      } finally { outbound.mockRestore() }
    })

    it.each([
      { publicationState: 'applying', exists: true }, { publicationState: 'published', exists: true },
      { publicationState: 'applying', exists: false }, { publicationState: 'published', exists: false }
    ])('権限回復後に$publicationStateの既知パネルを再照会する（投稿の存在=$exists）', async ({ publicationState, exists }) => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      const settings = { layoutId: 'old', imageOutputRefs: [], panelPaletteRefs: [] }
      const blocked = { state: 'blocked', opId: 'panel-op', reason: 'discord-403', messageId: '17' }
      const image = { snapshotId: uuidv4(), snapshotNumber: 1, createdAt: new Date(), sheetRevision: 1 }
      const binding = { guildId: '1', threadId: 'thread', parentId: 'parent' }
      await characterModel.create({ characterId, characterName: '権限回復', discordUserId: owner, discordThreadId: binding.threadId,
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 2, values: {} }, discordSheet: {
          schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0,22), bindingGeneration: 1, binding,
          publicationState, publicationVersion: 3, operationFenceVersion: 3, actionGeneration: 2,
          activeSettings: settings, publishedImage: image, deliveredPanelRevision: 1,
          viewMessage: { state: 'delivered', opId: 'view', messageId: '16' }, controlDelivery: { state: 'delivered', opId: 'control', messageId: '17' },
          ...(publicationState === 'applying' ? { transition: { ...image, requestId: uuidv4(), requestAttemptId: uuidv4(), payloadDigest: 'applied',
            settings, settingsRevision: 1, actionKeys: [], phase: 'apply',
            view: { state: 'confirmed', opId: 'view', messageId: '16', linkedMessageId: '17' }, control: blocked } } :
            { panelSync: { state: 'blocked', opId: blocked.opId, reason: blocked.reason } }) } })
      const base = '/characters/' + characterId + '/discord-sheet', http = request(app.getHttpServer())
      const status = async () => (await http.get(base).expect(200)).body.data
      const access = jest.mocked(module.get(RebindTargetService).canEditInThread)
      access.mockResolvedValue(false)
      const history = jest.mocked(module.get(RebindTargetService).canReadHistory)
      history.mockResolvedValue(false)
      const outbound = jest.spyOn(global, 'fetch').mockImplementation(async () => exists ?
        new Response(JSON.stringify({ id: '17', channel_id: 'thread', author: { id: 'test', bot: true }, attachments: [] })) :
        new Response(JSON.stringify({ code: 10008 }), { status: 404 }))
      try {
        const worker = module.get(SplitPublicationDelivery)
        expect((await status()).controlDelivery).toMatchObject({ state: 'blocked', reason: 'discord-403', messageId: '17' })
        expect((await characterRepository.guideWorkCandidates()).some(row => row.characterId === characterId)).toBe(true)
        await worker.deliver(characterId, owner)
        expect(outbound).not.toHaveBeenCalled()
        access.mockResolvedValue(true)
        if (!exists) {
          await worker.deliver(characterId, owner)
          expect((await status()).controlDelivery.state).toBe('blocked')
          expect(outbound.mock.calls.map(([, opts]) => opts?.method ?? 'GET')).toEqual(['GET'])
          outbound.mockClear()
          history.mockResolvedValue(true)
        }
        await worker.deliver(characterId, owner)
        await worker.deliver(characterId, owner)
        expect(outbound.mock.calls.map(([url, opts]) => [String(url).split('/').pop(), opts?.method ?? 'GET'])).toEqual(exists ?
          [['17','GET'],['17','PATCH']] : [['17','GET']])
        expect(await status()).toMatchObject(exists ?
          { publicationState: 'published', controlDelivery: { state: 'delivered', messageId: '17' } } :
          { publicationState: 'awaitingRepair', controlDelivery: { state: 'missing', missingGeneration: 4 } })
      } finally { outbound.mockRestore(); access.mockResolvedValue(false); history.mockResolvedValue(false) }
    })

    it.each(['guide', 'withdrawn', 'published'] as const)('所有者の承認画面は%sの既知IDだけを照会し、欠落世代を一度だけ発行する', async stage => {
      const owner = authenticatedUser.discordUserId, characterId = uuidv4(), other = uuidv4()
      const binding = { guildId: '1', threadId: 'thread', parentId: 'parent' }
      const sheet = { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0,22), bindingGeneration: 1, binding,
        publicationState: stage, publicationVersion: 3, operationFenceVersion: 3, actionGeneration: 2,
        viewMessage: { state: 'delivered', opId: 'view', messageId: '16' }, controlDelivery: { state: 'delivered', opId: 'control', messageId: '17' } }
      await characterModel.create({ characterId, characterName: '確認', discordUserId: owner, discordThreadId: binding.threadId, discordSheet: sheet })
      await characterModel.create({ characterId: other, characterName: '別の所有者', discordUserId: 'another', discordThreadId: binding.threadId,
        discordSheet: { ...sheet, publicationId: uuidv4().replace(/-/g, '').slice(0,22) } })
      const http = request(app.getHttpServer()), url = '/characters/' + characterId + '/discord-sheet/messages'
      const history = jest.mocked(module.get(RebindTargetService).canReadHistory)
      history.mockResolvedValue(false)
      const observe = jest.spyOn(global, 'fetch').mockImplementation(async url => String(url).endsWith('/16') ?
        new Response(JSON.stringify({ code: 10008 }), { status: 404 }) :
        new Response(JSON.stringify({ id: '17', channel_id: 'thread', author: { id: 'test', bot: true } })))
      try {
        await http.get('/characters/' + other + '/discord-sheet/messages').expect(404)
        const unavailable = (await http.get(url).expect(200)).body.data
        expect(unavailable).toMatchObject({ expectedPublicationVersion: 3, observations: { view: 'unconfirmed', control: 'unconfirmed' } })
        expect(observe).not.toHaveBeenCalled()
        history.mockResolvedValue(true)
        const inspected = (await http.get(url).expect(200)).body.data
        expect(inspected).toMatchObject({ expectedPublicationVersion: 4, publicationState: stage === 'published' ? 'awaitingRepair' : stage,
          viewMessage: { state: 'missing', missingGeneration: 4 }, controlDelivery: { state: 'delivered', messageId: '17' }, observations: { control: 'present' } })
        expect((await http.get(url).expect(200)).body.data.expectedPublicationVersion).toBe(4)
        expect(observe.mock.calls.map(([url, opts]) => [String(url).split('/').pop(), opts?.method ?? 'GET'])).toEqual([['16','GET'],['17','GET'],['17','GET']])
      } finally { observe.mockRestore(); history.mockResolvedValue(false) }
    })

    it('権限回復時は取消後・削除後に403で止まった元IDだけを再開する', async () => {
      const owner = authenticatedUser.discordUserId, characterId = uuidv4(), deletedId = uuidv4()
      const binding = { guildId: '100', threadId: '200', parentId: '300' }
      const view = { state: 'blocked', opId: 'stop-view', reason: 'discord-403', messageId: '111' }
      const control = { state: 'confirmed', opId: 'stop-control' }
      await characterModel.create({ characterId, discordUserId: owner, characterName: '取消済み', discordThreadId: '200',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g,'').slice(0,22), binding, publicationState: 'withdrawing',
          withdrawal: { requestId: uuidv4(), view, control }, viewMessage: { state: 'delivered', messageId: '111', opId: 'source' },
          controlDelivery: { state: 'none' }, effectivePanelRefs: [] } })
      const jobs = characterModel.db.collection('character_publication_cleanup')
      await jobs.insertOne({ characterId: deletedId, owner, binding, view: { ...view, messageId: '112' }, control, assetIds: [] })
      const access = module.get(RebindTargetService), guides = { wake: jest.fn() }
      const listener = new SplitThreadEvents({} as never, module.get(CharacterPublicationRepository), module.get(SplitMessageTransport), guides as never, access)
      await listener.accessChanged('100', 'other')
      expect(access.canEditInThread).not.toHaveBeenCalled()
      await listener.accessChanged('100', '200')
      expect(guides.wake).not.toHaveBeenCalled()
      jest.mocked(access.canEditInThread).mockResolvedValue(true)
      await listener.accessChanged('100', '300')
      expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.withdrawal?.view).toEqual({ state: 'reserved', opId: 'stop-view', messageId: '111' })
      expect((await jobs.findOne({ characterId: deletedId }))?.view).toEqual({ state: 'reserved', opId: 'stop-view', messageId: '112' })
      expect(guides.wake).toHaveBeenCalledTimes(2)
      await listener.accessChanged('100')
      expect(guides.wake).toHaveBeenCalledTimes(2)
      await jobs.deleteOne({ characterId: deletedId })
    })

    it('Bot投稿イベントは元スレッドのGET照合後にだけ未確認の案内IDを確定する', async () => {
      const owner = authenticatedUser.discordUserId, characterId = uuidv4(), opId = 'abcdefghijklmnopqrstuv'
      await characterModel.create({ characterId, characterName: '照合', discordUserId: owner,
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'guide', bindingGeneration: 1,
          binding: { guildId: '100', threadId: '200', parentId: '300' }, viewMessage: { state: 'uncertain', opId }, controlDelivery: { state: 'none' } } })
      const discord = { getClient: () => ({ user: { id: 'test' } }) }
      const guides = { settleActive: jest.fn(), wake: jest.fn() }
      const listener = new SplitThreadEvents(discord as never, module.get(CharacterPublicationRepository), module.get(SplitMessageTransport), guides as never, module.get(RebindTargetService))
      const body = { guild_id: '100', channel_id: '200', id: '123', author: { id: 'test', bot: true }, embeds: [{ footer: { text: opId } }] }
      const http = jest.spyOn(global, 'fetch')
      try {
        await listener.messageCreated({ ...body, author: { id: 'other', bot: true } })
        await listener.messageCreated({ ...body, guild_id: '400' })
        expect(http).not.toHaveBeenCalled()
        http.mockResolvedValueOnce(new Response(JSON.stringify({ ...body, author: { id: 'wrong', bot: true } })))
        await listener.messageCreated(body)
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.viewMessage.state).toBe('uncertain')
        http.mockResolvedValueOnce(new Response(JSON.stringify(body)))
        await listener.messageCreated(body)
        await listener.messageCreated(body)
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.viewMessage).toMatchObject({ state: 'delivered', messageId: '123', opId })
        expect(http.mock.calls.map(([, options]) => options?.method ?? 'GET')).toEqual(['GET','GET'])
        expect(guides.wake).toHaveBeenCalledTimes(1)
      } finally { http.mockRestore() }
    })

    it('同じキャラの画像とパネルは送信予約が競合しても一方だけが開始し、確定後に他方が進む', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '配信順', discordUserId: owner, sheet: { templateId: 'tpl', templateVersion: '1', revision: 1, values: {} },
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0,22), publicationState: 'applying',
          operationFenceVersion: 2, bindingGeneration: 1, transition: { requestId: uuidv4(),
            view: { state: 'reserved', opId: 'view', messageId: '16' }, control: { state: 'reserved', opId: 'control', messageId: '17' } } } })
      const repo = module.get(CharacterPublicationRepository), source = (await repo.source(characterId, owner))!
      const [view, control] = await Promise.all([repo.claimDelivery(source, 'view'), repo.claimDelivery(source, 'control')])
      expect(Number(view) + Number(control)).toBe(1)
      const first = view ? 'view' : 'control', second = view ? 'control' : 'view'
      const intent = source.discordSheet!.transition![first]
      await repo.recordDelivery(source, first, { ...intent, state: 'confirmed' })
      expect(await repo.claimDelivery((await repo.source(characterId, owner))!, second)).toBe(true)
    })

    it('画像だけが429待ちでも、確定済みHPを同じパネルへ送り、追加範囲は開放しない', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      const retryAt = new Date(Date.now() + 120_000)
      await characterModel.create({ characterId, characterName: '切替中', discordUserId: owner, discordThreadId: 'thread',
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 3, values: { hp: 8 } },
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'applying',
          publicationVersion: 2, operationFenceVersion: 2, bindingGeneration: 0, actionGeneration: 2,
          binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' },
          viewMessage: { state: 'delivered', opId: 'old-view', messageId: '16' },
          controlDelivery: { state: 'delivered', opId: 'old-panel', messageId: '17' },
          transition: { requestId: uuidv4(), phase: 'apply', settings: { layoutId: 'card', imageOutputRefs: [], panelPaletteRefs: [] },
            sheetRevision: 2, createdAt: new Date(), commonActionKeys: ['B'], actionKeys: ['B','C'],
            view: { state: 'reserved', messageId: '16', opId: 'image', retryAt },
            control: { state: 'confirmed', messageId: '17', opId: 'panel', linkedMessageId: '16', valueRevision: 2, imageConfirmed: false } } } })
      const send = jest.spyOn(module.get(SplitMessageTransport), 'publish').mockResolvedValue({ state: 'delivered', messageId: '17' })
      const panel = jest.spyOn(module.get(PreviewInputService), 'panel').mockImplementation(async source => ({
        name: '共通範囲', resources: [{ label: 'HP', value: String(source.sheet!.values.hp) }], pinned: [], groups: []
      }))
      try {
        const worker = module.get(SplitPublicationDelivery)
        await worker.deliver(characterId, owner)
        await worker.deliver(characterId, owner)
        expect(send).toHaveBeenCalledTimes(1)
        const [[thread, messageId, , payload]] = send.mock.calls
        expect([thread, messageId]).toEqual(['thread', '17'])
        expect(JSON.stringify(payload)).toContain('HP 8')
        const current = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(current).toMatchObject({ publicationState: 'applying', publicationVersion: 2,
          transition: { commonActionKeys: ['B'], view: { opId: 'image', retryAt }, control: { state: 'confirmed', valueRevision: 3 } } })
      } finally { send.mockRestore(); panel.mockRestore() }
    })

    it('反映受付前に始まったパネル編集の確定欠落は現行の反映要求を一度だけ終端にする', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      const requestId = uuidv4(), attemptId = uuidv4()
      await characterModel.create({ characterId, characterName: '切替中', discordUserId: owner, discordThreadId: 'thread',
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 3, values: {} },
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'published',
          publicationVersion: 3, operationFenceVersion: 2, bindingGeneration: 0, actionGeneration: 1,
          binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' }, viewMessage: { state: 'none' },
          controlDelivery: { state: 'delivered', opId: 'published', messageId: '17' }, panelSync: { state: 'sending', opId: 'prior' } } })
      const repo = module.get(CharacterPublicationRepository), prior = await repo.source(characterId, owner)
      await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.publicationState': 'applying',
        'discordSheet.transition': { requestId, requestAttemptId: attemptId, payloadDigest: 'digest' } },
        $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1 } })
      await repo.recordPanel(prior!, 'prior', 'uncertain')
      const status = await request(app.getHttpServer()).get('/characters/' + characterId + '/discord-sheet').expect(200)
      expect(status.body.data.controlDelivery).toMatchObject({ state: 'uncertain', opId: 'prior', messageId: '17' })
      await repo.recordPanel(prior!, 'prior', 'missing')
      await repo.recordPanel(prior!, 'prior', 'missing')
      const current = await characterRepository.findDiscordSheetForOwner(characterId, owner)
      expect(current).toMatchObject({ publicationState: 'awaitingRepair', publicationVersion: 5, effectivePanelRefs: [],
        controlDelivery: { state: 'missing', missingGeneration: 5, messageId: '17' },
        acceptedOperations: [{ requestId, attemptId, payloadDigest: 'digest', state: 'awaitingRepair' }] })
      expect(current?.panelSync).toBeUndefined()
    })

    it.each(['delivered', 'blocked', 'missing'] as const)('停止受付後は先行する値表示PATCHの%sが判明するまで同じIDに上書きしない', async outcome => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '操作中', discordUserId: owner, discordThreadId: 'thread',
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 2, values: {} },
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'published',
          publicationVersion: 3, operationFenceVersion: 2, bindingGeneration: 0, actionGeneration: 1,
          binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' }, viewMessage: { state: 'none' },
          controlDelivery: { state: 'delivered', opId: 'published', messageId: '17' }, panelSync: { state: 'sending', opId: 'prior' } } })
      const repo = module.get(CharacterPublicationRepository)
      const before = await repo.source(characterId, owner)
      const time = Date.now().toString(16).padStart(12, '0')
      const requestId = time.slice(0, 8) + '-' + time.slice(8) + '-7000-8000-000000000001'
      await request(app.getHttpServer()).post('/characters/' + characterId + '/discord-sheet/withdraw')
        .send({ requestId, expectedPublicationVersion: 3 }).expect(202)
      const stop = jest.spyOn(module.get(SplitMessageTransport), 'withdraw').mockResolvedValue({ state: 'missing' })
      try {
        expect((await repo.source(characterId, owner))?.discordSheet).toMatchObject({ publicationState: 'withdrawing', effectivePanelRefs: [],
          withdrawal: { control: { state: 'uncertain', predecessorOpId: 'prior', messageId: '17' } } })
        const worker = module.get(SplitPublicationDelivery)
        await worker.deliver(characterId, owner)
        expect(stop).not.toHaveBeenCalled()
        await repo.recordPanel(before!, 'prior', outcome)
        await worker.deliver(characterId, owner)
        expect(stop).toHaveBeenCalledTimes(outcome === 'missing' ? 0 : 1)
        if (outcome !== 'missing') expect(stop).toHaveBeenCalledWith('thread', '17', expect.any(String))
        expect((await repo.source(characterId, owner))?.discordSheet?.publicationState).toBe('withdrawn')
      } finally { stop.mockRestore() }
    })

    it('案内POSTの途中で停止し、遅れて確定したIDを停止編集する。添付が残る応答では完了しない', async () => {
      const characterId = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, characterName: '途中停止', discordUserId: owner, discordThreadId: 'thread', discordChannelId: 'parent',
        discordSheet: { schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', publicationState: 'guide', settingsRevision: 0, bindingGeneration: 0,
          publicationVersion: 1, operationFenceVersion: 1, actionGeneration: 0, nextSnapshotNumber: 1,
          binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' },
          viewMessage: { state: 'sending', opId: 'in-flight' }, controlDelivery: { state: 'reserved', opId: 'not-yet-sent' } } })
      const http = request(app.getHttpServer()), base = '/characters/' + characterId + '/discord-sheet'
      const stamp = Date.now().toString(16).padStart(12, '0')
      const requestId = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001'
      const stop = await http.post(base + '/withdraw').send({ requestId, expectedPublicationVersion: 1 }).expect(202)
      const worker = module.get(SplitPublicationDelivery)
      const send = jest.spyOn(global, 'fetch').mockImplementation(async (_, opts) => new Response(JSON.stringify({
        ...JSON.parse(String(opts?.body)), id: '17', channel_id: 'thread', attachments: [{ id: 'still-here' }] })))
      try {
        await worker.deliver(characterId, owner)
        expect(send).not.toHaveBeenCalled()
        expect((await http.get(stop.body.data.statusUrl)).body.data.state).toBe('accepted')
        await characterRepository.finishGuideSide(characterId, 0, 'viewMessage', 'in-flight', { state: 'delivered', messageId: '17', opId: 'in-flight' })
        await worker.deliver(characterId, owner)
        expect(send.mock.calls.map(([url, opts]) => [String(url).split('/').pop(), opts?.method])).toEqual([['17', 'PATCH']])
        const state = await characterRepository.findDiscordSheetForOwner(characterId, owner)
        expect(state).toMatchObject({ publicationState: 'withdrawing', withdrawal: { view: { state: 'uncertain', messageId: '17' },
          control: { state: 'confirmed' } } })
        send.mockResolvedValueOnce(new Response(JSON.stringify({ id: '17', channel_id: 'thread', author: { id: 'test', bot: true },
          content: 'このキャラクターのDiscord掲載は停止しました。', attachments: [{ id: 'still-here' }], embeds: [], components: [] })))
        await worker.deliver(characterId, owner)
        expect(send.mock.calls.map(([, opts]) => opts?.method ?? 'GET')).toEqual(['PATCH', 'GET'])
        expect((await characterRepository.findDiscordSheetForOwner(characterId, owner))?.withdrawal?.view.state).toBe('uncertain')
      } finally { send.mockRestore() }
    })
    async function interactionFixture() {
      const characterId = uuidv4(), templateId = uuidv4(), owner = authenticatedUser.discordUserId, publicationId = 'abcdefghijklmnopqrstuv'
      const tpl = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
      await tpl.collection.insertOne({ templateId, version: '1', authorDiscordUserId: owner, status: 'published', schemaVersion: 3,
        name: '値変更試験', gameSystemId: 'DiceBot', sections: [{ id: 'main', label: '能力', fields: [
          { id: 'hp', uid: 'hp', label: '体力', type: 'track', min: 0, max: 10, style: 'gauge', role: { kind: 'resource', deltas: [-1, 1] } }
        ] }], tables: [], settings: { rounding: 'floor' } })
      const entry = { key: 'swing', fieldRef: { uid: 'skill' }, kind: 'roll' as const, notation: '2d6', label: '剣', group: '戦闘' }
      const ref = { key: 'a', fieldRef: { uid: 'hp' } }
      await characterModel.create({ characterId, characterName: 'ルカ', discordUserId: owner, discordThreadId: 'thread', discordChannelId: 'parent',
        sheet: { templateId, templateVersion: '1', revision: 1, visibility: 'private', values: { hp: { parts: { base: 8, other: 0 } } } },
        palette: [{ ...ref, kind: 'resource', label: '体力', group: '能力', deltas: [-1, 1] }, entry], computedCache: {}, hub: { status: 'active' },
        discordSheet: { schemaVersion: 1, publicationId, publicationState: 'published', bindingGeneration: 3, actionGeneration: 7,
          actionScope: { templateId, templateVersion: '1', bindingGeneration: 3 },
          binding: { guildId: 'guild', threadId: 'thread', parentId: 'parent' }, effectivePanelRefs: [ref, { key: entry.key, fieldRef: entry.fieldRef }],
          controlDelivery: { state: 'delivered', messageId: '12' } } })
      const service = new CharacterSheetOperationService(characterRepository, module.get(CharacterSheetTemplateService),
        new SheetMaterializerService(), module.get(DiceExecutionService), typedEventService)
      const snowflake = (n: number) => (((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(n)).toString()
      const first = { interactionId: snowflake(1), characterId, actorId: owner, publicationId, generation: 7, templateId,
        templateVersion: '1', guildId: 'guild', threadId: 'thread', parentId: 'parent', bindingGeneration: 3, controlId: '12',
        fieldRef: ref.fieldRef, paletteKey: 'a', delta: 1 }
      return { service, first, snowflake, characterId, entry }
    }
    async function ownerResourceButton() {
      const { service, first, characterId, snowflake } = await interactionFixture()
      const settings = { layoutId: 'reading', panelPaletteRefs: [{ key: 'a', fieldRef: first.fieldRef }], imageOutputRefs: [first.fieldRef] }
      await characterModel.updateOne({ characterId }, { $set: {
        'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1, 'discordSheet.activeSettingsRevision': 1,
        'discordSheet.activeSettings': settings, 'discordSheet.deliveredPanelRevision': 1,
        'discordSheet.publishedImage': { snapshotId: uuidv4(), snapshotNumber: 1, createdAt: new Date(), sheetRevision: 1 },
        'discordSheet.viewMessage': { state: 'delivered', messageId: '11' } } })
      const controls = await buildSplitControls({ publicationKey: first.publicationId, generation: first.generation,
        palette: [{ key: 'a', fieldRef: first.fieldRef, kind: 'resource', label: '体力', group: '能力', deltas: [-1, 1] }],
        panelRefs: settings.panelPaletteRefs })
      const button = controls.groupPage(controls.groupBrowser(1).options[0].value, 1, true).actions.find(a => a.label === '体力 +1')!
      const interaction = { id: first.interactionId, customId: button.customId, channelId: 'thread', guildId: 'guild', user: { id: first.actorId },
        channel: { isThread: () => true, parentId: 'parent' }, applicationId: 'test', message: { id: '12', author: { id: 'test' }, flags: { has: () => false } },
        reply: jest.fn(), editReply: jest.fn() }
      const config = module.get(AppConfigService), transport = module.get(SplitMessageTransport)
      const handler = new SplitPanelInteractions(module.get(CharacterPublicationRepository), config, {} as SplitRollService, service)
      return { characterId, first, snowflake, interaction, handler, config, transport }
    }
    it('HP保存中は本人だけに変更中を示し、確定後は走査・台帳転記を待たず既存パネルに届ける', async () => {
      const { characterId, snowflake, interaction, handler, config, transport } = await ownerResourceButton()
      const worker = new SplitGuideWorker(characterRepository, transport, config, module.get(SplitPublicationDelivery), typedEventService,
        new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      // Disable the entire periodic sweep, including unrelated pending cleanup jobs.
      const scan = jest.spyOn(worker as unknown as { scan(): void }, 'scan').mockImplementation(() => {})
      let release!: () => void, transferring: Promise<unknown> | undefined
      const hold = new Promise<void>(resolve => { release = resolve })
      const receipts = characterRepository.resourceReceipts, transfer = receipts.transfer.bind(receipts)
      const paused = jest.spyOn(receipts, 'transfer').mockImplementation((...args) => {
        const pending = hold.then(() => transfer(...args))
        transferring = pending
        return pending
      })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ id: '12', channel_id: 'thread', attachments: [] }))
      const save = characterRepository.saveSheetMaterialized.bind(characterRepository)
      const saving = jest.spyOn(characterRepository, 'saveSheetMaterialized').mockImplementationOnce(async (...args) => {
        expect(interaction.reply).toHaveBeenCalledWith({ content: '変更中…', flags: MessageFlags.Ephemeral })
        expect(interaction.editReply).not.toHaveBeenCalled()
        expect(wire).not.toHaveBeenCalled()
        expect((await characterModel.collection.findOne({ characterId }))?.sheet.values.hp.parts.base).toBe(8)
        return save(...args)
      })
      try {
        await worker.onApplicationBootstrap()
        await handler.execute(interaction as unknown as ButtonInteraction)
        await worker.settleActive(characterId)
        expect(saving).toHaveBeenCalledTimes(1)
        expect(paused).toHaveBeenCalled()
        expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('8 → 9') }))
        expect(wire.mock.calls.map(([url, options]) => [String(url).split('/').pop(), options?.method])).toEqual([['12', 'PATCH']])
        expect(JSON.parse(String(wire.mock.calls[0][1]?.body)).embeds[0].description).toContain('体力 9')
        await characterModel.updateOne({ characterId }, { $inc: { 'discordSheet.actionGeneration': 1 }, $set: { 'discordSheet.effectivePanelRefs': [] } })
        await handler.execute({ ...interaction, id: snowflake(2) } as unknown as ButtonInteraction)
        expect(interaction.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining('開き直して') }))
        expect(wire).toHaveBeenCalledTimes(1)
      } finally {
        release()
        await transferring
        await worker.onModuleDestroy()
        saving.mockRestore(); wire.mockRestore(); paused.mockRestore(); scan.mockRestore()
      }
    })
    it('HP書込みの前に失敗して受付がなければ成功を返さず、同じ操作を再送できる', async () => {
      const { service, first, characterId } = await interactionFixture()
      const save = jest.spyOn(characterRepository, 'saveSheetMaterialized').mockRejectedValueOnce(new Error('test: before HP write'))
      const notices = jest.spyOn(typedEventService, 'emit')
      try {
        await expect(service.applySplitResourceDelta(first)).rejects.toThrow('before HP write')
        expect(await characterRepository.resourceReceipts.known(first.interactionId, characterId)).toBeNull()
        expect((await characterModel.collection.findOne({ characterId }))?.sheet.revision).toBe(1)
        expect(notices).not.toHaveBeenCalledWith('character.sheet.values.saved', expect.anything())
        expect(await service.applySplitResourceDelta(first)).toMatchObject({ state: 'applied', before: 8, after: 9, revision: 2 })
      } finally { notices.mockRestore(); save.mockRestore() }
    })

    it.each(['rejected', 'lost-ack'] as const)('HPの確定結果は別の値更新と再起動を経ても同じ本人に戻る %s', async outcome => {
      const { characterId, first, snowflake, interaction, handler, config, transport } = await ownerResourceButton()
      const worker = new SplitGuideWorker(characterRepository, transport, config, module.get(SplitPublicationDelivery), typedEventService,
        new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      const scan = jest.spyOn(worker as unknown as { scan(): void }, 'scan').mockImplementation(() => {})
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ id: '12', channel_id: 'thread', attachments: [] }))
      const save = characterRepository.saveSheetMaterialized.bind(characterRepository)
      const saving = jest.spyOn(characterRepository, 'saveSheetMaterialized').mockImplementationOnce(async (...args) => {
        if (outcome === 'rejected') {
          await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.effectivePanelRefs': [] } })
          return save(...args)
        }
        expect(await save(...args)).not.toBeNull()
        throw new Error('test: HP save acknowledgement lost')
      })
      const expectedReply = outcome === 'rejected' ? '開き直して' : '8 → 9'
      try {
        await worker.onApplicationBootstrap()
        await handler.execute(interaction as unknown as ButtonInteraction)
        expect(interaction.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining(expectedReply) }))
        await worker.settleActive(characterId)
        expect(wire).toHaveBeenCalledTimes(outcome === 'rejected' ? 0 : 1)
        await characterModel.updateOne({ characterId }, { $set: { 'discordSheet.effectivePanelRefs': [{ key: 'a', fieldRef: first.fieldRef }] } })
        await handler.execute({ ...interaction, id: snowflake(2) } as unknown as ButtonInteraction)
        await worker.settleActive(characterId)
        const expectedDelta = outcome === 'rejected' ? 1 : 2
        expect(interaction.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining(outcome === 'rejected' ? '8 → 9' : '9 → 10') }))
        expect(wire.mock.calls.map(([url, options]) => [String(url).split('/').pop(), options?.method])).toEqual(Array(expectedDelta).fill(['12', 'PATCH']))
        const before = (await characterModel.collection.findOne({ characterId }))!.sheet
        expect(before).toMatchObject({ revision: 1 + expectedDelta, values: { hp: { parts: { other: expectedDelta } } } })
        await characterRepository.resourceReceipts.transferPending(characterId)
        const restarted = new SplitPanelInteractions(new CharacterPublicationRepository(characterModel), config, {} as SplitRollService,
          new CharacterSheetOperationService(new CharacterRepository(characterModel), module.get(CharacterSheetTemplateService),
            new SheetMaterializerService(), module.get(DiceExecutionService), typedEventService))
        const editMessage = jest.fn()
        await restarted.execute({ ...interaction, reply: jest.fn().mockRejectedValue({ code: 40060 }),
          webhook: { editMessage } } as unknown as ButtonInteraction)
        expect(editMessage).toHaveBeenCalledWith('@original', expect.objectContaining({ content: expect.stringContaining(expectedReply) }))
        await worker.settleActive(characterId)
        expect((await characterModel.collection.findOne({ characterId }))!.sheet).toEqual(before)
        expect(wire).toHaveBeenCalledTimes(expectedDelta)
        expect((await characterRepository.findDiscordSheetForOwner(characterId, first.actorId))?.deliveredPanelRevision).toBe(before.revision)
      } finally { await worker.onModuleDestroy(); saving.mockRestore(); wire.mockRestore(); scan.mockRestore() }
    })

    it.each(['stop-first', 'save-first'] as const)('HPボタンを認可した後の保存と掲載停止を同じキャラで順序付ける %s', async order => {
      const { characterId, first, interaction, handler } = await ownerResourceButton()
      const stamp = Date.now().toString(16).padStart(12, '0'), requestId = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001'
      const http = request(app.getHttpServer()), path = '/characters/' + characterId + '/discord-sheet'
      const sequence: string[] = []
      const stop = async () => {
        await http.post(path + '/withdraw').send({ expectedPublicationVersion: 1, requestId }).expect(202)
        sequence.push('stopped')
      }
      const save = characterRepository.saveSheetMaterialized.bind(characterRepository)
      const saving = jest.spyOn(characterRepository, 'saveSheetMaterialized').mockImplementationOnce(async (...args) => {
        sequence.push('authorized')
        if (order === 'stop-first') await stop()
        const result = await save(...args)
        sequence.push(result ? 'saved' : 'refused')
        if (order === 'save-first') await stop()
        return result
      })
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, opts) =>
        Response.json({ ...JSON.parse(String(opts?.body)), id: String(url).split('/').pop(), channel_id: 'thread' }))
      try {
        await handler.execute(interaction as unknown as ButtonInteraction)
        const saved = order === 'save-first'
        expect(sequence).toEqual(saved ? ['authorized', 'saved', 'stopped'] : ['authorized', 'stopped', 'refused'])
        expect(interaction.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining(saved ? '8 → 9' : '開き直して') }))
        const worker = module.get(SplitPublicationDelivery)
        await worker.deliver(characterId, first.actorId)
        await worker.recoverSends()
        await worker.deliver(characterId, first.actorId)
        const sheet = (await characterModel.collection.findOne({ characterId }))!.sheet
        expect(sheet.revision).toBe(saved ? 2 : 1)
        expect(sheet.values.hp.parts).toEqual({ base: 8, other: saved ? 1 : 0 })
        expect((await http.get(path).expect(200)).body.data.publicationState).toBe('withdrawn')
        expect(wire.mock.calls.map(([url, opts]) => [String(url).split('/').pop(), opts?.method, JSON.parse(String(opts?.body)).content])).toEqual([
          ['11', 'PATCH', 'このキャラクターのDiscord掲載は停止しました。'], ['12', 'PATCH', 'このキャラクターのDiscord掲載は停止しました。'] ])
        expect((await characterRepository.guideWorkCandidates()).map(row => row.characterId)).not.toContain(characterId)
      } finally { saving.mockRestore(); wire.mockRestore() }
    })

    it('所有者の値変更だけを掲載世代で条件保存し、並列操作・21件後の再送・停止後の拒否を確定する', async () => {
      const { service, first, snowflake, characterId } = await interactionFixture()
      const success = { state: 'applied', before: 8, after: 9, revision: 2 }
      const pair = await Promise.all([service.applySplitResourceDelta(first), service.applySplitResourceDelta(first)])
      expect(pair).toEqual([expect.objectContaining(success), expect.objectContaining(success)])
      for (let n = 2; n <= 22; n++) {
        expect(await service.applySplitResourceDelta({ ...first, interactionId: snowflake(n) })).toMatchObject({ state: 'applied', revision: n + 1 })
      }
      expect(await service.applySplitResourceDelta(first)).toMatchObject(success)
      const guest = { ...first, interactionId: snowflake(23), actorId: 'guest' }
      expect(await service.applySplitResourceDelta(guest)).toMatchObject({ state: 'rejected' })
      const halted = { ...first, interactionId: snowflake(24) }
      await characterModel.updateOne({ characterId }, { $inc: { 'discordSheet.actionGeneration': 1 }, $set: { 'discordSheet.effectivePanelRefs': [] } })
      expect(await service.applySplitResourceDelta(halted)).toMatchObject({ state: 'rejected' })
      expect(await service.applySplitResourceDelta(first)).toMatchObject(success)
      expect((await characterModel.findOne({ characterId }).lean())?.sheet?.revision).toBe(23)
    })
    it.each(['count', 'bytes'] as const)('共通受付が%sの上限に達しても既知IDを返し、転記が回復すれば同じ新規操作を受け付ける', async boundary => {
      const { service, first, snowflake, characterId, entry } = await interactionFixture()
      const rolls = new SplitRollRepository(characterModel)
      const createdAt = new Date(Date.now() - 1000)
      const pending = Array.from({ length: boundary === 'count' ? 256 : 128 }, (_, n) => ({
        _id: snowflake(500 + n), attemptId: uuidv4(), actorId: first.actorId, publicationId: first.publicationId,
        threadId: first.threadId, parentId: first.parentId, characterId, state: 'accepted' as const, createdAt,
        label: '剣', notation: '2d6', ...(boundary === 'bytes' && { encryptedReplyToken: 'x'.repeat(8192) })
      }))
      if (boundary === 'bytes') {
        for (const row of pending) row.encryptedReplyToken = 'x'.repeat(7800)
        const free = 1_048_576 - mongo.BSON.calculateObjectSize({ pending })
        expect(free).toBeGreaterThanOrEqual(0)
        pending[0].encryptedReplyToken += 'x'.repeat(free)
        expect(mongo.BSON.calculateObjectSize({ pending })).toBe(1_048_576)
      }
      await characterModel.collection.updateOne({ characterId }, { $set: { 'discordSheet.pendingRolls': pending } })
      const records = characterModel.db.collection('character_split_rolls')
      const unavailable = jest.spyOn(records, 'findOneAndUpdate').mockRejectedValue(new Error('test: transfer unavailable'))
      const roll = { ...first, interactionId: snowflake(1), entry }
      const delta = { ...first, interactionId: snowflake(2) }
      try {
        expect(await rolls.begin({ ...roll, interactionId: pending[0]._id })).toMatchObject({ kind: 'existing', record: { _id: pending[0]._id } })
        expect(await rolls.begin(roll)).toEqual({ kind: 'busy' })
        expect(await service.applySplitResourceDelta(delta)).toEqual({ state: 'busy' })
        const document = await characterModel.collection.findOne({ characterId })
        expect(document?.sheet?.revision).toBe(1)
        expect(document?.discordSheet?.pendingRolls).toHaveLength(pending.length)
        expect(await records.countDocuments({ characterId })).toBe(0)
      } finally { unavailable.mockRestore() }
      // HP更新が、同じ欄を占めたダイスの転記を先に進める。
      expect(await service.applySplitResourceDelta(delta)).toMatchObject({ state: 'applied', before: 8, after: 9, revision: 2 })
      // 1件転記すれば足りる。残りの転記を待たずに同じ操作へ結果を返す。
      expect(await records.countDocuments({ characterId })).toBe(1)
      expect((await characterModel.collection.findOne({ characterId }))?.discordSheet?.pendingRolls).toHaveLength(pending.length - 1)
      expect(await service.applySplitResourceDelta(delta)).toMatchObject({ state: 'applied', revision: 2 })
    })

    it('HPの未転記欄が満杯でも元の更新結果を返し、判定の受付でもHP台帳に空きを作る', async () => {
      const { service, first, characterId, snowflake, entry } = await interactionFixture()
      const pending = Array.from({ length: 256 }, (_, n) => ({ _id: n ? snowflake(n + 100) : first.interactionId,
        characterId, actorId: first.actorId, publicationId: first.publicationId, threadId: first.threadId, parentId: first.parentId,
        state: 'applied' as const, before: 7, after: 8, revision: 1, expireAt: new Date(Date.now() + 86_400_000) }))
      await characterModel.collection.updateOne({ characterId }, { $set: { 'discordSheet.pendingDeltas': pending } })
      const receipts = characterModel.db.collection('character_split_resource_receipts')
      const unavailable = jest.spyOn(receipts, 'findOneAndUpdate').mockRejectedValue(new Error('test: transfer unavailable'))
      const repo = new SplitRollRepository(characterModel)
      const request = { ...first, interactionId: snowflake(700), entry }
      try {
        expect(await service.applySplitResourceDelta(first)).toMatchObject({ state: 'applied', before: 7, after: 8, revision: 1 })
        expect(await repo.begin(request)).toEqual({ kind: 'busy' })
        expect(await repo.find(request.interactionId)).toBeNull()
        expect((await characterModel.collection.findOne({ characterId }))?.discordSheet?.pendingDeltas).toHaveLength(256)
      } finally { unavailable.mockRestore() }
      expect(await repo.begin(request)).toMatchObject({ kind: 'new' })
      expect(await repo.begin(request)).toMatchObject({ kind: 'existing' })
      expect(await receipts.countDocuments({ characterId })).toBe(1)
      expect((await characterModel.collection.findOne({ characterId }))?.discordSheet?.pendingDeltas).toHaveLength(255)
      expect(await service.applySplitResourceDelta(first)).toMatchObject({ state: 'applied', revision: 1 })
      expect((await characterModel.collection.findOne({ characterId }))?.sheet?.revision).toBe(1)
    })

    it('HP操作の拒否を本体に確定した後は、転記先が停止しても本人に拒否結果を返す', async () => {
      const { service, first, characterId } = await interactionFixture()
      const receipts = characterModel.db.collection('character_split_resource_receipts')
      const transfer = jest.spyOn(receipts, 'findOneAndUpdate').mockRejectedValue(new Error('test: transfer unavailable'))
      const guest = { ...first, actorId: 'guest' }
      try {
        expect(await service.applySplitResourceDelta(guest)).toMatchObject({ state: 'rejected' })
        expect(await service.applySplitResourceDelta(guest)).toMatchObject({ state: 'rejected' })
        const doc = await characterModel.collection.findOne({ characterId })
        expect(doc?.sheet?.revision).toBe(1)
        expect(doc?.discordSheet?.pendingDeltas).toHaveLength(1)
        expect(await receipts.countDocuments({ characterId })).toBe(0)
      } finally { transfer.mockRestore() }
      await characterRepository.resourceReceipts.transferPending(characterId)
      expect(await receipts.countDocuments({ characterId })).toBe(1)
      expect(await service.applySplitResourceDelta(guest)).toMatchObject({ state: 'rejected' })
    })

    it('受付は収まっても値の再計算結果が文書上限を超えるHP操作は混雑で返し、空きが戻れば同じIDを使える', async () => {
      const { service, first, characterId } = await interactionFixture()
      const records = characterModel.db.collection(characterModel.collection.collectionName)
      // 保存済みのキャラ属性を大きくし、受付1件だけなら収まる空きを残す。
      await records.updateOne({ characterId }, { $set: { retainedData: '' } })
      const current = await records.aggregate([{ $match: { characterId } }, { $project: { bytes: { $bsonSize: '$$ROOT' } } }]).next()
      if (!current) throw new Error('missing character fixture')
      const receipt = { _id: first.interactionId, actorId: first.actorId, parentId: first.parentId, threadId: first.threadId, characterId,
        publicationId: first.publicationId, state: 'applied', revision: 2, before: 8, after: 9, expireAt: new Date() }
      const free = mongo.BSON.calculateObjectSize(receipt) + 80
      await records.updateOne({ characterId }, { $set: { retainedData: 'x'.repeat(16_777_216 - current.bytes - free) } })
      // 実テンプレートの再計算で長いラベルを持つ投影を生成する。
      const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
      await templates.collection.updateOne({ templateId: first.templateId }, { $set: { 'sections.0.fields.0.label': '体'.repeat(128) } })
      expect(await service.applySplitResourceDelta(first)).toEqual({ state: 'busy' })
      expect(await characterRepository.resourceReceipts.known(first.interactionId, characterId)).toBeNull()
      expect(await records.findOne({ characterId }, { projection: { 'sheet.revision': 1 } })).toMatchObject({ sheet: { revision: 1 } })
      await records.updateOne({ characterId }, { $unset: { retainedData: '' } })
      expect(await service.applySplitResourceDelta(first)).toMatchObject({ state: 'applied', before: 8, after: 9, revision: 2 })
    })

    it('判定とHPの初回受付は生成後15分未満、期限ちょうどでも既知IDには元の結果を返す', async () => {
      const { service, first, entry, characterId } = await interactionFixture()
      const rolls = new SplitRollRepository(characterModel)
      const base = Date.now()
      const id = (n: number) => (((BigInt(base) - 1420070400000n) << 22n) + BigInt(n)).toString()
      const roll = { ...first, interactionId: id(1), entry }, delta = { ...first, interactionId: id(2) }
      const now = jest.spyOn(Date, 'now').mockReturnValue(base + 899999)
      try {
        expect(await rolls.begin(roll)).toMatchObject({ kind: 'new' })
        expect(await service.applySplitResourceDelta(delta)).toMatchObject({ state: 'applied', before: 8, after: 9, revision: 2 })
        now.mockReturnValue(base + 900000)
        expect(await rolls.begin({ ...roll, interactionId: id(3) })).toEqual({ kind: 'stale' })
        expect(await service.applySplitResourceDelta({ ...delta, interactionId: id(4) })).toEqual({ state: 'rejected' })
        expect(await rolls.begin(roll)).toMatchObject({ kind: 'existing', record: { _id: id(1) } })
        expect(await service.applySplitResourceDelta(delta)).toMatchObject({ state: 'applied', revision: 2 })
        expect(await rolls.find(id(3))).toBeNull()
        expect(await characterRepository.resourceReceipts.known(id(4), characterId)).toBeNull()
      } finally { now.mockRestore() }

      // 同じCAS式を実Mongoで評価。DBの時計だけを固定し、1ミリ秒の境界を再現する。
      for (const [age, accepted] of [[899999, true], [900000, false]] as const) {
        const expression = receiptCapacity({ _id: id(1) })
        const condition = expression.$and.find(term => term.$lt?.[0] === '$$NOW')
        if (!condition?.$lt) throw new Error('missing database-clock deadline')
        const check = { ...expression, $and: expression.$and.map(term => term === condition
          ? { $lt: [new Date(base + age), condition.$lt![1]] } : term) }
        const row = await characterModel.collection.aggregate([{ $match: { characterId } }, { $project: { accepted: check } }]).next()
        expect(row?.accepted).toBe(accepted)
      }
      expect((await characterModel.collection.findOne({ characterId }))?.sheet?.revision).toBe(2)
    })

    it.each([
      { aheadBy: 5000, rollState: 'new', resourceState: 'applied', sheetRevision: 2 },
      { aheadBy: 5001, rollState: 'stale', resourceState: 'rejected', sheetRevision: 1 }
    ])('Discordの時計が $aheadBy ms 進んでいるときの判定とHP変更', async ({ aheadBy, rollState, resourceState, sheetRevision }) => {
      const { service, first, entry, characterId } = await interactionFixture()
      const rolls = new SplitRollRepository(characterModel)
      const base = Date.now()
      const id = (n: number) => (((BigInt(base) - 1420070400000n) << 22n) + BigInt(n)).toString()
      const now = jest.spyOn(Date, 'now').mockReturnValue(base - aheadBy)
      try {
        expect(await rolls.begin({ ...first, interactionId: id(1), entry })).toMatchObject({ kind: rollState })
        expect(await service.applySplitResourceDelta({ ...first, interactionId: id(2) })).toMatchObject({ state: resourceState })
        expect((await characterModel.collection.findOne({ characterId }))?.sheet?.revision).toBe(sheetRevision)
      } finally { now.mockRestore() }
    })

    it.each(['success', 'empty-details', 'forbidden', 'uncertain', 'image-waiting', 'image-uncertain'] as const)('判定のDB・親HTTP・履歴を順に止めても同時再送から本人の%s通知を上書きしない', async outcome => {
      const { first, entry, service, characterId, snowflake } = await interactionFixture()
      function gate() {
        let open!: () => void
        const promise = new Promise<void>(resolve => { open = resolve })
        return { open, promise }
      }
      const reading = gate(), read = gate(), posting = gate(), posted = gate(), writing = gate(), written = gate(), notified = gate()
      const events: string[] = []
      const rolls = new SplitRollRepository(characterModel), history = module.get(DiceRollService)
      const find = rolls.find.bind(rolls), save = history.saveSplitRoll.bind(history)
      jest.spyOn(rolls, 'find').mockImplementationOnce(async (...args) => {
        events.push('lookup'); reading.open(); await read.promise; return find(...args)
      })
      const heldHistory = jest.spyOn(history, 'saveSplitRoll').mockImplementation(async (...args) => {
        events.push('history'); writing.open(); await written.promise
        const result = await save(...args)
        events.push('saved'); return result
      })
      const details = outcome === 'empty-details' ? '' : '2D6 ＞ 8'
      const actorId = outcome === 'empty-details' ? first.actorId : 'guest'
      const roll = jest.fn().mockResolvedValue({ success: true, total: 8, details })
      const parentUrl = 'https://discord.com/api/v10/channels/parent/messages'
      const http = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
        if (String(url) !== parentUrl || options?.method !== 'POST') return Response.json({}, { status: 403 })
        events.push('parent'); posting.open(); await posted.promise
        if (outcome === 'uncertain') throw new TypeError('test: lost response')
        return outcome === 'forbidden' ? new Response('{}', { status: 403 }) : Response.json({ id: '98', channel_id: 'parent' })
      })
      const dice = new SplitRollService(rolls, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, history, module.get(SplitMessageTransport))
      const handler = new SplitPanelInteractions(module.get(CharacterPublicationRepository), module.get(AppConfigService), dice, service)
      const controls = await buildSplitControls({ publicationKey: first.publicationId, generation: first.generation, palette: [entry], panelRefs: [entry] })
      const action = controls.groupPage(controls.groupBrowser(1).options[0].value, 1, false).actions[0]
      const imagePending = outcome === 'image-waiting' || outcome === 'image-uncertain'
      const imageRoute = 'PATCH /channels/:channel/messages/:message'
      const limits = module.get(DiscordDeliveryLimitRepository)
      if (imagePending) {
        const actionKeys = [...controls.targets].filter(([, target]) => target.kind === 'roll').map(([key]) => key)
        const retryAt = new Date(Date.now() + 120000), waiting = outcome === 'image-waiting'
        if (waiting) await limits.observe(imageRoute, first.threadId, new Headers(), 120)
        await characterModel.updateOne({ characterId }, { $set: {
          'discordSheet.publicationState': 'applying', 'discordSheet.publicationVersion': 4, 'discordSheet.operationFenceVersion': 1,
          'discordSheet.activeSettingsRevision': 1, 'discordSheet.viewMessage': { state: waiting ? 'delivered' : 'uncertain', messageId: '11', opId: 'image' },
          'discordSheet.transition': { requestId: uuidv4(), phase: 'apply', actionKeys, commonActionKeys: actionKeys,
            view: { state: waiting ? 'reserved' : 'uncertain', messageId: '11', opId: 'image', ...(waiting && { retryAt }) },
            control: { state: 'confirmed', messageId: '12', opId: 'panel', linkedMessageId: '11', valueRevision: 1, imageConfirmed: false } }
        } })
      }
      const interaction = { id: first.interactionId, customId: action.customId, token: 'only-test', channelId: 'thread', guildId: 'guild', user: { id: actorId },
        channel: { isThread: () => true, type: ChannelType.PrivateThread, parentId: 'parent' }, applicationId: 'test', message: { id: '12', author: { id: 'test' }, flags: { has: () => false } },
        reply: jest.fn(async () => { events.push('ack') }), editReply: jest.fn(async () => { events.push('notice'); notified.open() }) }
      const button = interaction as unknown as ButtonInteraction
      const startedAt = Date.now()
      const running = handler.execute(button)
      const progress = (point: ReturnType<typeof gate>) => Promise.race([point.promise, running.then(() => { throw new Error('operation ended before expected event: ' + events.join(',')) })])
      try {
        await progress(reading)
        expect(Date.now() - startedAt).toBeLessThan(3000)
        expect(interaction.reply).toHaveBeenCalledWith({ content: '判定中…', flags: MessageFlags.Ephemeral })
        expect(events).toEqual(['ack', 'lookup'])
        if (imagePending) await module.get(SplitPublicationDelivery).deliver(characterId, first.actorId)
        read.open()
        await progress(posting); await progress(writing)
        await handler.execute(button)
        expect(events).toEqual(['ack', 'lookup', 'parent', 'history'])
        posted.open(); await progress(notified)
        const text = outcome === 'forbidden' ? '送れませんでした' : outcome === 'uncertain' ? '送達は未確認' : '送りました'
        expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(text) }))
        expect(interaction.editReply).toHaveBeenCalledTimes(1)
        expect(roll).toHaveBeenCalledTimes(1)
        expect(http).toHaveBeenCalledTimes(1)
        expect(http.mock.calls[0][0]).toBe(parentUrl)
        expect(JSON.parse(String(http.mock.calls[0][1]?.body))).toEqual({
          content: details || entry.label, nonce: first.interactionId, enforce_nonce: true, allowed_mentions: { parse: [] }
        })
        if (!details) expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('剣（出目 8）') }))
        expect(events).not.toContain('saved')
        written.open(); await running
        expect(await history.findSplitRoll(first.interactionId)).toMatchObject({
          result: 8, discordChannelId: 'parent', userId: actorId, text: details || entry.label, resultDetails: details
        })
        if (imagePending) {
          if (outcome === 'image-waiting') expect(await limits.waitUntil(imageRoute, first.threadId)).toBeInstanceOf(Date)
          const base = '/characters/' + characterId + '/discord-sheet', client = request(app.getHttpServer())
          const stamp = Date.now().toString(16).padStart(12, '0')
          await client.post(base + '/withdraw').send({ requestId: stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001', expectedPublicationVersion: 4 }).expect(202)
          const next = snowflake(27)
          await handler.execute({ ...interaction, id: next } as unknown as ButtonInteraction)
          expect(interaction.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining('開き直して') }))
          expect(roll).toHaveBeenCalledTimes(1)
          expect(http).toHaveBeenCalledTimes(1)
          expect(await history.findSplitRoll(next)).toBeNull()
        }
      } finally {
        read.open(); posted.open(); written.open()
        await running.finally(() => { http.mockRestore(); heldHistory.mockRestore() })
        if (outcome === 'image-waiting') await characterModel.db.collection<{ _id: string }>('discord_bot_delivery_limits').deleteOne({ _id: 'local:' + imageRoute + ':' + first.threadId })
      }
    })

    it('キャラ間のHTTP制限中も本人の判定を受け付け、解除後にパネルと元の親へ各1回届ける', async () => {
      const { first, entry, service, characterId } = await interactionFixture()
      const a = uuidv4(), owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId: a, discordUserId: owner, characterName: '別キャラ', discordThreadId: 'other-thread',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'guide', bindingGeneration: 1,
          binding: { guildId: 'guild', parentId: 'other-parent', threadId: 'other-thread' },
          viewMessage: { state: 'reserved', opId: 'first-guide' }, controlDelivery: { state: 'none' } } })
      await characterModel.updateOne({ characterId }, { $set: {
        'discordSheet.activeSettings': { layoutId: 'reading', panelPaletteRefs: [entry], imageOutputRefs: [] },
        'discordSheet.viewMessage': { state: 'delivered', messageId: '11' },
        'discordSheet.publishedImage': { snapshotId: uuidv4(), snapshotNumber: 1, createdAt: new Date(), sheetRevision: 1 }
      } })
      const config = module.get(AppConfigService), transport = module.get(SplitMessageTransport), publications = module.get(CharacterPublicationRepository)
      const guide = new SplitGuideWorker(characterRepository, transport, config, module.get(SplitPublicationDelivery), typedEventService,
        new SplitCleanupWorker(characterRepository, transport, module.get(PreviewRenderService), module.get(RebindTargetService)))
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, req) => {
        const path = new URL(String(url)).pathname
        if (path.includes('/other-thread/')) return Response.json({ global: true, retry_after: 4 }, { status: 429 })
        if (path.includes('/webhooks/')) return new Response(null, { status: 204 })
        const body = JSON.parse(String(req?.body))
        return path.endsWith('/12') ? Response.json({ ...body, id: '12', channel_id: 'thread' }) : Response.json({ id: '13', channel_id: 'parent' })
      })
      const roll = jest.fn().mockResolvedValue({ success: true, total: 8, details: '2D6 ＞ 8' })
      const repo = new SplitRollRepository(characterModel), history = module.get(DiceRollService)
      const controls = await buildSplitControls({ publicationKey: first.publicationId, generation: first.generation, palette: [entry], panelRefs: [entry] })
      const action = controls.groupPage(controls.groupBrowser(1).options[0].value, 1, false).actions[0]
      let acknowledged = 0
      const button = { customId: action.customId, id: first.interactionId, token: 'test', channelId: 'thread', guildId: 'guild', user: { id: 'guest' },
        channel: { isThread: () => true, parentId: 'parent' }, applicationId: 'test', message: { id: '12', author: { id: 'test' }, flags: { has: () => false } },
        reply: jest.fn(async () => { acknowledged = Date.now() }), editReply: jest.fn() }
      try {
        await guide.deliver(a, owner)
        const restarted = new SplitMessageTransport(config, new DiscordDeliveryLimitRepository(characterModel))
        const delivery = new SplitPublicationDelivery(publications, restarted, module.get(PreviewInputService), config, module.get(RebindTargetService))
        const dice = new SplitRollService(repo, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, history, restarted)
        const handler = new SplitPanelInteractions(publications, config, dice, service)
        const started = Date.now()
        await Promise.all([handler.execute(button as unknown as ButtonInteraction), delivery.deliver(characterId, owner)])
        expect(button.reply).toHaveBeenCalledWith({ content: '判定中…', flags: MessageFlags.Ephemeral })
        expect(acknowledged - started).toBeGreaterThanOrEqual(0)
        expect(acknowledged - started).toBeLessThan(3000)
        expect(button.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('待っています') }))
        const waiting = await repo.find(first.interactionId)
        expect(waiting).toMatchObject({ delivery: 'waiting', attempts: 0, result: { total: 8 } })
        expect((await publications.source(characterId, owner))?.discordSheet?.panelSync?.retryAt).toEqual(waiting!.retryAt)
        expect(wire.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/api/v10/channels/other-thread/messages'])
        jest.useFakeTimers({ now: +waiting!.retryAt!, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
          'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'] })
        try {
          dice.onApplicationBootstrap()
          try { await delivery.deliver(characterId, owner) } finally { await dice.onModuleDestroy() }
        } finally { jest.useRealTimers() }
        const botCalls = wire.mock.calls.filter(([url]) => String(url).includes('/channels/')).slice(1)
        expect(botCalls.map(([url, req]) => req?.method + ' ' + new URL(String(url)).pathname).sort()).toEqual([
          'PATCH /api/v10/channels/thread/messages/12', 'POST /api/v10/channels/parent/messages'].sort())
        expect(await repo.find(first.interactionId)).toMatchObject({ delivery: 'delivered', attempts: 1, historySaved: true })
        expect((await publications.source(characterId, owner))?.discordSheet?.deliveredPanelRevision).toBe(1)
        expect(roll).toHaveBeenCalledTimes(1)
      } finally { wire.mockRestore() }
    }, 20000)

    it.each(['global', 'second-429', 'lost', 'rebind'] as const)('親の待機を再起動で引き継ぎ、元の親・元の出目だけを送る %s', async condition => {
      const { first, entry, characterId } = await interactionFixture()
      const repo = new SplitRollRepository(characterModel), limits = module.get(DiscordDeliveryLimitRepository)
      const transport = module.get(SplitMessageTransport), history = module.get(DiceRollService)
      const roll = jest.fn().mockResolvedValue({ success: true, total: 8, details: '2D6 ＞ 8' })
      const service = () => new SplitRollService(repo, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, history, transport)
      const restart = async () => {
        const worker = service()
        worker.onApplicationBootstrap()
        await worker.onModuleDestroy()
      }
      const limitRows = characterModel.db.collection<{ _id: string; until?: Date }>('discord_bot_delivery_limits')
      const route = 'POST /channels/:channel/messages', parent = first.parentId
      const limitId = condition === 'global' ? 'global' : 'local:' + route + ':' + parent
      const posts: { parentId: string; body: Record<string, unknown> }[] = [], notices: string[] = []
      let accepted = 0
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
        const body = JSON.parse(String(options?.body))
        if (String(url).includes('/webhooks/')) {
          notices.push(body.content)
          return new Response(null, { status: 204 })
        }
        if (options?.method === 'PATCH') return Response.json({ ...body, id: '12', channel_id: 'thread' })
        expect(options?.method).toBe('POST')
        const parentId = new URL(String(url)).pathname.split('/').slice(-2)[0]
        posts.push({ parentId, body })
        if ((condition !== 'global' && posts.length === 1) || condition === 'second-429') {
          return Response.json({ retry_after: 30 }, { status: 429 })
        }
        accepted++
        if (condition === 'lost') throw new TypeError('accepted by Discord, response lost')
        return Response.json({ id: '99', channel_id: parentId })
      })
      const input = { ...first, entry }, notify = jest.fn(async () => {})
      const observed = limits.observe.bind(limits)
      let rateWrite: Promise<void> | undefined
      const observing = jest.spyOn(limits, 'observe').mockImplementation((...args) => rateWrite = observed(...args))
      try {
        if (condition === 'global') await limits.observe(route, parent, new Headers(), 30, true)
        await service().execute(input, notify, 'fixture-restart')
        await rateWrite
        const initialAttempts = condition === 'global' ? 0 : 1
        const waiting = await repo.find(input.interactionId)
        expect(waiting).toMatchObject({ delivery: 'waiting', attempts: initialAttempts, result: { total: 8 } })
        expect(waiting!.retryAt!.getTime()).toBeGreaterThan(Date.now())
        expect(await limits.waitUntil(route, parent)).toBeInstanceOf(Date)
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('待っています'))
        await restart()
        await service().execute(input, notify)
        expect(posts).toHaveLength(initialAttempts)
        if (condition === 'rebind') {
          const candidateRef = uuidv4(), target = { guildId: '1', parentId: '22', threadId: '33' }
          await characterModel.updateOne({ characterId }, { $set: {
            'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1,
            'discordSheet.viewMessage': { state: 'none' }, 'discordSheet.rebindCandidate': { candidateRef, generation: first.bindingGeneration, target }
          } })
          const base = '/characters/' + characterId + '/discord-sheet', http = request(app.getHttpServer())
          await http.post(base + '/rebind').send({ expectedBindingGeneration: first.bindingGeneration, candidateRef }).expect(202)
          await module.get(SplitPublicationDelivery).deliver(characterId, first.actorId)
          expect((await http.get(base).expect(200)).body.data).toMatchObject({ threadId: '33', parentId: '22' })
        }
        // Advance both persisted deadlines to exercise a fresh worker without relying on wall-clock timing.
        const past = new Date(Date.now() - 1000)
        await limitRows.updateMany({ _id: { $in: [limitId, 'major:' + parent] } }, { $set: { until: past, unknownUntil: past } })
        await characterModel.db.collection<{ _id: string }>('character_split_rolls').updateOne({ _id: input.interactionId }, { $set: { retryAt: past } })
        await restart()
        await rateWrite
        await service().execute(input, notify)
        await restart()
        const delivery = condition === 'second-429' ? 'failed' : condition === 'lost' ? 'uncertain' : 'delivered'
        expect(await repo.find(input.interactionId)).toMatchObject({ delivery, attempts: initialAttempts + 1, historySaved: true })
        expect(posts).toHaveLength(initialAttempts + 1)
        for (const post of posts) expect(post).toMatchObject({ parentId: parent, body: { content: '2D6 ＞ 8', nonce: input.interactionId, enforce_nonce: true } })
        expect(input.interactionId.length).toBeLessThanOrEqual(25)
        expect(accepted).toBe(condition === 'second-429' ? 0 : 1)
        expect(roll).toHaveBeenCalledTimes(1)
        expect(await history.findSplitRoll(input.interactionId)).toMatchObject({ result: 8, discordChannelId: parent })
        const message = delivery === 'delivered' ? '送りました' : delivery === 'failed' ? '送れませんでした' : '送達は未確認'
        expect(notices).toEqual([expect.stringContaining(message)])
      } finally {
        await rateWrite
        observing.mockRestore()
        wire.mockRestore()
        await limitRows.deleteOne({ _id: limitId })
      }
    })

    it.each(['delivered','result-only','receipt-only','expired'] as const)('判定の再起動後は%sの証拠だけを本人の元の応答に反映する', async evidence => {
      const id = ((BigInt(Date.now()) - 1420070400000n) << 22n).toString()
      const characterId = uuidv4(), publicationId = uuidv4().replace(/-/g,'').slice(0,22)
      const transport = module.get(SplitMessageTransport), history = module.get(DiceRollService), repo = new SplitRollRepository(characterModel)
      const synthetic = 'fixture-only-interaction-token', cipher = CryptoUtil.encrypt(synthetic, 'test')
      const result = { total: 8, details: '2D6 ＞ 8' }
      const known = evidence !== 'receipt-only'
      const records = characterModel.db.collection<{ _id: string; [key: string]: unknown }>('character_split_rolls')
      await records.insertOne({ _id: id, attemptId: uuidv4(), actorId: 'guest', characterId, publicationId, threadId: 'thread', parentId: 'parent',
        notation: '2d6', label: '剣', createdAt: new Date(Date.now() - (evidence === 'expired' ? 900_001 : 100)),
        state: known ? 'rolled' : 'accepted', encryptedReplyToken: cipher, ...(known && { result }),
        ...(evidence === 'delivered' && { delivery: 'delivered', messageId: '99', historySaved: true, expireAt: new Date(Date.now() + 86_400_000) }) })
      if (evidence === 'delivered') await history.saveSplitRoll(id, characterId, 'parent', 'guest', '2d6', '剣', new Date(), result)
      const roll = jest.fn(), calls: { url: string; method?: string; text: string }[] = []
      const http = jest.spyOn(global, 'fetch').mockImplementation(async (url, opts) => {
        const text = opts?.body ? JSON.parse(String(opts.body)).content : ''
        calls.push({ url: String(url), method: opts?.method, text })
        return new Response(JSON.stringify({ id: '98', content: text }))
      })
      try {
        for (let restart = 0; restart < 2; restart++) {
          const worker = new SplitRollService(repo, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, history, transport)
          worker.onApplicationBootstrap()
          await worker.onModuleDestroy()
        }
        expect(calls).toHaveLength(evidence === 'expired' ? 0 : 1)
        if (calls.length) {
          expect(calls[0]).toMatchObject({ method: 'PATCH', url: 'https://discord.com/api/v10/webhooks/test/' + synthetic + '/messages/@original' })
          expect(calls[0].text).toContain(evidence === 'delivered' ? '送りました' : evidence === 'result-only' ? '送達は未確認' : '結果未確認')
          if (known) expect(calls[0].text).toContain('2D6 ＞ 8')
        }
        expect((await records.findOne({ _id: id }))?.encryptedReplyToken).toBeUndefined()
        expect(roll).not.toHaveBeenCalled()
        if (known) expect(await history.findSplitRoll(id)).toMatchObject({ result: 8, discordChannelId: 'parent' })
        else expect(await history.findSplitRoll(id)).toBeNull()
      } finally { http.mockRestore() }
    })

    it('参加者の判定受付は掲載と同じ文書で世代を照合し、21操作後・再起動後も二度振らない', async () => {
      const repo = new SplitRollRepository(characterModel)
      await repo.onModuleInit()
      const characterId = uuidv4(), publicationId = 'abcdefghijklmnopqrstuv'
      const entry = { key: 'swing', fieldRef: { uid: 'skill' }, kind: 'roll' as const, notation: '2d6', label: '剣', group: '戦闘' }
      const ref = { key: entry.key, fieldRef: entry.fieldRef }
      const event = (n: number) => (((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(n)).toString()
      await characterModel.create({ characterId, discordUserId: 'owner', characterName: '試験用', discordThreadId: 'thread',
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 1, values: {} }, palette: [entry],
        discordSheet: { schemaVersion: 1, publicationId, publicationState: 'published', actionGeneration: 7, bindingGeneration: 3,
          effectivePanelRefs: [ref], controlDelivery: { state: 'delivered', messageId: '12' },
          binding: { threadId: 'thread', guildId: 'guild', parentId: 'parent' } } })
      const request = { interactionId: event(1), actorId: 'guest', characterId, publicationId, generation: 7, bindingGeneration: 3,
        templateId: 'tpl', templateVersion: '1', threadId: 'thread', parentId: 'parent', guildId: 'guild', controlId: '12', entry }
      const first = await Promise.all([repo.begin(request), repo.begin(request)])
      expect(first.map(r => r.kind).sort()).toEqual(['existing', 'new'])
      for (let n = 2; n <= 22; n++) expect((await repo.begin({ ...request, interactionId: event(n) })).kind).toBe('new')
      await characterModel.updateOne({ characterId }, { $inc: { 'discordSheet.actionGeneration': 1 } })
      expect((await repo.begin({ ...request, interactionId: event(23) })).kind).toBe('stale')
      expect((await new SplitRollRepository(characterModel).begin(request))).toMatchObject({
        kind: 'existing', record: { parentId: 'parent', actorId: 'guest', state: 'accepted' } })
      expect((await repo.begin({ ...request, generation: 8, interactionId: '123' })).kind).toBe('stale')
      const roll = jest.fn().mockResolvedValue({ success: true, total: 7, details: '2D6 ＞ 7' })
      const history = module.get(DiceRollService)
      const service = new SplitRollService(repo, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, history, module.get(SplitMessageTransport))
      const notify = jest.fn().mockResolvedValue(undefined)
      const next = { ...request, generation: 8, interactionId: event(24) }
      const http = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: '99', channel_id: 'parent' })))
      try {
        await service.execute(next, notify)
        await service.execute(next, notify)
        expect(roll).toHaveBeenCalledTimes(1)
        expect(http).toHaveBeenCalledTimes(1)
        const [url, options] = http.mock.calls[0]
        expect(url).toBe('https://discord.com/api/v10/channels/parent/messages')
        expect(JSON.parse(String(options?.body))).toEqual({ content: '2D6 ＞ 7', nonce: next.interactionId, enforce_nonce: true, allowed_mentions: { parse: [] } })
        expect(await repo.find(next.interactionId)).toMatchObject({ result: { total: 7 }, delivery: 'delivered', messageId: '99', historySaved: true, expireAt: expect.any(Date) })
        expect(await history.findSplitRoll(next.interactionId)).toMatchObject({ result: 7, userId: 'guest', discordChannelId: 'parent' })

        const delayed = { ...next, interactionId: event(25) }
        http.mockResolvedValueOnce(new Response(JSON.stringify({ retry_after: 0.1 }), { status: 429 }))
        http.mockResolvedValueOnce(new Response(JSON.stringify({ id: '100', channel_id: 'parent' })))
        const token = 'fixture-only-retry-token'
        await service.execute(delayed, notify, token)
        const receipt = await repo.find(delayed.interactionId)
        expect(receipt).toMatchObject({ delivery: 'waiting', attempts: 1, historySaved: true, waitingNoticeSent: true, encryptedReplyToken: expect.any(String) })
        expect(JSON.stringify(receipt)).not.toContain(token)
        const restoredHistory = { ...next, interactionId: event(26) }
        const original = await repo.begin(restoredHistory)
        if (original.kind !== 'new') throw new Error('expected original roll')
        await repo.saveResult(restoredHistory.interactionId, { total: 8, details: '2D6 ＞ 8' })
        const worker = new SplitRollService(repo, { executeCustomDiceRoll: roll } as unknown as DiceRollLogicService, history, module.get(SplitMessageTransport))
        worker.onApplicationBootstrap()
        try {
          const deadline = Date.now() + 5000
          while (Date.now() < deadline) {
            const [delivery, restored] = await Promise.all([repo.find(delayed.interactionId), history.findSplitRoll(restoredHistory.interactionId)])
            if (delivery?.delivery === 'delivered' && !delivery.encryptedReplyToken && restored) break
            await new Promise(resolve => setTimeout(resolve, 80))
          }
          expect(await repo.find(delayed.interactionId)).toMatchObject({ delivery: 'delivered', attempts: 2, messageId: '100' })
          expect(await history.findSplitRoll(restoredHistory.interactionId)).toMatchObject({ result: 8 })
          expect(roll).toHaveBeenCalledTimes(2)
          const posts = http.mock.calls.filter(([, options]) => options?.method === 'POST')
          expect(posts).toHaveLength(3)
          expect(posts[1][1]?.body).toEqual(posts[2][1]?.body)
          const notices = http.mock.calls.filter(([, options]) => options?.method === 'PATCH')
          expect(notices).toHaveLength(1)
          expect(notices[0][0]).toBe('https://discord.com/api/v10/webhooks/test/' + token + '/messages/@original')
          expect(JSON.parse(String(notices[0][1]?.body)).content).toContain('親チャンネルに送りました。\n2D6 ＞ 7')
          expect((await repo.find(delayed.interactionId))?.encryptedReplyToken).toBeUndefined()
        } finally { await worker.onModuleDestroy() }
      } finally { http.mockRestore() }
    })
    it('旧キャラに残る版なしの判定・資源の受付を起動時や再操作で転記しない', async () => {
      const characterId = uuidv4(), publicationId = 'abcdefghijklmnopqrstuv'
      await characterModel.create({ characterId, discordUserId: 'owner', characterName: '旧キャラ' })
      const id = ((BigInt(Date.now()) - 1420070400000n) << 22n).toString()
      const accepted = { _id: id, characterId, publicationId, actorId: 'guest', parentId: 'parent', threadId: 'thread' }
      const pendingRolls = [{ ...accepted, attemptId: uuidv4(), state: 'accepted', createdAt: new Date(), label: '判定', notation: '2d6' }]
      const pendingDeltas = [{ ...accepted, state: 'applied', revision: 2, expireAt: new Date(Date.now() + 86400000) }]
      await characterModel.collection.updateOne({ characterId }, { $set: { discordSheet: { publicationId, pendingRolls, pendingDeltas } } })
      const rolls = new SplitRollRepository(characterModel), resources = new SplitResourceRepository(characterModel)
      await rolls.transferPending()
      await resources.transferPending()
      expect(await rolls.find(id)).toBeNull()
      expect(await resources.known(id, characterId)).toBeNull()
      expect(await resources.findTransferred(id)).toBeNull()
      expect((await characterModel.collection.findOne({ characterId }))?.discordSheet).toMatchObject({ pendingRolls, pendingDeltas })
      expect(await characterRepository.removeForOwner(characterId, 'other')).toBeNull()
      expect(await characterRepository.removeForOwner(characterId, 'owner')).toMatchObject({ characterId })
      expect(await rolls.find(id)).toBeNull()
      expect(await resources.findTransferred(id)).toBeNull()
    })

    it('旧ハブだけのキャラを削除したときの所有者応答・本体・投稿・移管先を記録する（Q案-06）', async () => {
      const characterId = uuidv4(), thread = '33', messageId = '101', owner = authenticatedUser.discordUserId
      await characterModel.create({ characterId, discordUserId: owner, characterName: '旧ハブのみ', discordThreadId: thread,
        discordChannelId: '2', hub: { status: 'active', threadId: thread, messageId } })
      const db = characterModel.db, jobs = db.collection('character_publication_cleanup')
      expect(await db.collection('character_sheet_image_snapshots').countDocuments({ characterId })).toBe(0)
      expect(await jobs.countDocuments({ characterId })).toBe(0)
      let oldPost: string | null = '旧キャラクター情報'
      const wire = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
        if (!String(url).endsWith('/channels/' + thread + '/messages/' + messageId)) throw new Error('unexpected Discord destination')
        if (options?.method === 'DELETE') { oldPost = null; return new Response(null, { status: 204 }) }
        if (options?.method === 'PATCH') oldPost = JSON.parse(String(options.body)).content
        return Response.json({ id: messageId, channel_id: thread, content: oldPost, embeds: [], attachments: [], components: [] })
      })
      try {
        const response = await request(app.getHttpServer()).delete('/character/' + characterId)
        const transferred = await jobs.countDocuments({ characterId })
        await new SplitCleanupWorker(characterRepository, module.get(SplitMessageTransport), module.get(PreviewRenderService),
          module.get(RebindTargetService)).run(characterId)
        // The cleanup policy for existing Discord posts is still a product decision.
        process.stdout.write('補試-22 ' + JSON.stringify({ replica: !!(await db.db!.admin().command({ hello: 1 })).setName,
          status: response.status, message: response.body.data?.message ?? response.body.message, characterExists: !!await characterModel.exists({ characterId }),
          transferred, remainingJobs: await jobs.countDocuments({ characterId }), httpRequests: wire.mock.calls.length, oldPost }) + '\n')
      } finally { wire.mockRestore() }
    })

    it.each([false, true])('旧キャラに分離表示を後付けせず、旧投稿を引き継がない（版のない設定が残る=%s）', async hasSettings => {
      const characterId = uuidv4()
      const hub = { status: 'ready', messageId: 'old-post' }
      await characterModel.create({ characterId, characterName: '旧キャラ', discordUserId: authenticatedUser.discordUserId, hub,
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 1, values: {} } })
      const oldSettings = { settingsRevision: 0, publicationState: 'guide', viewMessage: { state: 'reserved', opId: 'old' },
        controlDelivery: { state: 'sending', opId: 'old-control' }, panelSync: { state: 'sending', opId: 'old-sync' } }
      if (hasSettings) {
        await characterModel.db.collection(characterModel.collection.collectionName).updateOne({ characterId }, { $set: { discordSheet: oldSettings } })
        await characterRepository.recoverGuideSends()
        await module.get(CharacterPublicationRepository).recoverSends()
      }
      expect((await characterRepository.guideWorkCandidates()).some(row => row.characterId === characterId)).toBe(false)
      const newId = uuidv4()
      await characterModel.create({ characterId: newId, discordUserId: authenticatedUser.discordUserId, characterName: '新規',
        discordSheet: { schemaVersion: 1, publicationId: uuidv4().replace(/-/g, '').slice(0, 22), publicationState: 'unpublished' } })
      const choices = await characterRepository.threadCreationChoices(authenticatedUser.discordUserId)
      expect(choices.map(item => item.characterId)).toContain(newId)
      expect(choices.map(item => item.characterId)).not.toContain(characterId)
      const path = '/characters/' + characterId + '/discord-sheet'
      await request(app.getHttpServer()).get(path).expect(404)
      await request(app.getHttpServer()).put(path + '/draft').send({}).expect(404)
      await request(app.getHttpServer()).post(path + '/previews').send({}).expect(404)
      await request(app.getHttpServer()).post(path + '/apply').send({}).expect(404)
      expect(await characterModel.db.collection('character_publication_requests').countDocuments({ characterId })).toBe(0)
      const draft = { layoutId: 'card', imageOutputRefs: [], panelPaletteRefs: [] }
      expect(await characterRepository.saveDiscordSheetDraft(characterId, authenticatedUser.discordUserId, 0, 1, draft)).toBe(false)
      const stored = await characterModel.collection.findOne({ characterId })
      expect(stored?.hub).toEqual(hub)
      expect(stored?.discordSheet).toEqual(hasSettings ? oldSettings : undefined)
    })
    it('previewの新規受付だけがtransactionを必要とし、受付番号・私有参照・要求が一緒に確定する', async () => {
      const characterId = uuidv4()
      await characterModel.create({
        characterId, characterName: '受付用', discordUserId: authenticatedUser.discordUserId,
        discordChannelId: 'parent', discordThreadId: 'thread',
        discordSheet: {
          schemaVersion: 1, publicationId: 'abcdefghijklmnopqrstuv', bindingGeneration: 1,
          settingsRevision: 2, nextSnapshotNumber: 1, draftSettings: { layoutId: 'card', imageOutputRefs: [], panelPaletteRefs: [] }
        }
      })
      const root = '/characters/' + characterId + '/discord-sheet'
      const post = (requestId: string, settingsRevision = 2) =>
        request(app.getHttpServer()).post(root + '/previews').send({ requestId, settingsRevision })
      const stamp = Date.now().toString(16).padStart(12, '0')
      const id = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7000-8000-000000000001'
      const second = id.slice(0, -1) + '2'
      const requests = characterModel.db.collection('character_publication_requests')
      const snapshots = characterModel.db.collection('character_sheet_image_snapshots')
      const requestPath = root + '/requests/' + id
      await post(uuidv4()).expect(422)
      await post(id, 1).expect(409)
      await request(app.getHttpServer()).get(requestPath).expect(404)
      const hello = await characterModel.db.db!.admin().command({ hello: 1 })
      if (!hello.setName) {
        // 以前transactionが利用できた期間に確定した要求と、現在も有効なpreview。
        const now = new Date()
        const expiresAt = new Date(+now + 86_400_000)
        const previousId = second
        const snapshotId = uuidv4()
        await snapshots.insertOne({ characterId, owner: authenticatedUser.discordUserId, snapshotId, snapshotNumber: 1,
          expiresAt, createdAt: now, previewState: 'current', state: 'ready' })
        await requests.insertOne({ characterId, requestId: previousId, kind: 'preview',
          payloadDigest: createHash('sha256').update('{"settingsRevision":2}').digest('hex'), snapshotId, expireAt: expiresAt })
        await characterModel.updateOne({ characterId }, { $set: {
          'discordSheet.nextSnapshotNumber': 2, 'discordSheet.currentPreview': { snapshotId, generation: 1, expiresAt }
        } })
        const failed = await post(id).expect(503)
        expect(failed.body.errorCode).toBe('preview-transaction-unavailable')
        await post(previousId).expect(202)
        expect((await request(app.getHttpServer()).get(root + '/requests/' + previousId).expect(200)).body.data.state).toBe('ready')
        expect(await requests.countDocuments({ characterId })).toBe(1)
        expect(await snapshots.countDocuments({ characterId })).toBe(1)
        expect((await characterModel.collection.findOne({ characterId }))?.discordSheet).toMatchObject({ nextSnapshotNumber: 2, currentPreview: { snapshotId } })
        return
      }
      const [a, b] = await Promise.all([post(id).expect(202), post(id).expect(202)])
      expect(a.body.data).toEqual({ requestId: id, statusUrl: requestPath })
      expect(b.body.data).toEqual(a.body.data)
      expect(await requests.countDocuments({ characterId })).toBe(1)
      expect(await snapshots.countDocuments({ characterId })).toBe(1)
      await post(id, 1).expect(409)
      const queued = await request(app.getHttpServer()).get(requestPath).expect(200)
      expect(queued.body.data.state).toBe('queued')
      expect(queued.headers['cache-control']).toContain('no-store')
      const disabledSession = jest.spyOn(characterModel.db, 'startSession').mockRejectedValue(Object.assign(
        new Error('transactions unavailable'), { code: 20 }))
      try {
        const failed = await post(second).expect(503)
        expect(failed.body).toMatchObject({ errorCode: 'preview-transaction-unavailable', message: '現在プレビューを作成できません' })
        await post(id).expect(202)
        await post(id, 1).expect(409)
        await request(app.getHttpServer()).get(requestPath).expect(200)
        expect(disabledSession).toHaveBeenCalledTimes(1)
        expect(await requests.countDocuments({ characterId })).toBe(1)
        expect(await snapshots.countDocuments({ characterId })).toBe(1)
        expect((await characterModel.collection.findOne({ characterId }))?.discordSheet?.nextSnapshotNumber).toBe(2)
      } finally { disabledSession.mockRestore() }
      // manifestのunique indexで途中失敗させ、受付番号・旧参照・旧manifestまでロールバックされたことを読む。
      const blocker = await snapshots.insertOne({ characterId, snapshotId: uuidv4(), snapshotNumber: 2 })
      await post(second).expect(500)
      expect((await characterModel.collection.findOne({ characterId }))?.discordSheet?.nextSnapshotNumber).toBe(2)
      expect((await request(app.getHttpServer()).get(requestPath).expect(200)).body.data.state).toBe('queued')
      expect(await requests.countDocuments({ characterId, requestId: second })).toBe(0)
      await snapshots.deleteOne({ _id: blocker.insertedId })
      await post(second).expect(202)
      await request(app.getHttpServer()).get(requestPath).expect(410)
      await post(id).expect(410)
      expect(await requests.countDocuments({ characterId })).toBe(2)
      const stored = await snapshots.find({ characterId }).sort({ snapshotNumber: 1 }).toArray()
      expect(stored.map(s => [s.snapshotNumber, s.previewState])).toEqual([[1, 'replaced'], [2, 'current']])
      const character = await characterModel.collection.findOne({ characterId })
      expect(character?.discordSheet).toMatchObject({ nextSnapshotNumber: 3, currentPreview: { snapshotId: stored[1].snapshotId } })
      await characterModel.updateOne({ characterId }, { $set: { discordUserId: 'other-owner' } })
      await post(second).expect(404)
      await request(app.getHttpServer()).get(root + '/requests/' + second).expect(404)
    })
    it('下書きPUTは所有者の固定版と現在の行・列・判定を照合し、拒否後も保存済みの設定だけを返す', async () => {
      const characterId = uuidv4()
      const templateId = uuidv4()
      const owner = authenticatedUser.discordUserId
      const templates = module.get<Model<CharacterSheetTemplateDocument>>(getModelToken(CHARACTER_SHEET_TEMPLATE_MODEL))
      await templates.collection.insertOne({
        templateId,
        authorDiscordUserId: owner,
        version: '1',
        status: 'published',
        schemaVersion: 3,
        name: '試験用',
        sections: [
          {
            id: 'stats',
            fields: [
              { type: 'scalar', uid: 'hp', id: 'hp' },
              { type: 'list', uid: 'moves', id: 'moves', itemFields: [{ type: 'scalar', uid: 'label', id: 'label' }] }
            ]
          }
        ],
        tables: [],
        layouts: [{ id: 'battle', name: '戦闘', base: { pattern: '02' } }]
      })
      const roll = { key: 'attack', fieldRef: { uid: 'moves', rowId: 'r1' } }
      const unselectedRoll = { key: 'defence', fieldRef: { uid: 'moves', rowId: 'r3' } }
      const resource = { key: 'hp', fieldRef: { uid: 'hp' } }
      const active = { layoutId: 'battle', imageOutputRefs: [{ uid: 'hp' }], panelPaletteRefs: [resource] }
      await characterModel.create({
        characterId,
        characterName: 'split',
        discordUserId: owner,
        sheet: { templateId, templateVersion: '1', revision: 7, values: { moves: [{ rowId: 'r1', label: '攻撃' }, { rowId: 'r3', label: '防御' }] } },
        palette: [
          { ...roll, kind: 'roll' },
          { ...unselectedRoll, kind: 'roll' },
          { ...resource, kind: 'resource' }
        ],
        discordSheet: {
          schemaVersion: 1,
          publicationId: 'abcdefghijklmnopqrstuv',
          publicationState: 'published',
          settingsRevision: 0,
          publicationVersion: 3,
          activeSettingsRevision: 1,
          activeSettings: active,
          viewMessage: { state: 'delivered', messageId: '101' },
          controlDelivery: { state: 'delivered', messageId: '102' }
        }
      })
      const path = `/characters/${characterId}/discord-sheet`
      const put = (baseSettingsRevision: number, settings: unknown) =>
        request(app.getHttpServer())
          .put(path + '/draft')
          .send({ baseSettingsRevision, settings })
      const settings = {
        layoutId: 'battle',
        imageOutputRefs: [{ uid: 'moves', rowId: 'r1', columnUid: 'label' }],
        panelPaletteRefs: [resource, roll],
        pinnedRollRefs: [roll]
      }
      const save = characterRepository.saveDiscordSheetDraft.bind(characterRepository)
      jest.spyOn(characterRepository, 'saveDiscordSheetDraft').mockImplementationOnce(async (...args) => {
        await characterModel.updateOne({ characterId }, { $inc: { 'sheet.revision': 1 }, $set: { 'sheet.values.hp': 12 } })
        return save(...args)
      })
      const success = await put(0, settings).expect(200)
      expect(success.body.data).toEqual({ settingsRevision: 1 })
      await put(0, settings).expect(409)
      const beforeInvalid = await characterModel.collection.findOne({ characterId })
      const wire = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected Discord request'))
      try {
        for (const patch of [
          { layoutId: 'absent' },
          { imageOutputRefs: [{ uid: 'label' }] },
          { imageOutputRefs: [{ uid: 'moves', rowId: 'r2', columnUid: 'label' }] },
          { imageOutputRefs: [{ uid: 'moves', rowId: 'r1', columnUid: 'no-column' }] },
          { imageOutputRefs: [{ uid: 'hp', rowId: 'r1' }] },
          { pinnedRollRefs: [resource] },
          { pinnedRollRefs: [unselectedRoll] },
          { pinnedRollRefs: [roll, roll] },
          { panelPaletteRefs: [{ key: 'attack', fieldRef: { uid: 'hp' } }], pinnedRollRefs: [] }
        ]) {
          await put(1, { ...settings, ...patch }).expect(422)
          expect(await characterModel.collection.findOne({ characterId })).toEqual(beforeInvalid)
        }
        expect(wire).not.toHaveBeenCalled()
      } finally { wire.mockRestore() }
      jest.spyOn(characterRepository, 'saveDiscordSheetDraft').mockImplementationOnce(async (...args) => {
        await characterModel.updateOne({ characterId }, { $inc: { 'sheet.revision': 1 }, $set: { 'sheet.values.moves': [] } })
        return save(...args)
      })
      await put(1, settings).expect(422)
      const state = await request(app.getHttpServer()).get(path).expect(200)
      expect(state.body.data).toMatchObject({
        draftSettings: settings,
        settingsRevision: 1,
        publicationState: 'published',
        expectedPublicationVersion: 3
      })
      await characterModel.updateOne({ characterId }, { $set: { discordUserId: 'someone-else' } })
      await put(1, settings).expect(404)
      await request(app.getHttpServer())
        .put('/characters/absent/discord-sheet/draft')
        .send({ baseSettingsRevision: 1, settings })
        .expect(404)
    })
    it('splitの未掲載状態を保存・再読込でき、通常のキャラ応答には掲載の内部記録を出さない', async () => {
      const characterId = uuidv4()
      const discordSheet = {
        schemaVersion: 1 as const,
        publicationId: 'abcdefghijklmnopqrstuv',
        publicationState: 'unpublished' as const,
        publicationVersion: 0,
        operationFenceVersion: 0,
        bindingGeneration: 0,
        settingsRevision: 0,
        actionGeneration: 0,
        nextSnapshotNumber: 1,
        viewMessage: { state: 'none' as const },
        controlDelivery: { state: 'none' as const }
      }
      const input = {
        characterId,
        characterName: '新規split',
        gameSystemId: 'test',
        discordUserId: authenticatedUser.discordUserId,
        discordChannelId: 'channel',
        sheet: { templateId: 't', templateVersion: '1', revision: 1, visibility: 'private' as const, values: {} },
        status: {},
        parameter: {},
        skill: {},
        item: {},
        description: {},
        computedCache: {},
        palette: [],
        hub: { status: 'none' as const },
        appliedInteractionIds: [],
        discordSheet
      }
      const created = await characterRepository.createMaterializedCharacter(input)
      const stored = await characterModel.collection.findOne({ characterId })
      expect(stored?.discordSheet).toEqual(discordSheet)
      expect(created).not.toHaveProperty('discordSheet')
      expect(await characterRepository.findById(characterId)).not.toHaveProperty('discordSheet')
      expect(await characterRepository.findDiscordSheetForOwner(characterId, authenticatedUser.discordUserId)).toEqual(
        discordSheet
      )
      expect(await characterRepository.findDiscordSheetForOwner(characterId, 'other')).toBeNull()

      const path = `/characters/${characterId}/discord-sheet`
      const response = await request(app.getHttpServer()).get(path).expect(200)
      expect(response.headers['cache-control']).toContain('no-store')
      expect(response.body.data).toEqual({
        publicationState: 'unpublished',
        expectedPublicationVersion: 0,
        bindingGeneration: 0,
        settingsRevision: 0,
        draftSettings: null,
        pendingRebind: null,
        lastRebindResult: null,
        viewMessage: { state: 'none' },
        controlDelivery: { state: 'none' }
      })
      await characterModel.updateOne({ characterId }, { $set: { discordUserId: 'other' } })
      const other = await request(app.getHttpServer()).get(path).expect(404)
      const missing = await request(app.getHttpServer()).get('/characters/absent/discord-sheet').expect(404)
      expect(other.body.message).toEqual(missing.body.message)
    })

    it('splitの下書き保存は所有者と設定版と値版を同じ更新で照合し、勝者だけを保存する', async () => {
      const characterId = uuidv4()
      const owner = authenticatedUser.discordUserId
      await characterModel.create({
        characterId,
        characterName: 'CAS',
        discordUserId: owner,
        sheet: { templateId: 't', templateVersion: '1', revision: 7, values: { HP: 10 } },
        discordSheet: {
          schemaVersion: 1,
          publicationId: 'abcdefghijklmnopqrstuv',
          publicationState: 'unpublished',
          settingsRevision: 0,
          publicationVersion: 0
        }
      })
      const a = { layoutId: 'card-a', imageOutputRefs: [], panelPaletteRefs: [] }
      const b = { ...a, layoutId: 'card-b' }
      const write = (user: string, base: number, sheetRevision: number, draft: typeof a) =>
        characterRepository.saveDiscordSheetDraft(characterId, user, base, sheetRevision, draft)
      expect(await write('other', 0, 7, a)).toBe(false)
      expect(await write(owner, 0, 6, a)).toBe(false)
      const wins = await Promise.all([write(owner, 0, 7, a), write(owner, 0, 7, b)])
      expect(wins.filter(Boolean)).toHaveLength(1)
      expect(await write(owner, 0, 7, b)).toBe(false)
      const stored = await characterModel.collection.findOne({ characterId })
      expect(stored?.discordSheet).toEqual({
        schemaVersion: 1,
        publicationId: 'abcdefghijklmnopqrstuv',
        publicationState: 'unpublished',
        settingsRevision: 1,
        publicationVersion: 0,
        draftSettings: wins[0] ? a : b
      })
      expect(stored?.sheet).toMatchObject({ revision: 7, values: { HP: 10 } })
    })
    it('should create character and persist it to the database', async () => {
      // Arrange
      const createData: CharacterInputDto = {
        characterId: uuidv4(),
        characterName: 'Test Character',
        gameSystemId: 'coc',
        discordUserId: 'test-user-123',
        discordChannelId: 'test-channel-456',
        status: {
          HP: {
            name: 'HP',
            index: 1,
            values: { base: 50, other: 0 },
            description: 'ヒットポイント',
            dice: '1d6',
            isVisible: true
          }
        },
        parameter: {
          STR: {
            name: 'STR',
            index: 1,
            values: { base: 13, other: 0 },
            description: '筋力',
            dice: '3d6',
            isVisible: true
          }
        }
      }

      // Act
      const result = await characterService.create(createData)

      // Assert - サービス戻り値
      expect(result).toBeDefined()
      expect(result.characterId).toBe(createData.characterId)
      expect(result.characterName).toBe(createData.characterName)
      expect(result.gameSystemId).toBe(createData.gameSystemId)
      expect(result.discordUserId).toBe(createData.discordUserId)
      expect(result.discordChannelId).toBe(createData.discordChannelId)

      // Assert - DB 永続化
      const savedCharacter = await characterRepository.findById(createData.characterId!)
      expect(savedCharacter).not.toBeNull()
      expect(savedCharacter!.characterName).toBe(createData.characterName)
      expect(savedCharacter!.status).toEqual(createData.status)
      expect(savedCharacter!.parameter).toEqual(createData.parameter)
    })

    it('legacy属性をread時に正規化し、同一セクションのupdateで正準形へ書き戻せる', async () => {
      const characterId = uuidv4()
      await characterModel.create({
        characterId,
        characterName: 'Legacy Character',
        gameSystemId: 'coc',
        discordUserId: 'legacy-user',
        discordChannelId: 'legacy-channel',
        status: {
          HP: { name: 'HP', index: null, values: { base: 10 }, description: null, dice: null },
          MP: 5
        }
      })
      const oldUpdatedAt = new Date('2000-01-01T00:00:00.000Z')
      await characterModel.collection.updateOne({ characterId }, { $set: { updatedAt: oldUpdatedAt } })

      const normalized = await characterRepository.findById(characterId)
      expect(normalized?.status).toEqual({
        HP: { name: 'HP', values: { base: 10 } },
        MP: { values: { base: 5 } }
      })

      const updated = await characterService.update(characterId, {
        status: {
          ...normalized!.status,
          HP: { ...normalized!.status.HP, values: { base: 12 }, dice: '1d6' }
        }
      })
      expect(updated?.status.HP.dice).toBe('1d6')

      const raw = await characterModel.collection.findOne({ characterId })
      expect(raw?.status).toEqual({
        HP: { name: 'HP', values: { base: 12 }, dice: '1d6' },
        MP: { values: { base: 5 } }
      })
      expect(raw?.updatedAt.getTime()).toBeGreaterThan(oldUpdatedAt.getTime())
    })

    it('should throw when characterId is not provided', async () => {
      const createData = {
        characterName: 'No-Id Character',
        gameSystemId: 'coc',
        discordUserId: 'test-user-123',
        discordChannelId: 'test-channel-456'
      } as CharacterInputDto

      await expect(characterService.create(createData)).rejects.toThrow('CharacterID is required')
    })
  })

  describe('Character Find', () => {
    let testCharacter: Character

    beforeEach(async () => {
      const createData: CharacterInputDto = {
        characterId: uuidv4(),
        characterName: 'Find Test Character',
        gameSystemId: 'coc',
        discordUserId: 'test-user-123',
        discordChannelId: 'find-test-channel-456',
        status: {
          HP: { name: 'HP', values: { base: 10 } }
        }
      }
      testCharacter = await characterService.create(createData)
    })

    it('should find character directly by channelId', async () => {
      const found = await characterService.findByChannelId(testCharacter.discordChannelId)

      expect(found).not.toBeNull()
      expect(found!.characterId).toBe(testCharacter.characterId)
      expect(found!.characterName).toBe(testCharacter.characterName)
    })

    it('repository の実 projection は character runtime 契約の許可キーだけを必須キー込みで返す', async () => {
      const projected = await characterRepository.findByChannelId(testCharacter.discordChannelId)

      expect(projected).not.toBeNull()
      expectOnlyCharacterRuntimeKeys(projected! as unknown as JsonObject)
      expectAllRequiredCharacterRuntimeKeys(projected! as unknown as JsonObject)
    })

    it('findByName の実 projection は character runtime 契約の許可キーだけを必須キー込みで返す', async () => {
      const projected = await characterRepository.findByName(testCharacter.characterName)

      expect(projected).not.toBeNull()
      expectOnlyCharacterRuntimeKeys(projected! as unknown as JsonObject)
      expectAllRequiredCharacterRuntimeKeys(projected! as unknown as JsonObject)
    })

    it('should return null for a non-existent channel', async () => {
      const found = await characterService.findByChannelId('non-existent-channel-id')
      expect(found).toBeNull()
    })
  })

  describe('Character HTTP Payload Contract', () => {
    const completeCharacterId = 'character-integration-http-complete'
    const missingVisibilitySummaryCharacterId = 'character-integration-http-missing-visibility-summary'
    const legacySummaryCharacterId = 'character-integration-http-legacy-summary'
    const retryAt = new Date('2026-07-03T03:04:05.006Z')

    beforeEach(async () => {
      await characterService.create({
        characterId: completeCharacterId,
        characterName: 'Integration HTTP Complete Character',
        gameSystemId: 'coc7',
        discordUserId: authenticatedUser.discordUserId,
        discordChannelId: 'integration-http-channel',
        discordThreadId: 'integration-http-thread',
        status: {
          HP: { name: 'HP', index: 1, values: { base: 12, other: -2 }, isVisible: true }
        },
        skill: {
          SpotHidden: { name: '目星', values: { base: 25 }, dice: '1d100' }
        },
        parameter: {
          STR: { name: 'STR', values: { base: 60 } }
        },
        item: {
          Rope: { name: 'ロープ', description: '10m' }
        },
        description: {
          Memo: { name: 'メモ', description: 'integration payload fixture' }
        }
      })
      await characterModel.collection.updateOne(
        { characterId: completeCharacterId },
        {
          $set: {
            sheet: {
              templateId: 'template-id',
              templateVersion: '1.0.0',
              revision: 3,
              visibility: 'public',
              values: { hp: 10, note: 'ready' }
            },
            computedCache: {
              hp: 10,
              label: 'healthy',
              visible: true
            },
            palette: [
              {
                key: 'spot-hidden',
                fieldRef: { uid: 'skill-spot-hidden' },
                label: '目星',
                kind: 'roll',
                notation: '1d100',
                group: 'skills'
              },
              {
                key: 'hp-delta',
                fieldRef: { uid: 'status-hp', rowId: 'main' },
                label: 'HP',
                kind: 'resource',
                deltas: [-1, 1],
                group: 'resources'
              }
            ],
            hub: {
              status: 'active',
              opId: 'hub-operation-id',
              messageId: 'hub-message-id',
              threadId: 'hub-thread-id',
              pendingRevision: 4,
              appliedRevision: 3,
              retryAt,
              errorCode: 'RETRY_PENDING'
            },
            appliedInteractionIds: ['interaction-1']
          }
        }
      )

      await characterService.create({
        characterId: missingVisibilitySummaryCharacterId,
        characterName: 'Integration Missing Visibility Summary Character',
        gameSystemId: 'coc7',
        discordUserId: authenticatedUser.discordUserId,
        discordChannelId: 'integration-missing-visibility-summary-channel'
      })
      await characterModel.collection.updateOne(
        { characterId: missingVisibilitySummaryCharacterId },
        {
          $set: {
            sheet: {
              templateId: 'template-id',
              templateVersion: '1.0.0',
              revision: 1,
              values: { hp: 8 }
            }
          }
        }
      )

      await characterService.create({
        characterId: legacySummaryCharacterId,
        characterName: 'Integration Legacy Summary Character',
        gameSystemId: 'coc6',
        discordUserId: authenticatedUser.discordUserId,
        discordChannelId: 'integration-legacy-summary-channel'
      })
    })

    it('GET /character/:id は実 service と実 Mongo の完全 payload を契約どおり返す', async () => {
      const stored = await characterModel.collection.findOne({ characterId: completeCharacterId })
      const response = await request(app.getHttpServer()).get(`/character/${completeCharacterId}`).expect(200)
      const body = response.body as JsonObject
      const data = body.data as JsonObject

      expectSuccessEnvelope(body, 'キャラクターを取得しました')
      expectOnlyCharacterRuntimeKeys(data)
      expectAllRequiredCharacterRuntimeKeys(data)
      expect(stored).not.toBeNull()
      expect(data._id).toBe(stored!._id.toHexString())
      expect(data.__v).toBe(0)
      expectIsoDateString(data.createdAt)
      expectIsoDateString(data.updatedAt)
      expectIsoDateString((data.hub as JsonObject).retryAt)
      expectCharacterEntitySchemaWireData(data)
    })

    it('GET /character/summaries は実 summary mapper の全要素と条件付き省略を契約どおり返す', async () => {
      const response = await request(app.getHttpServer()).get('/character/summaries').expect(200)
      const body = response.body as JsonObject
      const data = body.data as JsonObject[]

      expectSuccessEnvelope(body, 'キャラクターサマリーを取得しました', ['meta'])
      expect(body.meta).toEqual({
        total: 3,
        page: 1,
        limit: 3,
        hasNext: false,
        hasPrev: false
      })
      for (const summary of data) {
        expectOnlyCharacterSummaryRuntimeKeys(summary)
      }

      const completeSummary = data.find((summary) => summary.characterId === completeCharacterId)
      const missingVisibilitySummary = data.find(
        (summary) => summary.characterId === missingVisibilitySummaryCharacterId
      )
      const legacySummary = data.find((summary) => summary.characterId === legacySummaryCharacterId)
      expect(completeSummary).toBeDefined()
      expect(missingVisibilitySummary).toBeDefined()
      expect(legacySummary).toBeDefined()
      expect(Object.keys(completeSummary!).sort()).toEqual([...characterSummaryRuntimeKeys].sort())
      expect(completeSummary).toEqual({
        characterId: completeCharacterId,
        characterName: 'Integration HTTP Complete Character',
        gameSystemId: 'coc7',
        visibility: 'public',
        templateVersion: '1.0.0',
        hub: { status: 'active' }
      })
      expect(missingVisibilitySummary).toEqual({
        characterId: missingVisibilitySummaryCharacterId,
        characterName: 'Integration Missing Visibility Summary Character',
        gameSystemId: 'coc7',
        visibility: 'private',
        templateVersion: '1.0.0'
      })
      expect(legacySummary).toEqual({
        characterId: legacySummaryCharacterId,
        characterName: 'Integration Legacy Summary Character',
        gameSystemId: 'coc6',
        visibility: 'private'
      })
    })

    it('PUT /character/:id/sheet/visibility はowner更新を200で返し実Mongoのvisibilityだけを書き換える', async () => {
      const response = await request(app.getHttpServer())
        .put(`/character/${completeCharacterId}/sheet/visibility`)
        .send({ visibility: 'private' })
        .expect(200)

      expectSuccessEnvelope(response.body as JsonObject, 'シートの公開設定を更新しました')
      expect(response.body.data).toEqual({ visibility: 'private' })

      const persisted = await characterModel.collection.findOne({ characterId: completeCharacterId })
      expect(persisted?.sheet.visibility).toBe('private')
      expect(persisted?.sheet.revision).toBe(3)
    })

    it('PUT /character/:id/sheet/visibility はnon-owner・不存在・sheet未保有を同じ404にする', async () => {
      const nonOwnerCharacterId = 'character-integration-http-non-owner'
      await characterModel.create({
        characterId: nonOwnerCharacterId,
        characterName: 'Non-owner Character',
        gameSystemId: 'coc7',
        discordUserId: 'another-owner',
        discordChannelId: 'non-owner-channel',
        sheet: {
          templateId: 'template-id',
          templateVersion: '1.0.0',
          revision: 1,
          visibility: 'private',
          values: {}
        }
      })

      for (const characterId of [nonOwnerCharacterId, 'character-integration-http-missing', legacySummaryCharacterId]) {
        const response = await request(app.getHttpServer())
          .put(`/character/${characterId}/sheet/visibility`)
          .send({ visibility: 'public' })
          .expect(404)

        expect(response.body).toEqual({
          success: false,
          message: '未発見エラー',
          timestamp: expect.any(Number),
          requestId: expect.any(String),
          error: 'キャラクターが見つかりません',
          errorCode: 'NOT_FOUND_ERROR'
        })
      }
    })
  })

  describe('Character Update', () => {
    let testCharacter: Character

    beforeEach(async () => {
      const createData: CharacterInputDto = {
        characterId: uuidv4(),
        characterName: 'Update Test Character',
        gameSystemId: 'coc',
        discordUserId: 'test-user-123',
        discordChannelId: 'update-test-channel-456',
        status: {
          HP: {
            name: 'HP',
            index: 1,
            values: { base: 50, other: 0 },
            description: 'ヒットポイント',
            isVisible: true
          }
        }
      }
      testCharacter = await characterService.create(createData)
    })

    it('should update character by channelId and persist changes', async () => {
      const updateData = {
        status: {
          HP: {
            name: 'HP',
            index: 1,
            values: { base: 30, other: 0 },
            description: 'ヒットポイント',
            dice: '1d6+1',
            isVisible: true
          },
          MP: {
            name: 'MP',
            index: 2,
            values: { base: 20, other: 5 },
            description: 'マジックポイント',
            dice: '2d6',
            isVisible: true
          }
        }
      }

      // Act
      const updated = await characterService.updateByChannelId(testCharacter.discordChannelId, updateData)

      // Assert - 戻り値
      expect(updated).not.toBeNull()
      expect(updated!.characterId).toBe(testCharacter.characterId)

      // Assert - DB 反映
      const savedCharacter = await characterRepository.findById(testCharacter.characterId)
      expect(savedCharacter).not.toBeNull()
      expect((savedCharacter!.status as any).HP.values.base).toBe(30)
      expect((savedCharacter!.status as any).MP.values.base).toBe(20)
      expect((savedCharacter!.status as any).MP.values.other).toBe(5)
      expect((savedCharacter!.status as any).HP.dice).toBe('1d6+1')
      expect((savedCharacter!.status as any).MP.dice).toBe('2d6')
    })

    it('should update by id in DB and NOT emit the retired character.updated event', async () => {
      // 注: character.updated は契約から削除済みの dead イベント名（E-4a）。
      //     「emit されないこと」の検証のため契約外名を as any で購読する。
      let emittedPayload: unknown = null
      typedEventService.once('character.updated' as any, (payload: unknown) => {
        emittedPayload = payload
      })

      const updated = await characterService.update(testCharacter.characterId, { characterName: 'Renamed Character' })
      await new Promise((resolve) => setTimeout(resolve, 50))

      // 過去形 character.updated は購読者ゼロのデッドイベントとして廃止済み（emit しない）
      expect(emittedPayload).toBeNull()

      // DB 更新自体は従来どおり行われる
      expect(updated).not.toBeNull()
      const savedCharacter = await characterRepository.findById(testCharacter.characterId)
      expect(savedCharacter!.characterName).toBe('Renamed Character')
    })

    it('should return null when updating a non-existent channel', async () => {
      const updated = await characterService.updateByChannelId('non-existent-channel-id', {
        characterName: 'Ghost'
      })
      expect(updated).toBeNull()
    })
  })

  describe('Character Delete', () => {
    let testCharacter: Character

    beforeEach(async () => {
      const createData: CharacterInputDto = {
        characterId: uuidv4(),
        characterName: 'Delete Test Character',
        gameSystemId: 'coc',
        discordUserId: 'test-user-123',
        discordChannelId: 'delete-test-channel-456'
      }
      testCharacter = await characterService.create(createData)
    })

    it('should remove character by channelId and clear DB without emitting the retired character.deleted event', async () => {
      // 注: character.deleted は契約から削除済みの dead イベント名（E-4a）。
      //     「emit されないこと」の検証のため契約外名を as any で購読する。
      let emittedPayload: unknown = null
      typedEventService.once('character.deleted' as any, (payload: unknown) => {
        emittedPayload = payload
      })

      // Act
      await characterService.removeByChannelId(testCharacter.discordChannelId, 'test-user-123')
      await new Promise((resolve) => setTimeout(resolve, 50))

      // Assert - 過去形 character.deleted は購読者ゼロのデッドイベントとして廃止済み（emit しない）
      expect(emittedPayload).toBeNull()

      // Assert - DB から削除済み（削除挙動は従来どおり）
      const savedCharacter = await characterRepository.findById(testCharacter.characterId)
      expect(savedCharacter).toBeNull()
    })
  })

  describe('End-to-End CRUD Flow', () => {
    it('should handle complete create -> find -> update -> delete lifecycle', async () => {
      const characterId = uuidv4()
      const channelId = 'e2e-test-channel-789'

      // 1. CREATE
      const createData: CharacterInputDto = {
        characterId,
        characterName: 'E2E Test Character',
        gameSystemId: 'coc',
        discordUserId: 'test-user-123',
        discordChannelId: channelId,
        status: {
          HP: {
            name: 'HP',
            index: 1,
            values: { base: 100, other: 0 },
            description: 'ヒットポイント',
            isVisible: true
          }
        }
      }

      const created = await characterService.create(createData)
      expect(created.characterId).toBe(characterId)

      // 2. READ
      const found = await characterService.findByChannelId(channelId)
      expect(found).not.toBeNull()
      expect(found!.characterId).toBe(characterId)

      // 3. UPDATE
      const updateData = {
        status: {
          HP: {
            name: 'HP',
            index: 1,
            values: { base: 75, other: 0 },
            description: 'ヒットポイント',
            isVisible: true
          },
          MP: {
            name: 'MP',
            index: 2,
            values: { base: 50, other: 0 },
            description: 'マジックポイント',
            isVisible: true
          }
        }
      }

      const updated = await characterService.updateByChannelId(channelId, updateData)
      expect(updated).not.toBeNull()
      expect((updated!.status as any).HP.values.base).toBe(75)
      expect((updated!.status as any).MP.values.base).toBe(50)

      // 4. 最終検証
      const finalCharacter = await characterRepository.findById(characterId)
      expect(finalCharacter).not.toBeNull()
      expect((finalCharacter!.status as any).HP.values.base).toBe(75)
      expect((finalCharacter!.status as any).MP.values.base).toBe(50)

      // 5. DELETE
      await characterService.removeByChannelId(channelId, 'test-user-123')
      const deleted = await characterRepository.findById(characterId)
      expect(deleted).toBeNull()
    })
  })
})
