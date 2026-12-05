import type { DiscordSheetPublication } from '@trpg/api-contract'
import { randomBytes } from 'node:crypto'
import type { ClientSession, Model } from 'mongoose'
import type { CharacterDocument } from '../models/character.model'
import type { SplitRollRecord } from './split-roll.repository'
import type { ResourceReceipt } from './split-resource.repository'

export type CleanupSide = {
  state: 'reserved' | 'sending' | 'confirmed' | 'uncertain' | 'blocked'
  opId: string; messageId?: string; predecessorOpId?: string; predecessorLinkId?: string; attempts?: number; retryAt?: Date; reason?: string
}
export interface CleanupJob {
  _id: string; characterId: string; owner: string; publicationId: string; bindingGeneration: number
  binding?: DiscordSheetPublication['binding']; cancelledGeneration?: number; view: CleanupSide; control: CleanupSide; createdAt: Date; assetIds: string[]
}
type Side = 'view' | 'control'
type CharacterKey = { characterId: string; discordUserId?: string; discordChannelId?: string }

export function remainingSide(s: DiscordSheetPublication, side: Side): CleanupSide {
  const seen = side === 'view' ? s.viewMessage : s.controlDelivery
  const action = s.repair?.mode === 'restore' ? (s.repair.target === side ? s.repair.message : s.repair.peer) : s.transition?.[side]
  const stop = (s.withdrawal ?? s.pendingRebind)?.[side]
  const opId = randomBytes(16).toString('base64url')
  if ((s.binding && s.deletedThreadId === s.binding.threadId) || s.publicationState === 'withdrawn' || stop?.state === 'confirmed') return { opId, state: 'confirmed' }
  if (stop?.state === 'reserved') return { ...stop }
  const messageId = stop?.messageId ?? action?.messageId ?? (seen && 'messageId' in seen ? seen.messageId : undefined)
  const predecessorOpId = stop?.predecessorOpId ??
    (stop?.state === 'sending' || stop?.state === 'uncertain' ? stop.opId : undefined) ??
    (side === 'control' && (s.panelSync?.state === 'sending' || s.panelSync?.state === 'uncertain') ? s.panelSync.opId : undefined) ??
    (action?.state === 'sending' || action?.state === 'uncertain' ? action.opId : undefined) ??
    (seen?.state === 'sending' || seen?.state === 'uncertain' ? seen.opId : undefined)
  if (predecessorOpId) {
    // リンクだけの編集は元投稿のfooterを保つ。停止への移管後も、既知IDと新しいリンク先で照合する。
    const repair = s.repair
    const predecessorLinkId = stop?.predecessorLinkId ?? (repair?.mode === 'restore' && repair.target !== side &&
      repair.peer.opId === predecessorOpId ? repair.message.messageId : undefined)
    return { opId, state: 'uncertain', predecessorOpId, ...(messageId && { messageId }), ...(predecessorLinkId && { predecessorLinkId }) }
  }
  if (messageId && seen?.state !== 'missing') return { opId, messageId, state: 'reserved' }
  return { opId, state: 'confirmed', ...(messageId && { messageId }) }
}

export async function recordDeletedPredecessor(model: Model<CharacterDocument>, characterId: string, generation: number,
  side: Side, predecessorOpId: string, messageId?: string, cleared = false) {
  const path = side + '.'
  const jobs = model.db.collection<CleanupJob>('character_publication_cleanup')
  // PATCHの失敗には既知IDが残る。新規POSTを確実に拒否した応答だけがIDなしで完了する。
  return (await jobs.updateOne({ characterId, $or: [{ bindingGeneration: generation }, { cancelledGeneration: generation }],
    [path + 'state']: 'uncertain', [path + 'predecessorOpId']: predecessorOpId },
    [{ $set: { [path + 'state']: cleared ? 'confirmed' : { $cond: [{ $ifNull: [messageId ?? null, '$' + path + 'messageId'] }, 'reserved', 'confirmed'] },
      ...(messageId && { [path + 'messageId']: { $literal: messageId } }) } }, { $unset: [path + 'predecessorOpId', path + 'predecessorLinkId'] }])).modifiedCount === 1
}

export class CharacterCleanupRepository {
  constructor(private readonly characters: Model<CharacterDocument>) {}
  private get jobs() { return this.characters.db.collection<CleanupJob>('character_publication_cleanup') }
  private get snapshots() { return this.characters.db.collection('character_sheet_image_snapshots') }
  private get rolls() { return this.characters.db.collection<SplitRollRecord>('character_split_rolls') }
  private get requests() { return this.characters.db.collection('character_publication_requests') }

  pending(): AsyncIterable<CleanupJob> { return this.jobs.find() }

  async byCharacter(characterId: string): Promise<CleanupJob[]> { return this.jobs.find({ characterId }).toArray() }

  async recoverSends() {
    for (const side of ['view', 'control']) await this.jobs.updateMany({ [side + '.state']: 'sending' }, { $set: { [side + '.state']: 'uncertain' } })
  }

  async claim(job: CleanupJob, side: Side) {
    return (await this.jobs.updateOne({ _id: job._id, [side + '.opId']: job[side].opId, [side + '.state']: 'reserved',
      $or: [{ [side + '.retryAt']: { $exists: false } }, { [side + '.retryAt']: { $lte: new Date() } }]
    }, { $set: { [side + '.state']: 'sending' } })).modifiedCount === 1
  }

  async record(job: CleanupJob, side: Side, next: CleanupSide, expectedState: 'sending' | 'uncertain' = 'sending') {
    await this.jobs.updateOne({ _id: job._id, [side + '.opId']: next.opId, [side + '.state']: expectedState,
      ...(expectedState === 'uncertain' && { [side + '.predecessorOpId']: job[side].predecessorOpId ?? { $exists: false } }) }, { $set: { [side]: next } })
  }

  async finish(job: CleanupJob) {
    if (await this.snapshots.findOne({ cleanupPublicationId: job.publicationId }, { projection: { _id: 1 } })) return
    if (await this.rolls.findOne({ publicationId: job.publicationId, $or: [{ state: 'accepted' },
      { state: 'rolled', $or: [{ historySaved: { $ne: true } }, { delivery: { $exists: false } }, { delivery: 'waiting' }] }] }, { projection: { _id: 1 } })) return
    await this.jobs.deleteOne({ _id: job._id, 'view.state': 'confirmed', 'control.state': 'confirmed', 'assetIds.0': { $exists: false } })
  }

  async remove(key: CharacterKey) {
    // 旧形式には掲載情報を追加する経路がない。所有者条件は削除そのものにも残す。
    const legacy = await this.characters.findOneAndDelete({ ...key, 'discordSheet.schemaVersion': { $exists: false } }).lean().exec()
    if (legacy) return legacy
    for (;;) {
      const existing = await this.characters.findOne(key).select('+discordSheet').lean().exec()
      const s = existing?.discordSheet
      if (!existing || !s) return null
      const view = remainingSide(s, 'view'), control = remainingSide(s, 'control')
      const assets = { characterId: key.characterId, owner: existing.discordUserId, cleanupPublicationId: { $exists: false }, assetsCollectedAt: { $exists: false } }
      const hasAssets = await this.snapshots.findOne(assets, { projection: { _id: 1 } })
      const unfinishedRoll = await this.rolls.findOne({ publicationId: s.publicationId, expireAt: { $exists: false } }, { projection: { _id: 1 } })
      const work = hasAssets || unfinishedRoll || s.imageJob || s.currentPreview || s.publishedImage || s.transition || s.repair || s.withdrawal ||
        s.pendingInitialization || s.pendingRebind || s.acceptedOperations?.length || s.pendingRolls?.length || s.pendingDeltas?.length ||
        view.state !== 'confirmed' || control.state !== 'confirmed' || s.viewMessage?.state === 'reserved' || s.controlDelivery?.state === 'reserved'
      const guard = { ...key, _id: existing._id, discordSheet: s }
      if (!work) {
        const removed = await this.characters.findOneAndDelete(guard).lean().exec()
        if (removed) return removed
        continue
      }
      const session = await this.characters.db.startSession()
      try {
        const deleted = await session.withTransaction(async () => {
          const removed = await this.characters.findOneAndDelete(guard).session(session).lean().exec()
          if (!removed) return null
          const assetIds = [...new Set([s.currentPreview, s.imageJob, s.publishedImage, s.transition].flatMap(ref => ref ? [ref.snapshotId] : []))]
          const job = { _id: s.publicationId, assetIds, publicationId: s.publicationId, characterId: key.characterId, owner: existing.discordUserId,
            bindingGeneration: s.bindingGeneration, binding: s.binding, ...(s.pendingRebind && { cancelledRebind: s.pendingRebind }),
            ...(s.lastRebindResult?.outcome === 'cancelled' && { cancelledGeneration: s.lastRebindResult.generation }), view, control, createdAt: new Date() }
          await this.jobs.insertOne(job, { session })
          // 個々の資産を同じ掲載IDへ移管する。件数が増えても片付け文書のサイズは増えない。
          await this.snapshots.updateMany(assets, { $set: { cleanupPublicationId: s.publicationId, previewState: 'replaced' },
            $unset: { renderInput: '' } }, { session })
          await this.transferReceipts(existing.characterId, s, session)
          // 削除後に届く429も未送信の待機を再開させない。送信済みの証拠と出目は保持する。
          await this.rolls.updateMany({ publicationId: s.publicationId, expireAt: { $exists: false } },
            { $set: { characterDeleted: true } }, { session })
          await this.rolls.updateMany({ publicationId: s.publicationId, delivery: 'waiting' }, [{ $set: { delivery: 'failed',
            expireAt: { $cond: [{ $and: [{ $eq: ['$state', 'rolled'] }, { $eq: ['$historySaved', true] }] },
              { $add: ['$$NOW', 86_400_000] }, '$$REMOVE'] } } }, { $unset: 'retryAt' }], { session })
          return removed
        })
        if (deleted) return deleted
      } finally { await session.endSession() }
    }
  }

  private async transferReceipts(characterId: string, s: DiscordSheetPublication, session: ClientSession) {
    for (const record of s.pendingRolls ?? []) {
      await this.rolls.updateOne({ _id: record._id }, { $setOnInsert: record }, { upsert: true, session })
    }
    const deltas = this.characters.db.collection<ResourceReceipt>('character_split_resource_receipts')
    for (const record of s.pendingDeltas ?? []) await deltas.updateOne({ _id: record._id }, { $setOnInsert: record }, { upsert: true, session })
    for (const receipt of s.acceptedOperations ?? []) {
      await this.requests.updateOne({ characterId, requestId: receipt.requestId, attemptId: receipt.attemptId, state: { $in: ['checking', 'accepted'] } },
        { $set: { state: receipt.state } }, { session })
    }
    await this.requests.updateMany({ characterId, kind: { $in: ['apply', 'withdraw', 'repair'] }, state: 'checking' },
      { $set: { state: 'rejected' } }, { session })
    await this.requests.updateMany({ characterId, kind: { $in: ['apply', 'withdraw', 'repair'] }, state: 'accepted' },
      { $set: { state: 'superseded' } }, { session })
  }
}
