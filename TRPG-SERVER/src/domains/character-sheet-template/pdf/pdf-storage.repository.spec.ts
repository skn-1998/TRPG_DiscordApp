import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { Connection } from 'mongoose'
import { type PdfAsset } from '@trpg/sheet-engine'
import { AppConfigService } from '../../../config/config.service'
import { PdfStorageRepository } from './pdf-storage.repository'

describe('PdfStorageRepository boundaries', () => {
  let directory: string
  let repository: PdfStorageRepository
  const hello = jest.fn()
  const createCollection = jest.fn().mockResolvedValue(undefined)
  const createIndex = jest.fn().mockResolvedValue(undefined)
  const findOne = jest.fn().mockResolvedValue(null)
  const connect = jest.fn().mockResolvedValue(undefined)

  beforeEach(async () => {
    directory = await mkdtemp(resolve(tmpdir(), 'trpg-pdf-storage-unit-'))
    hello.mockResolvedValue({ setName: 'unit-only-no-real-connection' })
    const connection = {
      asPromise: connect,
      db: { admin: () => ({ command: hello }), createCollection, collection: () => ({ createIndex, findOne }) }
    }
    repository = new PdfStorageRepository(
      connection as unknown as Connection,
      {
        getRaw: (name: string) => (name === 'PDF_STORAGE_ROOT' ? directory : undefined)
      } as AppConfigService
    )
  })

  afterEach(async () => {
    // Only this test's OS-generated temporary directory is removed.
    if (!resolve(directory).startsWith(resolve(tmpdir(), 'trpg-pdf-storage-unit-')))
      throw new Error('Unsafe cleanup path')
    await rm(directory, { recursive: true, force: true })
  })

  function asset(bytes = Buffer.from('%PDF-unit')): PdfAsset {
    return {
      assetId: 'dde8fe79-70b2-462d-9d9c-f34ca834c2f1',
      ownerId: 'owner',
      templateId: 'template',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteSize: bytes.length,
      detectorVersion: 'test',
      pages: [
        { pageIndex: 0, widthAtScale1: 600, heightAtScale1: 800, rotation: 0, cropBox: [0, 0, 600, 800], userUnit: 1 }
      ],
      widgets: [],
      createdAt: '2026-11-30T00:00:00.000Z'
    }
  }

  it('rejects missing owner scope before opening a database', async () => {
    await expect(repository.getAsset('', 'template', 'asset')).rejects.toMatchObject({
      code: 'pdf-storage-invalid-identity'
    })
    expect(connect).not.toHaveBeenCalled()
  })

  it('standaloneでも受付済み描画の原本・配置版を読める。新規資産の書込みはtransactionを要する', async () => {
    hello.mockResolvedValueOnce({ isWritablePrimary: true })
    const metadata = asset()
    findOne.mockResolvedValueOnce({ data: metadata }).mockResolvedValueOnce({ data: { pdfRevisionId: 'rev' } })
    await expect(repository.getAsset('owner', 'template', 'asset')).resolves.toEqual(metadata)
    await expect(repository.getRevision('owner', 'template', 'rev')).resolves.toEqual({ pdfRevisionId: 'rev' })
    await expect(repository.putAsset('owner', 'template', 'new', Buffer.from('%PDF-unit'), {
      pages: metadata.pages, widgets: [], detectorVersion: 'test'
    })).rejects.toMatchObject({
      code: 'pdf-storage-transactions-required'
    })
    expect(createCollection).not.toHaveBeenCalled()
    expect(hello).toHaveBeenCalledTimes(1)
  })

  it('atomically completes simultaneous writes of one immutable file', async () => {
    const bytes = Buffer.from('%PDF-unit')
    const metadata = asset(bytes)
    const files = repository as unknown as {
      storeFile(asset: PdfAsset, content: Buffer): Promise<void>
      filePath(asset: PdfAsset): string
    }
    await Promise.all(Array.from({ length: 8 }, () => files.storeFile(metadata, bytes)))
    expect(await readFile(files.filePath(metadata))).toEqual(bytes)
    jest.spyOn(repository, 'getAsset').mockResolvedValue(metadata)
    await expect(repository.readAssetBytes('owner', 'template', metadata.assetId)).resolves.toEqual(bytes)
  })

  it('reports absent or corrupted ready files instead of returning bad PDF bytes', async () => {
    const metadata = asset()
    jest.spyOn(repository, 'getAsset').mockResolvedValue(metadata)
    await expect(repository.readAssetBytes('owner', 'template', metadata.assetId)).rejects.toMatchObject({
      code: 'pdf-storage-file-missing'
    })
    const files = repository as unknown as {
      storeFile(asset: PdfAsset, content: Buffer): Promise<void>
      filePath(asset: PdfAsset): string
    }
    await files.storeFile(metadata, Buffer.from('%PDF-unit'))
    await writeFile(files.filePath(metadata), 'corrupted')
    await expect(repository.readAssetBytes('owner', 'template', metadata.assetId)).rejects.toMatchObject({
      code: 'pdf-storage-file-integrity-failed'
    })
    await expect(files.storeFile(metadata, Buffer.from('%PDF-unit'))).rejects.toMatchObject({
      code: 'pdf-storage-file-integrity-failed'
    })
  })
})
