import { MessageFlags, TextInputBuilder } from 'discord.js'
import { createMockSelectMenuInteraction } from '@discord-test-utils'
import { CharacterThreadSelectService } from './character-thread-select.service'
import { TypedEventService } from 'src/core/events/typed-event.service'
import { CharacterService } from 'src/domains/character/character.service'

// キャラクタースレッド選択メニューのルーター。
// execute は isStringSelectMenu ガード → customId による分岐振り分け（create/flexible-dice）
// を行い、例外時は followUp フォールバックする。副作用境界（typedEventService・characterService・
// interaction の各応答メソッド）はモックし、ルーティング・主要分岐・純 private を検証する。
// showModal の Builder はグローバルモックを使い、送信ハンドラが読む field の customId 契約だけを検証する。
type TypedEventMock = { emit: jest.Mock }
type CharacterServiceMock = { findOne: jest.Mock; splitStateForOwner: jest.Mock }

describe('CharacterThreadSelectService', () => {
  let typedEventService: TypedEventMock
  let characterService: CharacterServiceMock
  let service: CharacterThreadSelectService

  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    typedEventService = { emit: jest.fn().mockResolvedValue(undefined) }
    characterService = { findOne: jest.fn().mockResolvedValue(null), splitStateForOwner: jest.fn().mockResolvedValue({ bindingGeneration: 0, publicationState: 'unpublished' }) }
    service = new CharacterThreadSelectService(
      typedEventService as unknown as TypedEventService,
      characterService as unknown as CharacterService
    )
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('execute - ガードとルーティング', () => {
    it('StringSelectMenu でない場合は即 return し何もしない', async () => {
      // Arrange
      const interaction = createMockSelectMenuInteraction({
        customId: 'character-thread-create-select',
        values: ['char-1']
      })
      ;(interaction.isStringSelectMenu as unknown as jest.Mock).mockReturnValue(false)

      // Act
      await service.execute(interaction)

      // Assert
      expect(typedEventService.emit).not.toHaveBeenCalled()
      expect(interaction.deferUpdate).not.toHaveBeenCalled()
    })

    it('対象外の customId のときは何も処理せず return する', async () => {
      // Arrange
      const interaction = createMockSelectMenuInteraction({
        customId: 'unrelated-select',
        values: ['char-1']
      })

      // Act
      await service.execute(interaction)

      // Assert
      expect(typedEventService.emit).not.toHaveBeenCalled()
      expect(interaction.showModal).not.toHaveBeenCalled()
      expect(interaction.update).not.toHaveBeenCalled()
    })

    it('flexible-dice-param* は showModal を呼ぶ（モーダル表示系へ振り分ける）', async () => {
      // Arrange: section が custom 以外 → パラメータ用モーダル
      const interaction = createMockSelectMenuInteraction({
        customId: 'flexible-dice-param*char-9',
        values: ['status:HP:10']
      })

      // Act
      await service.execute(interaction)

      // Assert
      expect(interaction.showModal).toHaveBeenCalledTimes(1)
    })

    it('custom モーダルは送信ハンドラが読む式とコメントのフィールドだけを表示する', async () => {
      // Arrange
      const interaction = createMockSelectMenuInteraction({
        customId: 'flexible-dice-param*char-9',
        values: ['custom:formula:0']
      })

      // Act
      await service.execute(interaction)

      // Assert
      const textInputs = (TextInputBuilder as unknown as jest.Mock).mock.results.map((result) => result.value)
      expect(textInputs).toHaveLength(2)
      expect(textInputs[0].setCustomId).toHaveBeenCalledWith('dice-command')
      expect(textInputs[1].setCustomId).toHaveBeenCalledWith('dice-comment')
    })

    it('例外発生時は followUp でフォールバック通知する', async () => {
      // Arrange: interaction type guard が投げる
      const interaction = createMockSelectMenuInteraction({
        customId: 'character-thread-create-select',
        values: ['char-1']
      })
      ;(interaction.isStringSelectMenu as unknown as jest.Mock).mockImplementationOnce(() => {
        throw new Error('boom')
      })

      // Act & Assert: 握り潰して reject しない
      await expect(service.execute(interaction)).resolves.toBeUndefined()
      expect(interaction.followUp).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('エラー'), flags: MessageFlags.Ephemeral })
      )
    })
  })

  describe('execute - スレッド作成系(character-thread-create-select)', () => {
    const buildInteraction = () =>
      createMockSelectMenuInteraction({
        customId: 'character-thread-create-select',
        values: ['split:char-100']
      })

    it('character が見つからない場合は editReply でエラー通知し emit しない', async () => {
      // Arrange
      characterService.findOne.mockResolvedValue(null)
      const interaction = buildInteraction()

      // Act
      await service.execute(interaction)

      // Assert
      expect(interaction.deferUpdate).toHaveBeenCalledTimes(1)
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('見つかりませんでした'), components: [] })
      )
      expect(typedEventService.emit).not.toHaveBeenCalled()
    })

    it('所有者が異なる場合は editReply で拒否し emit しない', async () => {
      // Arrange: discordUserId が interaction.user.id と不一致
      const interaction = buildInteraction()
      characterService.findOne.mockResolvedValue({
        characterName: 'Hero',
        discordUserId: 'someone-else'
      })

      // Act
      await service.execute(interaction)

      // Assert
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('他のユーザー'), components: [] })
      )
      expect(typedEventService.emit).not.toHaveBeenCalled()
    })

    it('正常時は emit("discord.thread.create.requested") を所定ペイロードで呼ぶ', async () => {
      // Arrange: 所有者一致
      const interaction = buildInteraction()
      const ownerId = interaction.user.id
      characterService.findOne.mockResolvedValue({
        characterName: 'Hero',
        discordUserId: ownerId
      })

      // Act
      await service.execute(interaction)

      // Assert: 作成中メッセージ → emit の順
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('作成中') })
      )
      expect(typedEventService.emit).toHaveBeenCalledWith(
        'discord.thread.create.requested',
        expect.objectContaining({
          character: expect.objectContaining({ characterName: 'Hero' }),
          channelId: interaction.channel!.id,
          guildId: interaction.guild!.id,
          creatorId: ownerId,
          displayType: 'enhanced',
          source: 'character-thread-select'
        })
      )
    })

    it('Webで作成した新規キャラは実行チャンネルで初回案内を開始できる', async () => {
      const interaction = buildInteraction()
      characterService.findOne.mockResolvedValue({ characterId: 'char-100', characterName: '新規', discordUserId: interaction.user.id,
        discordChannelId: '', sheet: { templateId: 'tpl', templateVersion: '1', revision: 1, values: {} } })
      await service.execute(interaction)
      expect(typedEventService.emit).toHaveBeenCalledWith('discord.thread.create.requested', expect.objectContaining({
        channelId: interaction.channel!.id, splitSelection: { interactionId: interaction.id, generation: 0 }
      }))
    })

    it('旧メニューの選択値からスレッドを作成しない', async () => {
      const interaction = createMockSelectMenuInteraction({ customId: 'character-thread-create-select', values: ['char-100'] })
      characterService.findOne.mockResolvedValue({ characterId: 'char-100', discordUserId: interaction.user.id })
      await service.execute(interaction)
      expect(typedEventService.emit).not.toHaveBeenCalled()
      expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ components: [] }))
    })

    it('materialized かつ discordChannelId 紐付け済みは作成中表示後にスレッド作成イベントを emit する', async () => {
      // Arrange: 所有者一致・sheet あり(materialized)・discordChannelId 非空
      const interaction = buildInteraction()
      const ownerId = interaction.user.id
      characterService.findOne.mockResolvedValue({
        characterName: 'Hero',
        discordUserId: ownerId,
        discordChannelId: 'channel-linked',
        sheet: { templateId: 'tpl', templateVersion: '1', revision: 1, values: {} }
      })

      // Act
      await service.execute(interaction)

      // Assert: materialized でも紐付け済みなら進捗表示 → emit まで進む
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('作成中') })
      )
      expect(typedEventService.emit).toHaveBeenCalledWith(
        'discord.thread.create.requested',
        expect.objectContaining({ character: expect.objectContaining({ characterName: 'Hero' }) })
      )
      expect((interaction.editReply as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
        typedEventService.emit.mock.invocationCallOrder[0]
      )
    })

    it('legacy かつ discordChannelId 未紐付けは従来どおり進捗表示 → emit する', async () => {
      // Arrange: 所有者一致・sheet なし(legacy)・discordChannelId 空
      const interaction = buildInteraction()
      const ownerId = interaction.user.id
      characterService.findOne.mockResolvedValue({
        characterName: 'Hero',
        discordUserId: ownerId,
        discordChannelId: ''
      })

      // Act
      await service.execute(interaction)

      // Assert: legacy は未紐付けでもガードに掛からず従来フロー（進捗表示 → emit）
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('作成中') })
      )
      expect(typedEventService.emit).toHaveBeenCalledWith(
        'discord.thread.create.requested',
        expect.objectContaining({ character: expect.objectContaining({ characterName: 'Hero' }) })
      )
      expect((interaction.editReply as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
        typedEventService.emit.mock.invocationCallOrder[0]
      )
    })

    it('findOne が投げても catch して editReply でエラー応答し、execute は reject しない', async () => {
      // Arrange
      characterService.findOne.mockRejectedValueOnce(new Error('db down'))
      const interaction = buildInteraction()

      // Act & Assert
      await expect(service.execute(interaction)).resolves.toBeUndefined()
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('エラー'), components: [] })
      )
      // 内側 catch で握るため外側 followUp フォールバックには到達しない
      expect(interaction.followUp).not.toHaveBeenCalled()
    })
  })

  describe('extractCharacterIdFromCustomId (純 private)', () => {
    it('flexible-dice-param*<id> から id を抽出する', () => {
      const result = service['extractCharacterIdFromCustomId']('flexible-dice-param*abc-123')
      expect(result).toBe('abc-123')
    })

    it('プレフィックスが一致しない customId は null を返す', () => {
      const result = service['extractCharacterIdFromCustomId']('other-prefix*abc-123')
      expect(result).toBeNull()
    })

    it('* 区切りが無い customId は null を返す', () => {
      const result = service['extractCharacterIdFromCustomId']('flexible-dice-param')
      expect(result).toBeNull()
    })
  })

  describe('getSectionEmoji (純 private)', () => {
    it('status は 📊 を返す', () => {
      expect(service['getSectionEmoji']('status')).toBe('📊')
    })

    it('skill は ⚔️ を返す', () => {
      expect(service['getSectionEmoji']('skill')).toBe('⚔️')
    })

    it('parameter は ⚙️ を返す', () => {
      expect(service['getSectionEmoji']('parameter')).toBe('⚙️')
    })

    it('未知のセクションは既定の 🎲 を返す', () => {
      expect(service['getSectionEmoji']('unknown')).toBe('🎲')
    })
  })
})
