import type { Model } from 'mongoose'
import type { CharacterDocument } from '../models/character.model'

export interface SplitRollRecord {
  _id: string; attemptId: string; characterId: string; publicationId: string; actorId: string
  parentId: string; threadId: string; notation: string; label: string; createdAt: Date
  state: 'accepted' | 'unknown' | 'rolled' | 'invalid'
  result?: { total: number; details: string }
  delivery?: 'delivered' | 'uncertain' | 'failed' | 'waiting'
  encryptedReplyToken?: string; waitingNoticeSent?: boolean; replyRetryAt?: Date
  characterDeleted?: boolean
  messageId?: string; expireAt?: Date; historySaved?: boolean; retryAt?: Date; attempts?: number
}

export interface ResourceReceipt {
  _id: string; actorId: string; characterId: string; publicationId: string; threadId: string; parentId: string
  state: 'applied' | 'rejected'; before?: number; after?: number; revision?: number; expireAt: Date
}

type Receipt = SplitRollRecord | ResourceReceipt
type Field = 'pendingRolls' | 'pendingDeltas'
const ledgers = { pendingRolls: 'character_split_rolls', pendingDeltas: 'character_split_resource_receipts' } as const

export async function readReceipt(model: Model<CharacterDocument>, field: 'pendingRolls', id: string, characterId?: string): Promise<SplitRollRecord | null>
export async function readReceipt(model: Model<CharacterDocument>, field: 'pendingDeltas', id: string, characterId?: string): Promise<ResourceReceipt | null>
export async function readReceipt(model: Model<CharacterDocument>, field: Field, id: string, characterId?: string): Promise<Receipt | null> {
  // 転記は独立記録を先に保存する。本体→独立記録の順で読むと、途中で転記されても見落とさない。
  const path = 'discordSheet.' + field
  const doc = await model.collection.findOne({ ...(characterId && { characterId }), 'discordSheet.schemaVersion': 1, [path + '._id']: id },
    { projection: { [path + '.$']: 1 } })
  return await model.db.collection<Receipt>(ledgers[field]).findOne({ _id: id }) ?? doc?.discordSheet?.[field]?.[0] ?? null
}

export async function transferReceipt(model: Model<CharacterDocument>, row: SplitRollRecord): Promise<SplitRollRecord>
export async function transferReceipt(model: Model<CharacterDocument>, row: ResourceReceipt): Promise<ResourceReceipt>
export async function transferReceipt(model: Model<CharacterDocument>, row: Receipt): Promise<Receipt>
export async function transferReceipt(model: Model<CharacterDocument>, row: Receipt): Promise<Receipt> {
  const roll = 'attemptId' in row
  const field = roll ? 'pendingRolls' : 'pendingDeltas'
  const saved = await model.db.collection<Receipt>(ledgers[field]).findOneAndUpdate({ _id: row._id },
    { $setOnInsert: row }, { upsert: true, returnDocument: 'after' })
  if (!saved) throw new Error('split-receipt-transfer-unconfirmed')
  await model.updateOne({ characterId: row.characterId, 'discordSheet.schemaVersion': 1 }, { $pull: {
    ['discordSheet.' + field]: { _id: row._id, ...(roll && { attemptId: row.attemptId }) }
  } }).exec()
  return saved
}

export async function transferPendingReceipts(model: Model<CharacterDocument>, field: Field, characterId?: string, limit = Infinity) {
  // 新規受付は両種の合計に対して空きを作る。定期走査は各ワーカーの担当欄だけを読む。
  const fields: Field[] = characterId ? ['pendingRolls', 'pendingDeltas'] : [field]
  const paths = fields.map(name => 'discordSheet.' + name)
  const rows = model.collection.find({ ...(characterId && { characterId }), 'discordSheet.schemaVersion': 1,
    $or: paths.map(path => ({ [path + '.0']: { $exists: true } })) }, { projection: Object.fromEntries(paths.map(path => [path, 1])) })
  for await (const doc of rows) {
    for (const name of fields) {
      for (const receipt of doc.discordSheet[name] ?? []) {
        await transferReceipt(model, receipt)
        if (--limit === 0) return
      }
    }
  }
}
