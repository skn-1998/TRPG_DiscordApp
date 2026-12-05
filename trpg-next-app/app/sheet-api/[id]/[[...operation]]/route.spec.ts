jest.mock('../../../lib/auth-guard.server', () => ({ readJwt: jest.fn() }))
jest.mock('../../../lib/api-client.server', () => ({ apiClient: { get: jest.fn() } }))
import { apiClient } from '../../../lib/api-client.server'
import { readJwt } from '../../../lib/auth-guard.server'
import { GET } from './route'

const snapshot = '00000000-0000-4000-8000-000000000000'
const run = (operation: string[], id = 'one') => GET({} as never, { params: Promise.resolve({ id, operation }) })
beforeEach(() => { jest.clearAllMocks(); jest.mocked(readJwt).mockResolvedValue('session') })
it('許可した経路の私有PNGだけを認証付きで取得し、キャッシュを禁止する', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71])
  jest.mocked(apiClient.get).mockResolvedValue({ status: 200, data: bytes, headers: { 'content-type': 'image/png' } } as never)
  const response = await run(['previews', snapshot, 'pages', '2'])
  expect(apiClient.get).toHaveBeenCalledWith('/characters/one/discord-sheet/previews/' + snapshot + '/pages/2', expect.objectContaining({ maxRedirects: 0 }))
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
})
it('投稿照会は現在のキャラクターの所有者用経路へ渡す', async () => {
  jest.mocked(apiClient.get).mockResolvedValue({ status: 200, data: new ArrayBuffer(0), headers: {} } as never)
  expect((await run(['messages'])).status).toBe(200)
  expect(apiClient.get).toHaveBeenCalledWith('/characters/one/discord-sheet/messages', expect.objectContaining({ maxRedirects: 0 }))
  expect((await run(['messages', '17'])).status).toBe(404)
  expect(apiClient.get).toHaveBeenCalledTimes(1)
})
it('未認証・許可外のパス・不正なページ番号は上流へ届かない', async () => {
  expect((await run(['previews', snapshot, 'pages', '7'])).status).toBe(404)
  expect((await run(['apply'])).status).toBe(404)
  expect((await run([], '..')).status).toBe(404)
  jest.mocked(readJwt).mockResolvedValue(undefined)
  expect((await run(['requests', snapshot])).status).toBe(401)
  expect(apiClient.get).not.toHaveBeenCalled()
})
