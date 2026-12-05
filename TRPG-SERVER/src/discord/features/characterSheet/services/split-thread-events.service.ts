import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { Events } from 'discord.js'
import { DiscordClientService } from '../../../services/discord-client.service'
import { CharacterPublicationRepository } from '../../../../domains/character/repositories/character-publication.repository'

import { RebindTargetService } from '../../../../features/character-sheet/services/rebind-target.service'
import { SplitGuideWorker } from './split-guide.worker'
import { SplitMessageTransport } from '../adapters/split-message.transport'

interface MessageEvent {
  guild_id?: string; channel_id?: string; id?: string; webhook_id?: string; user?: { id?: string }
  author?: { id?: string; bot?: boolean }; embeds?: { footer?: { text?: string } }[]
}

@Injectable()
export class SplitThreadEvents implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(SplitThreadEvents.name)
  constructor(private readonly discord: DiscordClientService, private readonly publications: CharacterPublicationRepository,
    private readonly transport: SplitMessageTransport, private readonly guides: SplitGuideWorker, private readonly access: RebindTargetService) {}

  // Cache eviction and loss of access do not prove a thread was deleted.
  private readonly received = (packet: { t?: string; d?: MessageEvent }) => {
    if (packet.t === 'MESSAGE_CREATE' && packet.d) {
      void this.messageCreated(packet.d).catch(() => this.log.warn('投稿IDを照合できませんでした'))
      return
    }
    const data = packet.d
    if (packet.t && data && (['GUILD_CREATE', 'GUILD_ROLE_UPDATE', 'GUILD_ROLE_DELETE', 'CHANNEL_UPDATE', 'THREAD_UPDATE', 'THREAD_MEMBERS_UPDATE'].includes(packet.t) ||
      (packet.t === 'GUILD_MEMBER_UPDATE' && data.user?.id === this.discord.getClient().user?.id))) {
      const guild = packet.t === 'GUILD_CREATE' ? data.id : data.guild_id
      const channel = ['CHANNEL_UPDATE', 'THREAD_UPDATE', 'THREAD_MEMBERS_UPDATE'].includes(packet.t) ? data.id : undefined
      if (guild) void this.accessChanged(guild, channel).catch(() => this.log.warn('権限回復後の停止を照合できませんでした'))
      return
    }
    if (packet.t !== 'THREAD_DELETE' || !packet.d?.id || !packet.d.guild_id) return
    void this.publications.confirmThreadDeletion(packet.d.guild_id, packet.d.id)
      .catch(() => this.log.error('削除されたスレッドの停止確認を保存できませんでした'))
  }

  async accessChanged(guildId: string, channelId?: string) {
    const allowed = new Map<string, boolean>()
    for await (const job of this.publications.blockedStops(guildId, channelId)) {
      const key = job.binding.threadId
      if (!allowed.has(key)) allowed.set(key, await this.access.canEditInThread(job.binding))
      if (allowed.get(key) && await this.publications.resumeBlockedStop(job)) await this.guides.wake(job.characterId, job.owner)
    }
  }

  async messageCreated(message: MessageEvent) {
    const { guild_id: guild, channel_id: thread, id, author } = message
    if (!guild || !thread || !id || !author?.bot || author.id !== this.discord.getClient().user?.id || message.webhook_id) return
    const ops = new Set(message.embeds?.map(embed => embed.footer?.text).filter((text): text is string => !!text && /^[A-Za-z0-9_-]{22}$/.test(text)))
    if (ops.size !== 1) return
    const [opId] = ops
    const target = await this.publications.pendingPost(guild, thread, opId, true)
    if (!target) return
    await this.guides.settleActive(target.characterId)
    // An ordinary successful POST has already saved its response. It needs no extra Discord GET.
    if (!await this.publications.pendingPost(guild, thread, opId, false) || await this.transport.inspectOperation(thread, id, opId) !== 'matched') return
    if (await this.publications.adoptCreatedPost(target.characterId, guild, thread, opId, id)) {
      await this.guides.wake(target.characterId, target.owner)
    }
  }

  private readonly ready = () => {
    const checkGuilds = async () => {
      for (const guild of this.discord.getClient().guilds.cache.keys()) await this.accessChanged(guild)
    }
    void checkGuilds().catch(() => this.log.warn('起動時に停止中の投稿権限を確認できませんでした'))
  }

  onModuleInit() {
    const client = this.discord.getClient()
    client.on(Events.Raw, this.received)
    client.on(Events.ClientReady, this.ready)
    if (client.isReady()) this.ready()
  }

  onModuleDestroy() {
    const client = this.discord.getClient()
    client.off(Events.Raw, this.received)
    client.off(Events.ClientReady, this.ready)
  }
}
