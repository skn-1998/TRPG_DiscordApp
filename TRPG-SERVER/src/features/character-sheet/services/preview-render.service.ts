import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { AppConfigService } from '../../../config/config.service'
import { CharacterPreviewRepository } from '../../../domains/character/repositories/character-preview.repository'
import { PdfStorageRepository } from '../../../domains/character-sheet-template/pdf/pdf-storage.repository'

type Attempt = NonNullable<Awaited<ReturnType<CharacterPreviewRepository['claimNext']>>>
type Rendered = { pages: { bytes: Buffer; sha256: string }[]; diagnostics: string[] } | { error: string }

function render(job: Attempt, deadline: number, browserPath?: string, pdfBytes?: Buffer): Promise<Rendered> {
  const input = job.renderInput!
  const header = {
    snapshotId: job.snapshotId, snapshotNumber: job.snapshotNumber, createdAt: job.createdAt.toISOString(),
    characterName: input.characterName, layoutName: input.layoutName
  }
  const remaining = Math.ceil(deadline - performance.now())
  if (remaining <= 0) throw new Error('image-render-timeout')
  return callWorker<Rendered>({ header, document: input.document, pdfBytes }, browserPath, remaining)
}

function callWorker<T>(message: object, browserPath: string | undefined, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const home = homedir(), temp = tmpdir()
    const child = fork(require.resolve('@trpg/sheet-image-worker/entry'), [], {
      execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local'), TMP: temp, TEMP: temp,
        ...(browserPath ? { PLAYWRIGHT_BROWSERS_PATH: browserPath } : {}) }
    })
    let failure: Error | undefined
    const timer = setTimeout(() => {
      failure ??= new Error('image-render-timeout')
      child.kill('SIGKILL')
    }, timeoutMs)
    let result: T | undefined
    child.once('message', (reply: T) => { result = reply })
    child.on('error', error => { failure ??= error })
    // Release the Chromium slot only after the process and its I/O have closed.
    child.once('close', code => {
      clearTimeout(timer)
      if (failure) reject(failure)
      else if (code === 0 && result) resolve(result)
      else reject(new Error('image-render-failed'))
    })
    child.send(message)
  })
}

@Injectable()
export class PreviewRenderService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PreviewRenderService.name)
  private timer?: NodeJS.Timeout
  private active?: Promise<void>
  private wakePending = false
  private stopping = false
  private probe?: { path?: string; result: Promise<boolean> }
  private workerIdle = Promise.resolve()

  // 可用性確認もChromiumを起動するため、描画と同じ1枠を使う。
  private useWorker<T>(task: () => Promise<T>): Promise<T> {
    const result = this.workerIdle.then(task)
    this.workerIdle = result.then(() => undefined, () => undefined)
    return result
  }

  async available(): Promise<boolean> {
    if (this.stopping) return false
    const path = this.config.get('sheetImage.browserPath')
    if (this.probe && this.probe.path === path) return this.probe.result
    const result = this.useWorker(() => callWorker<{ available: boolean }>({ probe: true }, path, 6000))
      .then(reply => reply.available).catch(() => false)
    this.probe = { path, result }
    try { return await result } finally { if (this.probe?.result === result) this.probe = undefined }
  }

  constructor(private readonly previews: CharacterPreviewRepository, private readonly config: AppConfigService,
    private readonly pdf: PdfStorageRepository) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => this.wake(), 10_000)
    this.timer.unref()
    this.wake()
  }

  async onModuleDestroy() {
    this.stopping = true
    clearInterval(this.timer)
    await this.active
    await this.workerIdle
  }

  async collectDeleted(publicationId: string, referencedIds: string[]) {
    // 専用ディレクトリへ書くのはこの単一Nestのdrainだけ。子rendererはバイト列をIPCで返す。
    // 削除transaction以後はclaimできないので、先に開始したwriterの終了後に再走査できる。
    await this.active
    const root = this.config.get('sheetImage.storageRoot')
    if (!root) return
    for await (const asset of this.previews.cleanupAssets(publicationId, referencedIds)) {
      if (await this.removeSnapshotDirectory(root, asset.snapshotId)) await this.previews.finishCleanup(publicationId, asset.snapshotId)
    }
  }

  async collectExpired(root: string) {
    for await (const snapshotId of this.previews.expiredAssets()) {
      if (this.stopping) return
      if (await this.removeSnapshotDirectory(root, snapshotId)) await this.previews.finishExpired(snapshotId)
    }
  }

  private async removeSnapshotDirectory(root: string, snapshotId: string) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(snapshotId)) return false
    const directory = resolve(root, snapshotId)
    if (dirname(directory) !== resolve(root)) return false
    const stat = await lstat(directory).catch(error => { if (error.code !== 'ENOENT') throw error; return null })
    if (stat) {
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false
      await rm(directory, { recursive: true, force: true })
    }
    const remains = await readdir(directory).catch(error => { if (error.code !== 'ENOENT') throw error; return null })
    return remains === null
  }

  wake() {
    const root = this.config.get('sheetImage.storageRoot')
    if (this.stopping || !root) return
    if (this.active) {
      this.wakePending = true
      return
    }
    this.wakePending = false
    this.active = this.drain(root).then(() => this.collectExpired(root))
      .catch(() => this.logger.error('Sheet preview queue unavailable')).finally(() => {
        this.active = undefined
        if (this.wakePending) this.wake()
      })
  }

  private async drain(root: string) {
    while (!this.stopping) {
      const job = await this.previews.claimNext()
      if (!job?.attemptId) return
      const { snapshotId, attemptId } = job
      if (!job.renderInput || job.failureCode) {
        await this.previews.finishAttempt(snapshotId, attemptId, { failureCode: job.failureCode ?? 'image-document-invalid' })
        continue
      }
      const directory = join(root, snapshotId, attemptId)
      const deadline = performance.now() + 30_000
      const pages: { bytes: number; sha256: string }[] = []
      const diagnostics = new Set(job.renderInput.diagnostics)
      try {
        const asset = job.renderInput.pdfAsset
        let pdfBytes: Buffer | undefined
        if (asset) {
          pdfBytes = await this.pdf.readAssetBytes(asset.ownerId, asset.templateId, asset.assetId) ?? undefined
          if (!pdfBytes || createHash('sha256').update(pdfBytes).digest('hex') !== asset.sha256) throw new Error('pdf-asset-unavailable')
        }
        const output = await this.useWorker(() => render(job, deadline, this.config.get('sheetImage.browserPath'), pdfBytes))
        if ('error' in output) throw new Error(output.error)
        for (const code of output.diagnostics) diagnostics.add(code)
        await mkdir(directory, { recursive: true, mode: 0o700 })
        for (const [index, page] of output.pages.entries()) {
          const sha256 = createHash('sha256').update(page.bytes).digest('hex')
          if (sha256 !== page.sha256) throw new Error('image-render-failed')
          const path = join(directory, (index + 1) + '.png')
          await writeFile(path + '.tmp', page.bytes, { mode: 0o600, flag: 'wx' })
          await rename(path + '.tmp', path)
          pages.push({ bytes: page.bytes.length, sha256 })
        }
        if (performance.now() >= deadline) throw new Error('image-render-timeout')
      } catch (error) {
        const code = error instanceof Error && ['image-budget-exceeded', 'image-render-timeout', 'pdf-asset-unavailable'].includes(error.message)
          ? error.message : 'image-render-failed'
        await this.previews.finishAttempt(snapshotId, attemptId, { failureCode: code })
        await rm(directory, { force: true, recursive: true })
        continue
      }
      if (!(await this.previews.finishAttempt(snapshotId, attemptId, { pages, diagnostics: [...diagnostics] }))) await rm(directory, { force: true, recursive: true })
    }
  }
}
