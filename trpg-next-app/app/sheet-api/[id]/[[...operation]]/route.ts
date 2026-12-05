import type { NextRequest } from 'next/server'
import { apiClient } from '../../../lib/api-client.server'
import { readJwt } from '../../../lib/auth-guard.server'

type Context = { params: Promise<{ id: string; operation?: string[] }> }
const privateHeaders = { 'Cache-Control': 'private, no-store' }
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function allowed(path: string[]) {
  const [first, id, pages, number] = path
  if (!path.length || (path.length === 1 && first === 'messages')) return true
  if (!uuid.test(id)) return false
  if (path.length === 2) return first === 'requests' || first === 'previews'
  return path.length === 4 && first === 'previews' && pages === 'pages' && /^[1-6]$/.test(number)
}
export async function GET(_request: NextRequest, context: Context) {
  const { id, operation = [] } = await context.params
  const reject = (status: number) => new Response(null, { status, headers: privateHeaders })
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || !allowed(operation)) return reject(404)
  if (!await readJwt()) return reject(401)
  const url = ['/characters', id, 'discord-sheet', ...operation].join('/')
  const options = { responseType: 'arraybuffer' as const, validateStatus: () => true, maxRedirects: 0 }
  const response = await apiClient.get<ArrayBuffer>(url, options)
  return new Response(response.data, { status: response.status, headers: {
    ...privateHeaders, 'Content-Type': String(response.headers['content-type'] ?? 'application/json')
  } })
}
