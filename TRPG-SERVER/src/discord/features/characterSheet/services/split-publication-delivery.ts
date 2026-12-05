import { Injectable } from '@nestjs/common'
import { randomBytes } from 'node:crypto'
import type { DiscordSheetDraft, DiscordSheetPublication } from '@trpg/api-contract'
import { buildSplitControls, TEMPLATE_NAME_DISPLAY_MAX_LENGTH } from '@trpg/sheet-projection'
import { AppConfigService } from '../../../../config/config.service'
import { CharacterPublicationRepository } from '../../../../domains/character/repositories/character-publication.repository'
import type { PreviewCharacter } from '../../../../domains/character/repositories/character-preview.repository'
import { PreviewInputService } from '../../../../features/character-sheet/services/preview-input.service'
import { readPrivateSheetPage } from '../../../../features/character-sheet/services/private-sheet-image'
import { deliveryAttempts, SplitMessageTransport } from '../adapters/split-message.transport'
import { splitComponentRows } from '../adapters/split-component-rows'
import { RebindTargetService } from '../../../../features/character-sheet/services/rebind-target.service'

const applicationDate = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' })

@Injectable()
export class SplitPublicationDelivery {
  constructor(private readonly repo: CharacterPublicationRepository, private readonly transport: SplitMessageTransport,
    private readonly input: PreviewInputService, private readonly config: AppConfigService, private readonly rebindTargets: RebindTargetService) {}

  recoverSends() { return this.repo.recoverSends() }

  async deliver(id: string, owner: string) {
    // 停止・再紐付け・値保存が割り込めるので、各側に移るたびに正本を読む。
    while (true) {
      for (const side of ['view', 'control'] as const) {
        const source = await this.repo.source(id, owner)
        const state = source?.discordSheet, transition = state?.transition
        if (source && state?.repair) { await this.repair(source); return }
        if (source && state?.publicationState === 'withdrawing') { await this.withdraw(source); return }
        if (!source?.sheet || !state?.binding || state.deletedThreadId === state.binding.threadId) return
        if (state.publicationState === 'published' || state.publicationState === 'awaitingRepair') {
          await this.refreshPanel(source, state)
          return
        }
        if (state.publicationState !== 'applying' || !transition) return
        const intent = transition[side]
        if (intent.state !== 'reserved' && intent.state !== 'blocked') continue
        if (intent.retryAt && +intent.retryAt > Date.now()) continue
        const recheckImage = intent.state === 'blocked' && side === 'view' && intent.reason === 'preview-image-unavailable'
        const read = state.unconfirmedMessageReads?.[side], current = side === 'view' ? state.viewMessage : state.controlDelivery
        let availability: 'present' | 'missing' | 'unconfirmed' = 'present'
        if (intent.state === 'blocked' && !recheckImage) availability = await this.recheckEdit(state.binding, intent)
        else if (read && intent.messageId && read.messageId === intent.messageId && read.bindingGeneration === state.bindingGeneration &&
          current.state === 'delivered' && read.opId === current.opId) {
          availability = await this.transport.inspectKnownMessage(state.binding.threadId, intent.messageId,
            () => this.rebindTargets.canReadHistory(state.binding!))
        }
        if (availability === 'unconfirmed') continue
        if (availability === 'missing') {
          if (await this.repo.claimDelivery(source, side)) {
            await this.repo.recordDelivery(source, side, { ...intent, state: 'blocked', reason: 'message-missing' },
              { state: 'missing', opId: intent.opId, messageId: intent.messageId!, missingGeneration: state.publicationVersion + 1 })
          }
          return
        }
        const peer = side === 'view' ? state.controlDelivery : state.viewMessage
        const peerId = peer.state === 'delivered' ? peer.messageId : undefined
        const peerUrl = peerId && 'https://discord.com/channels/' + state.binding.guildId + '/' + state.binding.threadId + '/' + peerId
        const stage = transition.phase === 'remove' ? 'remove' : transition.view.state === 'confirmed' ? 'confirmed' : 'waiting'
        const draft = stage === 'remove' ? { ...transition.settings, panelPaletteRefs: state.effectivePanelRefs ?? [] } : transition.settings
        const message = side === 'view' ? await this.view(id, transition, intent.opId, stage === 'remove', peerUrl) :
          await this.control(source, state, draft, transition, intent.opId, stage, peerUrl)
        if (recheckImage && !message) continue
        if (!await this.repo.claimDelivery(source, side)) continue
        const result = message ? await this.transport.publish(state.binding.threadId, intent.messageId ?? null, intent.opId, message.body, message.files)
          : { state: 'blocked' as const, reason: 'preview-image-unavailable', attempted: false as const }
        const progress = { ...intent, attempts: deliveryAttempts(intent.attempts, result) }
        const observed = { ...progress, linkedMessageId: peerId, valueRevision: source.sheet.revision, imageConfirmed: transition.view.state === 'confirmed' }
        switch (result.state) {
          case 'delivered':
            await this.repo.recordDelivery(source, side, { ...observed, state: 'confirmed', messageId: result.messageId },
              { state: 'delivered', opId: intent.opId, messageId: result.messageId, linkedMessageId: peerId })
            break
          case 'waiting':
            await this.repo.recordDelivery(source, side, { ...progress, state: 'reserved', retryAt: result.retryAt })
            break
          case 'blocked':
            await this.repo.recordDelivery(source, side, { ...progress, state: 'blocked', reason: result.reason })
            break
          case 'missing':
            await this.repo.recordDelivery(source, side, { ...progress, state: 'blocked', reason: 'message-missing' },
              { state: 'missing', messageId: intent.messageId!, opId: intent.opId, missingGeneration: state.publicationVersion + 1 })
            return
          case 'uncertain':
            await this.repo.recordDelivery(source, side, { ...progress, state: 'uncertain' },
              { state: 'uncertain', opId: intent.opId, messageId: intent.messageId, ...('closedPost' in result && result.closedPost && { closedPost: true }) })
            break
        }
      }
      const source = await this.repo.source(id, owner)
      if (source?.discordSheet?.publicationState !== 'applying' || !await this.repo.advance(source)) return
    }
  }

  private async repair(initial: PreviewCharacter) {
    for (const part of ['message', 'peer'] as const) {
      const source = await this.repo.source(initial.characterId, initial.discordUserId), s = source?.discordSheet, r = s?.repair
      if (!source || !s?.binding || !r) return
      if (r.message.state === 'uncertain' || r.message.state === 'blocked') { await this.repo.finishRepair(source, false); return }
      if (part === 'peer' && r.message.state !== 'confirmed') return
      const intent = r[part]
      if (intent.retryAt && +intent.retryAt > Date.now()) continue
      if (r.mode === 'restore' && part === 'peer' && intent.state === 'uncertain' && intent.messageId && r.message.messageId) {
        const binding = s.binding
        const seen = await this.transport.inspectPeerLink(binding, intent.messageId, r.message.messageId, () => this.rebindTargets.canReadHistory(binding))
        if (seen === 'missing') { await this.repo.finishMissingRepairPeer(source); return }
        if (seen === 'matched') await this.repo.observeRepair(source, part, { ...intent, state: 'confirmed' })
        continue
      }
      const retryLink = part === 'peer' && r.mode === 'restore' && intent.state === 'blocked' && intent.reason === 'discord-403'
      if (intent.state !== 'reserved' && !retryLink) continue
      const availability = retryLink ? await this.recheckEdit(s.binding, intent) : 'present'
      if (availability === 'unconfirmed') continue
      const target = part === 'message' ? r.target : r.target === 'view' ? 'control' : 'view'
      const peer = target === 'view' ? s.controlDelivery : s.viewMessage
      const peerId = peer.state === 'delivered' ? peer.messageId : undefined
      const peerUrl = peerId && 'https://discord.com/channels/' + s.binding.guildId + '/' + s.binding.threadId + '/' + peerId
      if (!await this.repo.claimRepair(source, part)) continue
      if (availability === 'missing') {
        await this.repo.finishMissingRepairPeer(source)
        return
      }
      if (r.mode === 'reconcile') {
        const stop = s.withdrawal?.[r.target], binding = s.binding
        const knownId = stop?.messageId ?? ('messageId' in r.original ? r.original.messageId : undefined)
        let found = knownId ?? r.candidateMessageId
        if (found) {
          let seen
          const transition = s.publicationState === 'applying' && r.target === 'view' && knownId &&
            s.transition?.view.opId === r.evidenceOpId ? s.transition : undefined
          if (stop?.predecessorLinkId && stop.predecessorOpId === r.evidenceOpId) {
            seen = await this.transport.inspectPeerLink(binding, found, stop.predecessorLinkId, () => this.rebindTargets.canReadHistory(binding))
          } else if (transition) {
            const expected = await this.view(source.characterId, transition, r.evidenceOpId, transition.phase === 'remove', peerUrl)
            seen = await this.transport.inspectImageEdit(binding.threadId, found, expected)
          } else {
            seen = await this.transport.inspectOperation(binding.threadId, found, r.evidenceOpId)
          }
          if (seen === 'missing' && knownId && await this.rebindTargets.canReadHistory(s.binding)) {
            await this.repo.finishAbsentPost(source, knownId)
            return
          }
          if (seen !== 'matched') found = undefined
        } else {
          const closed = r.original.state === 'uncertain' && r.original.closedPost && r.original.opId === r.evidenceOpId
          const result = await this.transport.historyPage(binding.threadId, r.evidenceOpId, intent.historyBefore, intent.historyMatch,
            closed ? () => this.rebindTargets.canReadHistory(binding) : undefined)
          if (result.state === 'absent') {
            await this.repo.finishAbsentPost(source)
            return
          }
          if (result.state === 'next' || result.state === 'waiting') {
            const progress = { ...intent, attempts: deliveryAttempts(intent.attempts, result) }
            await this.repo.observeRepair(source, part, result.state === 'next' ?
              { ...progress, state: 'reserved', historyBefore: result.before, historyMatch: result.match } :
              { ...progress, state: 'reserved', retryAt: result.retryAt })
            return
          }
          if (result.state === 'found') found = result.messageId
        }
        await this.repo.observeRepair(source, part, { ...intent, state: found ? 'confirmed' : 'blocked' },
          found ? { state: 'delivered', opId: r.evidenceOpId, messageId: found } : undefined)
        continue
      }
      const image = s.publishedImage, settings = s.activeSettings
      if (!image || !settings) {
        await this.repo.observeRepair(source, part, { ...intent, state: 'blocked', reason: 'published-image-unavailable' }, part === 'message' ? r.original : undefined)
        continue
      }
      const message = target === 'view' ? (part === 'message' ? await this.view(source.characterId, image, intent.opId, false, peerUrl) :
        { body: { components: this.viewButtons(source.characterId, peerUrl) }, files: [] }) :
        await this.control(source, s, settings, image, intent.opId, peerId ? 'confirmed' : 'waiting', peerUrl)
      const result = message ? await this.transport.publish(s.binding.threadId, part === 'message' ? null : intent.messageId!, intent.opId,
        part === 'peer' && target === 'control' ? { components: message.body.components } : message.body, message.files) :
        { state: 'blocked' as const, reason: 'published-image-unavailable', attempted: false as const }
      const progress = { ...intent, attempts: deliveryAttempts(intent.attempts, result) }
      if (result.state === 'delivered') {
        await this.repo.observeRepair(source, part, { ...progress, state: 'confirmed', messageId: result.messageId },
          part === 'message' ? { state: 'delivered', messageId: result.messageId, opId: intent.opId, linkedMessageId: peerId } : undefined)
      } else if (part === 'peer' && result.state === 'missing') {
        await this.repo.finishMissingRepairPeer(source)
        return
      } else if (result.state === 'waiting') await this.repo.observeRepair(source, part, { ...progress, state: 'reserved', retryAt: result.retryAt })
      else if (result.state === 'uncertain') await this.repo.observeRepair(source, part, { ...progress, state: 'uncertain' },
        part === 'message' ? { state: 'uncertain', opId: intent.opId, ...('closedPost' in result && result.closedPost && { closedPost: true }) } : undefined)
      else await this.repo.observeRepair(source, part, { ...progress, state: 'blocked', reason: result.state === 'blocked' ? result.reason : 'message-missing' },
        part === 'message' ? r.original : undefined)
    }
    const source = await this.repo.source(initial.characterId, initial.discordUserId), r = source?.discordSheet?.repair
    if (source && r?.message.state === 'confirmed' && r.peer.state === 'confirmed') await this.repo.finishRepair(source, true)
    else if (source && r && ['blocked', 'uncertain'].includes(r.message.state)) await this.repo.finishRepair(source, false)
  }

  private async withdraw(initial: PreviewCharacter) {
    for (const side of ['view', 'control'] as const) {
      const source = await this.repo.source(initial.characterId, initial.discordUserId), state = source?.discordSheet
      const stop = state?.pendingRebind ?? state?.withdrawal
      if (!source || state?.publicationState !== 'withdrawing' || !stop) return
      const intent = stop[side]
      if (!intent.messageId || !state.binding) continue
      if (intent.state === 'uncertain') {
        const binding = state.binding
        const seen = await this.transport.inspectPendingStop(binding, intent, () => this.rebindTargets.canReadHistory(binding))
        if (seen) await this.repo.stoppedSide(source, side, { opId: intent.opId, messageId: intent.messageId,
          state: seen === 'predecessor-confirmed' ? 'reserved' : 'confirmed' }, seen === 'missing', 'uncertain')
        continue
      }
      if (intent.state !== 'reserved' || !await this.repo.claimStop(source, side)) continue
      const result = await this.transport.withdraw(state.binding.threadId, intent.messageId, intent.opId)
      const progress = { ...intent, attempts: deliveryAttempts(intent.attempts, result) }
      const next = result.state === 'delivered' || result.state === 'missing' ? { ...progress, state: 'confirmed' as const } :
        result.state === 'waiting' ? { ...progress, state: 'reserved' as const, retryAt: result.retryAt } :
        { ...progress, state: result.state, ...(result.state === 'blocked' ? { reason: result.reason } : {}) }
      await this.repo.stoppedSide(source, side, next, result.state === 'missing')
    }
    const current = await this.repo.source(initial.characterId, initial.discordUserId)
    if (current?.discordSheet?.publicationState !== 'withdrawing') return
    const pending = current.discordSheet.pendingRebind
    if (pending) {
      if (pending.view.state === 'confirmed' && pending.control.state === 'confirmed') {
        await this.repo.finishRebind(current, await this.rebindTargets.check(pending.target, current.discordUserId, current.discordSheet.createdThreadId))
      }
    } else if (current.discordSheet.withdrawal) await this.repo.finishStop(current)
  }

  private viewButtons(id: string, peerUrl?: string) {
    const buttons = [{ type: 2, style: 5, label: 'Webで開く（所有者用）',
      url: new URL('/user/character/' + encodeURIComponent(id) + '/view', this.config.get('app.frontendUrl')).href }]
    if (peerUrl) buttons.unshift({ type: 2, style: 5, label: '操作パネルへ', url: peerUrl })
    return [{ type: 1, components: buttons }]
  }

  private async view(id: string, t: NonNullable<DiscordSheetPublication['publishedImage']>, opId: string, remove: boolean, peerUrl?: string) {
    const common = { content: '', allowed_mentions: { parse: [] }, attachments: [], components: this.viewButtons(id, peerUrl) }
    if (remove) return { body: { ...common, embeds: [{ description: '画像の公開範囲を変更しています。', footer: { text: opId } }] }, files: [] }
    const files: { filename: string; bytes: Buffer }[] = []
    for (const [i, page] of t.pages.entries()) {
      const bytes = await readPrivateSheetPage(this.config.get('sheetImage.storageRoot'), t.snapshotId, t.attemptId, i + 1, page)
      if (!bytes) return null
      files.push({ filename: 'S' + t.snapshotNumber + '-' + (i + 1) + '.png', bytes })
    }
    const embeds = files.map(({ filename }, i) => ({
      ...(i === 0 ? { title: (t.characterName + '｜シート').slice(0, 256),
        description: t.layoutName + ' · ' + applicationDate.format(t.createdAt) + ' JST 作成 · S' + t.snapshotNumber + ' / 現在値は操作パネルで確認',
        footer: { text: opId } } : {}), image: { url: 'attachment://' + filename }
    }))
    return { body: { ...common, embeds }, files }
  }

  async recheckEdit(binding: NonNullable<DiscordSheetPublication['binding']>, edit: { reason?: string; messageId?: string }) {
    if (edit.reason !== 'discord-403' || !edit.messageId) return 'unconfirmed'
    const seen = await this.transport.inspectKnownMessage(binding.threadId, edit.messageId, () => this.rebindTargets.canEditInThread(binding))
    if (seen === 'missing' && !await this.rebindTargets.canReadHistory(binding)) return 'unconfirmed'
    return seen
  }

  private async refreshPanel(source: PreviewCharacter, state: DiscordSheetPublication) {
    const side = state.controlDelivery, binding = state.binding!, image = state.publishedImage
    if (!image || !state.activeSettings || side.state !== 'delivered') return
    const hasMissingImageLink = state.viewMessage.state === 'missing' && !!side.linkedMessageId
    if (!hasMissingImageLink && state.deliveredPanelRevision === source.sheet!.revision &&
      (state.controlMetadataRevision ?? 0) === (state.appliedControlMetadataRevision ?? 0)) return
    const sync = state.panelSync
    if (sync && (sync.state === 'sending' || sync.state === 'uncertain' || (sync.retryAt && +sync.retryAt > Date.now()))) return
    if (sync?.state === 'blocked') {
      const seen = await this.recheckEdit(binding, { reason: sync.reason, messageId: side.messageId })
      if (seen === 'unconfirmed') return
      if (seen === 'missing') {
        if (await this.repo.claimPanel(source, sync.opId)) await this.repo.recordPanel(source, sync.opId, 'missing')
        return
      }
    }
    const peerUrl = state.viewMessage.state === 'delivered' ? 'https://discord.com/channels/' + binding.guildId + '/' + binding.threadId + '/' + state.viewMessage.messageId : undefined
    const samePin = state.actionScope?.templateId === source.sheet!.templateId && state.actionScope.templateVersion === source.sheet!.templateVersion
    const draft = { ...state.activeSettings, panelPaletteRefs: samePin ? state.effectivePanelRefs ?? [] : [] }
    const opId = randomBytes(16).toString('base64url')
    const message = await this.control(source, state, draft, image, opId, samePin ? 'confirmed' : 'changed-pin', peerUrl)
    if (!await this.repo.claimPanel(source, opId)) return
    const result = await this.transport.publish(binding.threadId, side.messageId, opId, message.body)
    await this.repo.recordPanel(source, opId, result.state, result.state === 'waiting' ? result.retryAt : undefined,
      result.state === 'blocked' ? result.reason : undefined, deliveryAttempts(sync?.attempts, result))
  }

  private async control(source: PreviewCharacter, state: DiscordSheetPublication, draft: DiscordSheetDraft,
    image: NonNullable<DiscordSheetPublication['publishedImage']>, opId: string,
    stage: 'remove' | 'confirmed' | 'waiting' | 'changed-pin', peerUrl?: string) {
    const projection = stage === 'changed-pin' ? null : await this.input.panel(source, draft)
    const panel = projection ?? { name: 'テンプレートの固定版を確認できません', resources: [] }
    const controls = await buildSplitControls({ publicationKey: state.publicationId, generation: state.actionGeneration,
      palette: source.palette ?? [], panelRefs: projection ? draft.panelPaletteRefs : [], pinnedRefs: draft.pinnedRollRefs, viewUrl: peerUrl })
    const components = splitComponentRows(controls.rows)
    const templateHeading = [panel.name, source.sheet!.templateVersion].map(value =>
      value.length > TEMPLATE_NAME_DISPLAY_MAX_LENGTH ? value.slice(0, TEMPLATE_NAME_DISPLAY_MAX_LENGTH - 1) + '…' : value
    ).join(' · ')
    const description = [templateHeading,
      stage === 'remove' ? '公開範囲を変更中' : stage === 'waiting' ? '画像は準備中' : 'S' + image.snapshotNumber + ' · ' + applicationDate.format(image.createdAt) + ' JST 作成']
    if (source.sheet!.revision !== image.sheetRevision) description.push('画像作成後に値が変更されています。')
    if (stage === 'confirmed' && state.publishedImage?.snapshotId === image.snapshotId && state.imageFreshnessReason) {
      description.push(state.imageFreshnessReason === 'image-source-changed' ? '画像作成後に表示内容が変更されています。' : '画像の見せ方またはPDF原本を確認できません。')
    }
    let remaining = 3800 - description.join('\n').length
    for (const [i, resource] of panel.resources.entries()) {
      const line = resource.label + ' ' + resource.value
      if (remaining < line.length + 1) { description.push('ほか' + (panel.resources.length - i) + '件'); break }
      description.push(line)
      remaining -= line.length + 1
    }
    const embeds = [{ title: (source.characterName + '｜操作パネル').slice(0, 256), description: description.join('\n'), footer: { text: opId } }]
    return { body: { content: '', allowed_mentions: { parse: [] }, attachments: [], embeds, components }, files: [] }
  }
}
