import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common'
import { SplitRollRepository, type SplitRollRecord, type SplitRollRequest } from '../../../../domains/character/repositories/split-roll.repository'
import { DiceRollService } from '../../../../domains/dice-roll/dice-roll.service'
import { DiceRollLogicService } from '../../../services/dice/dice-roll-logic.service'
import { SplitMessageTransport } from '../adapters/split-message.transport'

type Notify = (text: string) => Promise<unknown>
type Parent = Awaited<ReturnType<SplitMessageTransport['prepareParentPost']>>
type Outcome = Awaited<ReturnType<Parent['send']>>
const unknown = '結果未確認です。同じ操作から振り直すことはありません。'

function message(record: SplitRollRecord) {
  if (record.state === 'invalid') return 'この判定式を実行できませんでした。'
  const status = { delivered: '親チャンネルに送りました。', failed: '親チャンネルに送れませんでした。',
    waiting: '親チャンネルへの送信を待っています。', uncertain: '親チャンネルへの送達は未確認です。' }
  if (!record.result) return record.delivery === 'delivered' || record.delivery === 'failed'
    ? status[record.delivery] + '\n' + unknown : unknown
  const details = record.result.details || `${record.label}（出目 ${record.result.total}）`
  return (status[record.delivery ?? 'uncertain'] + '\n' + details).slice(0, 2000)
}

@Injectable()
export class SplitRollService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SplitRollService.name)
  private readonly active = new Set<string>()
  private readonly historyWrites = new Map<string, Promise<void>>()
  private readonly waiting = new Map<string, { notify: Notify; expires: number }>()
  private timer?: NodeJS.Timeout
  private scan?: Promise<void>
  private retryScan?: Promise<void>

  constructor(private readonly repo: SplitRollRepository, private readonly dice: DiceRollLogicService,
    private readonly history: DiceRollService, private readonly transport: SplitMessageTransport) {}

  onApplicationBootstrap() {
    const sweep = () => {
      if (!this.retryScan) this.retryScan = this.processRecords(this.repo.dueDeliveries(), true)
        .catch(() => this.log.warn('ダイスの親送信を再照合します')).finally(() => { this.retryScan = undefined })
      if (!this.scan) this.scan = this.recover().catch(() => this.log.warn('ダイス記録の照合を延期'))
        .finally(() => { this.scan = undefined })
    }
    this.timer = setInterval(sweep, 1000)
    this.timer.unref()
    sweep()
  }
  async onModuleDestroy() {
    clearInterval(this.timer)
    await Promise.all([this.scan, this.retryScan])
    await Promise.all(this.historyWrites.values())
    this.waiting.clear()
  }

  private async notify(notify: Notify | undefined, text: string) {
    if (!notify) return false
    try { await notify(text); return true }
    catch { this.log.warn('ダイスの本人向け応答を更新できませんでした'); return false }
  }

  private async sendNotice(r: SplitRollRecord, notify?: Notify) {
    if (Date.now() >= r.createdAt.getTime() + 900_000) return 'expired' as const
    if (r.delivery === 'waiting' && r.waitingNoticeSent) return
    if (r.replyRetryAt && r.replyRetryAt.getTime() > Date.now()) return
    if (notify) return await this.notify(notify, message(r)) ? 'sent' as const : new Date(Date.now() + 3000)
    if (!r.encryptedReplyToken) return
    return this.transport.editOriginalReply(r.encryptedReplyToken, message(r))
  }

  private async recordNotice(r: SplitRollRecord, sent: Awaited<ReturnType<SplitRollService['sendNotice']>>) {
    if (!r.encryptedReplyToken || !sent) return
    if (sent instanceof Date) await this.repo.retryReply(r, sent)
    else await this.repo.replySent(r, sent === 'sent' && r.delivery === 'waiting')
  }

  private async saveHistory(r: SplitRollRecord, result: NonNullable<SplitRollRecord['result']>) {
    await this.history.saveSplitRoll(r._id, r.characterId, r.parentId, r.actorId, r.notation, r.label, r.createdAt, result)
    await this.repo.historySaved(r._id)
  }

  private queueHistory(r: SplitRollRecord, result: NonNullable<SplitRollRecord['result']>) {
    const current = this.historyWrites.get(r._id)
    if (current) return current
    const write = this.saveHistory(r, result).catch(() => this.log.warn('ダイス履歴を再照合します'))
      .finally(() => this.historyWrites.delete(r._id))
    this.historyWrites.set(r._id, write)
    return write
  }

  async previous(id: string, actorId: string, publicationId: string, threadId: string, parentId: string | null) {
    const record = await this.repo.find(id)
    if (!record) return null
    return record.actorId === actorId && record.publicationId === publicationId && record.threadId === threadId && record.parentId === parentId
      ? message(record) : '操作を確認できませんでした。'
  }

  async execute(input: SplitRollRequest, notify: Notify, replyToken?: string) {
    if (this.active.has(input.interactionId)) return
    this.active.add(input.interactionId)
    let history: Promise<void> | undefined
    try {
      const acceptance = await this.repo.begin(replyToken ? { ...input, encryptedReplyToken: this.transport.protectReply(replyToken) } : input)
      if (!('record' in acceptance) || !acceptance.record) {
        await this.notify(notify, acceptance.kind === 'busy' ? 'ただいま混雑しています。' : '現在の操作パネルを開き直してください。')
        return
      }
      const r = acceptance.record
      if (acceptance.kind !== 'new') {
        const same = r.actorId === input.actorId && r.characterId === input.characterId && r.parentId === input.parentId &&
          r.threadId === input.threadId && r.publicationId === input.publicationId
        await this.notify(notify, same ? message(r) : '操作を確認できませんでした。')
        return
      }
      const rolled = await this.dice.executeCustomDiceRoll(r.notation, r.label)
      if (!rolled.success || rolled.total === undefined) {
        const invalid = { ...r, state: 'invalid' as const }
        const [notice] = await Promise.all([this.sendNotice(invalid, notify), this.repo.invalid(r._id)])
        await this.recordNotice(invalid, notice)
        return
      }
      const result = { total: rolled.total, details: rolled.details ?? '' }
      const parent = await this.transport.prepareParentPost(r.parentId).catch(() => undefined)
      let attempts = 0
      let sending: Promise<Outcome>
      if (!parent || Date.now() >= r.createdAt.getTime() + 900_000) {
        sending = Promise.resolve({ state: 'blocked', reason: parent ? 'expired' : 'limit-check-failed' })
      } else if (parent.retryAt) {
        sending = Promise.resolve({ state: 'waiting', retryAt: parent.retryAt })
      } else {
        attempts = 1
        sending = parent.send(r._id, result.details || r.label)
      }
      // send()はfetchをここで開始する。本人の応答は履歴DBの遅延と独立に進む。
      history = this.queueHistory(r, result)
      await Promise.allSettled([sending.then(outcome => this.outcome({ ...r, result }, outcome, attempts, notify)),
        this.repo.saveResult(r._id, result)]).then(results => {
        if (results.some(x => x.status === 'rejected')) this.log.warn('ダイスの未確定記録を再照合します')
      })
    } finally {
      this.active.delete(input.interactionId)
      await history
    }
  }

  private async outcome(r: SplitRollRecord, outcome: Outcome, attempts: number, notify?: Notify) {
    const deadline = r.createdAt.getTime() + 900_000
    const retryAt = outcome.state === 'waiting' ? outcome.retryAt : undefined
    const delivery: NonNullable<SplitRollRecord['delivery']> = outcome.state === 'delivered' ? 'delivered' : outcome.state === 'uncertain' ? 'uncertain' :
      retryAt && retryAt.getTime() < deadline && attempts < 2 ? 'waiting' : 'failed'
    if (delivery === 'waiting' && notify) this.waiting.set(r._id, { notify, expires: deadline })
    else this.waiting.delete(r._id)
    const updated = { ...r, delivery }
    const [notice] = await Promise.all([this.sendNotice(updated, notify),
      this.repo.delivery(r._id, delivery, attempts, outcome.state === 'delivered' ? outcome.messageId : undefined, retryAt)])
    await this.recordNotice(updated, notice)
  }

  private async recover() {
    await this.repo.transferPending()
    for (const [id, callback] of this.waiting) if (Date.now() >= callback.expires) this.waiting.delete(id)
    await this.processRecords(this.repo.unresolved(), false)
  }

  private async processRecords(records: AsyncIterable<SplitRollRecord>, retry: boolean) {
    for await (const r of records) {
      if (!retry && r.delivery === 'waiting' && r.retryAt && r.retryAt.getTime() <= Date.now()) continue
      if (this.active.has(r._id)) continue
      this.active.add(r._id)
      try { await this.recoverOne(r) } finally { this.active.delete(r._id) }
    }
  }

  private async recoverOne(r: SplitRollRecord) {
    const notify = this.waiting.get(r._id)?.notify
    if (r.state === 'invalid') {
      await this.recordNotice(r, await this.sendNotice(r, notify))
      return
    }
    let result = r.result
    if (!result) {
      const history = await this.history.findSplitRoll(r._id)
      if (!history || history.discordChannelId !== r.parentId || history.userId !== r.actorId || history.characterId !== r.characterId) {
        await this.repo.unknown(r._id)
        await this.recordNotice(r, await this.sendNotice(r, notify))
        return
      }
      result = { total: history.result, details: history.resultDetails ?? history.text }
      await this.repo.saveResult(r._id, result)
    }
    if (r.delivery === 'waiting' && r.retryAt && r.retryAt.getTime() <= Date.now()) {
      const deadline = r.createdAt.getTime() + 900_000
      if (Date.now() >= deadline) await this.outcome({ ...r, result }, { state: 'blocked', reason: 'expired' }, r.attempts ?? 0, notify)
      else {
        const parent = await this.transport.prepareParentPost(r.parentId)
        if (parent.retryAt) await this.outcome({ ...r, result }, { state: 'waiting', retryAt: parent.retryAt }, r.attempts ?? 0, notify)
        else if (await this.repo.claimWaiting(r)) {
          const expired = Date.now() >= deadline
          const sent: Outcome = expired ? { state: 'blocked', reason: 'expired' } : await parent.send(r._id, result.details || r.label)
          await this.outcome({ ...r, result }, sent, (r.attempts ?? 0) + (expired ? 0 : 1), notify)
        }
      }
    } else {
      const known = { ...r, result }
      await this.recordNotice(known, await this.sendNotice(known, notify))
      if (r.delivery !== 'waiting') this.waiting.delete(r._id)
    }
    if (!r.historySaved) void this.queueHistory(r, result)
  }
}
