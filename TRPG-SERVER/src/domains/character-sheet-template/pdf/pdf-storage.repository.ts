import { Injectable } from '@nestjs/common'
import { InjectConnection } from '@nestjs/mongoose'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { Connection, mongo } from 'mongoose'
import {
  pdfAssetSchema,
  pdfLayoutDraftSchema,
  PDF_LAYOUT_LIMITS,
  validatePdfLayoutDraft,
  type PdfAsset,
  type PdfLayoutDraft,
  type PdfLayoutRevision
} from '@trpg/sheet-engine'
import { AppConfigService } from '../../../config/config.service'

export class PdfStorageError extends Error {
  constructor(
    readonly code: string,
    readonly details?: Record<string, unknown>
  ) {
    super(code)
    this.name = 'PdfStorageError'
  }
}

type AssetMetadata = Omit<PdfAsset, 'assetId' | 'ownerId' | 'templateId' | 'byteSize' | 'sha256' | 'createdAt'>
interface StoredAsset {
  _id: string
  data: PdfAsset
}
interface StoredRevision {
  _id: string
  data: PdfLayoutRevision
}
interface Budget {
  _id: string
  ownerId: string
  usedBytes: number
  assetBytes: number
  revisionBytes: number
}
interface StorageRequest {
  _id: string
  ownerId: string
  templateId: string
  kind: 'asset' | 'revision'
  digest: string
  objectId: string
  chargedBytes: number
  state: 'reserved' | 'ready'
  asset?: PdfAsset
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function digest(value: unknown): string {
  return createHash('sha256')
    .update(Buffer.isBuffer(value) ? value : canonical(value))
    .digest('hex')
}

function errorCode(error: unknown): string | number | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: string | number }).code
    : undefined
}

@Injectable()
export class PdfStorageRepository {
  private initialized?: Promise<void>

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly config: AppConfigService
  ) {}

  private get database(): mongo.Db {
    if (!this.connection.db) throw new PdfStorageError('pdf-storage-unavailable')
    return this.connection.db
  }

  private get rootDirectory(): string {
    return resolve(this.config.getRaw('PDF_STORAGE_ROOT') || 'data/pdf-assets')
  }

  private get quotaBytes(): number {
    const raw = this.config.getRaw('PDF_STORAGE_OWNER_QUOTA_BYTES')
    const quota = raw === undefined ? 1024 ** 3 : Number(raw)
    if (!Number.isSafeInteger(quota) || quota < 1) throw new PdfStorageError('pdf-storage-invalid-quota')
    return quota
  }

  private identity(ownerId: string, templateId: string, requestId?: string): void {
    if (
      [ownerId, templateId, ...(requestId === undefined ? [] : [requestId])].some(
        (value) => typeof value !== 'string' || !value.trim() || value.length > 256
      )
    ) {
      throw new PdfStorageError('pdf-storage-invalid-identity')
    }
  }

  private async initialize(): Promise<void> {
    if (!this.initialized) {
      this.initialized = (async () => {
        await this.connection.asPromise()
        const hello = await this.database.admin().command({ hello: 1 })
        // Invariant: reservation, idempotency record and budget always commit together.
        if (!hello.setName && hello.msg !== 'isdbgrid') throw new PdfStorageError('pdf-storage-transactions-required')
        for (const name of ['pdf_assets', 'pdf_layout_revisions', 'pdf_storage_requests', 'pdf_storage_budgets']) {
          try {
            await this.database.createCollection(name)
          } catch (error) {
            if (errorCode(error) !== 48) throw error
          }
        }
        await this.database
          .collection<StoredAsset>('pdf_assets')
          .createIndex({ 'data.ownerId': 1, 'data.templateId': 1 })
        await this.database
          .collection<StoredRevision>('pdf_layout_revisions')
          .createIndex({ 'data.ownerId': 1, 'data.templateId': 1 })
      })().catch((error) => {
        this.initialized = undefined
        throw error
      })
    }
    await this.initialized
  }

  private async budget(ownerId: string): Promise<void> {
    try {
      await this.database
        .collection<Budget>('pdf_storage_budgets')
        .updateOne(
          { _id: digest(ownerId) },
          { $setOnInsert: { ownerId, usedBytes: 0, assetBytes: 0, revisionBytes: 0 } },
          { upsert: true }
        )
    } catch (error) {
      if (errorCode(error) !== 11000) throw error
    }
  }

  private async charge(
    ownerId: string,
    bytes: number,
    kind: 'asset' | 'revision',
    session: mongo.ClientSession
  ): Promise<void> {
    const quota = this.quotaBytes
    const result = await this.database
      .collection<Budget>('pdf_storage_budgets')
      .updateOne(
        { _id: digest(ownerId), usedBytes: { $lte: quota - bytes } },
        { $inc: { usedBytes: bytes, [kind === 'asset' ? 'assetBytes' : 'revisionBytes']: bytes } },
        { session }
      )
    if (!result.matchedCount) {
      const usage = await this.database
        .collection<Budget>('pdf_storage_budgets')
        .findOne({ _id: digest(ownerId) }, { session })
      throw new PdfStorageError('pdf-storage-quota-exceeded', {
        usedBytes: usage?.usedBytes ?? 0,
        limitBytes: quota,
        requestedBytes: bytes,
        assetBytes: usage?.assetBytes ?? 0,
        revisionBytes: usage?.revisionBytes ?? 0
      })
    }
  }

  private async transaction<T>(action: (session: mongo.ClientSession) => Promise<T>): Promise<T> {
    // Duplicate request IDs may race before the winner commits. Retry the whole transaction.
    for (let attempt = 0; ; attempt++) {
      const session = this.connection.getClient().startSession()
      try {
        const result = await session.withTransaction(() => action(session), {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          maxCommitTimeMS: 10_000
        })
        return result
      } catch (error) {
        if (errorCode(error) === 11000 && attempt < 3) continue
        if (errorCode(error) === 20) throw new PdfStorageError('pdf-storage-transactions-required')
        throw error
      } finally {
        await session.endSession()
      }
    }
  }

  private requestKey(ownerId: string, templateId: string, requestId: string): string {
    return digest([ownerId, templateId, requestId])
  }

  private filePath(asset: PdfAsset): string {
    if (!/^[0-9a-f-]{36}$/.test(asset.assetId)) throw new PdfStorageError('pdf-storage-invalid-asset-id')
    return resolve(this.rootDirectory, digest(asset.ownerId), `${asset.assetId}.pdf`)
  }

  private async matchingFile(path: string, expectedHash: string): Promise<boolean> {
    try {
      if (digest(await readFile(path)) !== expectedHash) throw new PdfStorageError('pdf-storage-file-integrity-failed')
      return true
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return false
      throw error
    }
  }

  private async storeFile(asset: PdfAsset, bytes: Buffer): Promise<void> {
    const path = this.filePath(asset)
    await mkdir(dirname(path), { recursive: true })
    if (await this.matchingFile(path, asset.sha256)) return
    const temporary = `${path}.${randomUUID()}.pending`
    try {
      const handle = await open(temporary, 'wx')
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } finally {
        await handle.close()
      }
      try {
        await rename(temporary, path)
      } catch (error) {
        // Another identical retry may have completed the same immutable file first.
        if (!(await this.matchingFile(path, asset.sha256))) throw error
      }
      const directory = await open(dirname(path), 'r').catch((error) => {
        if (['EPERM', 'EISDIR', 'EINVAL', 'ENOTSUP'].includes(String(errorCode(error)))) return null
        throw error
      })
      if (directory) {
        try {
          await directory.sync()
        } catch (error) {
          if (!['EPERM', 'EISDIR', 'EINVAL', 'ENOTSUP'].includes(String(errorCode(error)))) throw error
        } finally {
          await directory.close()
        }
      }
    } finally {
      await unlink(temporary).catch((error) => {
        if (errorCode(error) !== 'ENOENT') throw error
      })
    }
  }

  async putAsset(
    ownerId: string,
    templateId: string,
    requestId: string,
    bytes: Buffer,
    metadata: AssetMetadata
  ): Promise<PdfAsset> {
    this.identity(ownerId, templateId, requestId)
    const content = Buffer.from(bytes)
    const proposed = pdfAssetSchema.safeParse({
      ...metadata,
      assetId: randomUUID(),
      ownerId,
      templateId,
      sha256: digest(content),
      byteSize: content.length,
      createdAt: new Date().toISOString()
    })
    if (!proposed.success) throw new PdfStorageError('pdf-asset-invalid', { issues: proposed.error.issues })
    await this.initialize()
    await this.budget(ownerId)
    const requestKey = this.requestKey(ownerId, templateId, requestId)
    const contentDigest = digest({
      sha256: proposed.data.sha256,
      detectorVersion: proposed.data.detectorVersion,
      pages: proposed.data.pages,
      widgets: proposed.data.widgets,
      warnings: proposed.data.warnings,
    })
    const request = await this.transaction(async (session) => {
      const requests = this.database.collection<StorageRequest>('pdf_storage_requests')
      const existing = await requests.findOne({ _id: requestKey }, { session })
      if (existing) {
        if (existing.kind !== 'asset' || existing.digest !== contentDigest || !existing.asset)
          throw new PdfStorageError('pdf-request-conflict')
        return existing
      }
      const asset = proposed.data
      const reservation: StorageRequest = {
        _id: requestKey,
        ownerId,
        templateId,
        kind: 'asset',
        digest: contentDigest,
        objectId: asset.assetId,
        state: 'reserved',
        chargedBytes: 0,
        asset
      }
      reservation.chargedBytes =
        content.length +
        mongo.BSON.calculateObjectSize({ _id: asset.assetId, data: asset }) +
        mongo.BSON.calculateObjectSize(reservation)
      await this.charge(ownerId, reservation.chargedBytes, 'asset', session)
      await requests.insertOne(reservation, { session })
      return reservation
    })
    const asset = request.asset!
    // Files cannot join MongoDB transactions. The charged reservation survives any interruption.
    await this.storeFile(asset, content)
    await this.transaction(async (session) => {
      await this.database
        .collection<StoredAsset>('pdf_assets')
        .updateOne({ _id: asset.assetId }, { $setOnInsert: { data: asset } }, { upsert: true, session })
      await this.database
        .collection<StorageRequest>('pdf_storage_requests')
        .updateOne({ _id: requestKey }, { $set: { state: 'ready' } }, { session })
    })
    return asset
  }

  async getAsset(ownerId: string, templateId: string, assetId: string): Promise<PdfAsset | null> {
    this.identity(ownerId, templateId)
    await this.connection.asPromise()
    // Boundary: same-owner forks share the immutable asset; the service checks template association.
    return (
      (await this.database.collection<StoredAsset>('pdf_assets').findOne({ _id: assetId, 'data.ownerId': ownerId }))
        ?.data ?? null
    )
  }

  async readAssetBytes(ownerId: string, templateId: string, assetId: string): Promise<Buffer | null> {
    const asset = await this.getAsset(ownerId, templateId, assetId)
    if (!asset) return null
    try {
      const bytes = await readFile(this.filePath(asset))
      if (bytes.length !== asset.byteSize || digest(bytes) !== asset.sha256)
        throw new PdfStorageError('pdf-storage-file-integrity-failed')
      return bytes
    } catch (error) {
      if (errorCode(error) === 'ENOENT') throw new PdfStorageError('pdf-storage-file-missing')
      throw error
    }
  }

  async putRevision(
    ownerId: string,
    templateId: string,
    requestId: string,
    draft: PdfLayoutDraft
  ): Promise<PdfLayoutRevision> {
    this.identity(ownerId, templateId, requestId)
    const parsed = pdfLayoutDraftSchema.safeParse(draft)
    if (!parsed.success) throw new PdfStorageError('pdf-layout-invalid', { issues: parsed.error.issues })
    draft = parsed.data
    if (Buffer.byteLength(JSON.stringify(draft), 'utf8') > PDF_LAYOUT_LIMITS.layoutBytes)
      throw new PdfStorageError('pdf-layout-too-large')
    await this.initialize()
    await this.budget(ownerId)
    const requestKey = this.requestKey(ownerId, templateId, requestId)
    const contentDigest = digest(draft)
    return this.transaction(async (session) => {
      const requests = this.database.collection<StorageRequest>('pdf_storage_requests')
      const existing = await requests.findOne({ _id: requestKey }, { session })
      const revisions = this.database.collection<StoredRevision>('pdf_layout_revisions')
      if (existing) {
        if (existing.kind !== 'revision' || existing.digest !== contentDigest)
          throw new PdfStorageError('pdf-request-conflict')
        const stored = await revisions.findOne({ _id: existing.objectId }, { session })
        if (!stored) throw new PdfStorageError('pdf-storage-revision-missing')
        return stored.data
      }
      const asset = (
        await this.database
          .collection<StoredAsset>('pdf_assets')
          .findOne({ _id: draft.assetId, 'data.ownerId': ownerId }, { session })
      )?.data
      if (!asset) throw new PdfStorageError('pdf-asset-not-found')
      const base = draft.basePdfRevisionId
        ? (
            await revisions.findOne(
              { _id: draft.basePdfRevisionId, 'data.ownerId': ownerId, 'data.templateId': templateId },
              { session }
            )
          )?.data
        : null
      const issues = validatePdfLayoutDraft(draft, asset, base)
      if (issues.length) throw new PdfStorageError('pdf-layout-invalid', { issues })
      const revision: PdfLayoutRevision = {
        ...draft,
        pdfRevisionId: randomUUID(),
        ownerId,
        templateId,
        createdAt: new Date().toISOString()
      }
      const request: StorageRequest = {
        _id: requestKey,
        ownerId,
        templateId,
        kind: 'revision',
        digest: contentDigest,
        objectId: revision.pdfRevisionId,
        state: 'ready',
        chargedBytes: 0
      }
      request.chargedBytes =
        mongo.BSON.calculateObjectSize({ _id: revision.pdfRevisionId, data: revision }) +
        mongo.BSON.calculateObjectSize(request)
      await this.charge(ownerId, request.chargedBytes, 'revision', session)
      await revisions.insertOne({ _id: revision.pdfRevisionId, data: revision }, { session })
      await requests.insertOne(request, { session })
      return revision
    })
  }

  async getRevision(ownerId: string, templateId: string, pdfRevisionId: string): Promise<PdfLayoutRevision | null> {
    this.identity(ownerId, templateId)
    await this.connection.asPromise()
    return (
      (
        await this.database
          .collection<StoredRevision>('pdf_layout_revisions')
          .findOne({ _id: pdfRevisionId, 'data.ownerId': ownerId, 'data.templateId': templateId })
      )?.data ?? null
    )
  }
}
