import { NextResponse } from 'next/server'
import { readJwt } from '../../../../lib/auth-guard.server'
import { sendPdfAsset } from '../../../../lib/pdf-layout-api.server'
import { extractApiErrorMessages, GENERIC_NETWORK_ERROR_MESSAGE, getResponseStatus } from '../../../../lib/api-response.util'

export const runtime = 'nodejs'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!(await readJwt())) return NextResponse.json({ error: 'ログインが必要です。' }, { status: 401 })
  const origin = request.headers.get('origin')
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? new URL(request.url).host
  // Next may construct request.url with the internal localhost/container host behind its proxy.
  try {
    if (!origin || new URL(origin).host !== host) return NextResponse.json({ error: '送信元を確認できません。' }, { status: 403 })
  } catch { return NextResponse.json({ error: '送信元を確認できません。' }, { status: 403 }) }
  const maximum = 20 * 1024 * 1024 + 64 * 1024
  if (Number(request.headers.get('content-length')) > maximum) return NextResponse.json({ error: 'PDFは20MiB以下にしてください。' }, { status: 413 })
  const reader = request.body?.getReader()
  if (!reader) return NextResponse.json({ error: 'PDFファイルを選択してください。' }, { status: 400 })
  try {
    const chunks: Uint8Array[] = []; let length = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maximum) {
        await reader.cancel()
        return NextResponse.json({ error: 'PDFは20MiB以下にしてください。' }, { status: 413 })
      }
      chunks.push(value)
    }
    const bytes = Buffer.concat(chunks)
    const form = await new Response(bytes, { headers: { 'Content-Type': request.headers.get('content-type') ?? '' } }).formData()
    const file = form.get('file'), requestId = form.get('requestId')
    if (!(file instanceof File) || file.size === 0 || file.size > 20 * 1024 * 1024 || typeof requestId !== 'string') {
      return NextResponse.json({ error: 'PDFファイルとrequestIdを確認してください。' }, { status: 400 })
    }
    const { id } = await context.params
    const asset = await sendPdfAsset(id, requestId, file)
    return NextResponse.json({ error: null, asset }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const status = getResponseStatus(error)
    return NextResponse.json({ error: status === undefined ? GENERIC_NETWORK_ERROR_MESSAGE : extractApiErrorMessages(error).join(' / ') }, { status: status ?? 502 })
  } finally { reader.releaseLock() }
}
