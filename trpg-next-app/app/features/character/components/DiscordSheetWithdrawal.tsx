'use client'

import { useEffect, useState } from 'react'
import { Button, Group, Stack, Text } from '@mantine/core'
import { withdrawDiscordSheet } from '../discord-sheet.actions'
import { ApplyStatus, requestId } from './DiscordSheetPreview'
import type { SettingsState } from './DiscordSheetSettings'

type Intent = { requestId: string; expectedPublicationVersion: number; threadId: string }
export function DiscordSheetWithdrawal({ characterId, initial, onDelivered }: {
  characterId: string; initial: SettingsState; onDelivered: (signal: AbortSignal) => Promise<void>
}) {
  const base = '/sheet-api/' + encodeURIComponent(characterId)
  const [intent, setIntent] = useState<Intent | null>(null)
  const [accepted, setAccepted] = useState<Intent | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const storageKey = 'discord-sheet-withdraw:' + characterId
  useEffect(() => {
    const stored = window.sessionStorage.getItem(storageKey)
    if (stored) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the tab-specific withdrawal intent after hydration.
      try { setIntent(JSON.parse(stored) as Intent) } catch { window.sessionStorage.removeItem(storageKey) }
    }
  }, [storageKey])

  async function prepare() {
    setBusy(true)
    try {
      const response = await fetch(base, { cache: 'no-store' })
      if (!response.ok) throw new Error()
      const { data } = await response.json() as { data: SettingsState }
      if (data.expectedPublicationVersion === undefined) throw new Error()
      if (data.publicationState === 'withdrawn') { setNotice('掲載は停止済みです。'); return }
      const pending = { requestId: requestId(), expectedPublicationVersion: data.expectedPublicationVersion, threadId: data.threadId ?? '未設定' }
      setIntent(pending); setNotice('')
    } catch { setNotice('掲載状態を取得できませんでした。') } finally { setBusy(false) }
  }
  async function submit() {
    if (!intent) return
    setBusy(true)
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(intent))
      const status = await withdrawDiscordSheet(characterId, { requestId: intent.requestId, expectedPublicationVersion: intent.expectedPublicationVersion })
      if (status === 409) {
        setNotice('掲載状態が変わりました。最新の送信先を確認してください。')
        setIntent(null); window.sessionStorage.removeItem(storageKey); return
      }
      if (status !== 202) throw new Error()
      const url = new URL(window.location.href)
      url.searchParams.set('withdrawId', intent.requestId)
      window.history.replaceState(null, '', url)
      window.sessionStorage.removeItem(storageKey)
      setAccepted(intent); setIntent(null); setNotice('')
    } catch { setNotice('受付を確認できませんでした。同じ要求で再確認できます。') } finally { setBusy(false) }
  }
  if (initial.publicationState === 'withdrawing' && initial.withdrawal) return <ApplyStatus base={base} requestId={initial.withdrawal.requestId} withdraw onDelivered={onDelivered} />
  if (initial.publicationState === 'withdrawn') return <Text>掲載は停止済みです。</Text>
  if (accepted && (initial.expectedPublicationVersion ?? 0) <= accepted.expectedPublicationVersion) {
    return <ApplyStatus base={base} requestId={accepted.requestId} withdraw onDelivered={onDelivered} />
  }
  if (initial.expectedPublicationVersion === undefined) return null
  return <Stack>
    {intent ? <><Text>スレッド {intent.threadId} の画像添付と操作ボタンを取り除きます。</Text><Group>
      <Button color="red" disabled={busy} onClick={submit}>このスレッドの掲載を停止する</Button>
      <Button variant="subtle" disabled={busy} onClick={() => { setIntent(null); window.sessionStorage.removeItem(storageKey) }}>閉じる</Button>
    </Group></> : <Button variant="outline" color="red" disabled={busy} onClick={prepare}>Discord掲載を停止</Button>}
    {notice && <Text role="status">{notice}</Text>}
  </Stack>
}
