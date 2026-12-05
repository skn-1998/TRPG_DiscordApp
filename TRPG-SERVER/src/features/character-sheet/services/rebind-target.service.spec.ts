jest.unmock('discord.js')
import { ChannelType, PermissionFlagsBits } from 'discord.js'
import { RebindTargetService } from './rebind-target.service'

it('同名スレッドをそれぞれのIDで取得し、もう一方の親を指定した候補を拒否する', async () => {
  const permissions = new Set([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessagesInThreads])
  const fetchParent = jest.fn().mockResolvedValue({ permissionsFor: () => permissions })
  const guild = { channels: { fetch: fetchParent }, members: { fetch: async () => ({ id: 'owner' }) }, roles: { fetch: async () => [] } }
  const thread = { name: '同名の卓', type: ChannelType.PublicThread, guildId: '1', guild, ownerId: 'owner', isThread: () => true }
  const namedThreads = new Map([
    ['3', { ...thread, id: '3', parentId: '2' }],
    ['33', { ...thread, id: '33', parentId: '22' }]
  ])
  const fetchThread = jest.fn(async (id: string) => namedThreads.get(id))
  const getClient = () => ({ user: { id: 'bot' }, isReady: () => true, channels: { fetch: fetchThread } })
  const access = new RebindTargetService({ getClient } as never)
  const a = { guildId: '1', threadId: '3', parentId: '2' }, b = { guildId: '1', threadId: '33', parentId: '22' }

  await expect(access.check(a, 'owner')).resolves.toBe('eligible')
  await expect(access.check(b, 'owner')).resolves.toBe('eligible')
  await expect(access.check({ ...b, parentId: a.parentId }, 'owner')).resolves.toBe('ineligible')
  expect(fetchThread.mock.calls).toEqual([['3', { force: true }], ['33', { force: true }], ['33', { force: true }]])
  expect(fetchParent.mock.calls).toEqual([['2', { force: true }], ['22', { force: true }]])
})

it('履歴の欠落証明には対象スレッド・現在のBot権限・privateスレッドへの所属が必要', async () => {
  const target = { guildId: '100', threadId: '200', parentId: '300' }
  const permissions = new Set<bigint>([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])
  const fetchMember = jest.fn().mockResolvedValue({ id: 'bot' })
  const fetchRole = jest.fn().mockResolvedValue([])
  const fetchThreadMember = jest.fn().mockResolvedValue({ id: 'bot' })
  const thread = { isThread: () => true, type: ChannelType.PrivateThread, guildId: '100', parentId: '300',
    members: { fetch: fetchThreadMember }, guild: { members: { fetch: fetchMember }, roles: { fetch: fetchRole },
      channels: { fetch: async () => ({ permissionsFor: () => permissions }) } } }
  const getClient = () => ({ user: { id: 'bot' }, isReady: () => true, channels: { fetch: async () => thread } })
  const access = new RebindTargetService({ getClient } as never)
  expect(await access.canReadHistory(target)).toBe(true)
  expect(fetchMember).toHaveBeenCalledWith({ user: 'bot', force: true })
  expect(fetchRole).toHaveBeenCalledTimes(1)
  expect(fetchThreadMember).toHaveBeenCalledWith({ member: 'bot', force: true })
  fetchThreadMember.mockRejectedValueOnce(new Error('member not found'))
  expect(await access.canReadHistory(target)).toBe(false)
  permissions.delete(PermissionFlagsBits.ReadMessageHistory)
  expect(await access.canReadHistory(target)).toBe(false)
  permissions.add(PermissionFlagsBits.ReadMessageHistory)
  expect(await access.canReadHistory({ ...target, guildId: '999' })).toBe(false)
})
