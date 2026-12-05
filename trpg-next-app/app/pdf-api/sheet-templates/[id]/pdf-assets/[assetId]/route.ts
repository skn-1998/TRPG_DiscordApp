import { NextResponse } from 'next/server'
import { readJwt } from '../../../../../lib/auth-guard.server'
import { readPdfBytes } from '../../../../../lib/pdf-layout-api.server'
import { getResponseStatus } from '../../../../../lib/api-response.util'

export const runtime = 'nodejs'

export async function GET(_request: Request, context: { params: Promise<{ id: string; assetId: string }> }) {
  if (!(await readJwt())) return NextResponse.json({ error: 'ログインが必要です。' }, { status: 401 })
  const { id, assetId } = await context.params
  try {
    const bytes = await readPdfBytes(id, assetId)
    return new Response(new Uint8Array(bytes), { headers: {
      'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="character-sheet.pdf"',
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'
    } })
  } catch (error) { return NextResponse.json({ error: 'PDFを取得できません。' }, { status: getResponseStatus(error) ?? 502 }) }
}
