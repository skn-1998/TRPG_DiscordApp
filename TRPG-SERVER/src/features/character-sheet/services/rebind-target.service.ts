import { Injectable } from '@nestjs/common'
import type { DiscordSheetPublication } from '@trpg/api-contract'
import { ChannelType, PermissionFlagsBits } from 'discord.js'
import { DiscordClientService } from '../../../discord/services/discord-client.service'

type Binding = NonNullable<DiscordSheetPublication['binding']>
export type Eligibility = 'eligible' | 'ineligible' | 'unavailable'

@Injectable()
export class RebindTargetService {
  constructor(private readonly discord: DiscordClientService) {}

  private async access(target: Binding, memberId: string) {
    const client = this.discord.getClient()
    if (!client.isReady()) return 'unavailable' as const
    const thread = await client.channels.fetch(target.threadId, { force: true })
    if (!thread?.isThread() || thread.guildId !== target.guildId || thread.parentId !== target.parentId) return 'ineligible' as const
    const [parent, member] = await Promise.all([
      thread.guild.channels.fetch(target.parentId, { force: true }),
      thread.guild.members.fetch({ user: memberId, force: true }),
      thread.guild.roles.fetch()
    ])
    if (!parent || !('permissionsFor' in parent)) return 'ineligible' as const
    const permissions = parent.permissionsFor(member)
    if (!permissions?.has(PermissionFlagsBits.ViewChannel)) return 'ineligible' as const
    const manage = permissions.has(PermissionFlagsBits.ManageThreads)
    if (thread.type === ChannelType.PrivateThread && !manage) await thread.members.fetch({ member: memberId, force: true })
    return { thread, permissions, manage, botId: client.user.id }
  }

  async canEditInThread(target: Binding) {
    const botId = this.discord.getClient().user?.id
    if (!botId) return false
    try {
      const access = await this.access(target, botId)
      return typeof access !== 'string' && access.permissions.has(PermissionFlagsBits.SendMessagesInThreads) &&
        (!access.thread.locked || access.manage)
    } catch { return false }
  }

  async canReadHistory(target: Binding) {
    const botId = this.discord.getClient().user?.id
    if (!botId) return false
    try {
      const access = await this.access(target, botId)
      return typeof access !== 'string' && access.permissions.has(PermissionFlagsBits.ReadMessageHistory)
    } catch { return false }
  }

  async check(target: Binding, owner: string, createdThreadId?: string): Promise<Eligibility> {
    try {
      const access = await this.access(target, owner)
      if (typeof access === 'string') return access
      const { permissions, manage, thread, botId } = access
      if (!permissions.has(PermissionFlagsBits.SendMessagesInThreads) || (thread.locked && !manage)) return 'ineligible'
      const createdForCharacter = thread.ownerId === botId && thread.id === createdThreadId
      return thread.ownerId === owner || manage || createdForCharacter ? 'eligible' : 'ineligible'
    } catch (error) {
      // APIのMissing Accessと一時障害では、ボットから所有者の失権を証明できない。
      return [10003, 10007].includes(Number((error as { code?: number }).code)) ? 'ineligible' : 'unavailable'
    }
  }
}
