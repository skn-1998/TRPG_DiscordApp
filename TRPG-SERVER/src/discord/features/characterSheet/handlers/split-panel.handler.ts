import { Injectable } from '@nestjs/common'
import { buildSplitControls, GROUP_SELECT_MORE_VALUE, splitControlKinds as kinds, SplitCustomId } from '@trpg/sheet-projection'
import { MessageFlags, type AnySelectMenuInteraction, type ButtonInteraction, type InteractionEditReplyOptions } from 'discord.js'
import { AppConfigService } from '../../../../config/config.service'
import { CharacterPublicationRepository } from '../../../../domains/character/repositories/character-publication.repository'
import { ButtonInteractionHandler, SelectMenuInteractionHandler } from '../../../interactions/handlers/base/interaction-handler.base'
import { splitComponentRows } from '../adapters/split-component-rows'
import { SplitRollService } from '../services/split-roll.service'
import { CharacterSheetOperationService } from '../../../../features/character-sheet/services/character-sheet-operation.service'

type PanelInteraction = ButtonInteraction | AnySelectMenuInteraction
const stale = { content: '現在の操作パネルを開き直してください。', components: [] }
const navigationKey = '000000000000'
function deltaMessage(result: Awaited<ReturnType<CharacterSheetOperationService['applySplitResourceDelta']>>) {
  if (result.state === 'applied') return 'リソースを更新しました。' + result.before + ' → ' + result.after
  return result.state === 'busy' ? 'ただいま混雑しています。' : stale.content
}

@Injectable()
export class SplitPanelInteractions {
  private readonly active = new Set<string>()

  constructor(private readonly repo: CharacterPublicationRepository, private readonly config: AppConfigService,
    private readonly rolls: SplitRollService, private readonly sheets: CharacterSheetOperationService) {}

  async execute(interaction: PanelInteraction) {
    if (this.active.has(interaction.id)) return
    this.active.add(interaction.id)
    try {
      const kind = SplitCustomId.parse(interaction.customId)?.kind
      const content = kind === kinds.roll ? '判定中…' : kind === kinds.resourceDelta ? '変更中…' : '確認中…'
      try { await interaction.reply({ content, flags: MessageFlags.Ephemeral }) }
      catch (error) {
        // Discordが既に受付済みの再受信でも元の本人向け応答を照合できる。
        if ((error as { code?: number }).code !== 40060) throw error
        await this.replyToDuplicate(interaction)
        return
      }
      const response = await this.resolve(interaction)
      if (response) await interaction.editReply({ ...response, allowedMentions: { parse: [] } })
    } finally { this.active.delete(interaction.id) }
  }

  private async replyToDuplicate(interaction: PanelInteraction) {
    const id = SplitCustomId.parse(interaction.customId)
    if (!id || !interaction.channel?.isThread() || interaction.message.author.id !== interaction.applicationId) return
    const content = await this.previous(interaction, id, interaction.channel.parentId)
    if (content) await interaction.webhook.editMessage('@original', { content, components: [], allowedMentions: { parse: [] } })
  }

  private async previous(interaction: PanelInteraction, id: NonNullable<ReturnType<typeof SplitCustomId.parse>>, parentId: string | null) {
    const keys = [interaction.id, interaction.user.id, id.publicationKey, interaction.channelId, parentId] as const
    if (id.kind === kinds.roll) return this.rolls.previous(...keys)
    if (id.kind === kinds.resourceDelta) {
      const record = await this.sheets.previousSplitResource(...keys)
      if (record) return deltaMessage(record)
    }
    return null
  }

  private async resolve(interaction: PanelInteraction): Promise<InteractionEditReplyOptions | undefined> {
    const id = SplitCustomId.parse(interaction.customId)
    if (!id || !interaction.channel?.isThread() || interaction.message.author.id !== interaction.applicationId) return stale
    const previous = await this.previous(interaction, id, interaction.channel.parentId)
    if (previous) return { content: previous }
    const source = await this.repo.byPublicationId(id.publicationKey)
    const state = source?.discordSheet, binding = state?.binding, scope = state?.actionScope
    const previousControl = state?.publicationState === 'applying' && state.transition && state.previousControls?.generation === id.generation &&
      (id.kind === kinds.roll || id.kind === kinds.resourceDelta) && state.previousControls.keys.includes(id.actionKey)
      ? { generation: id.generation, actionKey: id.actionKey, transitionId: state.transition.requestId } : undefined
    if (!source?.sheet || !state || !binding || !scope || (state.actionGeneration !== id.generation && !previousControl) ||
      binding.guildId !== interaction.guildId || binding.threadId !== interaction.channelId ||
      binding.parentId !== interaction.channel.parentId || source.discordThreadId !== binding.threadId ||
      scope.templateId !== source.sheet.templateId || scope.templateVersion !== source.sheet.templateVersion ||
      scope.bindingGeneration !== state.bindingGeneration || state.controlDelivery.state !== 'delivered' ||
      !['published', 'applying', 'awaitingRepair'].includes(state.publicationState)) return stale
    const ephemeral = interaction.message.flags.has(MessageFlags.Ephemeral)
    if (!ephemeral && state.controlDelivery.messageId !== interaction.message.id) return stale
    const owner = source.discordUserId === interaction.user.id
    if (state.publicationState === 'applying' && (id.kind === kinds.roll || id.kind === kinds.resourceDelta) &&
      !state.transition?.commonActionKeys?.includes(id.actionKey)) {
      return state.transition?.actionKeys.includes(id.actionKey) ? { content: 'この操作は新しい表示の反映完了後に使えます。' } : stale
    }
    if (id.kind === kinds.updateImage || id.kind === kinds.settings) {
      if ('values' in interaction || id.actionKey !== navigationKey || id.page !== 1) return stale
      if (!owner) return { content: 'この設定を開けるのはキャラクターの所有者です。' }
      const url = new URL('/user/character/' + encodeURIComponent(source.characterId) + '/discord-sheet', this.config.get('app.frontendUrl')).href
      return { content: id.kind === kinds.updateImage ? '所有者画面でプレビューを作成し、画像を確認してください。' : '所有者画面で表示設定を開けます。',
        components: splitComponentRows([[{ type: 'link', label: 'Discord表示設定を開く', url }]]) }
    }
    const controls = await buildSplitControls({ publicationKey: id.publicationKey, generation: id.generation,
      palette: source.palette ?? [], panelRefs: state.effectivePanelRefs ?? [], pinnedRefs: state.activeSettings?.pinnedRollRefs })
    if (id.kind === kinds.roll && !('values' in interaction) && id.page === 1) {
      const action = controls.targets.get(id.actionKey)
      const entry = action?.kind === 'roll' ? source.palette?.find(item => item.key === action.key &&
        item.fieldRef.uid === action.fieldRef.uid && item.fieldRef.rowId === action.fieldRef.rowId) : undefined
      if (entry?.kind !== 'roll') return stale
      await this.rolls.execute({ interactionId: interaction.id, actorId: interaction.user.id, characterId: source.characterId,
        publicationId: id.publicationKey, generation: state.actionGeneration, actionKey: id.actionKey, previousControl, bindingGeneration: state.bindingGeneration,
        templateId: scope.templateId, templateVersion: scope.templateVersion, threadId: binding.threadId,
        parentId: binding.parentId, guildId: binding.guildId, controlId: state.controlDelivery.messageId, entry },
        content => interaction.editReply({ content, components: [], allowedMentions: { parse: [] } }), interaction.token)
      return
    }
    if (id.kind === kinds.resourceDelta && !('values' in interaction) && id.page === 1) {
      const action = controls.targets.get(id.actionKey)
      if (!owner || action?.kind !== 'delta') return stale
      const result = await this.sheets.applySplitResourceDelta({ interactionId: interaction.id, actorId: interaction.user.id,
        characterId: source.characterId, publicationId: id.publicationKey, generation: state.actionGeneration, actionKey: id.actionKey, previousControl,
        bindingGeneration: state.bindingGeneration, templateId: scope.templateId, templateVersion: scope.templateVersion,
        threadId: binding.threadId, parentId: binding.parentId, guildId: binding.guildId, controlId: state.controlDelivery.messageId,
        paletteKey: action.key, fieldRef: action.fieldRef, delta: action.delta })
      return { content: deltaMessage(result) }
    }
    let group = id.actionKey, page = id.page
    if (id.kind === kinds.groupBrowser || id.kind === kinds.groupSelect) {
      if (id.actionKey !== navigationKey || (id.kind === kinds.groupSelect && page !== 1) ||
        (id.kind === kinds.groupBrowser && !ephemeral)) return stale
      const browser = controls.groupBrowser(page)
      if ('values' in interaction) {
        const selected = interaction.values[0]
        if (interaction.values.length !== 1 || !browser.options.some(option => option.value === selected)) return stale
        if (selected === GROUP_SELECT_MORE_VALUE) page++
        else { group = selected; page = 1 }
      } else if (id.kind !== kinds.groupBrowser) return stale
      if (group === navigationKey) {
        const menu = controls.groupBrowser(page)
        if (!menu.options.length) return stale
        const rows: typeof controls.rows = [[menu]]
        if (page > 1) rows.push([{ type: 'button', label: '前へ',
          customId: SplitCustomId.create({ ...id, kind: kinds.groupBrowser, page: page - 1 })! }])
        return { content: 'グループを選択してください。', components: splitComponentRows(rows) }
      }
    } else if (id.kind !== kinds.groupPage || 'values' in interaction || !ephemeral) return stale
    const target = controls.targets.get(group)
    if (target?.kind !== 'group') return stale
    const view = controls.groupPage(group, page, owner)
    if (page > 1 && !view.actions.length) return stale
    const rows: typeof controls.rows = []
    for (let i = 0; i < view.actions.length; i += 5) rows.push(view.actions.slice(i, i + 5))
    const nav = [view.previous, view.next].filter(button => button !== undefined)
    if (nav.length) rows.push(nav)
    return { content: view.actions.length ? target.name : 'このグループで使える操作はありません。', components: splitComponentRows(rows) }
  }
}

@Injectable()
export class SplitPanelButtonHandler extends ButtonInteractionHandler {
  constructor(private readonly panel: SplitPanelInteractions) { super() }
  getCustomIdPattern() { return SplitCustomId.pattern }
  execute(interaction: ButtonInteraction) { return this.panel.execute(interaction) }
}

@Injectable()
export class SplitPanelSelectHandler extends SelectMenuInteractionHandler {
  constructor(private readonly panel: SplitPanelInteractions) { super() }
  getCustomIdPattern() { return SplitCustomId.pattern }
  execute(interaction: AnySelectMenuInteraction) { return this.panel.execute(interaction) }
}
