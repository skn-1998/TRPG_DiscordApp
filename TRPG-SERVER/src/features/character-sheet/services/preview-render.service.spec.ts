import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppConfigService } from '../../../config/config.service'
import type { CharacterPreviewRepository } from '../../../domains/character/repositories/character-preview.repository'
import type { PdfStorageRepository } from '../../../domains/character-sheet-template/pdf/pdf-storage.repository'
import { PreviewRenderService } from './preview-render.service'

it('キューが空になった直後のGC中に受け付けた要求を、定期走査を待たず一度だけ取り出す', async () => {
  const job = { snapshotId: 's2', attemptId: 'a2', failureCode: 'image-budget-exceeded' }
  const queue: typeof job[] = []
  const previews = { claimNext: jest.fn(async () => queue.shift() ?? null), finishAttempt: jest.fn().mockResolvedValue(true) }
  const renderer = new PreviewRenderService(previews as unknown as CharacterPreviewRepository,
    { get: () => 'test-root' } as unknown as AppConfigService, {} as PdfStorageRepository)
  let atGc!: () => void, resumeGc!: () => void
  const collecting = new Promise<void>(resolve => { atGc = resolve }), held = new Promise<void>(resolve => { resumeGc = resolve })
  jest.spyOn(renderer, 'collectExpired').mockResolvedValue(undefined).mockImplementationOnce(async () => { atGc(); await held })
  try {
    renderer.wake()
    await collecting
    queue.push(job)
    renderer.wake()
    renderer.wake()
    expect(previews.finishAttempt).not.toHaveBeenCalled()
    resumeGc()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(previews.finishAttempt.mock.calls).toEqual([['s2', 'a2', { failureCode: 'image-budget-exceeded' }]])
  } finally { resumeGc(); await renderer.onModuleDestroy() }
})

it('30秒を超えた子プロセスが終了するまで次のChromiumを起動せず、途中画像を公開しない', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-timeout-'))
  const child = () => Object.assign(new EventEmitter(), { kill: jest.fn(() => true), send: jest.fn() })
  const first = child(), probe = child()
  let started!: () => void
  const running = new Promise<void>(resolve => { started = resolve })
  first.send.mockImplementation(started)
  probe.send.mockImplementation(() => Promise.resolve().then(() => {
    probe.emit('message', { available: true }); probe.emit('exit', 0); probe.emit('close', 0)
  }))
  const fork = jest.spyOn(childProcess, 'fork').mockReturnValueOnce(first as unknown as childProcess.ChildProcess)
    .mockReturnValueOnce(probe as unknown as childProcess.ChildProcess)
  const pdfBytes = Buffer.from('fixture PDF'), sha256 = createHash('sha256').update(pdfBytes).digest('hex')
  const document = { kind: 'pdf', overlays: [] }
  const createdAt = new Date()
  let reading!: () => void, releaseRead!: () => void
  const atRead = new Promise<void>(resolve => { reading = resolve }), held = new Promise<void>(resolve => { releaseRead = resolve })
  const pdf = { readAssetBytes: async () => { reading(); await held; return pdfBytes } }
  const previews = { claimNext: jest.fn().mockResolvedValueOnce({ snapshotId: 's1', attemptId: 'a1', snapshotNumber: 1,
    createdAt, renderInput: { document, characterName: '画像の見出し', layoutName: 'PDF', pdfAsset: { sha256, ownerId: 'asset-owner' },
      sourceToken: 'approval-token', panel: { resources: [{ label: 'パネルだけの値', value: '543' }] } } }).mockResolvedValue(null),
    finishAttempt: jest.fn().mockResolvedValue(true) }
  const renderer = new PreviewRenderService(previews as unknown as CharacterPreviewRepository,
    { get: () => root } as unknown as AppConfigService, pdf as unknown as PdfStorageRepository)
  jest.spyOn(renderer, 'collectExpired').mockResolvedValue(undefined)
  jest.useFakeTimers()
  try {
    renderer.wake()
    await atRead
    await jest.advanceTimersByTimeAsync(1000)
    releaseRead()
    await running
    expect(first.send.mock.calls).toEqual([[{ header: { snapshotId: 's1', snapshotNumber: 1, createdAt: createdAt.toISOString(),
      characterName: '画像の見出し', layoutName: 'PDF' }, document, pdfBytes }]])
    expect(fork.mock.calls[0][2]).toMatchObject({ stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    const next = renderer.available()
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z+xkAAAAASUVORK5CYII=', 'base64')
    first.emit('message', { pages: [{ bytes, sha256: createHash('sha256').update(bytes).digest('hex') }], diagnostics: [] })
    await jest.advanceTimersByTimeAsync(28_999)
    expect(first.kill).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1)
    expect(first.kill).toHaveBeenCalledTimes(1)
    expect(fork).toHaveBeenCalledTimes(1)
    first.emit('exit', 0); first.emit('close', 0)
    expect(await next).toBe(true)
    await renderer.onModuleDestroy()
    expect(previews.finishAttempt.mock.calls).toEqual([['s1', 'a1', { failureCode: 'image-render-timeout' }]])
    expect(await readdir(root)).toEqual([])
  } finally {
    first.emit('exit', 0); first.emit('close', 0)
    await renderer.onModuleDestroy()
    jest.useRealTimers()
    fork.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
