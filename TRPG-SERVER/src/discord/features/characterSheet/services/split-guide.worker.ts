import { randomBytes } from 'node:crypto'
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common'
import { TypedEventService } from '../../../../core/events/typed-event.service'
import { SplitPublicationDelivery } from './split-publication-delivery'
import { SplitCleanupWorker } from './split-cleanup.worker'
import type { DiscordSheetPublication } from '@trpg/api-contract'
import { AppConfigService } from '../../../../config/config.service'
import { CharacterRepository } from '../../../../domains/character/repositories/character.repository'
import { deliveryAttempts, SplitMessageTransport, type GuideBody } from '../adapters/split-message.transport'

type Side = 'viewMessage' | 'controlDelivery'

@Injectable()
export class SplitGuideWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SplitGuideWorker.name)
  private timer?: NodeJS.Timeout
  private sweep?: Promise<void>
  private readonly runs = new Map<string, Promise<void>>()
  private stopped = false
  private readonly recheck = new Set<string>()
  private readonly onAccepted = ({ characterId, owner }: { characterId: string; owner: string }) => { void this.wake(characterId, owner) }

  constructor(private readonly characters: CharacterRepository, private readonly transport: SplitMessageTransport,
    private readonly config: AppConfigService, private readonly publications: SplitPublicationDelivery, private readonly events: TypedEventService,
    private readonly cleanup: SplitCleanupWorker) {}

  async onApplicationBootstrap() {
    await this.characters.recoverGuideSends()
    await this.publications.recoverSends()
    await this.characters.cleanup.recoverSends()
    this.events.on('discord.sheet.publication.accepted', this.onAccepted)
    this.events.on('character.sheet.values.saved', this.onAccepted)
    this.timer = setInterval(() => this.scan(), 10_000)
    this.timer.unref()
    this.scan()
  }

  async onModuleDestroy() {
    this.stopped = true
    this.events.off('discord.sheet.publication.accepted', this.onAccepted)
    this.events.off('character.sheet.values.saved', this.onAccepted)
    clearInterval(this.timer)
    await this.sweep
    await Promise.all(this.runs.values())
  }

  private scan() {
    if (this.stopped || this.sweep) return
    this.sweep = this.characters.guideWorkCandidates().then(async rows => {
      for (const row of rows) await this.wake(row.characterId, row.discordUserId)
      for await (const job of this.characters.cleanup.pending()) await this.wake(job.characterId, job.owner)
      await this.characters.resourceReceipts.transferPending()
    }).catch(() => this.log.error('初回案内の再開に失敗')).finally(() => { this.sweep = undefined })
  }

  settleActive(id: string) { return this.runs.get(id) }

  wake(id: string, owner: string) {
    if (this.stopped) return Promise.resolve()
    const current = this.runs.get(id)
    if (current) { this.recheck.add(id); return current }
    const run = async () => {
      do {
        this.recheck.delete(id)
        await this.deliver(id, owner)
        await this.publications.deliver(id, owner)
        await this.cleanup.run(id)
      } while (!this.stopped && this.recheck.has(id))
    }
    const task = run().catch(() => this.log.error('Discordへの掲載状態を要確認')).finally(() => this.runs.delete(id))
    this.runs.set(id, task)
    return task
  }

  private body(id: string, state: DiscordSheetPublication, side: Side, opId: string): GuideBody {
    const binding = state.binding!
    const view = side === 'viewMessage'
    const peer = view ? state.controlDelivery : state.viewMessage
    const buttons: GuideBody['components'][number]['components'] = []
    if (peer.state === 'delivered') buttons.push({ type: 2, style: 5, label: view ? '操作パネルへ' : 'シート画像へ',
      url: 'https://discord.com/channels/' + binding.guildId + '/' + binding.threadId + '/' + peer.messageId })
    buttons.push({ type: 2, style: 5, label: view ? 'Webで開く（所有者用）' : '表示設定（所有者用）',
      url: new URL('/user/character/' + encodeURIComponent(id) + (view ? '/view' : '/discord-sheet'), this.config.get('app.frontendUrl')).href })
    return { embeds: [{ description: view ? 'シート画像は未投稿です。所有者が確認後に反映します。' : '所有者が表示設定を確認すると、ここに操作が表示されます。',
      footer: { text: opId } }], components: [{ type: 1, components: buttons }], allowed_mentions: { parse: [] } }
  }

  async deliver(id: string, owner: string) {
    let state = await this.characters.findDiscordSheetForOwner(id, owner)
    const pending = state?.pendingInitialization
    if (pending) await this.characters.reserveSplitGuide(id, owner, pending.interactionId, pending.generation)
    for (const side of ['viewMessage', 'controlDelivery'] as const) {
      state = await this.characters.findDiscordSheetForOwner(id, owner)
      if (state?.publicationState !== 'guide' || !state.binding || state.deletedThreadId === state.binding.threadId) return
      const delivery = state[side]
      if (delivery.state !== 'reserved' || (delivery.retryAt && +delivery.retryAt > Date.now())) continue
      const body = this.body(id, state, side, delivery.opId)
      if (!await this.characters.claimGuideSide(id, state.bindingGeneration, side, delivery.opId)) continue
      const result = await this.transport.create(state.binding.threadId, delivery.opId, body, delivery.attempts)
      const peer = side === 'viewMessage' ? state.controlDelivery : state.viewMessage
      const confirmed = result.state === 'delivered' && peer.state === 'delivered' ? { ...result, linkedMessageId: peer.messageId } : result
      await this.characters.finishGuideSide(id, state.bindingGeneration, side, delivery.opId, confirmed)
    }
    for (const side of ['viewMessage', 'controlDelivery'] as const) {
      state = await this.characters.findDiscordSheetForOwner(id, owner)
      if (state?.publicationState !== 'guide' || !state.binding || state.deletedThreadId === state.binding.threadId) return
      const current = state[side], peer = side === 'viewMessage' ? state.controlDelivery : state.viewMessage
      if (current.state !== 'delivered' || peer.state !== 'delivered' || current.linkedMessageId === peer.messageId) continue
      if (current.linkRetryAt && +current.linkRetryAt > Date.now()) continue
      const seen = current.linkBlockedReason ? await this.publications.recheckEdit(state.binding, { reason: current.linkBlockedReason, messageId: current.messageId }) : 'present'
      if (seen === 'unconfirmed') continue
      const opId = randomBytes(16).toString('base64url')
      if (!await this.characters.claimGuideLink(id, state, side, opId)) continue
      const result = seen === 'missing' ? { state: 'missing' as const } :
        await this.transport.publish(state.binding.threadId, current.messageId, opId, this.body(id, state, side, opId))
      const messageId = current.messageId, linkAttempts = deliveryAttempts(current.linkAttempts, result)
      switch (result.state) {
        case 'delivered':
          await this.characters.finishGuideSide(id, state.bindingGeneration, side, opId,
            { state: 'delivered', opId, messageId, linkedMessageId: peer.messageId, attempts: current.attempts, linkAttempts })
          break
        case 'missing':
        case 'uncertain':
          await this.characters.finishGuideSide(id, state.bindingGeneration, side, opId, { ...result, opId, messageId })
          break
        case 'blocked':
        case 'waiting':
          await this.characters.finishGuideSide(id, state.bindingGeneration, side, opId,
            result.state === 'blocked' ? { ...current, linkAttempts, linkBlockedReason: result.reason } : { ...current, linkAttempts, linkRetryAt: result.retryAt })
          break
      }
    }
  }
}
