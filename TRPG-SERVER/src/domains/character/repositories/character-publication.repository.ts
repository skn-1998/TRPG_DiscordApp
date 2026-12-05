import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import type { Model, Types } from 'mongoose'
import { createHash, randomBytes } from 'node:crypto'
import { recordDeletedPredecessor, remainingSide } from './character-cleanup.repository'
import type { DiscordSheetPublication } from '@trpg/api-contract'
import { CHARACTER_MODEL, type CharacterDocument } from '../models/character.model'
import type { PreviewCharacter } from './character-preview.repository'

type Receipt = NonNullable<DiscordSheetPublication['acceptedOperations']>[number]
type Transition = NonNullable<DiscordSheetPublication['transition']>
export type PublicationSide = 'view' | 'control'
type BlockedStop = {
  _id: Types.ObjectId | string; deleted: boolean; side: PublicationSide; characterId: string; owner: string
  binding: NonNullable<DiscordSheetPublication['binding']>; opId: string; messageId: string
}
export function reserveSide(delivery: DiscordSheetPublication['viewMessage']): Transition['view'] {
  return { state: 'reserved', opId: randomBytes(16).toString('base64url'),
    ...(delivery.state === 'delivered' ? { messageId: delivery.messageId } : {}) }
}
export function duplicateThreadReservation(error: unknown) {
  const duplicate = error as { code?: number; keyPattern?: Record<string, number> }
  return duplicate.code === 11000 && duplicate.keyPattern?.['discordSheet.reservedThreadIds'] === 1
}

// Keep the DB timestamp in the same commit that removes the published image reference.
function releasePublishedImage(state: DiscordSheetPublication, successor?: string) {
  const id = state.publishedImage?.snapshotId
  return id && id !== successor ? { $currentDate: { ['discordSheet.imageReleasedAt.' + id]: true as const } } : {}
}

const sideField = (side: PublicationSide) => side === 'view' ? 'viewMessage' : 'controlDelivery'

// 停止・削除に引き継いだ先行操作について、同じ世代と操作IDの送達証拠を記録する。
export async function recordWithdrawPredecessor(model: Model<CharacterDocument>, characterId: string, generation: number,
  side: PublicationSide, predecessorOpId: string, messageId?: string, cleared = false) {
  for (const phase of ['pendingRebind', 'withdrawal']) {
    const path = 'discordSheet.' + phase + '.' + side
    if ((await model.updateOne({ characterId, 'discordSheet.publicationState': 'withdrawing',
      $or: [{ 'discordSheet.bindingGeneration': generation }, { 'discordSheet.lastRebindResult.generation': generation, 'discordSheet.lastRebindResult.outcome': 'cancelled' }],
      [path + '.state']: 'uncertain', [path + '.predecessorOpId']: predecessorOpId },
      [{ $set: { [path + '.state']: cleared ? 'confirmed' : {
          $cond: [{ $ifNull: [messageId ?? null, '$' + path + '.messageId'] }, 'reserved', 'confirmed']
        }, ...(messageId && { [path + '.messageId']: { $literal: messageId } }),
        ...(messageId && !cleared && { ['discordSheet.' + sideField(side)]: { $literal: { state: 'delivered', opId: predecessorOpId, messageId } } })
      } }, { $unset: [path + '.predecessorOpId', path + '.predecessorLinkId'] }])).modifiedCount) return true
  }
  return recordDeletedPredecessor(model, characterId, generation, side, predecessorOpId, messageId, cleared)
}

export interface ApplyRequest {
  characterId: string
  owner: string
  requestId: string
  kind: 'apply' | 'withdraw' | 'repair'
  payloadDigest: string
  attemptId: string
  deadline: Date
  expireAt: Date
  state: 'checking' | Receipt['state']
  fence: number
  bindingGeneration: number
  snapshotId?: string
}

@Injectable()
export class CharacterPublicationRepository {
  constructor(@InjectModel(CHARACTER_MODEL) private readonly characters: Model<CharacterDocument>) {}
  private get requests() { return this.characters.db.collection<ApplyRequest>('character_publication_requests') }

  byPublicationId(publicationId: string) {
    return this.characters.findOne({ 'discordSheet.publicationId': publicationId, 'discordSheet.schemaVersion': 1 })
      .select('characterId discordUserId discordThreadId sheet.templateId sheet.templateVersion palette +discordSheet').lean().exec()
  }

  source(characterId: string, owner: string) {
    return this.characters.findOne({ characterId, discordUserId: owner, 'discordSheet.schemaVersion': 1 })
      .select('+discordSheet').lean().exec()
  }

  byId(characterId: string, requestId: string): Promise<ApplyRequest | null> { return this.requests.findOne({ characterId, requestId }) }

  pending(): AsyncIterable<ApplyRequest> { return this.requests.find({ kind: { $in: ['apply', 'withdraw', 'repair'] }, state: { $in: ['checking', 'accepted'] } }) }

  async reserve(input: Omit<ApplyRequest, 'state' | 'deadline' | 'expireAt'>) {
    // attemptIdも条件に含める。別試行との競合は一意索引により既存レコードの読取りに変わる。
    const key = { characterId: input.characterId, requestId: input.requestId }
    try {
      await this.requests.updateOne({ ...key, attemptId: input.attemptId }, [{ $set: {
        ...Object.fromEntries(Object.entries(input).map(([k, v]) => [k, { $literal: v }])),
        state: 'checking', deadline: { $add: ['$$NOW', 30_000] }, expireAt: { $add: ['$$NOW', 7 * 86_400_000] }
      } }], { upsert: true })
    } catch (error) { if ((error as { code?: number }).code !== 11000) throw error }
    return this.byId(input.characterId, input.requestId)
  }

  private receipt(row: ApplyRequest, state: Receipt['state']): Receipt {
    return { requestId: row.requestId, attemptId: row.attemptId, payloadDigest: row.payloadDigest, state }
  }

  async recordMessageRead(characterId: string, owner: string, s: DiscordSheetPublication, target: PublicationSide,
    outcome: 'present' | 'unconfirmed') {
    const field = 'discordSheet.' + sideField(target), side = s[sideField(target)]
    if (side.state !== 'delivered' || (outcome === 'present' && !s.unconfirmedMessageReads?.[target])) return
    const path = 'discordSheet.unconfirmedMessageReads.' + target
    await this.characters.updateOne({ characterId, discordUserId: owner, [field]: side,
      'discordSheet.bindingGeneration': s.bindingGeneration, 'discordSheet.publicationVersion': s.publicationVersion,
      'discordSheet.operationFenceVersion': s.operationFenceVersion },
    outcome === 'present' ? { $unset: { [path]: '' } } :
      { $set: { [path]: { messageId: side.messageId, opId: side.opId, bindingGeneration: s.bindingGeneration } } })
  }

  async confirmKnownMissing(characterId: string, owner: string, s: DiscordSheetPublication, target: PublicationSide) {
    const field = 'discordSheet.' + sideField(target), side = s[sideField(target)]
    if (side.state !== 'delivered' || s.repair || s.pendingRebind ||
      !['guide', 'published', 'withdrawn', 'awaitingRepair'].includes(s.publicationState)) return
    const control = target === 'control'
    if (control && (s.panelSync?.state === 'sending' || s.panelSync?.state === 'uncertain')) return
    await this.characters.updateOne({ characterId, discordUserId: owner, [field]: side,
      'discordSheet.publicationVersion': s.publicationVersion, 'discordSheet.operationFenceVersion': s.operationFenceVersion,
      'discordSheet.publicationState': s.publicationState, 'discordSheet.bindingGeneration': s.bindingGeneration,
      'discordSheet.binding': s.binding, 'discordSheet.repair': { $exists: false }, 'discordSheet.pendingRebind': { $exists: false },
      ...(control && { 'discordSheet.panelSync': s.panelSync ?? { $exists: false } })
    }, { $set: { [field]: { state: 'missing', messageId: side.messageId, opId: side.opId, missingGeneration: s.publicationVersion + 1 },
        ...(s.publicationState === 'published' && { 'discordSheet.publicationState': 'awaitingRepair' }),
        ...(control && { 'discordSheet.effectivePanelRefs': [] }) },
      $unset: { ['discordSheet.unconfirmedMessageReads.' + target]: '',
        ...(control && { 'discordSheet.panelSync': '', 'discordSheet.previousControls': '' }) },
      $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1, ...(control && { 'discordSheet.actionGeneration': 1 }) }
    })
  }

  async acceptApply(row: ApplyRequest, source: PreviewCharacter, transition: Transition) {
    const state = source.discordSheet!
    const next = transition.settings
    const panelKeys = (refs: typeof next.panelPaletteRefs) => refs.map(ref => [ref.key, ref.fieldRef.uid, ref.fieldRef.rowId])
    const scope = {
      templateId: source.sheet!.templateId, templateVersion: source.sheet!.templateVersion, bindingGeneration: state.bindingGeneration,
      digest: createHash('sha256').update(JSON.stringify([next.layoutId,
        next.imageOutputRefs.map(ref => [ref.uid, ref.rowId, ref.columnUid]),
        panelKeys(next.panelPaletteRefs), next.pinnedRollRefs == null ? null : panelKeys(next.pinnedRollRefs)
      ])).digest('hex')
    }
    const previous = state.actionScope
    const samePanel = state.controlDelivery.state === 'delivered' && previous?.templateId === scope.templateId &&
      previous.templateVersion === scope.templateVersion && previous.bindingGeneration === scope.bindingGeneration
    const scopeChanged = !samePanel || previous.digest !== scope.digest
    const keys = new Set(transition.actionKeys)
    const effectiveKeys = state.publicationState === 'awaitingRepair' && state.transition ?
      state.transition.commonActionKeys : state.approvedActionKeys
    const commonActionKeys = samePanel ? (effectiveKeys ?? []).filter(key => keys.has(key)) : []
    const previousControls = samePanel && scopeChanged && state.publicationState === 'published' ?
      { generation: state.actionGeneration, keys: commonActionKeys } : undefined
    const effective = (samePanel ? state.effectivePanelRefs ?? [] : []).filter(ref => next.panelPaletteRefs.some(
      item => item.key === ref.key && item.fieldRef.uid === ref.fieldRef.uid && item.fieldRef.rowId === ref.fieldRef.rowId))
    const initialSide = (side: DiscordSheetPublication['viewMessage'], opId: string) => side.state === 'none' || side.state === 'missing'
      ? { state: 'reserved', opId } : side
    const result = await this.characters.updateOne({
      characterId: row.characterId, discordUserId: row.owner, characterName: source.characterName,
      'sheet.revision': source.sheet!.revision, 'sheet.templateId': source.sheet!.templateId, 'sheet.templateVersion': source.sheet!.templateVersion,
      'discordSheet.publicationId': state.publicationId, 'discordSheet.binding': state.binding, 'discordSheet.deletedThreadId': { $exists: false },
      'discordSheet.bindingGeneration': row.bindingGeneration, discordThreadId: state.binding!.threadId,
      'discordSheet.operationFenceVersion': row.fence, 'discordSheet.publicationVersion': state.publicationVersion,
      'discordSheet.publicationState': state.publicationState, 'discordSheet.viewMessage': state.viewMessage,
      'discordSheet.controlDelivery': state.controlDelivery, 'discordSheet.settingsRevision': transition.settingsRevision,
      'discordSheet.currentPreview.snapshotId': row.snapshotId, 'discordSheet.currentPreview.generation': transition.snapshotNumber,
      'discordSheet.pendingRebind': { $exists: false }, 'discordSheet.acceptedOperations.requestId': { $ne: row.requestId },
      $expr: { $and: [{ $lt: ['$$NOW', row.deadline] }, { $lt: ['$$NOW', '$discordSheet.currentPreview.expiresAt'] }] }
    }, {
      $set: { 'discordSheet.transition': { ...transition, commonActionKeys }, 'discordSheet.publicationState': 'applying',
        'discordSheet.viewMessage': initialSide(state.viewMessage, transition.view.opId),
        'discordSheet.controlDelivery': initialSide(state.controlDelivery, transition.control.opId),
        'discordSheet.effectivePanelRefs': effective, 'discordSheet.actionScope': scope, ...(previousControls && { 'discordSheet.previousControls': previousControls }) },
      $unset: { 'discordSheet.pendingInitialization': '', ...(!previousControls && { 'discordSheet.previousControls': '' }) },
      $inc: { 'discordSheet.operationFenceVersion': 1, 'discordSheet.publicationVersion': 1,
        'discordSheet.actionGeneration': scopeChanged ? 1 : 0 },
      $push: { 'discordSheet.acceptedOperations': this.receipt(row, 'accepted') }
    }).exec()
    return result.modifiedCount === 1
  }

  async acceptRepair(row: ApplyRequest, source: PreviewCharacter, target: PublicationSide, mode: 'restore' | 'reconcile', evidenceOpId: string, candidateMessageId?: string) {
    const s = source.discordSheet!, field = sideField(target), other = sideField(target === 'view' ? 'control' : 'view')
    const message = reserveSide({ state: 'none' }), peer = reserveSide(s[other])
    if (s[other].state !== 'delivered' || mode === 'reconcile') peer.state = 'confirmed'
    const result = await this.characters.updateOne({ characterId: row.characterId, discordUserId: row.owner,
      'discordSheet.repair': { $exists: false }, 'discordSheet.pendingRebind': { $exists: false }, 'discordSheet.binding': s.binding,
      'discordSheet.deletedThreadId': { $exists: false },
      'discordSheet.bindingGeneration': row.bindingGeneration, 'discordSheet.operationFenceVersion': row.fence,
      'discordSheet.publicationVersion': s.publicationVersion, 'discordSheet.publicationState': s.publicationState,
      ['discordSheet.' + field]: s[field], ['discordSheet.' + other]: s[other], 'discordSheet.acceptedOperations.requestId': { $ne: row.requestId },
      ...(mode === 'restore' && target === 'view' && peer.state !== 'confirmed' &&
        { 'discordSheet.panelSync.state': { $nin: ['sending', 'uncertain'] } }),
      $expr: { $lt: ['$$NOW', row.deadline] } }, { $set: { 'discordSheet.repair': { target, mode, evidenceOpId,
        requestId: row.requestId, attemptId: row.attemptId, payloadDigest: row.payloadDigest, candidateMessageId, original: s[field], message, peer },
        ...(mode === 'restore' && { ['discordSheet.' + field]: { state: 'reserved', opId: message.opId } }),
        ...(mode === 'restore' && target === 'control' && { 'discordSheet.effectivePanelRefs': [] }) },
        $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1,
          'discordSheet.actionGeneration': mode === 'restore' && target === 'control' ? 1 : 0 }, $push: { 'discordSheet.acceptedOperations': this.receipt(row, 'accepted') } })
    return result.modifiedCount === 1
  }

  async claimRepair(source: PreviewCharacter, part: 'message' | 'peer') {
    const r = source.discordSheet!.repair!, path = 'discordSheet.repair.' + part
    return (await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.repair.requestId': r.requestId,
      [path + '.opId']: r[part].opId,
      [path + '.state']: part === 'peer' && r.mode === 'restore' && r.peer.state === 'blocked' ? 'blocked' : 'reserved',
      ...(part === 'peer' && r.peer.state === 'blocked' && { [path + '.reason']: 'discord-403' }),
      $or: [{ [path + '.retryAt']: { $exists: false } }, { [path + '.retryAt']: { $lte: new Date() } }]
    }, { $set: { [path + '.state']: 'sending' } })).modifiedCount === 1
  }

  async observeRepair(source: PreviewCharacter, part: 'message' | 'peer', next: Transition['view'], seen?: DiscordSheetPublication['viewMessage']) {
    const s = source.discordSheet!, r = s.repair!, path = 'discordSheet.repair.' + part
    const field = sideField(r.target)
    const stop = s.withdrawal?.[r.target], transition = s.transition?.[r.target]
    const acceptedId = r.mode === 'reconcile' && seen?.state === 'delivered' ? seen.messageId : undefined
    const resume = acceptedId && stop?.state === 'uncertain' ? { ['discordSheet.withdrawal.' + r.target]: { opId: stop.opId, state: 'reserved', messageId: acceptedId } } :
      acceptedId && s.publicationState === 'applying' && transition?.state === 'uncertain' ?
        { ['discordSheet.transition.' + r.target]: { opId: transition.opId, state: 'reserved', messageId: acceptedId } } : {}
    const peerField = sideField(r.target === 'view' ? 'control' : 'view')
    const result = await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.repair.requestId': r.requestId,
      [path + '.opId']: r[part].opId, [path + '.state']: part === 'peer' && r.peer.state === 'uncertain' ? 'uncertain' : 'sending' }, { $set: { [path]: next, ...(seen && { ['discordSheet.' + field]: seen }), ...resume,
        ...(part === 'peer' && r.mode === 'restore' && next.state === 'confirmed' && r.message.messageId &&
          { ['discordSheet.' + peerField + '.linkedMessageId']: r.message.messageId }),
        ...(seen?.state === 'delivered' && r.target === 'control' && { 'hub.messageId': seen.messageId }) },
        ...(acceptedId && s.panelSync?.state === 'uncertain' && r.target === 'control' && { $unset: { 'discordSheet.panelSync': '' } }) })
    if (!result.modifiedCount && acceptedId) {
      await recordWithdrawPredecessor(this.characters, source.characterId, s.bindingGeneration, r.target, r.evidenceOpId, acceptedId)
    } else if (!result.modifiedCount && r.mode === 'restore' && next.state !== 'uncertain') {
      const side = part === 'message' ? r.target : r.target === 'view' ? 'control' : 'view'
      await recordWithdrawPredecessor(this.characters, source.characterId, s.bindingGeneration, side, r[part].opId, next.messageId)
    }
  }

  async finishAbsentPost(source: PreviewCharacter, knownId?: string) {
    const s = source.discordSheet!, r = s.repair!
    const stop = s.withdrawal?.[r.target]
    const known = stop?.messageId ?? ('messageId' in r.original ? r.original.messageId : undefined)
    const closed = r.original.state === 'uncertain' && r.original.closedPost && r.original.opId === r.evidenceOpId
    if (r.mode !== 'reconcile' || !(knownId ? known === knownId : closed)) return
    const field = 'discordSheet.' + sideField(r.target)
    const receipts: Receipt[] = [{ requestId: r.requestId, attemptId: r.attemptId, payloadDigest: r.payloadDigest, state: 'delivered' }]
    if (s.transition && s.publicationState === 'applying') receipts.push(this.terminalReceipt(s.transition, 'awaitingRepair'))
    const settleStop = stop && (stop.predecessorOpId === r.evidenceOpId || (knownId && knownId === stop.messageId))
    const result = await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.repair.requestId': r.requestId,
      'discordSheet.repair.message.opId': r.message.opId, 'discordSheet.repair.message.state': 'sending',
      'discordSheet.bindingGeneration': s.bindingGeneration, 'discordSheet.publicationVersion': s.publicationVersion, [field]: r.original }, {
      $set: { [field]: { state: 'missing', opId: r.evidenceOpId, missingGeneration: s.publicationVersion + 1, ...(knownId && { messageId: knownId }) },
        ...(r.target === 'control' && { 'discordSheet.effectivePanelRefs': [] }),
        ...(['applying', 'published'].includes(s.publicationState) && { 'discordSheet.publicationState': 'awaitingRepair' }),
        ...(settleStop && { ['discordSheet.withdrawal.' + r.target]: { state: 'confirmed', opId: stop.opId, ...(knownId && { messageId: knownId }) } })
      }, $unset: { 'discordSheet.repair': '', ...(r.target === 'control' && { 'discordSheet.previousControls': '', 'discordSheet.panelSync': '' }) },
      $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1,
        ...(r.target === 'control' && { 'discordSheet.actionGeneration': 1 }) }, $push: { 'discordSheet.acceptedOperations': { $each: receipts } }
    })
    if (!result.matchedCount) {
      await recordWithdrawPredecessor(this.characters, source.characterId, s.bindingGeneration, r.target, r.evidenceOpId, knownId, true)
    }
  }

  async finishMissingRepairPeer(source: PreviewCharacter) {
    const s = source.discordSheet!, r = s.repair!, side = r.target === 'view' ? 'control' : 'view'
    if (r.mode !== 'restore' || !r.peer.messageId || r.message.state !== 'confirmed') return
    const field = 'discordSheet.' + sideField(side), messageId = r.peer.messageId
    const result = await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.repair.requestId': r.requestId,
      'discordSheet.repair.peer.opId': r.peer.opId, 'discordSheet.repair.peer.state': r.peer.state === 'uncertain' ? 'uncertain' : 'sending',
      'discordSheet.publicationVersion': s.publicationVersion, [field + '.messageId']: messageId }, {
      $set: { [field]: { state: 'missing', opId: r.peer.opId, messageId, missingGeneration: s.publicationVersion + 1 },
        'discordSheet.publicationState': 'awaitingRepair', ...(side === 'control' && { 'discordSheet.effectivePanelRefs': [] }) },
      $unset: { 'discordSheet.repair': '', ...(side === 'control' && { 'discordSheet.panelSync': '', 'discordSheet.previousControls': '' }) },
      $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1, ...(side === 'control' && { 'discordSheet.actionGeneration': 1 }) },
      $push: { 'discordSheet.acceptedOperations': { requestId: r.requestId, attemptId: r.attemptId, payloadDigest: r.payloadDigest, state: 'awaitingRepair' } }
    })
    if (!result.modifiedCount) await recordWithdrawPredecessor(this.characters, source.characterId, s.bindingGeneration, side, r.peer.opId, messageId, true)
  }

  async finishRepair(source: PreviewCharacter, success: boolean) {
    const s = source.discordSheet!, r = s.repair!
    const complete = success && r.mode === 'restore' && s.viewMessage.state === 'delivered' && s.controlDelivery.state === 'delivered' && !!s.activeSettings &&
      ['awaitingRepair', 'published'].includes(s.publicationState)
    const receipt: Receipt = { requestId: r.requestId, attemptId: r.attemptId, payloadDigest: r.payloadDigest, state: success ? 'delivered' : 'awaitingRepair' }
    await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.repair': r }, {
      ...(complete && { $set: { 'discordSheet.publicationState': 'published', 'discordSheet.effectivePanelRefs': s.activeSettings!.panelPaletteRefs } }),
      $unset: { 'discordSheet.repair': '' }, $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1 },
      $push: { 'discordSheet.acceptedOperations': receipt } })
  }

  async *blockedStops(guildId: string, channelId?: string) {
    for (const deleted of [false, true]) {
      const prefix = deleted ? '' : 'discordSheet.'
      const binding = prefix + 'binding'
      const collection = this.characters.db.collection(deleted ? 'character_publication_cleanup' : this.characters.collection.collectionName)
      for (const side of ['view', 'control'] as const) {
        const path = (deleted ? '' : 'discordSheet.withdrawal.') + side
        const match = { [binding + '.guildId']: guildId, [path + '.state']: 'blocked', [path + '.reason']: 'discord-403',
          [path + '.messageId']: { $type: 'string' }, ...(!deleted && { 'discordSheet.schemaVersion': 1, 'discordSheet.publicationState': 'withdrawing' }),
          ...(channelId && { $or: [{ [binding + '.threadId']: channelId }, { [binding + '.parentId']: channelId }] }) }
        const project = { characterId: 1, owner: deleted ? '$owner' : '$discordUserId', binding: '$' + binding,
          deleted: { $literal: deleted }, side: { $literal: side }, opId: '$' + path + '.opId', messageId: '$' + path + '.messageId' }
        for await (const job of collection.aggregate<BlockedStop>([{ $match: match }, { $project: project }])) yield job
      }
    }
  }

  async resumeBlockedStop(job: BlockedStop) {
    const path = (job.deleted ? '' : 'discordSheet.withdrawal.') + job.side
    const collection = this.characters.db.collection<{ _id: Types.ObjectId | string }>(job.deleted ? 'character_publication_cleanup' : this.characters.collection.collectionName)
    const binding = job.deleted ? 'binding' : 'discordSheet.binding'
    return (await collection.updateOne({ _id: job._id, [binding]: job.binding, [path + '.state']: 'blocked',
      [path + '.reason']: 'discord-403', [path + '.opId']: job.opId, [path + '.messageId']: job.messageId },
      { $set: { [path]: { state: 'reserved', opId: job.opId, messageId: job.messageId } } })).modifiedCount === 1
  }

  async pendingPost(guildId: string, threadId: string, opId: string, includeSending: boolean) {
    const states = includeSending ? { $in: ['sending', 'uncertain'] } : 'uncertain'
    const scopes = (['view', 'control'] as const).flatMap(side => {
      const paths = ['discordSheet.' + sideField(side), 'discordSheet.transition.' + side]
      return [
        ...paths.map(path => ({ [path + '.opId']: opId, [path + '.state']: states, [path + '.messageId']: null })),
        ...['pendingRebind', 'withdrawal'].map(phase => ({ ['discordSheet.' + phase + '.' + side + '.predecessorOpId']: opId }))
      ]
    })
    const live = await this.characters.findOne({ 'discordSheet.schemaVersion': 1, 'discordSheet.binding.guildId': guildId, 'discordSheet.binding.threadId': threadId,
      'discordSheet.deletedThreadId': { $exists: false }, $or: scopes }).select('characterId discordUserId').lean().exec()
    if (live) return { characterId: live.characterId, owner: live.discordUserId }
    const deleted = await this.characters.db.collection('character_publication_cleanup').findOne({
      'binding.guildId': guildId, 'binding.threadId': threadId, $or: [{ 'view.predecessorOpId': opId }, { 'control.predecessorOpId': opId }]
    }, { projection: { characterId: 1, owner: 1 } })
    return deleted ? { characterId: String(deleted.characterId), owner: String(deleted.owner) } : null
  }

  async adoptCreatedPost(characterId: string, guildId: string, threadId: string, opId: string, messageId: string) {
    const binding = { characterId, 'discordSheet.schemaVersion': 1, 'discordSheet.binding.guildId': guildId, 'discordSheet.binding.threadId': threadId,
      'discordSheet.deletedThreadId': { $exists: false } }
    for (const side of ['view', 'control'] as const) {
      const path = 'discordSheet.' + sideField(side), transition = 'discordSheet.transition.' + side
      const seen = { state: 'delivered', opId, messageId }
      const confirmed = { [path]: seen, ...(side === 'control' && { 'hub.messageId': messageId }) }
      // GET proves the ID. A fresh edit to that ID must still verify the approved attachments or controls.
      const applying = await this.characters.updateOne({ ...binding, 'discordSheet.publicationState': 'applying',
        'discordSheet.repair': { $exists: false }, [transition + '.state']: 'uncertain', [transition + '.opId']: opId,
        [transition + '.messageId']: null }, { $set: { ...confirmed,
          [transition]: { state: 'reserved', opId: randomBytes(16).toString('base64url'), messageId } } })
      if (applying.modifiedCount) return true
      const result = await this.characters.updateOne({ ...binding, 'discordSheet.publicationState': { $in: ['guide', 'awaitingRepair', 'published'] },
        'discordSheet.repair': { $exists: false }, [path + '.state']: 'uncertain', [path + '.opId']: opId, [path + '.messageId']: null },
        { $set: confirmed })
      if (result.modifiedCount) return true
      for (const phase of ['withdrawal', 'pendingRebind']) {
        const stop = 'discordSheet.' + phase + '.' + side
        if ((await this.characters.updateOne({ ...binding, [stop + '.state']: 'uncertain', [stop + '.predecessorOpId']: opId,
          [stop + '.messageId']: null }, { $set: { ...confirmed, [stop + '.state']: 'reserved', [stop + '.messageId']: messageId },
          $unset: { [stop + '.predecessorOpId']: '' } })).modifiedCount) return true
      }
      const stopped = await this.characters.db.collection('character_publication_cleanup').updateOne({ characterId,
        'binding.guildId': guildId, 'binding.threadId': threadId, [side + '.state']: 'uncertain', [side + '.predecessorOpId']: opId,
        [side + '.messageId']: null }, { $set: { [side + '.state']: 'reserved', [side + '.messageId']: messageId },
        $unset: { [side + '.predecessorOpId']: '' } })
      if (stopped.modifiedCount) return true
    }
    return false
  }

  async confirmThreadDeletion(guildId: string, threadId: string) {
    const binding = { 'discordSheet.schemaVersion': 1, 'discordSheet.binding.guildId': guildId, 'discordSheet.binding.threadId': threadId }
    await this.characters.updateMany(binding, { $set: { 'discordSheet.deletedThreadId': threadId } })
    for (const phase of ['pendingRebind', 'withdrawal']) {
      const path = 'discordSheet.' + phase
      await this.characters.updateMany({ ...binding, [path]: { $exists: true } }, { $set: {
        [path + '.view.state']: 'confirmed', [path + '.control.state']: 'confirmed',
        [path + '.view.reason']: 'thread-deleted', [path + '.control.reason']: 'thread-deleted'
      } })
    }
    await this.characters.db.collection('character_publication_cleanup').updateMany({ 'binding.guildId': guildId, 'binding.threadId': threadId }, {
      $set: { 'view.state': 'confirmed', 'control.state': 'confirmed', 'view.reason': 'thread-deleted', 'control.reason': 'thread-deleted' }
    })
  }

  async targetOccupied(characterId: string, threadId: string) {
    // 同時受付を拒む一意索引が作成された後で宛先を予約する。
    await this.characters.init()
    if (await this.characters.exists({ characterId: { $ne: characterId }, 'discordSheet.schemaVersion': 1,
      $or: [{ 'discordSheet.binding.threadId': threadId }, { 'discordSheet.pendingRebind.target.threadId': threadId }] })) return true
    return !!await this.characters.db.collection('character_publication_cleanup').findOne({ characterId, 'binding.threadId': threadId,
      $or: [{ 'view.state': { $ne: 'confirmed' } }, { 'control.state': { $ne: 'confirmed' } }] }, { projection: { _id: 1 } })
  }

  async startRebind(source: PreviewCharacter) {
    const s = source.discordSheet!, candidate = s.rebindCandidate
    if (!candidate || !s.binding || candidate.target.threadId === s.binding.threadId || candidate.generation !== s.bindingGeneration ||
        s.pendingRebind || s.publicationState === 'withdrawing') return false
    const pending = { ...candidate, view: remainingSide(s, 'view'), control: remainingSide(s, 'control') }
    const receipts: Receipt[] = []
    if (s.transition && s.publicationState === 'applying') receipts.push(this.terminalReceipt(s.transition, 'superseded'))
    if (s.repair) receipts.push({ requestId: s.repair.requestId, attemptId: s.repair.attemptId, payloadDigest: s.repair.payloadDigest, state: 'superseded' })
    const result = await this.characters.updateOne({ characterId: source.characterId, discordUserId: source.discordUserId, discordSheet: s }, {
      $set: { 'discordSheet.reservedThreadIds': [...new Set([...(s.reservedThreadIds ?? []), candidate.target.threadId])],
        'discordSheet.pendingRebind': pending, 'discordSheet.publicationState': 'withdrawing', 'discordSheet.effectivePanelRefs': [] },
      $unset: { 'discordSheet.actionScope': '', 'discordSheet.previousControls': '', 'discordSheet.repair': '', 'discordSheet.panelSync': '',
        'discordSheet.pendingInitialization': '', 'discordSheet.lastRebindResult': '', 'discordSheet.transition': '' },
      $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1, 'discordSheet.actionGeneration': 1 },
      ...(receipts.length && { $push: { 'discordSheet.acceptedOperations': { $each: receipts } } })
    }).catch(error => {
      if (duplicateThreadReservation(error)) return null
      throw error
    })
    return result?.modifiedCount === 1
  }

  async resumeRebind(source: PreviewCharacter) {
    const pending = source.discordSheet?.pendingRebind
    if (!pending) return false
    const reset = Object.fromEntries((['view', 'control'] as const)
      .filter(side => !!pending[side].messageId && ['blocked', 'uncertain'].includes(pending[side].state) && !pending[side].predecessorOpId)
      .map(side => ['discordSheet.pendingRebind.' + side, { messageId: pending[side].messageId, opId: pending[side].opId, state: 'reserved' }]))
    return (await this.characters.updateOne({ characterId: source.characterId, discordUserId: source.discordUserId,
      'discordSheet.pendingRebind': pending }, { $set: reset, $unset: { 'discordSheet.pendingRebind.reason': '' } })).matchedCount === 1
  }

  async finishRebind(source: PreviewCharacter, eligible: 'eligible' | 'ineligible' | 'unavailable'): Promise<void> {
    const s = source.discordSheet!, pending = s.pendingRebind
    if (!pending || pending.view.state !== 'confirmed' || pending.control.state !== 'confirmed') return
    const guard = { characterId: source.characterId, discordUserId: source.discordUserId, 'discordSheet.bindingGeneration': pending.generation,
      'discordSheet.pendingRebind': pending }
    if (eligible === 'unavailable') {
      await this.characters.updateOne(guard, { $set: { 'discordSheet.pendingRebind.reason': 'candidate-check-unavailable' } })
      return
    }
    const { generation, candidateRef, target } = pending
    const switched = eligible === 'eligible' && !await this.targetOccupied(source.characterId, target.threadId)
    const retained = switched ? [target.threadId] : s.reservedThreadIds?.filter(id => id !== target.threadId)
    await this.characters.updateOne(guard, {
      ...releasePublishedImage(s),
      $set: { ...(retained?.length && { 'discordSheet.reservedThreadIds': retained }),
        'discordSheet.lastRebindResult': { generation, candidateRef, target, outcome: switched ? 'switched' : 'ineligible' },
        'discordSheet.publicationState': switched ? 'unpublished' : 'withdrawn', 'discordSheet.effectivePanelRefs': [],
        ...(switched && { 'discordSheet.binding': target, 'discordSheet.lastStoppedBinding': {
          generation, binding: s.binding, view: pending.view, control: pending.control }, discordThreadId: target.threadId, discordChannelId: target.parentId,
          'discordSheet.viewMessage': { state: 'none' }, 'discordSheet.controlDelivery': { state: 'none' } }) },
      $unset: { ...(!retained?.length && { 'discordSheet.reservedThreadIds': '' }), ...(switched && { 'discordSheet.deletedThreadId': '', 'hub.messageId': '', 'discordSheet.withdrawal': '' }), 'discordSheet.pendingRebind': '', 'discordSheet.rebindCandidate': '', 'discordSheet.activeSettings': '',
        'discordSheet.activeSettingsRevision': '', 'discordSheet.publishedImage': '', 'discordSheet.approvedActionKeys': '', 'discordSheet.deliveredPanelRevision': '' },
      $inc: { 'discordSheet.bindingGeneration': 1, 'discordSheet.operationFenceVersion': 1, 'discordSheet.publicationVersion': 1, ...(switched && { 'discordSheet.actionGeneration': 1 }) }
    })
  }

  async acceptWithdrawal(row: ApplyRequest, source: PreviewCharacter, version: number) {
    const s = source.discordSheet!
    if (s.publicationVersion !== version || (s.publicationState === 'withdrawing' && !s.pendingRebind) || s.publicationState === 'withdrawn') return false
    const withdrawal = { requestId: row.requestId, attemptId: row.attemptId, payloadDigest: row.payloadDigest,
      view: s.pendingRebind?.view ?? remainingSide(s, 'view'), control: s.pendingRebind?.control ?? remainingSide(s, 'control') }
    const receipts = [this.receipt(row, 'accepted')]
    if (s.publicationState === 'applying' && s.transition) receipts.push(this.terminalReceipt(s.transition, 'superseded'))
    if (s.repair) receipts.push({ requestId: s.repair.requestId, attemptId: s.repair.attemptId, payloadDigest: s.repair.payloadDigest, state: 'superseded' })
    const result = await this.characters.updateOne({ characterId: row.characterId, discordUserId: row.owner,
      'discordSheet.publicationId': s.publicationId, 'discordSheet.publicationVersion': version, 'discordSheet.operationFenceVersion': row.fence,
      'discordSheet.bindingGeneration': row.bindingGeneration, 'discordSheet.binding': s.binding ?? { $exists: false },
      'discordSheet.viewMessage': s.viewMessage, 'discordSheet.controlDelivery': s.controlDelivery,
      'discordSheet.pendingRebind': s.pendingRebind ?? { $exists: false }, 'discordSheet.deletedThreadId': s.deletedThreadId ?? { $exists: false },
      'discordSheet.panelSync': s.panelSync ?? { $exists: false }, 'discordSheet.repair': s.repair ?? { $exists: false },
      'discordSheet.transition': s.transition ?? { $exists: false }, 'discordSheet.acceptedOperations.requestId': { $ne: row.requestId },
      $expr: { $lt: ['$$NOW', row.deadline] } }, [{ $set: {
        'discordSheet.publicationState': 'withdrawing', 'discordSheet.withdrawal': { $literal: withdrawal },
        ...(s.pendingRebind && { 'discordSheet.reservedThreadIds': s.binding && s.reservedThreadIds?.includes(s.binding.threadId)
            ? [s.binding.threadId] : '$$REMOVE',
          'discordSheet.bindingGeneration': { $add: ['$discordSheet.bindingGeneration', 1] },
          'discordSheet.lastRebindResult': { $literal: { generation: s.bindingGeneration, candidateRef: s.pendingRebind.candidateRef,
            target: s.pendingRebind.target, outcome: 'cancelled' } } }),
        'discordSheet.effectivePanelRefs': [], 'discordSheet.actionGeneration': { $add: ['$discordSheet.actionGeneration', 1] },
        'discordSheet.publicationVersion': { $add: ['$discordSheet.publicationVersion', 1] },
        'discordSheet.operationFenceVersion': { $add: ['$discordSheet.operationFenceVersion', 1] },
        'discordSheet.revokedThroughSnapshotNumber': { $subtract: [{ $ifNull: ['$discordSheet.nextSnapshotNumber', 1] }, 1] },
        'discordSheet.acceptedOperations': { $concatArrays: [{ $ifNull: ['$discordSheet.acceptedOperations', []] }, { $literal: receipts }] }
      } }, { $unset: ['discordSheet.pendingRebind', 'discordSheet.rebindCandidate', 'discordSheet.pendingInitialization', 'discordSheet.panelSync', 'discordSheet.currentPreview', 'discordSheet.actionScope', 'discordSheet.repair', 'discordSheet.previousControls'] }])
    return result.modifiedCount === 1
  }

  private latestReceipt(state: DiscordSheetPublication | undefined, row: ApplyRequest) {
    return state?.acceptedOperations?.slice().reverse().find(r => r.requestId === row.requestId && r.attemptId === row.attemptId)
  }

  async recordedState(row: ApplyRequest) {
    const source = await this.source(row.characterId, row.owner)
    const receipt = this.latestReceipt(source?.discordSheet, row)
    if (receipt) return receipt.state
    return (await this.requests.findOne({ characterId: row.characterId, requestId: row.requestId, attemptId: row.attemptId }))?.state
  }

  async reconcile(row: ApplyRequest, ended: boolean): Promise<ApplyRequest['state']> {
    const key = { characterId: row.characterId, requestId: row.requestId, attemptId: row.attemptId }
    while (true) {
      const source = await this.source(row.characterId, row.owner)
      const state = source?.discordSheet
      const receipt = this.latestReceipt(state, row)
      const ledger = await this.requests.findOne(key)
      if (!ledger) throw new Error('publication-request-unavailable')
      if (receipt) {
        const forward = ledger.state === 'checking' || (ledger.state === 'accepted' && receipt.state !== 'rejected')
        if (forward && ledger.state !== receipt.state) {
          const changed = await this.requests.updateOne({ ...key, state: ledger.state }, { $set: { state: receipt.state } })
          if (!changed.modifiedCount) continue
        }
        await this.removeTransferred(key, receipt.state)
        return forward ? receipt.state : ledger.state
      }
      if (ledger.state !== 'checking') return ledger.state
      if (!state) {
        // 削除commit後に台帳確保だけが遅着した場合、既に転記済みの受付状態を巻き戻さない。
        await this.requests.updateOne({ ...key, state: 'checking' }, { $set: { state: 'rejected' } })
        return (await this.requests.findOne(key))?.state ?? 'rejected'
      }
      const stale = state.operationFenceVersion !== row.fence || state.bindingGeneration !== row.bindingGeneration ||
        (row.kind === 'apply' && state.currentPreview?.snapshotId !== row.snapshotId)
      const result = await this.characters.updateOne({
        characterId: row.characterId, discordUserId: row.owner, 'discordSheet.operationFenceVersion': state.operationFenceVersion,
        'discordSheet.acceptedOperations.requestId': { $ne: row.requestId },
        ...(!ended && !stale ? { $expr: { $gte: ['$$NOW', row.deadline] } } : {})
      }, { $inc: { 'discordSheet.operationFenceVersion': 1 }, $push: { 'discordSheet.acceptedOperations': this.receipt(row, 'rejected') } }).exec()
      if (!result.modifiedCount && !ended && !stale) return 'checking'
    }
  }

  async claimStop(source: PreviewCharacter, side: PublicationSide) {
    const s = source.discordSheet!, progress = (s.pendingRebind ?? s.withdrawal)!, intent = progress[side]
    const path = 'discordSheet.' + (s.pendingRebind ? 'pendingRebind' : 'withdrawal') + '.' + side
    return (await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.publicationState': 'withdrawing',
      'discordSheet.bindingGeneration': s.bindingGeneration, [path + '.opId']: intent.opId, [path + '.state']: 'reserved',
      $or: [{ [path + '.retryAt']: { $exists: false } }, { [path + '.retryAt']: { $lte: new Date() } }]
    }, { $set: { [path + '.state']: 'sending' } })).modifiedCount === 1
  }

  async stoppedSide(source: PreviewCharacter, side: PublicationSide, next: NonNullable<DiscordSheetPublication['withdrawal']>['view'],
    missing: boolean, expectedState: 'sending' | 'uncertain' = 'sending') {
    const s = source.discordSheet!, path = 'discordSheet.' + (s.pendingRebind ? 'pendingRebind' : 'withdrawal') + '.' + side
    const predecessorOpId = expectedState === 'uncertain' ? (s.pendingRebind ?? s.withdrawal)![side].predecessorOpId : undefined
    const predecessorGuard = (prefix: string) => expectedState === 'uncertain'
      ? { [prefix + '.predecessorOpId']: predecessorOpId ?? { $exists: false } } : {}
    const seen = missing && next.messageId ? { state: 'missing', messageId: next.messageId, opId: next.opId, missingGeneration: s.publicationVersion + 1 } :
      next.state === 'confirmed' && next.messageId ? { state: 'delivered', messageId: next.messageId, opId: next.opId } : undefined
    const result = await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.publicationState': 'withdrawing',
      [path + '.opId']: next.opId, [path + '.state']: expectedState, ...predecessorGuard(path) },
      { $set: { [path]: next, ...(seen && { ['discordSheet.' + sideField(side)]: seen }) },
        ...(missing && { $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1 } }) })
    if (!result.modifiedCount && s.pendingRebind) {
      const transferred = 'discordSheet.withdrawal.' + side
      await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.lastRebindResult.candidateRef': s.pendingRebind.candidateRef,
        'discordSheet.lastRebindResult.outcome': 'cancelled', [transferred + '.opId']: next.opId, [transferred + '.state']: expectedState, ...predecessorGuard(transferred) },
        { $set: { [transferred]: next, ...(seen && { ['discordSheet.' + sideField(side)]: seen }) } })
    }
    if (!result.modifiedCount && next.state !== 'uncertain') await recordDeletedPredecessor(this.characters, source.characterId, s.bindingGeneration, side, predecessorOpId ?? next.opId, next.messageId, next.state === 'confirmed')
  }

  async finishStop(source: PreviewCharacter) {
    const s = source.discordSheet!, w = s.withdrawal!
    if (w.view.state !== 'confirmed' || w.control.state !== 'confirmed') return
    const sides = Object.fromEntries((['view', 'control'] as const).filter(side => !w[side].messageId)
      .map(side => ['discordSheet.' + sideField(side), { state: 'none' }]))
    const receipt: Receipt = { requestId: w.requestId, attemptId: w.attemptId, payloadDigest: w.payloadDigest, state: 'delivered' }
    await this.characters.updateOne({ characterId: source.characterId, 'discordSheet.publicationState': 'withdrawing', 'discordSheet.withdrawal': w },
      { ...releasePublishedImage(s), $set: { 'discordSheet.publicationState': 'withdrawn', 'discordSheet.effectivePanelRefs': [], ...sides },
        $unset: { 'discordSheet.withdrawal': '', 'discordSheet.transition': '', 'discordSheet.publishedImage': '',
          'discordSheet.activeSettings': '', 'discordSheet.activeSettingsRevision': '', 'discordSheet.deliveredPanelRevision': '' },
        $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1 }, $push: { 'discordSheet.acceptedOperations': receipt } })
  }

  async recoverSends() {
    const split = { 'discordSheet.schemaVersion': 1 }
    for (const side of ['view', 'control'] as const) {
      await this.characters.updateMany({ ...split, 'discordSheet.repair.mode': 'restore', 'discordSheet.repair.target': side,
        'discordSheet.repair.message.state': 'sending' }, [{ $set: { 'discordSheet.repair.message.state': 'uncertain',
          ['discordSheet.' + sideField(side)]: { state: 'uncertain', opId: '$discordSheet.repair.message.opId' } } }])
    }
    await this.characters.updateMany({ ...split, 'discordSheet.repair.mode': 'reconcile', 'discordSheet.repair.message.state': 'sending' }, { $set: { 'discordSheet.repair.message.state': 'reserved' } })
    await this.characters.updateMany({ ...split, 'discordSheet.repair.mode': 'restore', 'discordSheet.repair.peer.state': 'sending' },
      { $set: { 'discordSheet.repair.peer.state': 'uncertain' } })
    for (const side of ['view', 'control']) {
      for (const phase of ['withdrawal', 'pendingRebind']) {
        const path = 'discordSheet.' + phase + '.' + side + '.state'
        await this.characters.updateMany({ ...split, 'discordSheet.publicationState': 'withdrawing', [path]: 'sending' }, { $set: { [path]: 'uncertain' } })
      }
    }
    await this.characters.updateMany({ ...split, 'discordSheet.panelSync.state': 'sending' }, { $set: { 'discordSheet.panelSync.state': 'uncertain' } })
    for (const side of ['view', 'control'] as const) {
      const key = 'discordSheet.transition.' + side
      await this.characters.updateMany({ ...split, 'discordSheet.publicationState': 'applying', [key + '.state']: 'sending' },
        [{ $set: { [key + '.state']: 'uncertain', ['discordSheet.' + sideField(side)]: {
          state: 'uncertain', opId: '$' + key + '.opId', messageId: '$' + key + '.messageId' } } }]).exec()
    }
  }

  async claimDelivery(source: PreviewCharacter, side: PublicationSide) {
    const state = source.discordSheet!, transition = state.transition!, intent = transition[side]
    const key = 'discordSheet.transition.' + side
    const result = await this.characters.updateOne({
      characterId: source.characterId, 'discordSheet.publicationState': 'applying',
      'discordSheet.operationFenceVersion': state.operationFenceVersion, 'discordSheet.bindingGeneration': state.bindingGeneration,
      'discordSheet.transition.requestId': transition.requestId, [key + '.opId']: intent.opId,
      [key + '.state']: intent.state === 'blocked' ? 'blocked' : 'reserved',
      ...(intent.state === 'blocked' && {
        [key + '.reason']: side === 'view' && intent.reason === 'preview-image-unavailable' ? intent.reason : 'discord-403',
        [key + '.messageId']: intent.messageId ?? { $exists: false }
      }),
      ['discordSheet.transition.' + (side === 'view' ? 'control' : 'view') + '.state']: { $nin: ['sending', 'uncertain'] },
      'discordSheet.panelSync.state': { $nin: ['sending', 'uncertain'] },
      ['discordSheet.unconfirmedMessageReads.' + side]: source.discordSheet!.unconfirmedMessageReads?.[side] ?? { $exists: false },
      ...(side === 'control' && { 'sheet.revision': source.sheet!.revision,
        $and: [{ $or: [{ 'discordSheet.panelSync.retryAt': { $exists: false } }, { 'discordSheet.panelSync.retryAt': { $lte: new Date() } }] }] }),
      $or: [{ [key + '.retryAt']: { $exists: false } }, { [key + '.retryAt']: { $lte: new Date() } }]
    }, { $set: { [key + '.state']: 'sending' }, ...(side === 'control' && { $unset: { 'discordSheet.panelSync': '' } }) }).exec()
    return result.modifiedCount === 1
  }

  async recordDelivery(source: PreviewCharacter, side: PublicationSide, next: Transition['view'],
    seen?: DiscordSheetPublication['viewMessage']) {
    const transition = source.discordSheet!.transition!, key = 'discordSheet.transition.' + side
    const missing = seen?.state === 'missing'
    const unset = { ...(seen && { ['discordSheet.unconfirmedMessageReads.' + side]: '' }),
      ...(side === 'control' && (next.state === 'confirmed' || missing) && { 'discordSheet.previousControls': '' }) }
    const result = await this.characters.updateOne({
      characterId: source.characterId, 'discordSheet.publicationState': 'applying', 'discordSheet.transition.requestId': transition.requestId,
      [key + '.opId']: next.opId, [key + '.state']: 'sending'
    }, { $set: { [key]: next, ...(seen ? { ['discordSheet.' + sideField(side)]: seen } : {}),
      ...(side === 'control' && seen?.state === 'delivered' ? { 'hub.messageId': seen.messageId, 'hub.status': 'active' } : {}),
      ...(missing ? { 'discordSheet.publicationState': 'awaitingRepair' } : {}) },
      ...(Object.keys(unset).length && { $unset: unset }),
      ...(missing ? { $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1 },
        $push: { 'discordSheet.acceptedOperations': this.terminalReceipt(transition, 'awaitingRepair') } } : {})
    }).exec()
    if (!result.modifiedCount && next.state !== 'uncertain') {
      return recordWithdrawPredecessor(this.characters, source.characterId, source.discordSheet!.bindingGeneration, side, next.opId,
        seen?.state === 'delivered' ? seen.messageId : next.messageId, seen?.state === 'missing')
    }
    return result.modifiedCount === 1
  }

  metadataCandidates(templateId?: string) {
    return this.characters.find({ 'discordSheet.schemaVersion': 1, 'discordSheet.publicationState': 'published', 'discordSheet.publishedImage': { $exists: true },
      'discordSheet.deletedThreadId': { $exists: false }, ...(templateId && { 'sheet.templateId': templateId }) })
      .select('characterId characterName discordUserId discordThreadId discordChannelId sheet +discordSheet').lean().cursor({ batchSize: 64 })
  }

  async observeSource(source: PreviewCharacter, token: string, reason?: string) {
    const s = source.discordSheet!
    if (s.observedImageSource === token) return false
    const guard = { characterId: source.characterId, 'sheet.revision': source.sheet!.revision, 'discordSheet.publicationState': 'published',
      'discordSheet.operationFenceVersion': s.operationFenceVersion, 'discordSheet.publishedImage.snapshotId': s.publishedImage!.snapshotId,
      'discordSheet.observedImageSource': s.observedImageSource ?? { $exists: false } }
    return (await this.characters.updateOne(guard, { $set: { 'discordSheet.observedImageSource': token, ...(reason && { 'discordSheet.imageFreshnessReason': reason }) },
      ...(!reason && { $unset: { 'discordSheet.imageFreshnessReason': '' } }), $inc: { 'discordSheet.controlMetadataRevision': 1 } })).modifiedCount === 1
  }

  async claimPanel(source: PreviewCharacter, opId: string) {
    const s = source.discordSheet!
    const match = { characterId: source.characterId, 'sheet.revision': source.sheet!.revision,
      'discordSheet.publicationState': { $in: ['published', 'awaitingRepair'] }, 'discordSheet.operationFenceVersion': s.operationFenceVersion,
      'discordSheet.panelSync': s.panelSync ?? { $exists: false },
      'discordSheet.controlDelivery': s.controlDelivery, 'discordSheet.controlMetadataRevision': s.controlMetadataRevision ?? { $exists: false },
      $expr: { $or: [{ $ne: ['$discordSheet.deliveredPanelRevision', '$sheet.revision'] },
        { $ne: [{ $ifNull: ['$discordSheet.appliedControlMetadataRevision', 0] }, { $ifNull: ['$discordSheet.controlMetadataRevision', 0] }] },
        { $and: [{ $eq: ['$discordSheet.viewMessage.state', 'missing'] },
          { $ne: [{ $ifNull: ['$discordSheet.controlDelivery.linkedMessageId', null] }, null] }] }] },
      $or: [{ 'discordSheet.panelSync': { $exists: false } },
        { 'discordSheet.panelSync.state': 'waiting', 'discordSheet.panelSync.retryAt': { $lte: new Date() } },
        ...(s.panelSync?.state === 'blocked' && s.panelSync.reason === 'discord-403' ? [{ 'discordSheet.panelSync': s.panelSync }] : [])] }
    return (await this.characters.updateOne(match, { $set: { 'discordSheet.panelSync': { state: 'sending', opId, attempts: s.panelSync?.attempts ?? 0 } } })).modifiedCount === 1
  }

  async recordPanel(source: PreviewCharacter, opId: string, outcome: 'delivered' | 'waiting' | 'blocked' | 'uncertain' | 'missing',
    retryAt?: Date, reason?: string, attempts?: number) {
    const s = source.discordSheet!
    // 反映受付後も同じ投稿への先行編集の結果を引き継ぐ。停止・削除への引継ぎは下で扱う。
    const match = { characterId: source.characterId, 'discordSheet.bindingGeneration': s.bindingGeneration,
      'discordSheet.panelSync.opId': opId, 'discordSheet.panelSync.state': { $in: ['sending', 'uncertain'] },
      'discordSheet.controlDelivery': s.controlDelivery,
      'discordSheet.publicationState': { $in: ['published', 'applying', 'awaitingRepair'] } }
    let modified
    if (outcome === 'delivered') {
      const linkedMessageId = s.viewMessage.state === 'delivered' ? s.viewMessage.messageId : undefined
      modified = await this.characters.updateOne(match, { $set: { 'discordSheet.deliveredPanelRevision': source.sheet!.revision,
        'discordSheet.appliedControlMetadataRevision': s.controlMetadataRevision ?? 0,
        ...(linkedMessageId && { 'discordSheet.controlDelivery.linkedMessageId': linkedMessageId }) },
      $unset: { 'discordSheet.panelSync': '', ...(!linkedMessageId && { 'discordSheet.controlDelivery.linkedMessageId': '' }) } })
    } else if (outcome === 'missing' && s.controlDelivery.state === 'delivered') {
      const nextVersion = { $add: ['$discordSheet.publicationVersion', 1] }
      const transition = '$discordSheet.transition.'
      const receipts = { $ifNull: ['$discordSheet.acceptedOperations', []] }
      modified = await this.characters.updateOne(match, [{ $set: {
        'discordSheet.acceptedOperations': { $cond: [{ $eq: ['$discordSheet.publicationState', 'applying'] },
          { $concatArrays: [receipts, [{ requestId: transition + 'requestId', attemptId: transition + 'requestAttemptId',
            payloadDigest: transition + 'payloadDigest', state: 'awaitingRepair' }]] }, receipts] },
        'discordSheet.publicationState': 'awaitingRepair', 'discordSheet.publicationVersion': nextVersion,
        'discordSheet.controlDelivery': { state: 'missing', messageId: s.controlDelivery.messageId, opId, missingGeneration: nextVersion },
        'discordSheet.effectivePanelRefs': [], 'discordSheet.operationFenceVersion': { $add: ['$discordSheet.operationFenceVersion', 1] },
        'discordSheet.actionGeneration': { $add: ['$discordSheet.actionGeneration', 1] }
      } }, { $unset: ['discordSheet.panelSync', 'discordSheet.previousControls'] }])
    } else {
      modified = await this.characters.updateOne(match, { $set: { 'discordSheet.panelSync': { opId, state: outcome, retryAt, reason, attempts } } })
    }
    if (!modified.matchedCount && outcome !== 'uncertain') {
      await recordWithdrawPredecessor(this.characters, source.characterId, s.bindingGeneration, 'control', opId,
        s.controlDelivery.state === 'delivered' ? s.controlDelivery.messageId : undefined, outcome === 'missing')
    }
  }

  private terminalReceipt(t: Transition, state: 'awaitingRepair' | 'delivered' | 'superseded'): Receipt {
    return { requestId: t.requestId, attemptId: t.requestAttemptId, payloadDigest: t.payloadDigest, state }
  }

  async advance(source: PreviewCharacter) {
    const state = source.discordSheet!, t = state.transition!
    const filter = { characterId: source.characterId, 'sheet.revision': source.sheet!.revision,
      'discordSheet.publicationState': 'applying', 'discordSheet.operationFenceVersion': state.operationFenceVersion,
      'discordSheet.transition': t }
    if (t.control.state !== 'confirmed' || state.controlDelivery.state !== 'delivered') return false
    if (t.control.valueRevision !== source.sheet!.revision) {
      // 画像側だけが待機中でも、確定値は同じパネルに届ける。
      return (await this.characters.updateOne(filter, { $set: {
        'discordSheet.transition.control': reserveSide(state.controlDelivery)
      } }).exec()).modifiedCount === 1
    }
    if (t.view.state !== 'confirmed' || state.viewMessage.state !== 'delivered') return false
    const refresh: Record<string, unknown> = {}
    if (t.control.linkedMessageId !== state.viewMessage.messageId || !t.control.imageConfirmed) {
      refresh['discordSheet.transition.control'] = reserveSide(state.controlDelivery)
    }
    if (t.view.linkedMessageId !== state.controlDelivery.messageId) refresh['discordSheet.transition.view'] = reserveSide(state.viewMessage)
    if (Object.keys(refresh).length) return (await this.characters.updateOne(filter, { $set: refresh }).exec()).modifiedCount === 1
    if (t.phase === 'remove') {
      return (await this.characters.updateOne(filter, { $set: { 'discordSheet.transition.phase': 'apply',
        'discordSheet.transition.view': reserveSide(state.viewMessage), 'discordSheet.transition.control': reserveSide(state.controlDelivery) } }).exec()).modifiedCount === 1
    }
    const { snapshotId, attemptId, snapshotNumber, pages, createdAt, characterName, layoutName, sheetRevision, sourceToken } = t
    const result = await this.characters.updateOne(filter, {
      ...releasePublishedImage(state, snapshotId),
      $set: { 'discordSheet.publicationState': 'published', 'discordSheet.activeSettings': t.settings,
        'discordSheet.activeSettingsRevision': t.settingsRevision, 'discordSheet.effectivePanelRefs': t.settings.panelPaletteRefs,
        'discordSheet.deliveredPanelRevision': t.control.valueRevision, 'discordSheet.approvedActionKeys': t.actionKeys,
        'discordSheet.observedImageSource': sourceToken, 'discordSheet.appliedControlMetadataRevision': state.controlMetadataRevision ?? 0,
        'discordSheet.publishedImage': { snapshotId, attemptId, snapshotNumber, pages, createdAt, characterName, layoutName, sheetRevision, sourceToken } },
      $inc: { 'discordSheet.publicationVersion': 1, 'discordSheet.operationFenceVersion': 1 },
      $unset: { 'discordSheet.transition': '', 'discordSheet.imageFreshnessReason': '' }, $push: { 'discordSheet.acceptedOperations': this.terminalReceipt(t, 'delivered') }
    }).exec()
    return result.modifiedCount === 1
  }

  private removeTransferred(key: { characterId: string; requestId: string; attemptId: string }, state: Receipt['state']) {
    return this.characters.updateOne({ characterId: key.characterId }, { $pull: {
      'discordSheet.acceptedOperations': { requestId: key.requestId, attemptId: key.attemptId, state: { $in: [state, 'accepted'] } }
    } }).exec()
  }
}
