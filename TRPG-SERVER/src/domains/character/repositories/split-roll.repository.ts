import { readReceipt, transferReceipt, transferPendingReceipts, type SplitRollRecord } from './split-receipts'
import { Injectable, OnModuleInit } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { randomUUID } from 'node:crypto'
import { Model } from 'mongoose'
import { actionFilter, interactionCreatedAt, isSplitInteractionAcceptable, receiptCapacity, type SplitActionContext } from './split-interaction'
import type { CharacterPaletteEntry } from '../models/character.entity'
import { CHARACTER_MODEL, type CharacterDocument } from '../models/character.model'

type RollEntry = Extract<CharacterPaletteEntry, { kind: 'roll' }>
export interface SplitRollRequest extends SplitActionContext { entry: RollEntry; encryptedReplyToken?: string }
export type { SplitRollRecord } from './split-receipts'

@Injectable()
export class SplitRollRepository implements OnModuleInit {
  constructor(@InjectModel(CHARACTER_MODEL) private readonly characters: Model<CharacterDocument>) {}
  private get records() { return this.characters.db.collection<SplitRollRecord>('character_split_rolls') }
  async onModuleInit() {
    await Promise.all([this.records.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
      this.records.createIndex({ retryAt: 1 }, { partialFilterExpression: { delivery: 'waiting' } })])
  }

  async find(id: string, characterId?: string) {
    return readReceipt(this.characters, 'pendingRolls', id, characterId)
  }

  async begin(input: SplitRollRequest, capacityPass = 0): Promise<{ kind: 'new' | 'existing'; record: SplitRollRecord } | { kind: 'busy' | 'stale' }> {
    const existing = await this.find(input.interactionId, input.characterId)
    if (existing) return { kind: 'existing', record: existing } as const
    const timestamp = interactionCreatedAt(input.interactionId)
    if (!isSplitInteractionAcceptable(timestamp, Date.now())) return { kind: 'stale' } as const
    const { characterId, actorId, publicationId, threadId, parentId, entry } = input
    const record: SplitRollRecord = { _id: input.interactionId, attemptId: randomUUID(), characterId, actorId, publicationId,
      threadId, parentId, notation: entry.notation, label: entry.label, createdAt: new Date(timestamp), state: 'accepted',
      ...(input.encryptedReplyToken && { encryptedReplyToken: input.encryptedReplyToken }) }
    const field = { key: entry.key, 'fieldRef.uid': entry.fieldRef.uid,
      'fieldRef.rowId': entry.fieldRef.rowId ?? { $exists: false } }
    const match = { ...actionFilter(input),
      'discordSheet.effectivePanelRefs': { $elemMatch: field }, palette: { $elemMatch: { ...field, kind: 'roll', notation: entry.notation, label: entry.label } } }
    const won = await this.characters.updateOne({ ...match, 'discordSheet.pendingRolls._id': { $ne: record._id },
      $expr: receiptCapacity(record) }, { $inc: { 'discordSheet.cleanupRevision': 1 }, $push: { 'discordSheet.pendingRolls': record } }).exec()
    if (won.modifiedCount) {
      const saved = await transferReceipt(this.characters, record)
      return { kind: saved.attemptId === record.attemptId ? 'new' : 'existing', record: saved } as const
    }
    const saved = await this.find(record._id, characterId)
    if (saved) return { kind: 'existing', record: saved } as const
    if (Date.now() >= timestamp + 900_000 || !await this.characters.exists(match)) return { kind: 'stale' }
    if (capacityPass >= 2) return { kind: 'busy' }
    // 1件で空きができれば残りの転記を待たない。大きい受付だけは残りを転記して再照合する。
    try { await this.transferPending(characterId, capacityPass === 0 ? 1 : undefined) } catch { return { kind: 'busy' } }
    return this.begin(input, capacityPass + 1)
  }

  dueDeliveries(): AsyncIterable<SplitRollRecord> {
    return this.records.find({ delivery: 'waiting', retryAt: { $lte: new Date() } }).sort({ retryAt: 1 })
  }

  unresolved(): AsyncIterable<SplitRollRecord> {
    const now = new Date()
    return this.records.find({ $nor: [{ delivery: 'waiting', retryAt: { $lte: now } }], $or: [
      { encryptedReplyToken: { $exists: true }, $or: [
        { createdAt: { $lte: new Date(now.getTime() - 900_000) } },
        { waitingNoticeSent: { $ne: true }, $or: [{ replyRetryAt: { $exists: false } }, { replyRetryAt: { $lte: now } }] },
        { waitingNoticeSent: true, delivery: { $ne: 'waiting' } }
      ] },
      { expireAt: { $exists: false }, $or: [{ state: { $in: ['unknown', 'accepted'] } },
        { historySaved: { $ne: true } }] }
    ] })
  }

  async replySent(record: SplitRollRecord, waiting: boolean) {
    const key = { _id: record._id, encryptedReplyToken: record.encryptedReplyToken }
    if (waiting) await this.records.updateOne({ ...key, delivery: 'waiting' }, { $set: { waitingNoticeSent: true }, $unset: { replyRetryAt: '' } })
    else await this.records.updateOne(key, { $unset: { encryptedReplyToken: '', waitingNoticeSent: '', replyRetryAt: '' } })
  }

  async retryReply(record: SplitRollRecord, at: Date) {
    await this.records.updateOne({ _id: record._id, encryptedReplyToken: record.encryptedReplyToken }, { $set: { replyRetryAt: at } })
  }

  async saveResult(id: string, result: NonNullable<SplitRollRecord['result']>) {
    await this.records.updateOne({ _id: id, state: { $in: ['accepted', 'unknown', 'rolled'] } }, { $set: { state: 'rolled', result } })
    await this.expireComplete(id)
  }

  async historySaved(id: string) {
    await this.records.updateOne({ _id: id }, { $set: { historySaved: true } })
    await this.expireComplete(id)
  }

  async delivery(id: string, delivery: NonNullable<SplitRollRecord['delivery']>, attempts: number, messageId?: string, retryAt?: Date) {
    if (delivery === 'waiting') {
      await this.records.updateOne({ _id: id }, [{ $set: {
        delivery: { $cond: ['$characterDeleted', 'failed', 'waiting'] }, attempts,
        retryAt: { $cond: ['$characterDeleted', '$$REMOVE', retryAt] }
      } }])
    } else {
      await this.records.updateOne({ _id: id }, { $set: { delivery, attempts, ...(messageId && { messageId }) }, $unset: { retryAt: '' } })
    }
    await this.expireComplete(id)
  }

  private async expireComplete(id: string) {
    await this.records.updateOne({ _id: id, state: 'rolled', historySaved: true, delivery: { $in: ['delivered', 'failed'] },
      expireAt: { $exists: false } }, { $set: { expireAt: new Date(Date.now() + 86_400_000) } })
  }

  async invalid(id: string) {
    await this.records.updateOne({ _id: id, state: 'accepted' }, { $set: { state: 'invalid', expireAt: new Date(Date.now() + 86_400_000) } })
  }

  async unknown(id: string) {
    await this.records.updateOne({ _id: id, state: 'accepted' }, { $set: { state: 'unknown' } })
  }

  async claimWaiting(record: SplitRollRecord) {
    const result = await this.records.updateOne({ _id: record._id, state: 'rolled', delivery: 'waiting', characterDeleted: { $ne: true }, attempts: record.attempts,
      retryAt: { $lte: new Date() } }, { $set: { delivery: 'uncertain' }, $inc: { attempts: 1 } })
    return result.modifiedCount === 1
  }

  async transferPending(characterId?: string, limit?: number) {
    await transferPendingReceipts(this.characters, 'pendingRolls', characterId, limit)
  }
}
