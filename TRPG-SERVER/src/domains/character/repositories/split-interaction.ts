import { mongo } from 'mongoose'

export interface SplitActionContext {
  interactionId: string; actorId: string; characterId: string; publicationId: string; generation: number
  templateId: string; templateVersion: string; bindingGeneration: number; threadId: string; parentId: string
  guildId: string; controlId: string; actionKey?: string
  previousControl?: { generation: number; actionKey: string; transitionId: string }
}

export function interactionCreatedAt(id: string) {
  if (!/^[1-9]\d{0,19}$/.test(id)) return NaN
  return Number(BigInt(id) >> 22n) + 1420070400000
}

export function isSplitInteractionAcceptable(createdAt: number, now: number) {
  const age = now - createdAt
  // Discordとアプリの時計差を許容しても、生成時刻から15分の期限は延ばさない。
  return Number.isFinite(age) && age >= -5_000 && age < 900_000
}

export function actionFilter(input: SplitActionContext) {
  return { characterId: input.characterId, 'discordSheet.schemaVersion': 1, discordThreadId: input.threadId, 'discordSheet.deletedThreadId': { $exists: false },
    'sheet.templateId': input.templateId, 'sheet.templateVersion': input.templateVersion,
    'discordSheet.publicationId': input.publicationId, 'discordSheet.actionGeneration': input.generation,
    'discordSheet.bindingGeneration': input.bindingGeneration, 'discordSheet.binding.threadId': input.threadId,
    'discordSheet.binding.parentId': input.parentId, 'discordSheet.binding.guildId': input.guildId,
    'discordSheet.controlDelivery.state': 'delivered', 'discordSheet.controlDelivery.messageId': input.controlId,
    'discordSheet.publicationState': { $in: ['published', 'applying', 'awaitingRepair'] }, 'discordSheet.pendingRebind': { $exists: false },
    ...(input.actionKey && { $or: [{ 'discordSheet.publicationState': { $in: ['published', 'awaitingRepair'] } },
      { 'discordSheet.publicationState': 'applying', 'discordSheet.transition.commonActionKeys': input.actionKey }] }),
    ...(input.previousControl && { 'discordSheet.publicationState': 'applying', 'discordSheet.transition.requestId': input.previousControl.transitionId,
      'discordSheet.previousControls.generation': input.previousControl.generation, 'discordSheet.previousControls.keys': input.previousControl.actionKey }) }
}

export function receiptCapacity(record: mongo.Document, updates?: Record<string, unknown>) {
  // 本体では配列の添字、新設する欄・親オブジェクトと更新時刻のための余裕も残す。
  const room = mongo.BSON.calculateObjectSize(record) + 64
  const pending = { $concatArrays: [{ $ifNull: ['$discordSheet.pendingRolls', []] }, { $ifNull: ['$discordSheet.pendingDeltas', []] }] }
  const after = { $concatArrays: [pending, { $literal: [record] }] }
  let growth: number | mongo.Document = 0
  if (updates) {
    // 値・palette等の置換部分だけの差分を求める。更新後の大きな値をクエリに二重送信しない。
    const before: mongo.Document = {}, next: mongo.Document = {}
    for (const [path, value] of Object.entries(updates)) {
      const leaf = path.split('.').pop()!
      before[leaf] = '$' + path
      next[leaf] = value
    }
    growth = { $subtract: [mongo.BSON.calculateObjectSize(next), { $bsonSize: before }] }
  }
  return { $and: [
    { $lt: [{ $size: pending }, 256] }, { $lte: [{ $bsonSize: { pending: after } }, 1_048_576] },
    { $lte: [{ $add: [{ $bsonSize: '$$ROOT' }, growth] }, 16_777_216 - room] },
    { $lt: ['$$NOW', new Date(interactionCreatedAt(record._id) + 900_000)] }
  ] }
}
