import { Injectable, Logger } from '@nestjs/common'
import type { DiscordSheetPublication } from '@trpg/api-contract'
import { CryptoUtil } from '../../../../shared/utils/crypto.util'
import { AppConfigService } from '../../../../config/config.service'
import { DiscordDeliveryLimitRepository } from '../../../../domains/character/repositories/discord-delivery-limit.repository'

const stopContent = 'このキャラクターのDiscord掲載は停止しました。'
export function deliveryAttempts(previous: number | undefined, result: { state: string; attempted?: false }) {
  return (previous ?? 0) + (result.attempted === false ? 0 : 1)
}
function retryDeadline(status: number, seconds: unknown) {
  if (status === 429 && typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
    return new Date(Date.now() + Math.ceil(seconds * 1000))
  }
  return undefined
}
function isStoppedMessage(reply: Record<string, unknown>) {
  return reply.content === stopContent && ['attachments', 'components', 'embeds'].every(key => Array.isArray(reply[key]) && reply[key].length === 0)
}

type ImageFile = { filename: string; bytes: Buffer }
type ImageEmbed = { title?: string; description?: string; footer?: { text?: string }; image?: { url: string } }

function discordImageUrl(value: unknown, threadId: string, filename: string) {
  if (typeof value !== 'string') return null
  const url = new URL(value)
  const [, root, channel, attachment, name, extra] = url.pathname.split('/')
  if (url.origin !== 'https://cdn.discordapp.com' || url.username || url.password || root !== 'attachments' ||
      channel !== threadId || !/^[1-9]\d*$/.test(attachment ?? '') || name !== encodeURIComponent(filename) || extra !== undefined) return null
  return { url: url.href, attachment }
}

async function matchesImageBytes(url: string, expected: Buffer) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) })
  if (!response.ok || !response.body) return false
  const reader = response.body.getReader()
  let offset = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return offset === expected.length
      const end = offset + value.length
      if (end > expected.length || !expected.subarray(offset, end).equals(value)) {
        await reader.cancel()
        return false
      }
      offset = end
    }
  } finally { reader.releaseLock() }
}

async function verifyEmbeddedImages(reply: Record<string, unknown>, threadId: string, files: ImageFile[]) {
  // Discord may expose images referenced by an embed exclusively through its CDN URL.
  if (!Array.isArray(reply.embeds) || reply.embeds.length !== files.length) return false
  const urls = reply.embeds.map((embed, index) => discordImageUrl(embed?.image?.url, threadId, files[index].filename))
  if (urls.some(item => !item) || new Set(urls.map(item => item?.attachment)).size !== files.length) return false
  return (await Promise.all(urls.map((item, index) => matchesImageBytes(item!.url, files[index].bytes)))).every(Boolean)
}

async function verifyImageAttachments(reply: Record<string, unknown>, threadId: string, files: ImageFile[]) {
  const actual = reply.attachments
  if (files.length && Array.isArray(actual) && actual.length === 0) return verifyEmbeddedImages(reply, threadId, files)
  if (!Array.isArray(actual) || actual.length !== files.length) return false
  // 消すべき画像が埋め込みに移っていると、添付一覧だけでは除去を確認できない。
  if (!files.length && Array.isArray(reply.embeds) && reply.embeds.some(embed => embed?.image || embed?.thumbnail || embed?.video)) return false
  const ids = new Set<string>()
  return files.every((file, index) => {
    const item = actual[index]
    if (!item || typeof item.id !== 'string' || !/^[1-9]\d*$/.test(item.id) || ids.has(item.id)) return false
    ids.add(item.id)
    return item.filename === file.filename && item.size === file.bytes.length
  })
}

export interface GuideBody {
  embeds: { description: string; footer: { text: string } }[]
  components: { type: 1; components: { type: 2; style: 5; label: string; url: string }[] }[]
  allowed_mentions: { parse: never[] }
}

interface ObservedMessage { id: string; channel_id: string; author?: { id?: string; bot?: boolean }; embeds?: { footer?: { text?: string } }[] }
function matchesOperation(message: ObservedMessage, threadId: string, authorId: string, opId: string) {
  return message.channel_id === threadId && message.author?.id === authorId && message.author.bot === true &&
    Array.isArray(message.embeds) && message.embeds.some(embed => embed?.footer?.text === opId)
}

@Injectable()
export class SplitMessageTransport {
  private readonly log = new Logger(SplitMessageTransport.name)
  constructor(private readonly config: AppConfigService, private readonly limits: DiscordDeliveryLimitRepository) {}

  async publish(threadId: string, messageId: string | null, opId: string, body: object,
    files: ImageFile[] = []) {
    const route = messageId ? 'PATCH /channels/:channel/messages/:message' : 'POST /channels/:channel/messages'
    const waiting = await this.limits.waitUntil(route, threadId, messageId)
    if (waiting) return { state: 'waiting', retryAt: waiting, attempted: false } as const
    const verify = files.length || 'attachments' in body ?
      (reply: Record<string, unknown>) => verifyImageAttachments(reply, threadId, files) : undefined
    return this.send(threadId, messageId, opId, body, files, true, verify)
  }

  private async readMessage(threadId: string, messageId: string, mayRead?: () => Promise<boolean>) {
    if (!/^[1-9][0-9]{0,19}$/.test(messageId)) return false
    const token = this.config.get('discord.token'), authorId = this.config.get('discord.applicationId')
    const route = 'GET /channels/:channel/messages/:message'
    if (!token || !authorId || await this.limits.waitUntil(route, threadId, messageId) || (mayRead && !await mayRead())) return false
    try {
      const response = await fetch('https://discord.com/api/v10/channels/' + threadId + '/messages/' + messageId,
        { headers: { Authorization: 'Bot ' + token }, redirect: 'error', signal: AbortSignal.timeout(8000) })
      const body = await response.json() as ObservedMessage & Record<string, unknown> & { retry_after?: number; global?: boolean }
      await this.limits.observe(route, threadId, response.headers, body.retry_after, body.global, messageId)
      if (response.status === 404 && body.code === 10008) return 'missing' as const
      if (response.ok && body.id === messageId && body.channel_id === threadId && body.author?.id === authorId && body.author.bot) return body
    } catch { /* 次回の照合に引き継ぐ */ }
    return undefined
  }

  async inspectKnownMessage(threadId: string, messageId: string, mayRead: () => Promise<boolean>) {
    const observed = await this.readMessage(threadId, messageId, mayRead)
    if (observed === 'missing') return 'missing'
    return observed ? 'present' : 'unconfirmed'
  }

  async inspectOperation(threadId: string, messageId: string, opId: string) {
    const seen = await this.readMessage(threadId, messageId)
    if (seen === 'missing') return 'missing'
    if (seen && Array.isArray(seen.embeds) && seen.embeds.some(embed => embed?.footer?.text === opId)) return 'matched'
    return 'unconfirmed'
  }

  async inspectImageEdit(threadId: string, messageId: string, expected: { body: { content: string; embeds: ImageEmbed[] }; files: ImageFile[] } | null) {
    const seen = await this.readMessage(threadId, messageId)
    if (seen === 'missing') return 'missing'
    if (!seen || !expected || seen.content !== expected.body.content || !Array.isArray(seen.embeds)) return 'unconfirmed'
    const embeds: ImageEmbed[] = seen.embeds
    if (embeds.length !== expected.body.embeds.length || !expected.body.embeds.every((embed, index) => {
      const observed = embeds[index]
      return observed && observed.title === embed.title && observed.description === embed.description && observed.footer?.text === embed.footer?.text
    })) return 'unconfirmed'
    try {
      if (!await verifyImageAttachments(seen, threadId, expected.files)) return 'unconfirmed'
      const attachments = seen.attachments
      if (Array.isArray(attachments) && attachments.length && !expected.files.every((file, index) =>
        discordImageUrl(embeds[index]?.image?.url, threadId, file.filename)?.attachment === attachments[index].id)) return 'unconfirmed'
      return 'matched'
    } catch { return 'unconfirmed' }
  }

  async inspectPeerLink(binding: { guildId: string; threadId: string }, messageId: string, peerId: string, mayRead: () => Promise<boolean>) {
    const seen = await this.readMessage(binding.threadId, messageId, mayRead)
    if (seen === 'missing') return 'missing' as const
    const url = 'https://discord.com/channels/' + binding.guildId + '/' + binding.threadId + '/' + peerId
    const linked = seen && Array.isArray(seen.components) && seen.components.some(row => row?.type === 1 &&
      Array.isArray(row.components) && row.components.some((button: { type?: number; style?: number; disabled?: boolean; url?: string } | null) =>
        button?.type === 2 && button.style === 5 && !button.disabled && button.url === url))
    return linked ? 'matched' as const : undefined
  }

  async inspectPendingStop(binding: { guildId: string; threadId: string }, intent: {
    messageId?: string; predecessorOpId?: string; predecessorLinkId?: string
  }, mayRead: () => Promise<boolean>) {
    if (!intent.messageId) return
    if (!intent.predecessorOpId) return this.inspectStop(binding.threadId, intent.messageId)
    if (!intent.predecessorLinkId) return
    const seen = await this.inspectPeerLink(binding, intent.messageId, intent.predecessorLinkId, mayRead)
    return seen === 'matched' ? 'predecessor-confirmed' as const : seen
  }

  async inspectStop(threadId: string, messageId: string) {
    const seen = await this.readMessage(threadId, messageId)
    if (seen === 'missing') return 'missing'
    if (seen && isStoppedMessage(seen)) return 'confirmed'
    return undefined
  }

  async historyPage(threadId: string, opId: string, before?: string, previousMatch?: string, canProveAbsence?: () => Promise<boolean>) {
    const route = 'GET /channels/:channel/messages'
    const token = this.config.get('discord.token'), authorId = this.config.get('discord.applicationId')
    if (!token || !authorId || (before && !/^[1-9]\d{0,19}$/.test(before))) return { state: 'blocked' } as const
    const wait = await this.limits.waitUntil(route, threadId)
    if (wait) return { state: 'waiting', retryAt: wait, attempted: false } as const
    try {
      if (canProveAbsence && !await canProveAbsence()) return { state: 'blocked' } as const
      const url = 'https://discord.com/api/v10/channels/' + threadId + '/messages?limit=100' + (before ? '&before=' + before : '')
      const res = await fetch(url, { headers: { Authorization: 'Bot ' + token }, redirect: 'error', signal: AbortSignal.timeout(8000) })
      const body = await res.json()
      const retryAt = retryDeadline(res.status, body?.retry_after)
      await this.limits.observe(route, threadId, res.headers, body?.retry_after, body?.global)
      if (retryAt) return { state: 'waiting', retryAt } as const
      if (!res.ok || !Array.isArray(body) || body.length > 100) return { state: 'blocked' } as const
      let cursor = before, match = previousMatch
      for (const message of body as ObservedMessage[]) {
        if (!message || message.channel_id !== threadId || !/^[1-9]\d{0,19}$/.test(message.id) ||
            (cursor && BigInt(message.id) >= BigInt(cursor))) return { state: 'blocked' } as const
        cursor = message.id
        if (matchesOperation(message, threadId, authorId, opId)) {
          if (match && match !== message.id) return { state: 'blocked' } as const
          match = message.id
        }
      }
      if (body.length === 100) return { state: 'next', before: cursor!, match } as const
      if (match) return { state: 'found', messageId: match } as const
      if (canProveAbsence && await canProveAbsence()) return { state: 'absent' } as const
      return { state: 'unconfirmed' } as const
    } catch { return { state: 'blocked' } as const }
  }

  async withdraw(threadId: string, messageId: string, opId: string) {
    const route = 'PATCH /channels/:channel/messages/:message'
    const retryAt = await this.limits.waitUntil(route, threadId, messageId)
    if (retryAt) return { state: 'waiting', retryAt, attempted: false } as const
    return this.send(threadId, messageId, opId, { content: stopContent, attachments: [], components: [], embeds: [], allowed_mentions: { parse: [] } }, [], true, isStoppedMessage)
  }

  protectReply(token: string) {
    return CryptoUtil.encrypt(token, this.config.get('security.discordTokenEncryptionKey'))
  }

  async editOriginalReply(sealed: string, content: string) {
    try {
      const token = CryptoUtil.decrypt(sealed, this.config.get('security.discordTokenEncryptionKey'))
      const app = encodeURIComponent(this.config.get('discord.applicationId'))
      const response = await fetch('https://discord.com/api/v10/webhooks/' + app + '/' + encodeURIComponent(token) + '/messages/@original', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ content, components: [], allowed_mentions: { parse: [] } })
      })
      if (response.ok) return 'sent' as const
      if (response.status === 401 || response.status === 404) return 'expired' as const
      if (response.status === 429) {
        const seconds = (await response.json())?.retry_after
        if (Number.isFinite(seconds) && seconds > 0) return new Date(Date.now() + Math.ceil(seconds * 1000))
      }
    } catch { /* 通信や鍵の一時障害は期限内に同じ本人応答だけを再照合する。 */ }
    return new Date(Date.now() + 3000)
  }

  async prepareParentPost(parentId: string) {
    const retryAt = await this.limits.waitUntil('POST /channels/:channel/messages', parentId)
    return { retryAt, send: (nonce: string, content: string) =>
      this.send(parentId, null, nonce, { content, allowed_mentions: { parse: [] } }, [], false) }
  }

  private async send(threadId: string, messageId: string | null, opId: string, body: object,
    files: ImageFile[], waitForLimitWrite = true,
    verify?: (reply: Record<string, unknown>) => boolean | Promise<boolean>) {
    const method = messageId ? 'PATCH' : 'POST'
    const route = messageId ? 'PATCH /channels/:channel/messages/:message' : 'POST /channels/:channel/messages'
    const token = this.config.get('discord.token')
    if (!token) return { state: 'blocked', reason: 'discord-unavailable', attempted: false } as const
    const payload = { ...body, ...(messageId ? {} : { nonce: opId, enforce_nonce: true }),
      ...(files.length ? { attachments: files.map(({ filename }, id) => ({ id, filename })) } : {}) }
    const headers: Record<string, string> = { Authorization: 'Bot ' + token }
    let data: string | FormData
    if (files.length) {
      const multipart = new FormData()
      multipart.set('payload_json', JSON.stringify(payload))
      files.forEach(({ bytes, filename }, i) => {
        multipart.append('files[' + i + ']', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), filename)
      })
      data = multipart
    } else {
      headers['Content-Type'] = 'application/json'
      data = JSON.stringify(payload)
    }
    try {
      const url = 'https://discord.com/api/v10/channels/' + threadId + '/messages' + (messageId ? '/' + messageId : '')
      const res = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(8000), headers, body: data })
      const raw = await res.text()
      // A complete 2xx response closes this one-shot POST, even if its message cannot be identified.
      const unknown = !messageId && res.ok ? { state: 'uncertain', closedPost: true } as const : { state: 'uncertain' } as const
      let reply: { id?: string; channel_id?: string; retry_after?: number; global?: boolean; code?: number }
      try { reply = JSON.parse(raw) } catch { return unknown }
      if (!reply || typeof reply !== 'object') return unknown
      const retryAt = retryDeadline(res.status, reply.retry_after)
      const observed = this.limits.observe(route, threadId, res.headers, reply.retry_after, reply.global, messageId)
      if (retryAt) {
        await observed.catch(() => this.log.warn('Discordの共有制限を保存できませんでした'))
        return { state: 'waiting', retryAt } as const
      }
      if (waitForLimitWrite) await observed
      else void observed.catch(() => this.log.warn('親送信の制限記録を保存できませんでした'))
      if (messageId && res.status === 404 && reply.code === 10008) return { state: 'missing' } as const
      if ([400, 401, 403, 404].includes(res.status)) return { state: 'blocked', reason: 'discord-' + res.status } as const
      if (res.ok && reply.channel_id === threadId && typeof reply.id === 'string' && /^[0-9]+$/.test(reply.id) && (!messageId || reply.id === messageId)) {
        if (!verify || await Promise.resolve().then(() => verify(reply)).catch(() => false)) {
          return { state: 'delivered', messageId: reply.id } as const
        }
      }
      return unknown
    } catch { /* 応答が失われても作成POSTを繰り返さない。 */ }
    return { state: 'uncertain' } as const
  }

  async create(threadId: string, opId: string, body: GuideBody, previousAttempts?: number): Promise<DiscordSheetPublication['viewMessage']> {
    const result = await this.publish(threadId, null, opId, body)
    const attempts = deliveryAttempts(previousAttempts, result)
    if (result.state === 'waiting') return { state: 'reserved', opId, attempts, retryAt: result.retryAt }
    if (result.state === 'delivered') return { state: 'delivered', opId, attempts, messageId: result.messageId }
    if (result.state === 'blocked') return { state: 'none', reason: result.reason }
    return { state: 'uncertain', opId, attempts, ...(result.state === 'uncertain' && 'closedPost' in result && result.closedPost && { closedPost: true }) }
  }

}
