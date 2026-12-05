import 'server-only'

import type { CharacterWire } from '@trpg/api-contract'
import { redirect } from 'next/navigation'
import { getResponseStatus } from '../../../lib/api-response.util'
import { getSheetTemplateRevision } from '../../characterTemplate/api/sheetTemplateApi.server'
import type { CharacterSheetTemplateEntity } from '../../characterTemplate/types/v3'
import { getCharacter } from './character.service.server'

/** ok の sheet は character.sheet と同じもの。ok では必ず在ることを型で渡すために分けている。 */
export type PinnedSheetLoad =
  | { status: 'no-sheet' }
  | { status: 'template-unresolvable' }
  | {
    status: 'ok'
    character: CharacterWire
    sheet: NonNullable<CharacterWire['sheet']>
    template: CharacterSheetTemplateEntity
  }

async function loadOrRedirectOnAuthFailure<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    const status = getResponseStatus(error)
    if (status === 401 || status === 403) redirect('/login')
    throw error
  }
}

// pin 版そのものが解決できない失敗（404 = テンプレートが存在しない / 409 = pin した version が
// published にも deprecated にも解決できない）は、再試行しても同じ結果になる行き止まり。
// 再試行ボタン付きの汎用取得失敗セルでは原因が伝わらないため、route 固有の注記へ振り分ける。
// 5xx や通信断は再試行で回復しうるので、従来どおり error boundary へ渡す。
function isPinnedTemplateUnresolvable(error: unknown): boolean {
  const status = getResponseStatus(error)
  return status === 404 || status === 409
}

/**
 * シートを開く page が使う、キャラクターと、その sheet が pin した版のテンプレートの取得。
 *
 * 返すのは page が描き分ける 3 状態だけ。失敗の行き先は次の 3 つで、ほかは無い:
 * - 401／403（どちらの取得でも）: ここで redirect('/login') する。NEXT_REDIRECT を投げるので、
 *   呼び出し側で catch すると遷移を握り潰す
 * - pin 版の取得の 404／409: 'template-unresolvable' を返す（理由は isPinnedTemplateUnresolvable の上）
 * - それ以外: 投げ直して error boundary へ渡す（getCharacter の 404 も含む。server は不在と
 *   他人のキャラクターを同じ 404 で返す）
 *
 * requireJwt() はここでは呼ばない。各 page が処理の先頭で呼ぶ（auth-guard.server.ts の JSDoc）。
 */
export async function loadPinnedSheet(id: string): Promise<PinnedSheetLoad> {
  const character = await loadOrRedirectOnAuthFailure(getCharacter(id))

  if (!character.sheet) {
    return { status: 'no-sheet' }
  }

  // シートを開く page は「最新テンプレート」ではなく character.sheet が pin した版
  // （templateId＋templateVersion）を引く。最新を素引きすると、テンプレートを publish し直した
  // 瞬間に画面だけが新版へ勝手に追従し、pin 版で検証する保存経路
  // （server: resolvePinnedRevision）と表示が食い違うため。
  const template = await loadOrRedirectOnAuthFailure(
    getSheetTemplateRevision(character.sheet.templateId, character.sheet.templateVersion)
  ).catch((error: unknown) => {
    if (!isPinnedTemplateUnresolvable(error)) throw error
    return null
  })

  if (!template) {
    return { status: 'template-unresolvable' }
  }

  return { status: 'ok', character, sheet: character.sheet, template }
}
