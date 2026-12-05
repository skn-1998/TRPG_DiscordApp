'use client'

import { useEffect, useState } from 'react'
import { Button, Stack, Text, TextInput } from '@mantine/core'
import { repairDiscordSheet, type RepairIntent } from '../discord-sheet.actions'
import { ApplyStatus, requestId } from './DiscordSheetPreview'
import type { SettingsState } from './DiscordSheetSettings'

export function DiscordSheetRepair({ characterId, initial, onDelivered }: {
  characterId: string; initial: SettingsState; onDelivered: (signal: AbortSignal) => Promise<void>
}) {
  const [active, setActive] = useState(initial.repair?.requestId ?? '')
  const [retry, setRetry] = useState<RepairIntent | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [candidates, setCandidates] = useState({ view: '', control: '' })
  const key = 'discord-sheet-repair:' + characterId
  useEffect(() => {
    const id = new URL(window.location.href).searchParams.get('repairId')
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the browser URL and tab-specific retry state after hydration.
    if (id && !initial.repair) setActive(id)
    const saved = window.sessionStorage.getItem(key)
    if (saved) { try { setRetry(JSON.parse(saved) as RepairIntent) } catch { window.sessionStorage.removeItem(key) } }
  }, [key, initial.repair])
  async function submit(intent: RepairIntent) {
    setBusy(true)
    setNotice('')
    window.sessionStorage.setItem(key, JSON.stringify(intent))
    try {
      const status = await repairDiscordSheet(characterId, intent)
      if (status === 409 || status === 422) {
        setNotice('投稿状態または承認画像を確認できません。表示を更新し、必要なら新しいプレビューを作成してください。')
      } else if (status === 202) {
        setActive(intent.requestId)
        const url = new URL(window.location.href)
        url.searchParams.set('repairId', intent.requestId)
        window.history.replaceState(null, '', url)
      } else throw new Error()
      setRetry(null)
      window.sessionStorage.removeItem(key)
    } catch { setRetry(intent); setNotice('修復要求の受付を確認できませんでした。') } finally { setBusy(false) }
  }
  const base = '/sheet-api/' + encodeURIComponent(characterId)
  return <Stack>
    {active && <ApplyStatus base={base} requestId={active} repair onDelivered={onDelivered} />}
    {(['view', 'control'] as const).map(target => {
      const label = target === 'view' ? 'シート画像' : '操作パネル'
      const side = target === 'view' ? initial.viewMessage : initial.controlDelivery
      const uncertain = side?.state === 'uncertain' || initial.withdrawal?.[target] === 'uncertain'
      const missing = !initial.requiresPreviewApproval && side?.state === 'missing' && side.missingGeneration !== undefined && initial.activeSettingsRevision !== undefined &&
        ['published', 'awaitingRepair'].includes(initial.publicationState)
      if ((!missing && !uncertain) || initial.repair || retry) return null
      const needsCandidate = uncertain && !side?.messageId
      const candidate = needsCandidate ? candidates[target].trim() : ''
      return <Stack key={target}>
        <Text>{label}の{uncertain ? '照合先' : '再作成先'}　スレッド {initial.threadId}{uncertain && side?.messageId && '　投稿 ' + side.messageId}</Text>
        {needsCandidate && <TextInput label={label + 'の候補メッセージID（任意）'} value={candidates[target]}
          onChange={event => setCandidates({ ...candidates, [target]: event.currentTarget.value })} />}
        <Button variant="outline" disabled={busy || !!candidate && !/^[1-9][0-9]{0,19}$/.test(candidate)}
          onClick={() => submit({ requestId: requestId(), target, ...(uncertain ? (candidate ? { candidateMessageId: candidate } : {}) :
            { missingGeneration: side!.missingGeneration }) })}>{label + (uncertain ? 'を照合' : 'を再作成')}</Button>
      </Stack>
    })}
    {notice && <Text role="status">{notice}</Text>}
    {retry && <Button disabled={busy} onClick={() => submit(retry)}>同じ修復要求を再確認</Button>}
  </Stack>
}
