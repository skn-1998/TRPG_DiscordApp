'use client'

import { useState } from 'react'
import { Button, Stack, Text } from '@mantine/core'
import { rebindDiscordSheet } from '../discord-sheet.actions'
import type { SettingsState } from './DiscordSheetSettings'

const progress: Record<string, string> = { reserved: '停止待ち', sending: '確認中', confirmed: '停止確認済み', blocked: '権限回復待ち', uncertain: '送達未確認' }

export function DiscordSheetRebind({ characterId, state, update }: {
  characterId: string; state: SettingsState; update: (value: SettingsState) => void
}) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('')
  const pending = state.pendingRebind, candidate = state.rebindCandidate, last = state.lastRebindResult
  if (!state.threadId || state.bindingGeneration === undefined) return null

  async function refresh() {
    const response = await fetch('/sheet-api/' + encodeURIComponent(characterId), { cache: 'no-store' })
    if (!response.ok) throw new Error()
    update((await response.json() as { data: SettingsState }).data)
  }

  async function submit(action: 'start' | 'resume' | 'refresh') {
    setBusy(true)
    setNotice('')
    try {
      if (action !== 'refresh') {
        const chosen = action === 'start' ? candidate : pending
        if (!chosen) return
        const status = await rebindDiscordSheet(characterId, { expectedBindingGeneration: chosen.generation,
          ...(action === 'start' && { candidateRef: chosen.candidateRef }) })
        if (status === 409) setNotice('掲載先の状態が変わりました。現在の宛先を確認してください。')
        else if (status === 422) setNotice('この候補は利用できません。Discordで送信先を選び直してください。')
        else if (status !== 200 && status !== 202) throw new Error()
      }
      await refresh()
    } catch { setNotice('切替状況を取得できませんでした。同じ操作で再確認できます。') }
    finally { setBusy(false) }
  }
  return <Stack>
    {pending ? <>
      <Text>スレッド {state.threadId} の掲載を停止してから {pending.target.threadId} に切り替えます。</Text>
      <Text>画像　{progress[pending.view]}　操作パネル　{progress[pending.control]}</Text>
      {pending.reason && <Text>候補スレッドの利用資格を再確認しています。</Text>}
      <Button disabled={busy} onClick={() => submit('resume')}>元のスレッドの停止を再開</Button>
    </> : <>
      {last && <Text role="status">{last.outcome === 'switched' ? 'スレッド ' + last.target.threadId + ' に切り替えました。画像を掲載するには新しいプレビューを確認してください。' :
        last.outcome === 'ineligible' ? '候補を利用できないため、元の掲載を停止しました。' : '切替を取り消しました。'}</Text>}
      {candidate ? <>
        <Text>現在のスレッド {state.threadId} の画像とボタンを停止し、候補スレッド {candidate.target.threadId} に切り替えます。</Text>
        <Button disabled={busy} onClick={() => submit('start')}>スレッド {candidate.target.threadId} に切り替える</Button>
      </> : <Text>送信先を変更するには、候補スレッド内で /create-character-thread を使ってキャラクターを選択してください。</Text>}
    </>}
    <Button variant="subtle" disabled={busy} onClick={() => submit('refresh')}>送信先の状態を更新</Button>
    {notice && <Text role="status">{notice}</Text>}
  </Stack>
}
