/** @jest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DiscordSheetPreview } from './DiscordSheetPreview'

jest.mock('../discord-sheet.actions', () => ({ saveDiscordSheetDraft: jest.fn(), createDiscordSheetPreview: jest.fn(), applyDiscordSheet: jest.fn() }))
import { createDiscordSheetPreview, applyDiscordSheet } from '../discord-sheet.actions'
const create = jest.mocked(createDiscordSheetPreview)
const fetchMock = jest.fn()
const original = global.fetch
const response = (status: number, data: unknown) => ({ ok: status < 400, status, json: async () => ({ data }) })
beforeEach(() => { create.mockReset(); fetchMock.mockReset(); global.fetch = fetchMock; sessionStorage.clear(); history.replaceState(null, '', '/') })
afterEach(() => { cleanup(); global.fetch = original })
const mount = () => render(<MantineProvider><DiscordSheetPreview characterId="one" revision={3} canCreate /></MantineProvider>)

it.each([['3', '2'], ['33', '22']])('承認画面に画像とパネルの送信先%sと判定結果の親%sを区別して表示する', async (threadId, parentId) => {
  history.replaceState(null, '', '/?requestId=confirmed-target')
  fetchMock.mockResolvedValueOnce(response(200, { state: 'ready', snapshotId: 'snap' })).mockResolvedValueOnce(response(200, {
    snapshotNumber: 1, threadId, parentId, sourceToken: 'token', settingsRevision: 3,
    pages: [{ page: 1 }], panel: { resources: [], pinned: [], groups: [] } }))
  mount()
  expect(await screen.findByText('画像と操作パネルの送信先スレッド ' + threadId)).toBeTruthy()
  expect(screen.getByText('判定結果の送信先（親チャンネル） ' + parentId)).toBeTruthy()
})

it('再紐付け中は私有画像だけを確認でき、同じスレッドに戻っても旧世代の承認を表示しない', async () => {
  history.replaceState(null, '', '/?requestId=preview-A')
  fetchMock.mockResolvedValueOnce(response(200, { state: 'ready', snapshotId: 'snap-A' })).mockResolvedValueOnce(response(200, {
    snapshotNumber: 1, bindingGeneration: 4, threadId: '123', parentId: '456', sourceToken: 'old', settingsRevision: 3,
    pages: [{ page: 1 }], panel: { resources: [], pinned: [], groups: [] } }))
  const view = (generation: number, rebinding: boolean) => <MantineProvider><DiscordSheetPreview characterId="one" revision={3}
    bindingGeneration={generation} rebinding={rebinding} canCreate={!rebinding} /></MantineProvider>
  const screenState = render(view(4, false))
  const image = await screen.findByRole('img', { name: 'S1 1ページ目' })
  fireEvent.load(image)
  expect((screen.getByRole('button', { name: 'この内容をDiscordに反映' }) as HTMLButtonElement).disabled).toBe(false)
  screenState.rerender(view(4, true))
  expect(screen.getByRole('img')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'この内容をDiscordに反映' }) as HTMLButtonElement).disabled).toBe(true)
  screenState.rerender(view(6, false))
  expect(screen.queryByRole('button', { name: 'この内容をDiscordに反映' })).toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
  expect((screen.getByRole('button', { name: 'プレビューを作成' }) as HTMLButtonElement).disabled).toBe(false)
})

it('新規受付の応答が失われても同一IDと同一版で再送し、所有者用PNGと固定された操作を表示する', async () => {
  create.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(202)
  fetchMock.mockResolvedValueOnce(response(200, { state: 'ready', snapshotId: 'snap' }))
    .mockResolvedValueOnce(response(200, { state: 'ready', snapshotNumber: 8, threadId: '123', parentId: '456',
      settingsRevision: 3, sourceToken: 'token', pages: [{ page: 1 }, { page: 2 }], panel: { resources: [], pinned: ['剣'], groups: [] }, requiresPdfBackgroundConfirmation: true }))
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを作成' }))
  fireEvent.click(await screen.findByRole('button', { name: '同じ要求で再試行' }))
  const first = create.mock.calls[0][1]
  expect(first.requestId).toMatch(/^[a-f0-9-]{14}7[a-f0-9]{3}-[89ab]/)
  expect(first.settingsRevision).toBe(3)
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  const img = await screen.findByRole('img', { name: 'S8 1ページ目' })
  expect(img.getAttribute('src')).toBe('/sheet-api/one/previews/snap/pages/1')
  expect(screen.getByText('剣')).toBeTruthy()
  const approval = screen.getByRole('button', { name: 'この内容をDiscordに反映' }) as HTMLButtonElement
  const pdf = screen.getByRole('checkbox', { name: /PDF原本/ })
  expect(approval.disabled).toBe(true)
  fireEvent.load(img)
  fireEvent.click(pdf)
  expect(approval.disabled).toBe(true)
  fireEvent.load(screen.getByRole('img', { name: 'S8 2ページ目' }))
  expect(approval.disabled).toBe(false)
  jest.mocked(applyDiscordSheet).mockResolvedValueOnce(202)
  fetchMock.mockResolvedValueOnce(response(200, { kind: 'apply', state: 'delivered' }))
  fireEvent.click(approval)
  expect(await screen.findByText('Discordへの反映を確認しました。')).toBeTruthy()
  expect(applyDiscordSheet).toHaveBeenCalledWith('one', { snapshotId: 'snap', sourceToken: 'token', settingsRevision: 3, requestId: expect.any(String) })
})
it('再読込では指定した要求を照会し、失効後に別の要求を自動作成しない', async () => {
  const id = '019b0000-abcd-7000-8000-000000000001'
  history.replaceState(null, '', '?requestId=' + id)
  fetchMock.mockResolvedValueOnce(response(410, {}))
  mount()
  expect(await screen.findByText(/このプレビューは失効/)).toBeTruthy()
  await waitFor(() => expect(fetchMock.mock.calls.map(c => c[0])).toEqual(['/sheet-api/one/requests/' + id]))
})

it('受付応答を失ったタブを再読込しても別タブの要求を承認せず、自分の要求IDと設定版で再試行する', async () => {
  create.mockRejectedValueOnce(new Error('response lost')).mockResolvedValue(202)
  const tabA = mount()
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを作成' }))
  await screen.findByRole('button', { name: '同じ要求で再試行' })
  const [, first] = create.mock.calls[0]
  const tabAStorage = Object.entries(sessionStorage)
  tabA.unmount()

  sessionStorage.clear()
  history.replaceState(null, '', '/')
  const tabB = mount()
  fetchMock.mockResolvedValueOnce(response(200, { state: 'ready', snapshotId: 'preview-B' }))
    .mockResolvedValueOnce(response(200, { snapshotNumber: 2, sourceToken: 'token-B', pages: [{ page: 1 }],
      panel: { resources: [], pinned: [], groups: [] } }))
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを作成' }))
  await screen.findByRole('img', { name: 'S2 1ページ目' })
  const [, second] = create.mock.calls[1]
  expect(second.requestId).not.toBe(first.requestId)
  const tabBUrl = window.location.href
  tabB.unmount()

  sessionStorage.clear()
  for (const [key, value] of tabAStorage) sessionStorage.setItem(key, value)
  history.replaceState(null, '', '/')
  fetchMock.mockClear().mockResolvedValueOnce(response(410, {}))
  create.mockResolvedValueOnce(410)
  const reopenedA = mount()
  const retry = await screen.findByRole('button', { name: '同じ要求で再試行' })
  expect(create).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: 'この内容をDiscordに反映' })).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByText('このプレビューは失効しました。')).toBeTruthy()
  expect(create.mock.calls[2]).toEqual(['one', first])
  expect(screen.queryByRole('img')).toBeNull()
  expect(fetchMock).not.toHaveBeenCalled()
  reopenedA.unmount()

  sessionStorage.clear()
  history.replaceState(null, '', tabBUrl)
  fetchMock.mockReset().mockResolvedValueOnce(response(200, { state: 'ready', snapshotId: 'preview-B' }))
    .mockResolvedValueOnce(response(200, { snapshotNumber: 2, sourceToken: 'token-B', pages: [{ page: 1 }],
      panel: { resources: [], pinned: [], groups: [] } }))
  mount()
  expect((await screen.findByRole('img', { name: 'S2 1ページ目' })).getAttribute('src')).toContain('/preview-B/pages/1')
  expect(fetchMock.mock.calls[0][0]).toBe('/sheet-api/one/requests/' + second.requestId)
  expect(create).toHaveBeenCalledTimes(3)
})


it('同じタブでS2を開いても、S1の配信結果はS1の要求として追跡できる', async () => {
  create.mockResolvedValue(202)
  let acceptedId: string | undefined
  jest.mocked(applyDiscordSheet).mockImplementation(async (_characterId, intent) => { acceptedId = intent.requestId; return 202 })
  let number = 1
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/previews/snap-' + number)) return response(200, { snapshotNumber: number, threadId: '3', parentId: '2',
      settingsRevision: 3, sourceToken: 'token-' + number, pages: [{ page: 1 }], panel: { resources: [], pinned: [], groups: [] } })
    if (acceptedId && url.endsWith('/' + acceptedId)) {
      return response(200, { kind: 'apply', state: 'delivered', snapshotId: 'snap-1' })
    }
    return response(200, { state: 'ready', snapshotId: 'snap-' + number })
  })
  const view = mount()
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを作成' }))
  fireEvent.load(await screen.findByRole('img', { name: 'S1 1ページ目' }))
  fireEvent.click(screen.getByRole('button', { name: 'この内容をDiscordに反映' }))
  await screen.findByText('Discordへの反映を確認しました。')
  number = 2
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを作成' }))
  await screen.findByRole('img', { name: 'S2 1ページ目' })
  const assertStatus = () => expect(within(screen.getByRole('region', { name: '別のプレビューの反映状況' })).getByText('Discordへの反映を確認しました。')).toBeTruthy()
  assertStatus()
  view.unmount()
  mount()
  await screen.findByRole('img', { name: 'S2 1ページ目' })
  await screen.findByText('Discordへの反映を確認しました。')
  assertStatus()
})

it('承認画像の復元を待つ理由を示し、同じ要求の配信が完了すると保留表示を解除する', async () => {
  history.replaceState(null, '', '/?applyId=apply-s2')
  fetchMock.mockResolvedValueOnce(response(200, { kind: 'apply', state: 'accepted', snapshotId: 's2', viewReason: 'preview-image-unavailable' }))
    .mockResolvedValue(response(200, { kind: 'apply', state: 'delivered', snapshotId: 's2' }))
  mount()
  expect(await screen.findByText(/承認時の画像を確認できない/)).toBeTruthy()
  expect(screen.queryByText('Discordへの反映を確認しました。')).toBeNull()
  expect(await screen.findByText('Discordへの反映を確認しました。', {}, { timeout: 4500 })).toBeTruthy()
  expect(screen.queryByText(/承認時の画像を確認できない/)).toBeNull()
  expect(fetchMock.mock.calls.every(([url]) => url === '/sheet-api/one/requests/apply-s2')).toBe(true)
})

it('停止要求の完了を反映成功として表示しない', async () => {
  history.replaceState(null, '', '/?applyId=withdraw-id')
  fetchMock.mockResolvedValue(response(200, { kind: 'withdraw', state: 'delivered' }))
  mount()
  expect(await screen.findByText('掲載要求を確認できません。')).toBeTruthy()
  expect(screen.queryByText('Discordへの反映を確認しました。')).toBeNull()
})
