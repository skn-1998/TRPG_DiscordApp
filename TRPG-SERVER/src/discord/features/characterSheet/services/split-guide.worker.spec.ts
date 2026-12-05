import { SplitGuideWorker } from './split-guide.worker'
import type { DiscordSheetPublication } from '@trpg/api-contract'

it.each([true, false])('初回は画像→操作の順で作成し、画像の応答喪失後に再POSTしない（画像成功=%s）', async viewSucceeds => {
  const binding = { guildId: '100', threadId: '101', parentId: '102' }
  const state = { publicationState: 'guide', binding, bindingGeneration: 0, viewMessage: { state: 'reserved', opId: 'view' },
    controlDelivery: { state: 'reserved', opId: 'control' } } as DiscordSheetPublication
  const sides: string[] = []
  const repo = {
    findDiscordSheetForOwner: jest.fn(async () => state),
    claimGuideSide: jest.fn(async (_id, _generation, side: 'viewMessage' | 'controlDelivery') => state[side].state === 'reserved'),
    finishGuideSide: jest.fn(async (_id, _generation, side: 'viewMessage' | 'controlDelivery', _op, next) => { state[side] = next; return true }),
    claimGuideLink: jest.fn(async () => true)
  }
  const transport = {
    create: jest.fn(async (_thread, op, body) => {
      sides.push(op)
      const ownerPage = op === 'view' ? '/view' : '/discord-sheet'
      expect(body.components[0].components.at(-1).url).toBe('https://example.com/user/character/char' + ownerPage)
      expect(JSON.stringify(body)).not.toContain('秘密')
      if (op === 'view' && !viewSucceeds) return { state: 'uncertain', opId: op }
      return { state: 'delivered', opId: op, messageId: op === 'view' ? '201' : '202' }
    }),
    publish: jest.fn(async () => ({ state: 'delivered', messageId: '201' }))
  }
  const worker = new SplitGuideWorker(repo as never, transport as never, { get: () => 'https://example.com' } as never, {} as never, {} as never, {} as never)
  await worker.deliver('char', 'owner')
  await worker.deliver('char', 'owner')
  expect(sides).toEqual(['view', 'control'])
  expect(state.controlDelivery).toMatchObject({ state: 'delivered', messageId: '202' })
  expect(state.viewMessage.state).toBe(viewSucceeds ? 'delivered' : 'uncertain')
  expect(transport.publish.mock.calls.length > 0).toBe(viewSucceeds)
  expect(JSON.stringify(transport.create.mock.calls[1]).includes('/100/101/201')).toBe(viewSucceeds)
})
