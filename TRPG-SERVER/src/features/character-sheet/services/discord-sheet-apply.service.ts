import { ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, UnprocessableEntityException } from '@nestjs/common'
import { createHash, randomUUID } from 'node:crypto'
import type { DiscordSheetDraft, DiscordSheetPublication } from '@trpg/api-contract'
import { buildSplitControls } from '@trpg/sheet-projection'
import { AppConfigService } from '../../../config/config.service'
import { TypedEventService } from '../../../core/events/typed-event.service'
import { CharacterPreviewRepository, type PreviewCharacter } from '../../../domains/character/repositories/character-preview.repository'
import { CharacterPublicationRepository, reserveSide, type ApplyRequest } from '../../../domains/character/repositories/character-publication.repository'
import { PreviewInputService } from './preview-input.service'
import { readPrivateSheetPage } from './private-sheet-image'

export interface ApplyInput {
  requestId: string; snapshotId: string; sourceToken: string; settingsRevision: number
  restoreMissing?: { target: 'view' | 'control'; missingGeneration: number }[]
}
interface RepairInput { requestId: string; target: 'view' | 'control'; missingGeneration?: number; candidateMessageId?: string }
type PublicationInput = ApplyInput | RepairInput | { requestId: string; expectedPublicationVersion: number }
type Attempt = { id: string; digest: string; result: Promise<boolean>; work: Promise<boolean>; decide: (accepted: boolean) => void }
function wasAccepted(state: ApplyRequest['state'] | undefined) {
  return !!state && state !== 'checking' && state !== 'rejected'
}

function shrinks(old: DiscordSheetDraft | undefined, next: DiscordSheetDraft) {
  if (!old) return false
  return old.layoutId !== next.layoutId || old.imageOutputRefs.some(a => !next.imageOutputRefs.some(b =>
    a.uid === b.uid && a.rowId === b.rowId && a.columnUid === b.columnUid)) ||
    old.panelPaletteRefs.some(a => !next.panelPaletteRefs.some(b =>
      a.key === b.key && a.fieldRef.uid === b.fieldRef.uid && a.fieldRef.rowId === b.fieldRef.rowId))
}

@Injectable()
export class DiscordSheetApplyService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(DiscordSheetApplyService.name)
  private readonly live = new Map<string, Attempt>()
  private timer?: NodeJS.Timeout
  private scan?: Promise<void>

  constructor(private readonly repo: CharacterPublicationRepository, private readonly previews: CharacterPreviewRepository,
    private readonly input: PreviewInputService, private readonly config: AppConfigService, private readonly events: TypedEventService) {}

  onApplicationBootstrap() {
    const sweep = () => {
      if (this.scan) return
      this.scan = this.recover().catch(() => this.log.error('掲載受付記録の照合を延期')).finally(() => { this.scan = undefined })
    }
    this.timer = setInterval(sweep, 10_000)
    this.timer.unref()
    sweep()
  }

  async onModuleDestroy() { clearInterval(this.timer); await this.scan; await Promise.allSettled([...this.live.values()].map(r => r.work)) }

  private async recover() {
    for await (const row of this.repo.pending()) await this.reconcile(row)
  }

  private async reconcile(row: ApplyRequest) {
    const active = this.live.get(row.characterId + '/' + row.requestId)
    const state = await this.repo.reconcile(row, active?.id !== row.attemptId)
    if (active?.id === row.attemptId && state !== 'checking') active.decide(wasAccepted(state))
    return state
  }

  async status(id: string, owner: string, requestId: string, sheet: DiscordSheetPublication) {
    const row = await this.repo.byId(id, requestId)
    if (!row || !['apply', 'withdraw', 'repair'].includes(row.kind) || row.owner !== owner) return null
    const state = row.state === 'checking' || row.state === 'accepted' ? await this.reconcile(row) : row.state
    if (state === 'accepted') {
      const { transition, withdrawal: stop, repair } = sheet
      if (row.kind === 'apply' && transition?.requestId === requestId && transition.view.state === 'blocked') {
        return { kind: row.kind, state, snapshotId: row.snapshotId, viewReason: transition.view.reason }
      }
      if (row.kind === 'withdraw' && stop?.requestId === requestId) return { kind: row.kind, state, view: stop.view.state, control: stop.control.state }
      if (row.kind === 'repair' && repair?.requestId === requestId && repair.mode === 'restore' && repair.message.state === 'confirmed') {
        return { kind: row.kind, state, peerLink: { target: repair.target === 'view' ? 'control' : 'view', state: repair.peer.state, reason: repair.peer.reason } }
      }
    }
    return row.kind === 'apply' ? { kind: row.kind, state, snapshotId: row.snapshotId } : { kind: row.kind, state }
  }

  async submit(id: string, owner: string, body: PublicationInput) {
    const payload = 'snapshotId' in body ? [body.snapshotId, body.sourceToken, body.settingsRevision,
      ...[...(body.restoreMissing ?? [])].sort((a, b) => a.target.localeCompare(b.target))] : 'target' in body ?
        ['repair', body.target, body.missingGeneration, body.candidateMessageId] : ['withdraw', body.expectedPublicationVersion]
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    const key = id + '/' + body.requestId
    const previous = this.live.get(key)
    if (previous && previous.digest !== digest) throw new ConflictException('request-conflict')
    if (previous) return previous.result
    const attemptId = randomUUID()
    let decide!: (accepted: boolean) => void
    const decision = new Promise<boolean>(resolve => { decide = resolve })
    const work = this.start(id, owner, body, attemptId, digest, decide).finally(() => this.live.delete(key))
    // 受付結果はキャラの確定記録で返し、台帳への転記は終了まで追跡する。
    const result = Promise.race([decision, work])
    this.live.set(key, { id: attemptId, digest, result, work, decide })
    return result
  }

  private async start(id: string, owner: string, body: PublicationInput, attemptId: string, digest: string, decide: (accepted: boolean) => void) {
    const kind = 'snapshotId' in body ? 'apply' : 'target' in body ? 'repair' : 'withdraw'
    const source = await this.repo.source(id, owner)
    if (!source?.discordSheet) throw new NotFoundException('character not found')
    let ledger = await this.repo.byId(id, body.requestId)
    if (!ledger) {
      if (source.discordSheet.pendingRebind && kind !== 'withdraw') return false
      if ('target' in body) {
        const side = body.target === 'view' ? source.discordSheet.viewMessage : source.discordSheet.controlDelivery
        const stop = source.discordSheet.withdrawal?.[body.target]
        const uncertain = side.state === 'uncertain' || stop?.state === 'uncertain' || (body.target === 'control' && source.discordSheet.panelSync?.state === 'uncertain')
        if ((side.state === 'missing' && body.missingGeneration === undefined) || (uncertain && body.missingGeneration !== undefined) ||
          (body.candidateMessageId !== undefined && !uncertain)) throw new UnprocessableEntityException('invalid-repair-evidence')
      }
      const generated = parseInt(body.requestId.replace(/-/g, '').slice(0, 12), 16)
      const now = Date.now()
      if (generated < now - 86_400_000 || generated > now + 300_000) throw new UnprocessableEntityException()
      if ('snapshotId' in body && source.discordSheet.currentPreview?.snapshotId !== body.snapshotId &&
          (await this.previews.findSnapshot(id, owner, body.snapshotId)).result === 'missing') return false
      ledger = await this.repo.reserve({ characterId: id, owner, requestId: body.requestId, ...('snapshotId' in body && { snapshotId: body.snapshotId }),
        payloadDigest: digest, attemptId, kind, fence: source.discordSheet.operationFenceVersion,
        bindingGeneration: source.discordSheet.bindingGeneration })
    }
    if (!ledger || ledger.kind !== kind || ledger.owner !== owner || ledger.payloadDigest !== digest) return false
    if (ledger.attemptId !== attemptId || ledger.state !== 'checking') {
      const status = ledger.state === 'checking' ? await this.reconcile(ledger) : ledger.state
      return wasAccepted(status)
    }
    try {
      const commit = 'snapshotId' in body ? this.validateAndAccept(ledger, source, body) :
        'target' in body ? this.acceptRepair(ledger, source, body) : this.repo.acceptWithdrawal(ledger, source, body.expectedPublicationVersion)
      const accepted = await commit.catch(async error => {
        const recorded = await this.repo.recordedState(ledger)
        if (!recorded || recorded === 'checking') throw error
        if (recorded === 'accepted') return true
        decide(wasAccepted(recorded))
        return false
      })
      if (accepted) {
        // Discord側を先に起こす。転記待ちで既に確定した送信意図を遅らせない。
        void this.events.emit('discord.sheet.publication.accepted', { characterId: id, owner })
          .catch(() => this.log.warn('掲載通知を再走査へ引き継ぎ'))
        decide(true)
      }
    } finally {
      await this.repo.reconcile(ledger, true)
    }
    const settled = await this.repo.byId(id, body.requestId)
    return wasAccepted(settled?.state)
  }

  private async acceptRepair(row: ApplyRequest, source: PreviewCharacter, body: RepairInput) {
    const s = source.discordSheet!, side = body.target === 'view' ? s.viewMessage : s.controlDelivery
    const stop = s.withdrawal?.[body.target], panel = body.target === 'control' ? s.panelSync : undefined
    if (s.repair || !s.binding) return false
    if (side.state === 'uncertain' || stop?.state === 'uncertain' || panel?.state === 'uncertain') {
      const opId = stop?.predecessorOpId ?? (stop?.state === 'uncertain' ? stop.opId : panel?.opId ?? ('opId' in side ? side.opId : null))
      return opId ? this.repo.acceptRepair(row, source, body.target, 'reconcile', opId, body.candidateMessageId) : false
    }
    const image = s.publishedImage
    if (s.transition || side.state !== 'missing' || side.missingGeneration !== body.missingGeneration || !image || !s.activeSettings ||
      !['published', 'awaitingRepair'].includes(s.publicationState)) return false
    if (body.target === 'view') {
      for (const [index, page] of image.pages.entries()) {
        if (!await readPrivateSheetPage(this.config.get('sheetImage.storageRoot'), image.snapshotId, image.attemptId, index + 1, page)) return false
      }
    }
    return this.repo.acceptRepair(row, source, body.target, 'restore', side.opId)
  }

  private async validateAndAccept(row: ApplyRequest, source: PreviewCharacter, body: ApplyInput) {
    const state = source.discordSheet!, draft = state.draftSettings
    if (!source.sheet || !draft || !state.binding || state.repair || state.settingsRevision !== body.settingsRevision ||
      !['guide', 'unpublished', 'published', 'awaitingRepair', 'withdrawn'].includes(state.publicationState)) return false
    for (const target of ['view', 'control'] as const) {
      const side = target === 'view' ? state.viewMessage : state.controlDelivery
      const choice = body.restoreMissing?.find(item => item.target === target)
      if (side.state === 'missing') {
        if (choice?.missingGeneration !== side.missingGeneration) return false
      } else if (choice || (side.state !== 'delivered' && side.state !== 'none')) return false
    }
    const result = await this.previews.findSnapshot(source.characterId, source.discordUserId, body.snapshotId, true)
    if (result.result !== 'found') return false
    const snap = result.snapshot
    if (snap.state !== 'ready' || !snap.pages?.length || !snap.attemptId || snap.sourceToken !== body.sourceToken ||
      snap.settingsRevision !== body.settingsRevision || snap.bindingGeneration !== state.bindingGeneration ||
      snap.threadId !== state.binding.threadId || snap.channelId !== state.binding.parentId) return false
    const current = await this.input.prepare(source, true)
    if (!('sourceToken' in current) || current.sourceToken !== body.sourceToken) return false
    for (const [index, page] of snap.pages.entries()) {
      if (!await readPrivateSheetPage(this.config.get('sheetImage.storageRoot'), snap.snapshotId, snap.attemptId, index + 1, page)) return false
    }
    const controls = await buildSplitControls({ publicationKey: state.publicationId, generation: state.actionGeneration,
      palette: source.palette ?? [], panelRefs: draft.panelPaletteRefs, pinnedRefs: draft.pinnedRollRefs })
    const actionKeys = [...controls.targets].filter(([, action]) => action.kind !== 'group').map(([key]) => key)
    return this.repo.acceptApply(row, source, { requestId: row.requestId, snapshotId: body.snapshotId, actionKeys,
      snapshotNumber: snap.snapshotNumber, sourceToken: snap.sourceToken, attemptId: snap.attemptId, pages: snap.pages, settings: draft,
      requestAttemptId: row.attemptId, payloadDigest: row.payloadDigest, createdAt: snap.createdAt, sheetRevision: source.sheet.revision,
      characterName: current.characterName!, layoutName: current.layoutName!,
      settingsRevision: body.settingsRevision, phase: shrinks(state.activeSettings, draft) ||
        (state.activeSettings && (state.actionScope?.templateId !== source.sheet.templateId || state.actionScope.templateVersion !== source.sheet.templateVersion)) ? 'remove' : 'apply',
      view: reserveSide(state.viewMessage), control: reserveSide(state.controlDelivery) })
  }
}
