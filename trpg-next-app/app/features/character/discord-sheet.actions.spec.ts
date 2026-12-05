jest.mock('../../lib/auth-guard.server', () => ({ requireJwt: jest.fn() }))
jest.mock('../../lib/api-client.server', () => ({ apiClient: { put: jest.fn(), post: jest.fn() } }))
import { apiClient } from '../../lib/api-client.server'
import { requireJwt } from '../../lib/auth-guard.server'
import { saveDiscordSheetDraft, createDiscordSheetPreview } from './discord-sheet.actions'

const settings = { layoutId: 'cards', imageOutputRefs: [], panelPaletteRefs: [] }
afterEach(jest.clearAllMocks)
it('認証を確認して所有者用PUTへ元の版と選択だけを渡す', async () => {
  jest.mocked(apiClient.put).mockResolvedValue({ status: 200, data: { data: { settingsRevision: 8 } } } as never)
  await expect(saveDiscordSheetDraft('one', 7, settings)).resolves.toEqual({ status: 200, revision: 8 })
  expect(requireJwt).toHaveBeenCalled()
  expect(apiClient.put).toHaveBeenCalledWith('/characters/one/discord-sheet/draft', { baseSettingsRevision: 7, settings })
})
it('プレビュー作成のサーバー応答を保ち、不正なキャラIDを上流パスへ入れない', async () => {
  const intent = { requestId: 'one', settingsRevision: 7 }
  jest.mocked(apiClient.post).mockResolvedValue({ status: 202 } as never)
  await expect(createDiscordSheetPreview('one', intent)).resolves.toBe(202)
  await expect(createDiscordSheetPreview('../other', intent)).resolves.toBe(404)
  expect(apiClient.post).toHaveBeenCalledTimes(1)
  expect(apiClient.post).toHaveBeenCalledWith('/characters/one/discord-sheet/previews', intent)
})
