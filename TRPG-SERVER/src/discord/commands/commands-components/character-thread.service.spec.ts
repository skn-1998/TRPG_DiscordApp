import { Test, TestingModule } from '@nestjs/testing'
import { CharacterThreadService } from './character-thread.service'

describe('CharacterThreadService', () => {
  let service: CharacterThreadService

  // CharacterChannelService のモック
  const mockCharacterChannelService = {
    getAndSetChannelOption: jest.fn().mockReturnValue({
      setCustomId: jest.fn().mockReturnThis(),
      setPlaceholder: jest.fn().mockReturnThis(),
      addOptions: jest.fn().mockReturnThis()
    })
  }

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        {
          provide: CharacterThreadService,
          useValue: {
            data: {
              setName: jest.fn().mockReturnThis(),
              setDescription: jest.fn().mockReturnThis()
            },
            execute: jest.fn().mockResolvedValue(undefined)
          }
        }
      ]
    }).compile()

    service = module.get<CharacterThreadService>(CharacterThreadService)
  })

  it('所有者のキャラ取得に先立ってDiscordに本人だけの初回応答を返す', async () => {
    const events: string[] = []
    const characterService = { threadCreationChoices: jest.fn(async () => { events.push('lookup'); return [] }) }
    const command = new CharacterThreadService(characterService as never, {} as never)
    const interaction = { isChatInputCommand: () => true, user: { id: 'owner' }, guild: {}, channel: {},
      deferReply: jest.fn(async () => { events.push('ack') }), editReply: jest.fn(), reply: jest.fn() }
    await command.execute(interaction as never)
    expect(events).toEqual(['ack', 'lookup'])
    expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('見つかりません') }))
    expect(interaction.reply).not.toHaveBeenCalled()
  })

  it('should be defined', () => {
    expect(service).toBeDefined()
  })
})
