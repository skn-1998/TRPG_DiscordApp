import { Injectable } from '@nestjs/common'
import { randomBytes, randomUUID } from 'node:crypto'
import { SplitResourceRepository, resourceFilter, type ResourceReceipt, type SplitDeltaRequest } from './split-resource.repository'
import { receiptCapacity } from './split-interaction'
import { CharacterCleanupRepository } from './character-cleanup.repository'
import { duplicateThreadReservation, recordWithdrawPredecessor } from './character-publication.repository'
import { InjectModel } from '@nestjs/mongoose'
import type { CharacterSheetVisibility, DiscordSheetDraft, DiscordSheetPublication } from '@trpg/api-contract'
import { Model, UpdateQuery, UpdateWithAggregationPipeline } from 'mongoose'
import { Repository } from 'src/core/interfaces/repository.interface'
import { CHARACTER_MODEL, CharacterDocument, UpdatePrimary } from '../models/character.model'
import {
  CharacterEntity,
  CharacterHubTransition,
  CharacterTemplatePin,
  LegacyCharacterEntity,
  MaterializedCharacterEntity,
  SaveSheetMaterializedPayload
} from '../models/character.entity'
import { assertCharacterHubTransition } from '../models/character.entity'
import { CharacterSummaryDto } from '../dto/character-summary.dto'
import { AttributeSection, isAttributeSection } from '../../../core/types/attribute.types'
import { normalizePersistedCharacterAttributes } from '../mappers/character-attribute.mapper'
import { normalizePersistedCharacterSheet, normalizeSheetVisibilityValue } from '../mappers/character-sheet-read.mapper'
import {
  materializedCharacterEntitySchema,
  saveSheetMaterializedPayloadSchema,
  characterTemplatePinSchema,
  characterHubSchema
} from '../schemas/character.zod'

/**
 * キャラクターリポジトリの実装
 */
const legacyHubFilter = { discordSheet: { $exists: false } } as const

@Injectable()
export class CharacterRepository implements Repository<LegacyCharacterEntity, string> {
  readonly resourceReceipts: SplitResourceRepository
  readonly cleanup: CharacterCleanupRepository
  constructor(
    @InjectModel(CHARACTER_MODEL)
    private readonly characterModel: Model<CharacterDocument>
  ) {
    this.resourceReceipts = new SplitResourceRepository(characterModel)
    this.cleanup = new CharacterCleanupRepository(characterModel)
  }

  private normalizeCharacter(character: CharacterEntity | null): CharacterEntity | null {
    if (character === null) return null
    return normalizePersistedCharacterSheet(normalizePersistedCharacterAttributes(character))
  }

  private normalizeCharacters(characters: CharacterEntity[]): CharacterEntity[] {
    let changed = false
    const normalized = characters.map((character) => {
      const result = normalizePersistedCharacterSheet(normalizePersistedCharacterAttributes(character))
      changed ||= result !== character
      return result
    })
    return changed ? normalized : characters
  }

  private assertCanonicalProjection(
    projection: Pick<CharacterEntity, 'status' | 'parameter' | 'skill' | 'item' | 'description'>
  ): void {
    for (const sectionName of ['status', 'parameter', 'skill', 'item', 'description'] as const) {
      if (!isAttributeSection(projection[sectionName])) {
        throw new TypeError(`Invalid ${sectionName}: expected AttributeSection canonical form`)
      }
    }
  }

  private assertLegacyWrite(data: Partial<CharacterEntity>): void {
    const forbiddenFields = [
      'sheet',
      'templatePin',
      'computedCache',
      'palette',
      'hub',
      'appliedInteractionIds'
    ] as const
    const forbiddenField = forbiddenFields.find((field) => Object.prototype.hasOwnProperty.call(data, field))
    if (Object.keys(data).some((key) => key === 'discordSheet' || key.startsWith('discordSheet.'))) {
      throw new TypeError('Legacy write cannot update discordSheet')
    }
    if (forbiddenField !== undefined) {
      throw new TypeError(`Legacy write cannot update ${forbiddenField}`)
    }
  }

  private protectSplitBinding(data: Partial<LegacyCharacterEntity>) {
    const destination = Object.fromEntries(['discordThreadId', 'discordChannelId'].flatMap(key => {
      const value = data[key as 'discordThreadId' | 'discordChannelId']
      return value === undefined ? [] : [[key, value]]
    }))
    return Object.keys(destination).length ? { $or: [{ 'discordSheet.binding': { $exists: false } }, destination] } : {}
  }

  private prepareLegacyWrite(data: Partial<LegacyCharacterEntity>): Partial<LegacyCharacterEntity> {
    this.assertLegacyWrite(data)
    const prepared: Partial<LegacyCharacterEntity> = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined)
    )

    for (const sectionName of ['status', 'parameter', 'skill', 'item', 'description'] as const) {
      if (Object.prototype.hasOwnProperty.call(prepared, sectionName) && !isAttributeSection(prepared[sectionName])) {
        throw new TypeError(`Invalid ${sectionName}: expected AttributeSection canonical form`)
      }
    }

    return prepared
  }

  /**
   * Mixed型の5セクションは通常updateだとMongooseが深く展開するため、pipelineでトップレベル置換する。
   * $literal は説明文やdiceが `$` で始まっても集約式として評価させないために必要。
   */
  private buildLegacyUpdate(
    data: Partial<LegacyCharacterEntity>
  ): UpdateQuery<CharacterDocument> | UpdateWithAggregationPipeline {
    const prepared = this.prepareLegacyWrite(data)
    const sectionNames = ['status', 'parameter', 'skill', 'item', 'description'] as const
    const replacesSection = sectionNames.some((sectionName) =>
      Object.prototype.hasOwnProperty.call(prepared, sectionName)
    )
    if (!replacesSection) return { $set: prepared }

    const pipeline: UpdateWithAggregationPipeline = [
      {
        $set: Object.fromEntries(Object.entries(prepared).map(([key, value]) => [key, { $literal: value }]))
      }
    ]

    return pipeline
  }

  /**
   * キャラクターを作成する
   * @param entity キャラクターデータ
   * @returns plain object（E-6d: repository 境界で Document を露出しない）
   */
  async create(entity: Partial<LegacyCharacterEntity>): Promise<CharacterEntity> {
    const prepared = this.prepareLegacyWrite(entity)
    const createdCharacter = new this.characterModel(prepared)
    const saved = await createdCharacter.save()
    return this.normalizeCharacter(saved.toObject())!
  }

  /**
   * sheet とその全 materialized view を単一ドキュメントとして作成する。
   */
  async createMaterializedCharacter(entity: MaterializedCharacterEntity): Promise<CharacterEntity> {
    this.assertCanonicalProjection(entity)
    materializedCharacterEntitySchema.parse(entity)
    const createdCharacter = new this.characterModel(entity)
    const saved = await createdCharacter.save()
    return this.normalizeCharacter(saved.toObject({ useProjection: true }))!
  }

  async rebindChoices(owner: string) {
    return this.characterModel.find({ discordUserId: owner, 'discordSheet.schemaVersion': 1, 'discordSheet.binding': { $exists: true } })
      .sort({ updatedAt: -1 }).limit(25).select({ _id: 0, characterId: 1, characterName: 1 }).lean().exec()
  }

  async selectRebindTarget(characterId: string, owner: string, target: NonNullable<DiscordSheetPublication['binding']>, managesTarget: boolean) {
    const s = await this.findDiscordSheetForOwner(characterId, owner)
    if (!s?.binding || (!managesTarget && s.createdThreadId !== target.threadId)) return false
    const candidate = { generation: s.bindingGeneration, candidateRef: randomUUID(), target }
    return (await this.characterModel.updateOne({ characterId, discordUserId: owner, 'discordSheet.bindingGeneration': s.bindingGeneration,
      'discordSheet.binding': s.binding, 'discordSheet.pendingRebind': { $exists: false } }, { $set: { 'discordSheet.rebindCandidate': candidate } })).modifiedCount === 1
  }

  async threadCreationChoices(owner: string) {
    return this.characterModel.find({ discordUserId: owner, 'discordSheet.schemaVersion': 1,
      'discordSheet.publicationState': 'unpublished', 'discordSheet.binding': { $exists: false }, discordThreadId: { $in: [null, ''] }
    }).sort({ updatedAt: -1 }).limit(25).select({ _id: 0, characterId: 1, characterName: 1 }).lean().exec()
  }

  async bindNewSplitThread(characterId: string, owner: string, input: {
    interactionId: string; generation: number; guildId: string; threadId: string; parentId: string
  }): Promise<boolean> {
    const { interactionId, generation, guildId, threadId, parentId } = input
    await this.characterModel.init()
    const updated = await this.characterModel.updateOne({
      characterId, discordUserId: owner, 'discordSheet.schemaVersion': 1, 'discordSheet.bindingGeneration': generation,
      'discordSheet.publicationState': 'unpublished', 'discordSheet.binding': { $exists: false },
      'discordSheet.pendingInitialization': { $exists: false }, discordThreadId: { $in: [null, ''] }
    }, { $set: { discordThreadId: threadId, discordChannelId: parentId, 'discordSheet.createdThreadId': threadId, 'discordSheet.reservedThreadIds': [threadId], 'discordSheet.binding': { threadId, parentId, guildId },
      'discordSheet.pendingInitialization': { interactionId, generation }  } }).exec().catch(error => {
      if (duplicateThreadReservation(error)) return null
      throw error
    })
    return updated?.modifiedCount === 1
  }

  async reserveSplitGuide(characterId: string, owner: string, interactionId: string, generation: number) {
    const state = await this.findDiscordSheetForOwner(characterId, owner)
    const binding = state?.binding
    if (!binding || state.pendingInitialization?.interactionId !== interactionId) return false
    const updated = await this.characterModel.updateOne({
      characterId, discordUserId: owner, discordThreadId: binding.threadId, 'discordSheet.binding': binding,
      'discordSheet.schemaVersion': 1, 'discordSheet.bindingGeneration': generation,
      'discordSheet.pendingInitialization.interactionId': interactionId, 'discordSheet.pendingInitialization.generation': generation,
      'discordSheet.publicationState': 'unpublished', 'discordSheet.operationFenceVersion': state.operationFenceVersion,
      'discordSheet.viewMessage.state': 'none', 'discordSheet.controlDelivery.state': 'none'
    }, {
      $set: { 'discordSheet.publicationState': 'guide',
        'discordSheet.viewMessage': { state: 'reserved', opId: randomBytes(16).toString('base64url') },
        'discordSheet.controlDelivery': { state: 'reserved', opId: randomBytes(16).toString('base64url') } },
      $inc: { 'discordSheet.operationFenceVersion': 1, 'discordSheet.publicationVersion': 1 },
      $unset: { 'discordSheet.pendingInitialization': '' }
    }).exec()
    return updated.modifiedCount === 1
  }

  async guideWorkCandidates() {
    return this.characterModel.find({ 'discordSheet.schemaVersion': 1, $or: [
      { 'discordSheet.pendingInitialization': { $exists: true } },
      { 'discordSheet.repair': { $exists: true } },
      { 'discordSheet.publicationState': { $in: ['applying', 'withdrawing'] } },
      { 'discordSheet.publicationState': { $in: ['published', 'awaitingRepair'] }, 'discordSheet.controlDelivery.state': 'delivered',
        'discordSheet.publishedImage': { $exists: true }, 'discordSheet.activeSettings': { $exists: true },
        $expr: { $or: [{ $ne: ['$sheet.revision', '$discordSheet.deliveredPanelRevision'] },
          { $ne: [{ $ifNull: ['$discordSheet.controlMetadataRevision', 0] }, { $ifNull: ['$discordSheet.appliedControlMetadataRevision', 0] }] },
          { $and: [{ $eq: ['$discordSheet.viewMessage.state', 'missing'] },
            { $ne: [{ $ifNull: ['$discordSheet.controlDelivery.linkedMessageId', null] }, null] }] }] },
        $or: [{ 'discordSheet.panelSync': { $exists: false } }, { 'discordSheet.panelSync.state': 'blocked', 'discordSheet.panelSync.reason': 'discord-403' },
          { 'discordSheet.panelSync.state': 'waiting', 'discordSheet.panelSync.retryAt': { $lte: new Date() } }] },
      { 'discordSheet.publicationState': 'guide', $or: [
        { 'discordSheet.viewMessage.state': 'reserved' }, { 'discordSheet.controlDelivery.state': 'reserved' },
        { 'discordSheet.viewMessage.state': 'delivered', 'discordSheet.controlDelivery.state': 'delivered',
          $expr: { $or: [{ $ne: ['$discordSheet.viewMessage.linkedMessageId', '$discordSheet.controlDelivery.messageId'] },
            { $ne: ['$discordSheet.controlDelivery.linkedMessageId', '$discordSheet.viewMessage.messageId'] }] } }
      ] }
    ] }).select({ characterId: 1, discordUserId: 1, _id: 0 }).lean().exec()
  }

  async recoverGuideSends() {
    // 単一Nestの起動時、前プロセスが消費済みの送信権からPOSTを再開しない。
    for (const side of ['viewMessage', 'controlDelivery'] as const) {
      const key = 'discordSheet.' + side + '.state'
      await this.characterModel.updateMany({ 'discordSheet.schemaVersion': 1, 'discordSheet.publicationState': 'guide', [key]: 'sending' },
        { $set: { [key]: 'uncertain' } }).exec()
    }
  }

  async claimGuideSide(characterId: string, generation: number, side: 'viewMessage' | 'controlDelivery', opId: string) {
    const key = 'discordSheet.' + side
    const result = await this.characterModel.updateOne({
      characterId, 'discordSheet.publicationState': 'guide', 'discordSheet.bindingGeneration': generation,
      'discordSheet.deletedThreadId': { $exists: false }, [key + '.state']: 'reserved', [key + '.opId']: opId,
      $or: [{ [key + '.retryAt']: { $exists: false } }, { [key + '.retryAt']: { $lte: new Date() } }]
    }, { $set: { [key + '.state']: 'sending' }, $unset: { [key + '.retryAt']: '' } }).exec()
    return result.modifiedCount === 1
  }

  async claimGuideLink(characterId: string, s: DiscordSheetPublication, side: 'viewMessage' | 'controlDelivery', opId: string) {
    const target = s[side]
    if (!s.binding || target.state !== 'delivered' || (target.linkRetryAt && +target.linkRetryAt > Date.now())) return false
    const result = await this.characterModel.updateOne({ characterId, 'discordSheet.publicationState': 'guide',
      'discordSheet.bindingGeneration': s.bindingGeneration, 'discordSheet.binding': s.binding,
      'discordSheet.deletedThreadId': { $ne: s.binding.threadId }, 'discordSheet.repair': { $exists: false },
      'discordSheet.viewMessage': s.viewMessage, 'discordSheet.controlDelivery': s.controlDelivery
    }, { $set: { ['discordSheet.' + side]: { state: 'sending', opId, messageId: target.messageId, attempts: target.linkAttempts ?? 0 } } })
    return result.modifiedCount === 1
  }

  async finishGuideSide(characterId: string, generation: number, side: 'viewMessage' | 'controlDelivery', opId: string,
    next: DiscordSheetPublication['viewMessage'] | { state: 'missing'; messageId: string; opId: string }) {
    const key = 'discordSheet.' + side
    const nextVersion = { $add: ['$discordSheet.publicationVersion', 1] }
    const changes = next.state === 'missing' ? [{ $set: {
      [key]: { state: 'missing', messageId: { $literal: next.messageId }, opId: { $literal: opId }, missingGeneration: nextVersion },
      'discordSheet.publicationVersion': nextVersion, 'discordSheet.operationFenceVersion': { $add: ['$discordSheet.operationFenceVersion', 1] },
      ...(side === 'controlDelivery' && { 'discordSheet.actionGeneration': { $add: ['$discordSheet.actionGeneration', 1] }, 'discordSheet.effectivePanelRefs': [] })
    } }] : { $set: { [key]: next, ...(side === 'controlDelivery' && next.state === 'delivered' ? {
      'hub.messageId': next.messageId, 'hub.status': 'active'
    } : {}) } }
    const result = await this.characterModel.updateOne({
      characterId, 'discordSheet.publicationState': 'guide', 'discordSheet.bindingGeneration': generation,
      [key + '.state']: 'sending', [key + '.opId']: opId
    }, changes).exec()
    if (!result.modifiedCount && ['delivered', 'none', 'reserved', 'missing'].includes(next.state)) {
      return recordWithdrawPredecessor(this.characterModel, characterId, generation, side === 'viewMessage' ? 'view' : 'control',
        opId, 'messageId' in next ? next.messageId : undefined, next.state === 'missing')
    }
    return result.modifiedCount === 1
  }

  async findDiscordSheetForOwner(characterId: string, discordUserId: string): Promise<DiscordSheetPublication | null> {
    const character = await this.characterModel
      .findOne({ characterId, discordUserId, 'discordSheet.schemaVersion': 1 })
      .select({ discordSheet: 1, _id: 0 })
      .lean()
      .exec()
    return character?.discordSheet ?? null
  }

  async saveDiscordSheetDraft(
    characterId: string,
    discordUserId: string,
    baseSettingsRevision: number,
    sheetRevision: number,
    draft: DiscordSheetDraft
  ): Promise<boolean> {
    const result = await this.characterModel
      .updateOne(
        {
          characterId,
          discordUserId,
          'discordSheet.schemaVersion': 1,
          'discordSheet.settingsRevision': baseSettingsRevision,
          'sheet.revision': sheetRevision
        },
        { $set: { 'discordSheet.draftSettings': draft }, $inc: { 'discordSheet.settingsRevision': 1 } }
      )
      .exec()
    return result.modifiedCount === 1
  }

  async findDiscordSheetDraftSource(characterId: string, discordUserId: string) {
    return this.characterModel
      .findOne({ characterId, discordUserId, 'discordSheet.schemaVersion': 1 })
      .select({ _id: 0, sheet: 1, palette: 1, 'discordSheet.settingsRevision': 1 })
      .lean()
      .exec()
  }

  /**
   * revision CAS 付きで sheet と全 materialized view を一括保存する。
   * null は revision 競合または対象不在を表す。
   */
  async saveSheetMaterialized(
    characterId: string,
    payload: SaveSheetMaterializedPayload,
    expectedRevision: number,
    split?: { input: SplitDeltaRequest; receipt: ResourceReceipt }
  ): Promise<CharacterEntity | null> {
    this.assertCanonicalProjection(payload)
    saveSheetMaterializedPayloadSchema.parse(payload)
    if (payload.pendingRevision !== expectedRevision + 1) {
      throw new TypeError('pendingRevision must equal expectedRevision + 1')
    }
    const appliedInteractionIds = payload.appliedInteractionIds.slice(-20)
    const updates = {
      'sheet.values': payload.values,
      computedCache: payload.computedCache,
      palette: payload.palette,
      status: payload.status,
      parameter: payload.parameter,
      skill: payload.skill,
      item: payload.item,
      description: payload.description,
      'hub.pendingRevision': payload.pendingRevision,
      appliedInteractionIds
    }
    const character = await this.characterModel
      .findOneAndUpdate(
        { characterId, 'sheet.revision': expectedRevision, ...(split && { ...resourceFilter(split.input),
          'discordSheet.pendingDeltas._id': { $ne: split.receipt._id }, $expr: receiptCapacity(split.receipt, updates) }) },
        {
          ...(split && { $push: { 'discordSheet.pendingDeltas': split.receipt } }),
          $set: updates,
          $inc: { 'sheet.revision': 1 }
        },
        { new: true }
      )
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  /** legacy-unpinned の character にだけ軽量 template pin を確立する。 */
  async setTemplatePin(characterId: string, pin: CharacterTemplatePin): Promise<CharacterEntity | null> {
    characterTemplatePinSchema.parse(pin)
    const character = await this.characterModel
      .findOneAndUpdate(
        { characterId, sheet: { $exists: false }, templatePin: { $exists: false } },
        { $set: { templatePin: pin } },
        { new: true }
      )
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  async setSheetVisibilityForOwner(
    characterId: string,
    discordUserId: string,
    visibility: CharacterSheetVisibility
  ): Promise<CharacterEntity | null> {
    const character = await this.characterModel
      .findOneAndUpdate(
        // `sheet: { $exists: true }` は null にも一致し、nested $set が失敗するため templateId で判定する。
        { characterId, discordUserId, 'sheet.templateId': { $exists: true } },
        { $set: { 'sheet.visibility': visibility } },
        { new: true }
      )
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  /** hub の from 条件を満たす場合だけ、to で指定した hub フィールドへ遷移する。 */
  async setHubState(
    characterId: string,
    from: CharacterHubTransition,
    to: CharacterHubTransition
  ): Promise<CharacterEntity | null> {
    characterHubSchema.parse(from)
    characterHubSchema.parse(to)
    assertCharacterHubTransition(from, to)
    const filter = Object.fromEntries(
      Object.entries(from)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [`hub.${key}`, value])
    )
    const update = Object.fromEntries(
      Object.entries(to)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [`hub.${key}`, value])
    )
    const character = await this.characterModel
      .findOneAndUpdate({ characterId, ...legacyHubFilter, ...filter }, { $set: update }, { new: true })
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  /**
   * IDによってキャラクターを検索する（インデックス最適化済み）
   * @param id キャラクターID
   */
  async findById(id: string, source?: 'legacy-hub'): Promise<CharacterEntity | null> {
    return this.normalizeCharacter(await this.characterModel.findOne({ characterId: id, ...(source && legacyHubFilter) }).lean().exec())
  }

  /**
   * 所有者条件付きでキャラクターを検索する（HTTP公開操作用）
   */
  async findByIdForOwner(id: string, discordUserId: string): Promise<CharacterEntity | null> {
    return this.normalizeCharacter(await this.characterModel.findOne({ characterId: id, discordUserId }).lean().exec())
  }

  /**
   * キャラクター名で検索する（インデックス最適化済み）
   * @param name キャラクター名
   */
  async findByName(name: string): Promise<CharacterEntity | null> {
    const character = await this.characterModel
      .findOne({ characterName: name })
      .select('characterId characterName gameSystemId discordUserId discordChannelId status createdAt updatedAt')
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  /**
   * ChannelIDによってキャラクターを検索する（インデックス最適化済み）
   * @param channelId DiscordチャンネルID
   */
  async findByChannelId(channelId: string, source?: 'legacy-hub'): Promise<CharacterEntity | null> {
    // S-1: スレッド内のダイス/技能/能力ロールは channelId からキャラを引いて
    // status/skill/parameter/gameSystemId を再解決するため、projection に含める。
    const character = await this.characterModel
      .findOne({ discordChannelId: channelId, ...(source && legacyHubFilter) })
      .select(
        'characterId characterName discordChannelId attributes primaryAttributes status skill parameter gameSystemId palette discordUserId hub.status createdAt updatedAt'
      )
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  /**
   * 条件に一致するすべてのキャラクターを検索する
   * @param filter フィルター条件
   */
  async findAll(filter?: Partial<CharacterEntity>, source?: 'legacy-hub'): Promise<CharacterEntity[]> {
    const characters = await this.characterModel
      .find({ ...filter, ...(source && legacyHubFilter) })
      .lean()
      .exec()
    return this.normalizeCharacters(characters)
  }

  /**
   * ユーザーが所有するすべてのキャラクターを検索する（更新日順）
   * @param discordUserId DiscordユーザーID
   */
  async findByUserId(discordUserId: string): Promise<CharacterEntity[]> {
    const characters = await this.characterModel.find({ discordUserId }).sort({ updatedAt: -1 }).lean().exec()
    return this.normalizeCharacters(characters)
  }

  /**
   * キャラクターを更新する
   * @param id キャラクターID
   * @param updateData 更新するデータ
   */
  async update(id: string, updateData: Partial<LegacyCharacterEntity>): Promise<CharacterEntity | null> {
    const update = this.buildLegacyUpdate(updateData)
    return this.normalizeCharacter(
      await this.characterModel.findOneAndUpdate({ characterId: id, ...this.protectSplitBinding(updateData) }, update, { new: true }).lean().exec()
    )
  }

  /**
   * 所有者条件付きでキャラクターを更新する（HTTP公開操作用）
   */
  async updateForOwner(
    id: string,
    discordUserId: string,
    updateData: Partial<LegacyCharacterEntity>
  ): Promise<CharacterEntity | null> {
    const update = this.buildLegacyUpdate(updateData)
    const character = await this.characterModel
      .findOneAndUpdate({ characterId: id, discordUserId, ...this.protectSplitBinding(updateData) }, update, { new: true })
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  /**
   * チャンネルIDによってキャラクターを更新する
   * @param channelId DiscordチャンネルID
   * @param updateData 更新するデータ
   */
  async updateByChannelId(
    channelId: string,
    updateData: Partial<LegacyCharacterEntity>
  ): Promise<CharacterEntity | null> {
    const update = this.buildLegacyUpdate(updateData)
    const character = await this.characterModel
      .findOneAndUpdate({ discordChannelId: channelId, ...this.protectSplitBinding(updateData) }, update, { new: true })
      .lean()
      .exec()
    return this.normalizeCharacter(character)
  }

  /**
   * 特定のフィールドを更新する
   * @param id キャラクターID
   * @param field 更新するフィールド
   * @param data 更新するデータ
   */
  async updateField(id: string, field: UpdatePrimary, data: AttributeSection): Promise<CharacterEntity | null> {
    if (!isAttributeSection(data)) {
      throw new TypeError(`Invalid ${field}: expected AttributeSection canonical form`)
    }
    const updateData = { [field]: data }
    return this.update(id, updateData)
  }

  /**
   * チャンネルIDによって特定のフィールドを更新する
   * @param channelId DiscordチャンネルID
   * @param field 更新するフィールド
   * @param data 更新するデータ
   */
  async updateFieldByChannelId(
    channelId: string,
    field: UpdatePrimary,
    data: AttributeSection
  ): Promise<CharacterEntity | null> {
    if (!isAttributeSection(data)) {
      throw new TypeError(`Invalid ${field}: expected AttributeSection canonical form`)
    }
    const updateData = { [field]: data }
    return this.updateByChannelId(channelId, updateData)
  }

  /**
   * キャラクターを削除する
   * @param id キャラクターID
   */
  async remove(id: string): Promise<CharacterEntity | null> {
    return this.normalizeCharacter(await this.cleanup.remove({ characterId: id }))
  }

  /**
   * 所有者条件付きでキャラクターを削除する（HTTP公開操作用）
   */
  async removeForOwner(id: string, discordUserId: string): Promise<CharacterEntity | null> {
    return this.normalizeCharacter(await this.cleanup.remove({ characterId: id, discordUserId }))
  }

  /**
   * チャンネルIDによってキャラクターを削除する
   * @param channelId DiscordチャンネルID
   */
  async removeByChannelId(channelId: string): Promise<void> {
    const target = await this.characterModel.findOne({ discordChannelId: channelId }).select('characterId').lean().exec()
    if (target) await this.cleanup.remove({ characterId: target.characterId, discordChannelId: channelId })
  }

  /**
   * ユーザーが所有するキャラクターの軽量データのみを取得する（データベースレベルで最適化）
   * @param discordUserId DiscordユーザーID
   */
  async findUserCharacterSummaries(discordUserId: string): Promise<CharacterSummaryDto[]> {
    // MongoDBのプロジェクション機能を使用して必要なフィールドのみを取得
    const summaries = await this.characterModel
      .find({ discordUserId })
      .select(
        'characterId characterName gameSystemId sheet.templateVersion sheet.visibility templatePin.templateVersion hub.status -_id'
      ) // 必要なフィールドのみ選択、_idは除外
      .lean() // Mongoose Document ではなく Plain Object を返す（メモリ効率化）
      .exec()

    return summaries.map((summary) => {
      const templateVersion = summary.sheet?.templateVersion ?? summary.templatePin?.templateVersion
      return {
        characterId: summary.characterId,
        characterName: summary.characterName,
        gameSystemId: summary.gameSystemId,
        visibility: normalizeSheetVisibilityValue(summary.sheet?.visibility),
        ...(templateVersion === undefined ? {} : { templateVersion }),
        ...(summary.hub?.status === undefined ? {} : { hub: { status: summary.hub.status } })
      }
    })
  }

  /**
   * キャラクターIDの存在確認
   * @param characterId キャラクターID
   * @returns 存在する場合はtrue
   */
  async existsById(characterId: string): Promise<boolean> {
    const count = await this.characterModel.countDocuments({ characterId }).exec()
    return count > 0
  }

  /**
   * チャンネル内でのキャラクターIDの存在確認
   * @param characterId キャラクターID
   * @param channelId DiscordチャンネルID
   * @returns 存在する場合はtrue
   */
  async existsByIdAndChannel(characterId: string, channelId: string): Promise<boolean> {
    const count = await this.characterModel
      .countDocuments({
        characterId,
        discordChannelId: channelId
      })
      .exec()
    return count > 0
  }

  /**
   * チャンネル内でのキャラクター名の存在確認
   * @param characterName キャラクター名
   * @param channelId DiscordチャンネルID
   * @returns 存在する場合はtrue
   */
  async existsByNameAndChannel(characterName: string, channelId: string): Promise<boolean> {
    const count = await this.characterModel
      .countDocuments({
        characterName,
        discordChannelId: channelId
      })
      .exec()
    return count > 0
  }

  /**
   * ユーザーが所有するキャラクター名の存在確認
   * @param characterName キャラクター名
   * @param discordUserId DiscordユーザーID
   * @returns 存在する場合はtrue
   */
  async existsByNameAndUser(characterName: string, discordUserId: string): Promise<boolean> {
    const count = await this.characterModel
      .countDocuments({
        characterName,
        discordUserId
      })
      .exec()
    return count > 0
  }
}
