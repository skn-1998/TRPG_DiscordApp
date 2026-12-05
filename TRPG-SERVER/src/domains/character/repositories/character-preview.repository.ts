import { Injectable, Logger, OnModuleInit } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { createHash, randomUUID } from 'node:crypto'
import { ClientSession, Model } from 'mongoose'
import type { CardImageDocument, DiscordSheetPublication } from '@trpg/api-contract'
import type { PdfImageDocument } from '@trpg/sheet-engine'
import type { CharacterPaletteEntry, CharacterSheetState } from '../models/character.entity'
import { CHARACTER_MODEL, CharacterDocument } from '../models/character.model'

const DAY = 86_400_000

interface PublicationRequest {
  characterId: string
  requestId: string
  kind: string
  payloadDigest: string
  state: string
  snapshotId?: string
  expireAt: Date
}

interface Snapshot {
  cleanupPublicationId?: string
  usedForPublication?: boolean
  retainUntil?: Date
  gcAfter?: Date
  assetsCollectedAt?: Date
  removeMetadataAt?: Date
  characterId: string
  owner: string
  snapshotId: string
  snapshotNumber: number
  settingsRevision: number
  bindingGeneration: number
  channelId: string
  threadId?: string
  createdAt: Date
  expiresAt: Date
  previewState: 'current' | 'replaced'
  state: 'queued' | 'rendering' | 'failed' | 'ready'
  failureCode?: string
  attemptId?: string
  sourceToken?: string
  pages?: { bytes: number; sha256: string }[]
  diagnostics?: string[]
  panel?: PanelPreview
  requiresPdfBackgroundConfirmation?: boolean
  renderInput?: PreparedPreview
  startedAt?: Date
}

export interface PreviewCharacter {
  characterId: string
  characterName: string
  discordChannelId: string
  discordThreadId?: string
  discordUserId: string
  sheet?: CharacterSheetState
  palette?: CharacterPaletteEntry[]
  discordSheet?: DiscordSheetPublication
}

export interface PanelPreview {
  resources: { label: string; value: string }[]
  pinned: string[]
  groups: { label: string; actions: string[] }[]
}

export interface PreparedPreview {
  characterName: string
  layoutName: string
  document: CardImageDocument | PdfImageDocument
  pdfAsset?: { ownerId: string; templateId: string; assetId: string; sha256: string }
  diagnostics?: string[]
  sourceToken: string
  panel: PanelPreview
}

type SnapshotResult = { result: 'missing' } | { result: 'gone' } | { result: 'found'; snapshot: Snapshot }

@Injectable()
export class CharacterPreviewRepository implements OnModuleInit {
  constructor(@InjectModel(CHARACTER_MODEL) private readonly characters: Model<CharacterDocument>) {}

  private get requests() { return this.characters.db.collection<PublicationRequest>('character_publication_requests') }
  private get snapshots() { return this.characters.db.collection<Snapshot>('character_sheet_image_snapshots') }

  async onModuleInit() {
    await Promise.all([
      this.requests.createIndex({ characterId: 1, requestId: 1 }, { unique: true }),
      this.requests.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
      this.snapshots.createIndex({ snapshotId: 1 }, { unique: true }),
      this.snapshots.createIndex({ removeMetadataAt: 1 }, { expireAfterSeconds: 0 }),
      this.snapshots.createIndex({ expiresAt: 1, gcAfter: 1 }),
      this.snapshots.createIndex({ characterId: 1, snapshotNumber: 1 }, { unique: true })
    ])
    const hello = await this.characters.db.db!.admin().command({ hello: 1 })
    if (!hello.setName && hello.msg !== 'isdbgrid') {
      new Logger(CharacterPreviewRepository.name).warn('MongoDB transactions unavailable for new sheet previews')
    }
  }

  async status(characterId: string, owner: string, requestId: string): Promise<SnapshotResult> {
    const request = await this.requests.findOne({ characterId, requestId })
    if (!request?.snapshotId || request.kind !== 'preview') return { result: 'missing' } as const
    const result = await this.findSnapshot(characterId, owner, request.snapshotId)
    return result.result === 'missing' ? { result: 'gone' } : result
  }

  async findSnapshot(characterId: string, owner: string, snapshotId: string, forPublication = false): Promise<SnapshotResult> {
    const key = { characterId, owner, snapshotId }
    const snapshot = forPublication ? await this.snapshots.findOneAndUpdate({ ...key, previewState: 'current', state: 'ready',
      $expr: { $gt: ['$expiresAt', '$$NOW'] } }, { $set: { usedForPublication: true } }, { returnDocument: 'after' }) :
      await this.snapshots.findOne(key)
    if (!snapshot) return { result: 'missing' }
    if (snapshot.previewState !== 'current' || snapshot.expiresAt.getTime() <= Date.now()) {
      return { result: 'gone' } as const
    }
    if (await this.characters.exists({ characterId, discordUserId: owner, 'discordSheet.revokedThroughSnapshotNumber': { $gte: snapshot.snapshotNumber } })) {
      return { result: 'gone' } as const
    }
    return { result: 'found', snapshot } as const
  }

  async *expiredAssets(): AsyncIterable<string> {
    const inactive = { cleanupPublicationId: { $exists: false }, assetsCollectedAt: { $exists: false }, $or: [
      { previewState: 'replaced' as const }, { $expr: { $lte: ['$expiresAt', '$$NOW'] } }
    ] }
    for await (const snapshot of this.snapshots.find({ ...inactive, $and: [{ $or: [
      { gcAfter: { $exists: false } }, { $expr: { $lte: ['$gcAfter', '$$NOW'] } }
    ] }] }, { projection: { snapshotId: 1, characterId: 1, owner: 1, usedForPublication: 1, retainUntil: 1 } })) {
      const { snapshotId, characterId, owner } = snapshot
      const key = { ...inactive, snapshotId }
      // The apply CAS checks both the current snapshot and its expiry using the database clock.
      // Once a private snapshot has expired or been replaced, only these existing pins can promote it.
      const releasePath = 'discordSheet.imageReleasedAt.' + snapshotId
      const character = await this.characters.findOne({ characterId, discordUserId: owner })
        .select({ 'discordSheet.publishedImage.snapshotId': 1, 'discordSheet.transition.snapshotId': 1, [releasePath]: 1 })
        .lean<{ discordSheet?: { publishedImage?: { snapshotId: string }; transition?: { snapshotId: string }; imageReleasedAt?: Record<string, Date> } }>()
      const sheet = character?.discordSheet
      if (sheet?.publishedImage?.snapshotId === snapshotId || sheet?.transition?.snapshotId === snapshotId) {
        await this.snapshots.updateOne(key, [{ $set: { usedForPublication: true, gcAfter: { $add: ['$$NOW', 60_000] } } }])
        continue
      }
      const releasedAt = sheet?.imageReleasedAt?.[snapshotId]
      if (releasedAt) {
        const retainUntil = new Date(releasedAt.getTime() + DAY)
        await this.snapshots.updateOne(key, { $set: { usedForPublication: true, retainUntil, gcAfter: retainUntil } })
        await this.characters.updateOne({ characterId, [releasePath]: releasedAt }, { $unset: { [releasePath]: '' } })
      } else if (snapshot.usedForPublication && !snapshot.retainUntil) {
        await this.snapshots.updateOne(key, [{ $set: { retainUntil: { $add: ['$$NOW', DAY] }, gcAfter: { $add: ['$$NOW', DAY] } } }])
        continue
      }
      if (await this.snapshots.findOne({ ...key, $and: [{ $or: [{ retainUntil: { $exists: false } }, { $expr: { $lte: ['$retainUntil', '$$NOW'] } }] }] },
        { projection: { _id: 1 } })) yield snapshotId
    }
  }

  async finishExpired(snapshotId: string) {
    const row = await this.snapshots.findOneAndUpdate({ snapshotId, cleanupPublicationId: { $exists: false }, assetsCollectedAt: { $exists: false } }, [
      { $set: { previewState: 'replaced', assetsCollectedAt: '$$NOW', removeMetadataAt: { $add: ['$$NOW', 7 * DAY] } } },
      { $unset: ['renderInput', 'attemptId', 'pages', 'panel', 'sourceToken', 'diagnostics', 'failureCode', 'startedAt', 'gcAfter', 'retainUntil'] }
    ], { projection: { characterId: 1 } })
    if (!row) return
    for (const field of ['imageJob', 'currentPreview']) {
      const path = 'discordSheet.' + field
      await this.characters.updateOne({ characterId: row.characterId, [path + '.snapshotId']: snapshotId }, { $unset: { [path]: '' } })
    }
  }

  async *cleanupAssets(publicationId: string, referencedIds: string[]): AsyncIterable<Pick<Snapshot, 'snapshotId' | 'attemptId'>> {
    const additional = new Set(referencedIds)
    for await (const row of this.snapshots.find({ cleanupPublicationId: publicationId }, { projection: { snapshotId: 1, attemptId: 1 } })) {
      additional.delete(row.snapshotId)
      yield row
    }
    for (const snapshotId of additional) yield { snapshotId }
  }

  async finishCleanup(publicationId: string, snapshotId: string) {
    await this.snapshots.deleteOne({ cleanupPublicationId: publicationId, snapshotId, previewState: 'replaced' })
    await this.characters.db.collection<{ _id: string; assetIds: string[] }>('character_publication_cleanup').updateOne({ _id: publicationId }, { $pull: { assetIds: snapshotId } })
  }

  async claimNext(): Promise<Snapshot | null> {
    const now = new Date()
    return this.snapshots.findOneAndUpdate({
      previewState: 'current', expiresAt: { $gt: now },
      $or: [{ state: 'queued' }, { state: 'rendering', startedAt: { $lt: new Date(+now - 60_000) } }]
    }, { $set: { state: 'rendering', startedAt: now, attemptId: randomUUID() } },
    { sort: { createdAt: 1 }, returnDocument: 'after' })
  }

  async finishAttempt(snapshotId: string, attemptId: string, result: { pages: { bytes: number; sha256: string }[]; diagnostics?: string[] } | { failureCode: string }) {
    const state = 'pages' in result ? 'ready' : 'failed'
    const written = await this.snapshots.updateOne({ snapshotId, attemptId, state: 'rendering', previewState: 'current',
      expiresAt: { $gt: new Date() } }, { $set: { ...result, state }, $unset: { renderInput: '' } })
    return written.modifiedCount === 1
  }

  async accept(characterId: string, owner: string, requestId: string, settingsRevision: number, generatedAt: number,
    prepare: (character: PreviewCharacter) => Promise<PreparedPreview | { failureCode: string }>,
    rendererAvailable: () => Promise<boolean>) {
    const key = { characterId, requestId }
    const payloadDigest = createHash('sha256').update(JSON.stringify({ settingsRevision })).digest('hex')
    const checkKnown = async (record: PublicationRequest, session?: ClientSession) => {
      if (record.kind !== 'preview' || record.payloadDigest !== payloadDigest) return 'conflict' as const
      const snapshot = await this.snapshots.findOne({ characterId, owner, snapshotId: record.snapshotId }, { session })
      if (!snapshot || snapshot.previewState !== 'current' || snapshot.expiresAt.getTime() <= Date.now()) return 'gone' as const
      return 'accepted' as const
    }
    const known = await this.requests.findOne(key)
    if (known) return checkKnown(known)
    const now = Date.now()
    if (generatedAt < now - DAY || generatedAt > now + 300_000) return 'outside-window' as const
    const filter = { characterId, discordUserId: owner, 'discordSheet.schemaVersion': 1 }
    const source = await this.characters.findOne(filter).select('+discordSheet').lean().exec()
    if (!source?.discordSheet) return 'missing' as const
    if (source.discordSheet.pendingRebind || source.discordSheet.settingsRevision !== settingsRevision || !source.discordSheet.draftSettings) return 'conflict' as const
    if (!(await rendererAvailable())) {
      const concurrent = await this.requests.findOne(key)
      if (concurrent) return checkKnown(concurrent)
      const hello = await this.characters.db.db!.admin().command({ hello: 1 })
      return hello.setName || hello.msg === 'isdbgrid' ? 'worker-unavailable' as const : 'unavailable' as const
    }
    const snapshotId = randomUUID()
    const createdAt = new Date(now)
    const expiresAt = new Date(now + DAY)
    try {
      return await this.characters.db.transaction(async session => {
        const existing = await this.requests.findOne(key, { session })
        if (existing) return checkKnown(existing, session)
        const original = await this.characters.findOne(filter).select('+discordSheet').session(session).lean().exec()
        const sheet = original?.discordSheet
        if (!sheet) return 'missing' as const
        if (sheet.pendingRebind || sheet.settingsRevision !== settingsRevision || !sheet.draftSettings) return 'conflict' as const
        const snapshotNumber = sheet.nextSnapshotNumber
        const prepared = await prepare(original)
        await this.characters.updateOne(filter, {
          $inc: { 'discordSheet.nextSnapshotNumber': 1 },
          $set: {
            'discordSheet.currentPreview': { snapshotId, generation: snapshotNumber, expiresAt },
            // 描画の進捗はこの予約が指すmanifestのCASで一元管理する。
            'discordSheet.imageJob': { snapshotId, requestId, settingsRevision }
          }
        }, { session })
        if (sheet.currentPreview) {
          await this.snapshots.updateOne({ characterId, snapshotId: sheet.currentPreview.snapshotId }, { $set: { previewState: 'replaced' } }, { session })
        }
        await this.snapshots.insertOne({
          characterId, owner, snapshotId, snapshotNumber, settingsRevision, bindingGeneration: sheet.bindingGeneration,
          ...('failureCode' in prepared ? prepared : {
            renderInput: prepared, sourceToken: prepared.sourceToken, panel: prepared.panel,
            requiresPdfBackgroundConfirmation: prepared.document.kind === 'pdf'
          }),
          channelId: sheet.binding?.parentId ?? original.discordChannelId, threadId: sheet.binding?.threadId ?? original.discordThreadId,
          createdAt, expiresAt, previewState: 'current', state: 'queued'
        }, { session })
        await this.requests.insertOne({
          ...key, kind: 'preview', payloadDigest, state: 'accepted', snapshotId, expireAt: new Date(now + 7 * DAY)
        }, { session })
        return 'accepted' as const
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })
    } catch (error) {
      const failure = error as { code?: number; hasErrorLabel?(label: string): boolean }
      if (failure.code === 11000 || failure.hasErrorLabel?.('UnknownTransactionCommitResult')) {
        const recorded = await this.requests.findOne(key, { readConcern: { level: 'majority' } })
        if (recorded) return checkKnown(recorded)
        throw error
      }
      if (failure.code === 20 || failure.code === 263) return 'unavailable' as const
      throw error
    }
  }
}
