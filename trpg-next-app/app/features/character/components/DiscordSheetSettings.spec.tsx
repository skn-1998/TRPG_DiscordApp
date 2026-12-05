/** @jest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DiscordSheetSettings } from './DiscordSheetSettings'

jest.mock('../discord-sheet.actions', () => ({ saveDiscordSheetDraft: jest.fn(), createDiscordSheetPreview: jest.fn(), withdrawDiscordSheet: jest.fn(), repairDiscordSheet: jest.fn(), rebindDiscordSheet: jest.fn() }))
import { saveDiscordSheetDraft, createDiscordSheetPreview, withdrawDiscordSheet, repairDiscordSheet, rebindDiscordSheet } from '../discord-sheet.actions'
const save = jest.mocked(saveDiscordSheetDraft)
const fetchMock = jest.fn()
const original = global.fetch
beforeEach(() => {
  save.mockReset(); fetchMock.mockReset(); jest.mocked(withdrawDiscordSheet).mockReset()
  global.fetch = fetchMock
  window.history.replaceState(null, '', '/')
})
afterEach(() => { cleanup(); global.fetch = original })

it('所有者画面の候補だけを元世代で確定し、403保留では同じ切替を再開する', async () => {
  const target = { guildId: '1', parentId: '2', threadId: '33' }, candidateRef = 'ref'
  const state = { threadId: '3', bindingGeneration: 4, settingsRevision: 2, draftSettings: null, publicationState: 'guide',
    rebindCandidate: { target, candidateRef, generation: 4 } }
  const pending = { ...state, pendingRebind: { target, candidateRef, generation: 4, view: 'blocked', control: 'confirmed' } }
  jest.mocked(rebindDiscordSheet).mockResolvedValue(202)
  fetchMock.mockResolvedValueOnce(response(200, pending)).mockResolvedValueOnce(response(200, { ...state, threadId: '33', bindingGeneration: 5,
    rebindCandidate: null, lastRebindResult: { generation: 4, candidateRef, target, outcome: 'switched' } }))
  render(<MantineProvider><DiscordSheetSettings initial={state} characterId="one" characterName="ルカ" layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'スレッド 33 に切り替える' }))
  await waitFor(() => expect(rebindDiscordSheet).toHaveBeenCalledWith('one', { expectedBindingGeneration: 4, candidateRef }))
  fireEvent.click(await screen.findByRole('button', { name: '元のスレッドの停止を再開' }))
  await waitFor(() => expect(rebindDiscordSheet).toHaveBeenCalledWith('one', { expectedBindingGeneration: 4 }))
  expect(await screen.findByText('スレッド 33 に切り替えました。画像を掲載するには新しいプレビューを確認してください。')).toBeTruthy()
})

function mount() {
  return render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ" threadId="123"
    initial={{ settingsRevision: 2, draftSettings: null, publicationState: 'unpublished' }}
    layouts={[{ id: 'battle', name: '戦闘用' }]} images={[{ ref: { uid: 'hp' }, label: '体力' }]}
    palette={[{ key: 'attack', fieldRef: { uid: 'attack' }, kind: 'roll', label: '剣判定' }]} /></MantineProvider>)
}
const response = (status: number, data: unknown) => ({ ok: status < 400, status, json: async () => ({ data }) })

it('承認画像の破損では旧掲載版と停止操作を維持し、元画像の復元と新プレビューの確認を案内する', () => {
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ threadId: '123', settingsRevision: 2, expectedPublicationVersion: 4, draftSettings: null, publicationState: 'applying',
      publishedImage: { snapshotNumber: 1, createdAt: '2026-01-01T00:00:00Z' },
      viewMessage: { state: 'blocked', reason: 'preview-image-unavailable' }, controlDelivery: { state: 'delivered' } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(screen.getByText(/公開中のシート画像 S1/)).toBeTruthy()
  expect(screen.getByText(/承認時の画像を確認できない.*元の画像.*新しいプレビュー/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Discord掲載を停止' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'シート画像を再作成' })).toBeNull()
})

it('権限不足で編集できない画像と掲載済みパネルを分けて表示する', () => {
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ threadId: '123', settingsRevision: 2, draftSettings: null, publicationState: 'applying',
      viewMessage: { state: 'blocked', reason: 'discord-403' }, controlDelivery: { state: 'delivered' } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(screen.getByText(/シート画像\s+権限不足/)).toBeTruthy()
  expect(screen.getByText(/操作パネル\s+投稿済み/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'シート画像を再作成' })).toBeNull()
})

it('所有者が既存投稿を照会すると確定欠落側にだけ削除済みと表示する', async () => {
  const state = { threadId: '123', settingsRevision: 2, expectedPublicationVersion: 3, draftSettings: null, publicationState: 'guide' }
  fetchMock.mockResolvedValueOnce(response(200, { ...state, expectedPublicationVersion: 4, viewMessage: { state: 'missing', missingGeneration: 4 },
    controlDelivery: { state: 'delivered', messageId: '17' }, observations: { control: 'present' } }))
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ ...state, viewMessage: { state: 'delivered', messageId: '16' }, controlDelivery: { state: 'delivered', messageId: '17' } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Discordの既存投稿を確認' }))
  expect(await screen.findByText(/シート画像\s+削除済み/)).toBeTruthy()
  expect(screen.getByText(/操作パネル.*Discordで確認済み/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/sheet-api/one/messages', expect.objectContaining({ cache: 'no-store' }))
})

it('反映中に欠落した場合は掲載済みの旧内容で再作成する操作を提示しない', () => {
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ threadId: '123', settingsRevision: 2, draftSettings: null, publicationState: 'awaitingRepair', activeSettingsRevision: 1,
      requiresPreviewApproval: true, viewMessage: { state: 'missing', missingGeneration: 4 }, controlDelivery: { state: 'delivered' } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(screen.queryByRole('button', { name: 'シート画像を再作成' })).toBeNull()
  expect(screen.getByText(/プレビューを確認して.*再作成/)).toBeTruthy()
})

it('再作成済みのパネルを保持して画像のリンク編集が権限回復を待つことを示す', async () => {
  fetchMock.mockResolvedValue(response(200, { kind: 'repair', state: 'accepted',
    peerLink: { target: 'view', state: 'blocked', reason: 'discord-403' } }))
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ threadId: '3', settingsRevision: 2, draftSettings: null, publicationState: 'awaitingRepair',
      repair: { requestId: 'repair-link', target: 'control' } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(await screen.findByText('操作パネルは再作成済みです。シート画像内のリンクは、Discordの編集権限が戻ると更新します。')).toBeTruthy()
  expect(screen.queryByText('指定した投稿の修復・照合が完了しました。')).toBeNull()
})

it('既知IDへの編集は元の投稿を示し、作成先が不明な側だけに候補IDを入力できる', async () => {
  jest.mocked(repairDiscordSheet).mockResolvedValueOnce(202)
  fetchMock.mockResolvedValueOnce(response(200, { kind: 'repair', state: 'delivered' }))
    .mockResolvedValueOnce(response(200, { settingsRevision: 2, publicationState: 'awaitingRepair', draftSettings: null,
      viewMessage: { state: 'delivered', messageId: '101' }, controlDelivery: { state: 'uncertain' } }))
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ threadId: '3', settingsRevision: 2, draftSettings: null, publicationState: 'awaitingRepair',
      viewMessage: { state: 'uncertain', messageId: '101' }, controlDelivery: { state: 'uncertain' } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(screen.queryByLabelText('シート画像の候補メッセージID（任意）')).toBeNull()
  expect(screen.getByText(/シート画像の照合先.*投稿 101/)).toBeTruthy()
  expect(screen.getByLabelText('操作パネルの候補メッセージID（任意）')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'シート画像を照合' }))
  await waitFor(() => expect(repairDiscordSheet).toHaveBeenCalledWith('one', { target: 'view', requestId: expect.any(String) }))
  await screen.findByText('指定した投稿の修復・照合が完了しました。')
  expect(screen.queryByRole('button', { name: 'シート画像を照合' })).toBeNull()
  expect(screen.getByRole('button', { name: '操作パネルを照合' })).toBeTruthy()
  window.history.replaceState(null, '', '/')
})

it('削除済みの操作パネルだけを表示中の世代で修復する', async () => {
  const repair = jest.mocked(repairDiscordSheet)
  repair.mockResolvedValueOnce(202)
  fetchMock.mockResolvedValueOnce(response(200, { kind: 'repair', state: 'delivered' }))
    .mockResolvedValueOnce(response(200, { settingsRevision: 2, publicationState: 'published', draftSettings: null,
      viewMessage: { state: 'delivered' }, controlDelivery: { state: 'delivered', messageId: '201' } }))
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ threadId: '123', activeSettingsRevision: 1, settingsRevision: 2, draftSettings: null, publicationState: 'awaitingRepair',
      viewMessage: { state: 'delivered' }, controlDelivery: { state: 'missing', missingGeneration: 7 } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(screen.queryByRole('button', { name: 'シート画像を再作成' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '操作パネルを再作成' }))
  await waitFor(() => expect(repair).toHaveBeenCalledWith('one', { target: 'control', missingGeneration: 7, requestId: expect.any(String) }))
  expect(await screen.findByText('指定した投稿の修復・照合が完了しました。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '操作パネルを再作成' })).toBeNull()
  window.history.replaceState(null, '', '/')
})

it('再掲載した同じタブで現在の掲載版を読み直し、旧停止要求のURLが残っていても新しい掲載を停止できる', async () => {
  const base = '/sheet-api/one'
  window.history.replaceState(null, '', '?applyId=apply-s2&withdrawId=stop-s1')
  const initial = { threadId: '123', settingsRevision: 2, expectedPublicationVersion: 8, draftSettings: null, publicationState: 'applying',
    publishedImage: { snapshotNumber: 1, createdAt: '2026-01-01T00:00:00Z' } }
  const current = { ...initial, expectedPublicationVersion: 9, publicationState: 'published',
    publishedImage: { ...initial.publishedImage, snapshotNumber: 2 } }
  fetchMock.mockImplementation(async (url: string) => {
    if (url === base) return response(200, current)
    if (url.endsWith('/apply-s2')) return response(200, { kind: 'apply', state: 'delivered', snapshotId: 's2' })
    if (url.endsWith('/stop-s1')) return response(200, { kind: 'withdraw', state: 'delivered' })
    return response(200, { kind: 'withdraw', state: 'accepted' })
  })
  jest.mocked(withdrawDiscordSheet).mockResolvedValueOnce(202)
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ" initial={initial}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(await screen.findByText(/公開中のシート画像 S2/)).toBeTruthy()
  expect(screen.queryByText(/公開中のシート画像 S1/)).toBeNull()
  expect(screen.queryByText('両投稿の掲載停止を確認しました。')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Discord掲載を停止' }))
  fireEvent.click(await screen.findByRole('button', { name: 'このスレッドの掲載を停止する' }))
  await waitFor(() => expect(withdrawDiscordSheet).toHaveBeenCalledWith('one', { requestId: expect.any(String), expectedPublicationVersion: 9 }))
  await screen.findByText('画像と操作パネルの停止を確認中です。')
  window.history.replaceState(null, '', '/')
})

it('以前の停止URLを再読込しても現在進行中の停止要求を追跡する', async () => {
  window.history.replaceState(null, '', '?withdrawId=old-stop')
  fetchMock.mockImplementation(async (url: string) => response(200, url.endsWith('/current-stop')
    ? { kind: 'withdraw', state: 'accepted', view: 'confirmed', control: 'uncertain' } : { kind: 'withdraw', state: 'delivered' }))
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ" initial={{
    settingsRevision: 1, draftSettings: null, publicationState: 'withdrawing',
    withdrawal: { requestId: 'current-stop', view: 'confirmed', control: 'uncertain' } }} layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(await screen.findByText('操作パネルの停止を確認できていません。')).toBeTruthy()
  expect(fetchMock.mock.calls.every(([url]) => url.endsWith('/current-stop'))).toBe(true)
  window.history.replaceState(null, '', '/')
})

it('所有者がスレッドを確認して停止し、両投稿の停止確認を表示する', async () => {
  const withdraw = jest.mocked(withdrawDiscordSheet)
  withdraw.mockResolvedValueOnce(202)
  fetchMock.mockResolvedValueOnce(response(200, { threadId: '123', expectedPublicationVersion: 9, publicationState: 'published' }))
    .mockResolvedValueOnce(response(200, { kind: 'withdraw', state: 'delivered' }))
    .mockResolvedValueOnce(response(200, { threadId: '123', settingsRevision: 0, expectedPublicationVersion: 11,
      publicationState: 'withdrawn', draftSettings: null }))
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ"
    initial={{ threadId: '123', expectedPublicationVersion: 8, settingsRevision: 0, draftSettings: null, publicationState: 'published',
      publishedImage: { snapshotNumber: 1, createdAt: '2026-01-01T00:00:00Z' } }}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Discord掲載を停止' }))
  const confirm = await screen.findByRole('button', { name: 'このスレッドの掲載を停止する' })
  expect(withdraw).not.toHaveBeenCalled()
  fireEvent.click(confirm)
  await waitFor(() => expect(withdraw).toHaveBeenCalledWith('one', { requestId: expect.any(String), expectedPublicationVersion: 9 }))
  expect(await screen.findByText('掲載は停止済みです。')).toBeTruthy()
  expect(screen.queryByText(/公開中のシート画像 S1/)).toBeNull()
  window.history.replaceState(null, '', '/')
})

it('選択した画像・判定だけを正しい版で下書き保存し、明示操作前にはプレビューを作らない', async () => {
  save.mockResolvedValueOnce({ status: 200, revision: 3 })
  mount()
  fireEvent.click(screen.getByRole('checkbox', { name: '体力' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '剣判定' }))
  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(createDiscordSheetPreview).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledWith('one', 2, {
    layoutId: 'battle', imageOutputRefs: [{ uid: 'hp' }], panelPaletteRefs: [{ key: 'attack', fieldRef: { uid: 'attack' } }], pinnedRollRefs: null
  })
  expect(await screen.findByText('下書きを保存しました。')).toBeTruthy()
})

it('下書きの409から他のタブの設定を再取得し、自動上書きを行わない', async () => {
  save.mockResolvedValueOnce({ status: 409 })
  fetchMock.mockResolvedValueOnce(response(200, {
    settingsRevision: 4, draftSettings: { layoutId: 'battle', imageOutputRefs: [{ uid: 'hp' }], panelPaletteRefs: [] }
  }))
  mount()
  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  await waitFor(() => expect((screen.getByRole('checkbox', { name: '体力' }) as HTMLInputElement).checked).toBe(true))
  expect(save).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/sheet-api/one'])
})

it('現在公開中の画像番号・作成日時と更新が必要な理由を所有者に示す', () => {
  const state = { settingsRevision: 3, draftSettings: null, publicationState: 'published',
    publishedImage: { snapshotNumber: 8, createdAt: '2026-12-05T00:00:00.000Z' }, imageFreshnessReason: 'image-source-changed' }
  render(<MantineProvider><DiscordSheetSettings characterId="one" characterName="ルカ" initial={state}
    layouts={[]} images={[]} palette={[]} /></MantineProvider>)
  expect(screen.getByText(/公開中のシート画像 S8/)).toBeTruthy()
  expect(document.querySelector('time')?.dateTime).toBe(state.publishedImage.createdAt)
  expect(screen.getByText(/画像作成後に表示内容が変更されています/)).toBeTruthy()
})
