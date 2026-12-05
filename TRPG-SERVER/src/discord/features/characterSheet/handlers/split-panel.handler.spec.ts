import { buildSplitControls } from '@trpg/sheet-projection'
import { MessageFlags, type ButtonInteraction, type StringSelectMenuInteraction } from 'discord.js'
import { SplitPanelInteractions } from './split-panel.handler'
import type { SplitRollService } from '../services/split-roll.service'
import type { CharacterSheetOperationService } from '../../../../features/character-sheet/services/character-sheet-operation.service'
import type { AppConfigService } from '../../../../config/config.service'
import type { CharacterPublicationRepository } from '../../../../domains/character/repositories/character-publication.repository'

const publicationKey = 'abcdefghijklmnopqrstuv'
const palette = [
  { kind: 'roll' as const, key: 'swing', fieldRef: { uid: 's' }, label: '剣', notation: '1d6', group: '戦闘' },
  { kind: 'resource' as const, key: 'hp', fieldRef: { uid: 'h' }, label: '体力', deltas: [1], group: '戦闘' }
]
const refs = palette.map(({ key, fieldRef }) => ({ key, fieldRef }))

async function setup() {
  const controls = await buildSplitControls({ publicationKey, generation: 1, palette, panelRefs: refs })
  const menu = controls.groupBrowser(1)
  const settings = controls.rows.flat().find(item => item.label === '表示設定')
  if (settings?.type !== 'button') throw new Error('missing settings button')
  const source = { characterId: 'sheet-1', discordUserId: 'owner', palette, discordThreadId: 'thread',
    sheet: { templateId: 'tpl', templateVersion: '1' },
    discordSheet: { publicationId: publicationKey, actionGeneration: 1, publicationState: 'published',
      actionScope: { templateId: 'tpl', templateVersion: '1', bindingGeneration: 2 }, bindingGeneration: 2,
      binding: { guildId: 'guild', parentId: 'parent', threadId: 'thread' },
      controlDelivery: { state: 'delivered', messageId: '12' }, effectivePanelRefs: refs } }
  const lookup = jest.fn().mockResolvedValue(source)
  const sheets = { previousSplitResource: jest.fn().mockResolvedValue(null), applySplitResourceDelta: jest.fn().mockResolvedValue({ state: 'applied', before: 2, after: 3 }) }
  const service = new SplitPanelInteractions({ byPublicationId: lookup } as unknown as CharacterPublicationRepository,
    { get: () => 'https://example.invalid' } as unknown as AppConfigService, {} as SplitRollService, sheets as unknown as CharacterSheetOperationService)
  const interaction = { id: 'event', customId: settings.customId, guildId: 'guild', channelId: 'thread',
    channel: { isThread: () => true, parentId: 'parent' }, user: { id: 'owner' },
    message: { id: '12', author: { id: 'bot' }, flags: { has: () => false } }, applicationId: 'bot',
    reply: jest.fn().mockResolvedValue(undefined), editReply: jest.fn().mockResolvedValue(undefined) }
  return { interaction, service, source, lookup, menu, sheets, controls }
}

it('設定を開く所有者にDB照会前に受付を返し、同時再送でも1回だけリンクを返す', async () => {
  const { service, interaction, lookup } = await setup()
  const button = interaction as unknown as ButtonInteraction
  await Promise.all([service.execute(button), service.execute(button)])
  expect(interaction.reply).toHaveBeenCalledTimes(1)
  expect(interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }))
  expect(interaction.reply.mock.invocationCallOrder[0]).toBeLessThan(lookup.mock.invocationCallOrder[0])
  expect(JSON.stringify(interaction.editReply.mock.calls)).toContain('https://example.invalid/user/character/sheet-1/discord-sheet')
})

it.each(['participant', 'foreign-thread', 'old-panel', 'stale-generation', 'foreign-ephemeral', 'changed-pin'])('%sには所有者リンクを渡さない', async reason => {
  const { service, interaction, source } = await setup()
  if (reason === 'participant') interaction.user.id = 'guest'
  if (reason === 'foreign-thread') interaction.channel.parentId = 'other'
  if (reason === 'old-panel') interaction.message.id = '13'
  if (reason === 'stale-generation') source.discordSheet.actionGeneration++
  if (reason === 'foreign-ephemeral') { interaction.message.author.id = 'other'; interaction.message.flags.has = () => true }
  if (reason === 'changed-pin') source.sheet.templateVersion = '2'
  await service.execute(interaction as unknown as ButtonInteraction)
  expect(interaction.editReply).toHaveBeenCalled()
  expect(JSON.stringify(interaction.editReply.mock.calls)).not.toContain('https://')
})

it('範囲変更で旧画面に残った共通ボタンは新パネル確認まで現行世代と遷移IDを条件に処理する', async () => {
  const { controls, interaction, source, service, sheets } = await setup()
  const groupKey = controls.groupBrowser(1).options[0].value
  const delta = controls.groupPage(groupKey, 1, true).actions.find(a => a.label.includes('体力'))!
  const key = delta.customId.split(':')[4]
  interaction.customId = delta.customId
  source.discordSheet.actionGeneration = 2
  Object.assign(source.discordSheet, { publicationState: 'applying', transition: { requestId: 'switch', commonActionKeys: [key], actionKeys: [key] },
    previousControls: { generation: 1, keys: [key] } })
  await service.execute(interaction as unknown as ButtonInteraction)
  expect(sheets.applySplitResourceDelta).toHaveBeenCalledWith(expect.objectContaining({ generation: 2,
    previousControl: { generation: 1, actionKey: key, transitionId: 'switch' } }))
  Object.assign(source.discordSheet, { previousControls: undefined })
  interaction.id = 'another'
  await service.execute(interaction as unknown as ButtonInteraction)
  expect(sheets.applySplitResourceDelta).toHaveBeenCalledTimes(1)
})

it('同じグループでも参加者には判定だけを示し、リソース操作を含めない', async () => {
  const { service, interaction, menu } = await setup()
  interaction.user.id = 'guest'
  await service.execute({ ...interaction, customId: menu.customId, values: [menu.options[0].value] } as unknown as StringSelectMenuInteraction)
  const reply = JSON.stringify(interaction.editReply.mock.calls)
  expect(reply).toContain('剣')
  expect(reply).not.toContain('体力')
})
