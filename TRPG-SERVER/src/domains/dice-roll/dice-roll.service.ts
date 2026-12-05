import { Injectable } from '@nestjs/common'
import { v4 as uuidv4 } from 'uuid'
import { DiceRollChannelRepository } from './repositories/dice-roll-channel.repository'
import { DiceRollTextRepository } from './repositories/dice-roll-text.repository'
import { DiceRollChannelInputDto } from './dto/create-dice-roll-channel.dto'
import { DiceRollTextInputDto } from './dto/create-dice-roll-text.dto'
import { UpdateDiceRollChannelDto } from './dto/update-dice-roll-channel.dto'
import { DiceRollChannel } from './models/dice-roll-channel.model'
import { DiceRollText } from './models/dice-roll-text.model'

/**
 * ダイスロールサービス
 * ダイスロール情報のCRUD操作を提供する
 */
@Injectable()
export class DiceRollService {
  constructor(
    private readonly diceRollChannelRepository: DiceRollChannelRepository,
    private readonly diceRollTextRepository: DiceRollTextRepository
  ) {}

  /**
   * ダイスロールチャンネルを作成または取得する
   * @param createDiceRollChannelDto ダイスロールチャンネル作成DTO
   */
  async createOrGetChannel(createDiceRollChannelDto: DiceRollChannelInputDto): Promise<DiceRollChannel> {
    const { discordChannelId } = createDiceRollChannelDto

    // 既存のチャンネルを検索
    const existingChannel = await this.diceRollChannelRepository.findByChannelId(discordChannelId)
    if (existingChannel) {
      return existingChannel
    }

    // 新しいチャンネルを作成
    const channel: Partial<DiceRollChannel> = {
      discordChannelId,
      characterIds: createDiceRollChannelDto.characterIds || [],
      textIds: createDiceRollChannelDto.textIds || []
    }

    return this.diceRollChannelRepository.create(channel)
  }

  /**
   * ダイスロールテキストを作成する
   * @param createDiceRollTextDto ダイスロールテキスト作成DTO
   */
  findSplitRoll(interactionId: string) { return this.diceRollTextRepository.findInteraction(interactionId) }

  async saveSplitRoll(interactionId: string, characterId: string, parentId: string, actorId: string,
    notation: string, label: string, createdAt: Date, result: { total: number; details: string }) {
    const row = await this.diceRollTextRepository.saveInteraction(interactionId, {
      textId: uuidv4(), characterId, discordChannelId: parentId, userId: actorId, diceRoll: notation, diceExpression: notation,
      reason: label, result: result.total, text: result.details || label, resultDetails: result.details, createdAt
    })
    await this.diceRollChannelRepository.addTextId(parentId, row.textId)
    await this.diceRollChannelRepository.addCharacterId(parentId, characterId)
    return row
  }

  async createText(createDiceRollTextDto: DiceRollTextInputDto): Promise<DiceRollText> {
    // チャンネルを取得または作成
    // const channel = await this.createOrGetChannel({
    //   discordChannelId: createDiceRollTextDto.discordChannelId
    // })

    // テキストIDがない場合は生成
    const textId = createDiceRollTextDto.textId || uuidv4()

    // テキストを作成
    const text: Partial<DiceRollText> = {
      textId,
      discordChannelId: createDiceRollTextDto.channelId || createDiceRollTextDto.discordChannelId || '',
      characterId: createDiceRollTextDto.characterId,
      diceRoll: createDiceRollTextDto.diceExpression || createDiceRollTextDto.diceRoll || 'unknown',
      text: createDiceRollTextDto.resultDetails || createDiceRollTextDto.text || '',
      result:
        typeof createDiceRollTextDto.result === 'string'
          ? parseInt(createDiceRollTextDto.result, 10)
          : createDiceRollTextDto.result || 0,
      createdAt: new Date(),
      // 新しいフィールド
      userId: createDiceRollTextDto.userId,
      diceExpression: createDiceRollTextDto.diceExpression,
      resultDetails: createDiceRollTextDto.resultDetails,
      reason: createDiceRollTextDto.reason,
      characterName: createDiceRollTextDto.characterName,
      gameSystem: createDiceRollTextDto.gameSystem
    }

    const createdText = await this.diceRollTextRepository.create(text)

    // チャンネルにテキストIDを追加
    const channelId = createDiceRollTextDto.channelId || createDiceRollTextDto.discordChannelId
    if (channelId) {
      await this.diceRollChannelRepository.addTextId(channelId, textId)
    }

    // キャラクターIDがある場合、チャンネルにキャラクターIDを追加
    if (createDiceRollTextDto.characterId && channelId) {
      await this.diceRollChannelRepository.addCharacterId(channelId, createDiceRollTextDto.characterId)
    }

    return createdText
  }

  /**
   * チャンネルIDによってダイスロールチャンネルを取得する
   * @param channelId DiscordチャンネルID
   */
  async findChannelByChannelId(channelId: string): Promise<DiceRollChannel | null> {
    return this.diceRollChannelRepository.findByChannelId(channelId)
  }

  /**
   * テキストIDによってダイスロールテキストを取得する
   * @param textId テキストID
   */
  async findTextById(textId: string): Promise<DiceRollText | null> {
    return this.diceRollTextRepository.findById(textId)
  }

  /**
   * チャンネルIDによってダイスロールテキストを取得する
   * @param channelId DiscordチャンネルID
   */
  async findTextsByChannelId(channelId: string): Promise<DiceRollText[]> {
    return this.diceRollTextRepository.findByChannelId(channelId)
  }

  /**
   * キャラクターIDによってダイスロールテキストを取得する
   * @param characterId キャラクターID
   */
  async findTextsByCharacterId(characterId: string): Promise<DiceRollText[]> {
    return this.diceRollTextRepository.findByCharacterId(characterId)
  }

  /**
   * ダイスロールチャンネルを更新する
   * @param channelId DiscordチャンネルID
   * @param updateDiceRollChannelDto 更新データ
   */
  async updateChannel(
    channelId: string,
    updateDiceRollChannelDto: UpdateDiceRollChannelDto
  ): Promise<DiceRollChannel | null> {
    return this.diceRollChannelRepository.update(channelId, updateDiceRollChannelDto)
  }

  async updateEmbed(embedId: string, channel: UpdateDiceRollChannelDto): Promise<DiceRollChannel | null> {
    if (!channel.discordChannelId) {
      throw new Error('Discord channel ID is required')
    }
    return this.diceRollChannelRepository.addEmbedId(channel.discordChannelId, embedId)
  }

  /**
   * ダイスロールチャンネルを削除する
   * @param channelId DiscordチャンネルID
   */
  async removeChannel(channelId: string): Promise<void> {
    // チャンネルに関連するテキストを削除
    await this.diceRollTextRepository.removeByChannelId(channelId)
    // チャンネルを削除
    await this.diceRollChannelRepository.remove(channelId)
  }

  /**
   * ダイスロールテキストを削除する
   * @param textId テキストID
   */
  async removeText(textId: string): Promise<void> {
    await this.diceRollTextRepository.remove(textId)
  }

  /**
   * 古いダイスロールを削除
   * @param channelId チャンネルID
   * @param keepCount 保持する件数
   */
  async deleteOldRolls(channelId: string, keepCount: number = 1000): Promise<number> {
    return this.diceRollTextRepository.deleteOldRolls(channelId, keepCount)
  }
}
