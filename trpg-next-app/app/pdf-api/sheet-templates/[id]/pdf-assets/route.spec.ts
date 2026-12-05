jest.mock('server-only', () => ({}))
jest.mock('../../../../lib/auth-guard.server', () => ({ readJwt: jest.fn() }))
jest.mock('../../../../lib/pdf-layout-api.server', () => ({ sendPdfAsset: jest.fn() }))

import { readJwt } from '../../../../lib/auth-guard.server'
import { sendPdfAsset } from '../../../../lib/pdf-layout-api.server'
import { POST } from './route'

const mockedReadJwt = jest.mocked(readJwt)
const mockedSendPdfAsset = jest.mocked(sendPdfAsset)
const context = { params: Promise.resolve({ id: 'template-1' }) }

beforeEach(() => { mockedReadJwt.mockResolvedValue('jwt-token') })

function multipart(headers: Record<string, string> = {}): Request {
  const form = new FormData()
  form.set('requestId', 'request-1')
  form.set('file', new File(['%PDF-1.7\nfixture'], 'sheet.pdf', { type: 'application/pdf' }))
  return new Request('http://localhost:3100/pdf-api/sheet-templates/template-1/pdf-assets', {
    method: 'POST', body: form, headers: { origin: 'https://trpg.example.test', host: 'localhost:3100', 'x-forwarded-host': 'trpg.example.test', ...headers }
  })
}

it('未認証のmultipartは本文や上流に触らず401を返す', async () => {
  mockedReadJwt.mockResolvedValue(undefined)
  const request = multipart()
  const getReader = jest.spyOn(request.body!, 'getReader')

  const response = await POST(request, context)

  expect(response.status).toBe(401)
  expect(getReader).not.toHaveBeenCalled()
  expect(mockedSendPdfAsset).not.toHaveBeenCalled()
})

it('外部originのmultipartは本文や上流に触らず403を返す', async () => {
  const request = multipart({ origin: 'https://other.example.test' })
  const getReader = jest.spyOn(request.body!, 'getReader')

  const response = await POST(request, context)

  expect(response.status).toBe(403)
  expect(getReader).not.toHaveBeenCalled()
  expect(mockedSendPdfAsset).not.toHaveBeenCalled()
})

it('内部request URLと異なるforwarded hostに一致したoriginを受理する', async () => {
  mockedSendPdfAsset.mockResolvedValue({ assetId: 'asset-1' } as Awaited<ReturnType<typeof sendPdfAsset>>)

  const response = await POST(multipart(), context)

  expect(response.status).toBe(200)
  await expect(response.json()).resolves.toEqual({ error: null, asset: { assetId: 'asset-1' } })
  expect(mockedSendPdfAsset).toHaveBeenCalledTimes(1)
  const [templateId, requestId, file] = mockedSendPdfAsset.mock.calls[0]
  expect([templateId, requestId]).toEqual(['template-1', 'request-1'])
  expect(file).toBeInstanceOf(File)
  expect(await file.text()).toBe('%PDF-1.7\nfixture')
  expect(response.headers.get('cache-control')).toBe('private, no-store')
})

it('宣言容量が20MiBとmultipart余白を超える場合は読み取り前に413を返す', async () => {
  const request = multipart({ 'content-length': String(20 * 1024 * 1024 + 64 * 1024 + 1) })
  const getReader = jest.spyOn(request.body!, 'getReader')

  const response = await POST(request, context)

  expect(response.status).toBe(413)
  expect(getReader).not.toHaveBeenCalled()
  expect(mockedSendPdfAsset).not.toHaveBeenCalled()
})
