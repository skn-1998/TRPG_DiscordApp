import { Logger } from '@nestjs/common'
import { ButtonInteraction, ChannelType, MessageFlags, TextChannel } from 'discord.js'

/**
 * characterSheet feature のロール結果を実親チャンネルへ投稿する Discord adapter。
 * characterThread feature-local helper と同じ既存意味論を、この feature の境界内で維持する。
 */
export async function resolveRollResultParentChannel(
  interaction: ButtonInteraction,
  logger: Pick<Logger, 'warn'>
): Promise<TextChannel | null> {
  try {
    const channel = interaction.channel
    if (
      channel === null ||
      (channel.type !== ChannelType.PublicThread && channel.type !== ChannelType.PrivateThread) ||
      channel.parentId === null
    ) {
      return null
    }

    const parentChannel = await interaction.client.channels.fetch(channel.parentId)
    return parentChannel?.isTextBased() ? (parentChannel as TextChannel) : null
  } catch (error) {
    logger.warn('Failed to resolve parent channel', error)
    return null
  }
}

export async function postRollResultToParentChannel(
  interaction: ButtonInteraction,
  parent: TextChannel | null,
  message: string,
  logger: Pick<Logger, 'warn'>
): Promise<void> {
  if (parent) {
    try {
      await parent.send({ content: message })
      return
    } catch (error) {
      logger.warn('Failed to send result to parent channel', error)
    }
  }
  await interaction.followUp({
    content: '❌ 結果を親チャンネルへ送信できませんでした。',
    flags: MessageFlags.Ephemeral
  })
}
