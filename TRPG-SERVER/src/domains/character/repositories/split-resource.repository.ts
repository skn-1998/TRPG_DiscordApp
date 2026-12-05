import { Logger } from '@nestjs/common'
import { readReceipt, transferReceipt, transferPendingReceipts, type ResourceReceipt } from './split-receipts'
import type { Model } from 'mongoose'
import type { CharacterDocument } from '../models/character.model'
import { actionFilter, interactionCreatedAt, receiptCapacity, type SplitActionContext } from './split-interaction'

export interface SplitDeltaRequest extends SplitActionContext {
  fieldRef: { uid: string; rowId?: string }; paletteKey: string; delta: number
}
export type { ResourceReceipt } from './split-receipts'

export function resourceReceipt(input: SplitDeltaRequest, result: Pick<ResourceReceipt, 'state' | 'before' | 'after' | 'revision'>): ResourceReceipt {
  return { _id: input.interactionId, actorId: input.actorId, characterId: input.characterId, publicationId: input.publicationId,
    threadId: input.threadId, parentId: input.parentId, expireAt: new Date(interactionCreatedAt(input.interactionId) + 86_400_000), ...result }
}

export function resourceFilter(input: SplitDeltaRequest) {
  const ref = { key: input.paletteKey, 'fieldRef.uid': input.fieldRef.uid, 'fieldRef.rowId': input.fieldRef.rowId ?? { $exists: false } }
  return { ...actionFilter(input), discordUserId: input.actorId, 'discordSheet.effectivePanelRefs': { $elemMatch: ref },
    palette: { $elemMatch: { ...ref, kind: 'resource', deltas: input.delta } } }
}

export class SplitResourceRepository {
  private indexed?: Promise<string>
  constructor(private readonly model: Model<CharacterDocument>) {}
  private get receipts() { return this.model.db.collection<ResourceReceipt>('character_split_resource_receipts') }

  async findTransferred(id: string): Promise<ResourceReceipt | null> {
    return readReceipt(this.model, 'pendingDeltas', id)
  }

  async known(id: string, characterId: string): Promise<ResourceReceipt | null> {
    this.indexed ??= this.receipts.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }).catch(error => { this.indexed = undefined; throw error })
    await this.indexed
    return readReceipt(this.model, 'pendingDeltas', id, characterId)
  }

  async transfer(row: ResourceReceipt) {
    return transferReceipt(this.model, row)
  }

  async transferPending(characterId?: string, limit?: number) {
    await transferPendingReceipts(this.model, 'pendingDeltas', characterId, limit)
  }

  async allowed(input: SplitDeltaRequest) { return !!await this.model.exists(resourceFilter(input)) }

  async reject(input: SplitDeltaRequest) {
    const row = resourceReceipt(input, { state: 'rejected' })
    const saved = await this.model.updateOne({ characterId: input.characterId, 'discordSheet.schemaVersion': 1, 'discordSheet.publicationId': input.publicationId,
      'discordSheet.pendingDeltas._id': { $ne: row._id }, $expr: receiptCapacity(row) }, { $push: { 'discordSheet.pendingDeltas': row } })
    if (!saved.modifiedCount) return this.known(row._id, row.characterId)
    void this.transfer(row).catch(() => Logger.warn('拒否したリソース操作の転記を再走査へ引き継ぎます', SplitResourceRepository.name))
    return row
  }
}
