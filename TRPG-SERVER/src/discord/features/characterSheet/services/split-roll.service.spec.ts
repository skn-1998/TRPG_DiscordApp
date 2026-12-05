import { SplitRollService } from './split-roll.service'
import type { SplitRollRecord, SplitRollRepository, SplitRollRequest } from '../../../../domains/character/repositories/split-roll.repository'
import type { DiceRollLogicService } from '../../../services/dice/dice-roll-logic.service'
import type { DiceRollService } from '../../../../domains/dice-roll/dice-roll.service'
import type { SplitMessageTransport } from '../adapters/split-message.transport'

function setup() {
  const order: string[] = []
  const record = { _id: '123', characterId: 'c', parentId: 'parent', actorId: 'guest', createdAt: new Date(),
    notation: '2d6', label: '剣' } as SplitRollRecord
  const repo = { begin: jest.fn().mockResolvedValue({ kind: 'new', record }),
    saveResult: jest.fn(async () => { order.push('result') }), delivery: jest.fn(), historySaved: jest.fn(), invalid: jest.fn() }
  const dice = { executeCustomDiceRoll: jest.fn(async () => { order.push('roll'); return { success: true, total: 7, details: '2D6 ＞ 7' } }) }
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const history = { saveSplitRoll: jest.fn(async () => { order.push('history'); await hold }) }
  const send = jest.fn(async () => { order.push('parent-http'); return { state: 'delivered', messageId: '22' } })
  const transport = { prepareParentPost: jest.fn(async () => ({ send })) }
  const service = new SplitRollService(repo as unknown as SplitRollRepository, dice as unknown as DiceRollLogicService,
    history as unknown as DiceRollService, transport as unknown as SplitMessageTransport)
  const notify = jest.fn(async (text: string) => { order.push('ephemeral'); return text })
  return { order, repo, dice, history, service, send, record, notify, release, transport }
}

it('実親HTTPの後にだけDB書込みを開始し、履歴保存待ちの間に本人へ送達を返す', async () => {
  const t = setup()
  const done = t.service.execute({} as SplitRollRequest, t.notify)
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(t.order.indexOf('roll')).toBeLessThan(t.order.indexOf('parent-http'))
  expect(t.order.indexOf('parent-http')).toBeLessThan(t.order.indexOf('result'))
  expect(t.order.indexOf('parent-http')).toBeLessThan(t.order.indexOf('history'))
  expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('親チャンネル'))
  expect(t.send).toHaveBeenCalledWith('123', '2D6 ＞ 7')
  t.release()
  await done
})

it('再受信時に残る受付だけでは結果未確認を返し、再ロール・親投稿は0件', async () => {
  const t = setup()
  t.repo.begin.mockResolvedValue({ kind: 'existing', record: { ...t.record, state: 'accepted' } })
  await t.service.execute({ interactionId: '123', actorId: 'guest', characterId: 'c', parentId: 'parent' } as SplitRollRequest, t.notify)
  expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('結果未確認'))
  expect(t.dice.executeCustomDiceRoll).not.toHaveBeenCalled()
  expect(t.send).not.toHaveBeenCalled()
})

it('履歴保存と別操作の転記が止まっていても、確定429の期限後は同じ出目を親へ送り本人に結末を返す', async () => {
  const t = setup()
  const result = { total: 7, details: '2D6 ＞ 7' }
  const input = { interactionId: t.record._id } as SplitRollRequest
  const retryAt = new Date(Date.now() - 1)
  let resumeTransfer!: () => void
  const transfer = new Promise<void>(resolve => { resumeTransfer = resolve })
  Object.assign(t.repo, { transferPending: () => transfer, claimWaiting: jest.fn().mockResolvedValue(true),
    unresolved: () => [], dueDeliveries: async function* () { yield { ...t.record, state: 'rolled', result, delivery: 'waiting', attempts: 1, retryAt } } })
  t.send.mockImplementationOnce(async () => ({ state: 'waiting', retryAt }) as never)
  const running = t.service.execute(input, t.notify)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('送信を待っています'))
    t.service.onApplicationBootstrap()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(t.send).toHaveBeenCalledTimes(2)
    expect(t.send.mock.calls[0]).toEqual(t.send.mock.calls[1])
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('送りました'))
    expect(t.history.saveSplitRoll).toHaveBeenCalledTimes(1)
  } finally { resumeTransfer(); t.release(); await running; await t.service.onModuleDestroy() }
})


it('親へ送る前に制限照会が失敗しても出目を保存し、本人には履歴を待たず未達と出目を返す', async () => {
  const t = setup()
  t.transport.prepareParentPost.mockRejectedValueOnce(new Error('unavailable'))
  t.dice.executeCustomDiceRoll.mockResolvedValueOnce({ success: true, total: 7, details: '' })
  const done = t.service.execute({} as SplitRollRequest, t.notify)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(t.send).not.toHaveBeenCalled()
    expect(t.repo.delivery).toHaveBeenCalledWith('123', 'failed', 0, undefined, undefined)
    expect(t.repo.saveResult).toHaveBeenCalledWith('123', { total: 7, details: '' })
    expect(t.notify).toHaveBeenCalledWith(expect.stringMatching(/送れませんでした。[\s\S]*7/))
  } finally { t.release(); await done }
})


it.each([899999, 900000, 900001])('初回の親送信は制限照会完了時の経過時間 %i ms で判定し、同じ出目を保存する', async age => {
  const t = setup(), start = t.record.createdAt.getTime()
  const now = jest.spyOn(Date, 'now').mockReturnValue(start + 899998)
  t.transport.prepareParentPost.mockImplementationOnce(async () => {
    now.mockReturnValue(start + age)
    return { send: t.send }
  })
  t.release()
  try {
    await t.service.execute({ interactionId: '123' } as SplitRollRequest, t.notify)
    const inTime = age < 900000
    expect(t.send).toHaveBeenCalledTimes(inTime ? 1 : 0)
    expect(t.repo.delivery).toHaveBeenCalledWith('123', inTime ? 'delivered' : 'failed', inTime ? 1 : 0, inTime ? '22' : undefined, undefined)
    expect(t.notify).toHaveBeenCalledTimes(inTime ? 1 : 0)
    expect(t.repo.saveResult).toHaveBeenCalledWith('123', { total: 7, details: '2D6 ＞ 7' })
    expect(t.history.saveSplitRoll).toHaveBeenCalledTimes(1)
    expect(t.dice.executeCustomDiceRoll).toHaveBeenCalledTimes(1)
  } finally { now.mockRestore() }
})

it('親への再試行を確保している間に15分へ達したらHTTPを開始せず未達で終える', async () => {
  const t = setup()
  const start = t.record.createdAt.getTime()
  const now = jest.spyOn(Date, 'now').mockReturnValue(start + 899999)
  const receipt = { ...t.record, state: 'rolled', result: { total: 7, details: '2D6 ＞ 7' }, historySaved: true,
    delivery: 'waiting', attempts: 1, retryAt: new Date(start + 1) }
  Object.assign(t.repo, { transferPending: jest.fn(), unresolved: () => [], dueDeliveries: async function* () { yield receipt },
    claimWaiting: async () => { now.mockReturnValue(start + 900000); return true } })
  try {
    t.service.onApplicationBootstrap()
    await t.service.onModuleDestroy()
    expect(t.send).not.toHaveBeenCalled()
    expect(t.repo.delivery).toHaveBeenCalledWith('123', 'failed', 1, undefined, undefined)
  } finally { now.mockRestore() }
})
