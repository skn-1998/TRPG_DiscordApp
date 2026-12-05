'use client'

import { useEffect, useState } from 'react'
import { createDiscordSheetPreview, applyDiscordSheet, type RestoreChoice } from '../discord-sheet.actions'
import { Alert, Button, Checkbox, Stack, Text, Title } from '@mantine/core'

interface Preview {
  snapshotNumber: number
  bindingGeneration: number
  snapshotId: string
  sourceToken: string
  settingsRevision: number
  createdAt: string
  threadId: string
  parentId: string
  pages: { page: number }[]
  requiresPdfBackgroundConfirmation: boolean
  diagnostics?: string[]
  panel: { pinned: string[]; resources: { label: string; value: string }[]; groups: { label: string; actions: string[] }[] }
}
type Intent = { requestId: string; settingsRevision: number }
export const unavailableApprovedImage = '承認時の画像を確認できないため、画像の反映を保留しています。元の画像が復元されると再開します。別の画像を使う場合は掲載を停止し、新しいプレビューを確認してください。'
export function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let timestamp = Date.now()
  for (let index = 5; index >= 0; index--) {
    bytes[index] = timestamp % 256
    timestamp = Math.floor(timestamp / 256)
  }
  bytes[6] = 0x70 | (bytes[6] & 15)
  bytes[8] = 0x80 | (bytes[8] & 63)
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function DiscordSheetPreview({ characterId, revision, canCreate, bindingGeneration, rebinding = false, missing = [], onDelivered }: {
  characterId: string; revision: number; canCreate: boolean; bindingGeneration?: number; rebinding?: boolean; missing?: RestoreChoice[]
  onDelivered?: (signal: AbortSignal) => Promise<void>
}) {
  const base = '/sheet-api/' + encodeURIComponent(characterId)
  const storageKey = 'discord-sheet-preview:' + characterId
  const [active, setActive] = useState('')
  const [applyId, setApplyId] = useState('')
  // eslint-disable-next-line react-hooks/set-state-in-effect -- The browser URL is available after hydration.
  useEffect(() => { setApplyId(new URLSearchParams(window.location.search).get('applyId') ?? '') }, [])
  const [retry, setRetry] = useState<Intent | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [readError, setReadError] = useState(false)
  const [notice, setNotice] = useState('')
  const [status, setStatus] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the browser URL and tab-specific retry state after hydration.
    setActive(new URLSearchParams(window.location.search).get('requestId') ?? '')
    const saved = window.sessionStorage.getItem(storageKey)
    if (!saved) return
    try {
      const intent = JSON.parse(saved) as Intent
      if (typeof intent.requestId !== 'string' || !Number.isSafeInteger(intent.settingsRevision)) throw new Error()
      setRetry(intent)
      setNotice('受付結果を確認できません。同じ要求で再試行してください。')
    } catch {
      window.sessionStorage.removeItem(storageKey)
    }
  }, [storageKey])
  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const options = { cache: 'no-store' as const, signal: abort.signal }
    async function poll() {
      try {
        setReadError(false)
        const response = await fetch(base + '/requests/' + encodeURIComponent(active), options)
        if (abort.signal.aborted) return
        if (response.status === 410 || response.status === 404) {
          setStatus(response.status === 410 ? 'このプレビューは失効しました。' : '要求を確認できません。')
          setPreview(null)
          return
        }
        if (!response.ok) throw new Error()
        const { data } = await response.json()
        if (abort.signal.aborted) return
        if (data.state === 'failed') { setPreview(null); setStatus('プレビューを生成できませんでした（' + data.code + '）。'); return }
        if (data.state !== 'ready') {
          setStatus('画像を生成しています。')
          timer = setTimeout(poll, 1200)
          return
        }
        const metadata = await fetch(base + '/previews/' + encodeURIComponent(data.snapshotId), options)
        if (abort.signal.aborted) return
        if (metadata.status === 410) { setPreview(null); setStatus('このプレビューは失効しました。'); return }
        if (!metadata.ok) throw new Error()
        const result = await metadata.json()
        if (abort.signal.aborted) return
        setPreview({ ...result.data, snapshotId: data.snapshotId })
        setStatus('')
      } catch {
        if (abort.signal.aborted) return
        setReadError(true)
        setStatus('プレビューの状態を取得できませんでした。')
      }
    }
    void poll()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [active, base, attempt])

  async function submit(intent: Intent) {
    setBusy(true)
    setNotice('')
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(intent))
      const status = await createDiscordSheetPreview(characterId, intent)
      if (status === 503) { setRetry(intent); setNotice('現在プレビューを作成できません。'); return }
      if (status >= 500) throw new Error()
      if (status !== 202) {
        window.sessionStorage.removeItem(storageKey)
        setRetry(null)
        if (status === 410) {
          setActive('')
          setPreview(null)
          setStatus('')
          setNotice('このプレビューは失効しました。')
        } else {
          setNotice(status === 409 ? '設定が更新されています。下書きを再取得してください。' :
            'プレビューの受付が拒否されました（' + status + '）。')
        }
        return
      }
      setRetry(null)
      setPreview(null)
      const url = new URL(window.location.href)
      url.searchParams.set('requestId', intent.requestId)
      window.history.replaceState(window.history.state, '', url)
      window.sessionStorage.removeItem(storageKey)
      setActive(intent.requestId)
    } catch {
      setRetry(intent)
      setNotice('受付結果を確認できません。同じ要求で再試行してください。')
    } finally { setBusy(false) }
  }

  const previousBinding = preview && bindingGeneration !== undefined && preview.bindingGeneration !== bindingGeneration
  return <Stack>
    <Title order={2}>所有者用プレビュー</Title>
    {retry ? <Button disabled={busy} onClick={() => submit(retry)}>同じ要求で再試行</Button>
      : <Button disabled={busy || !canCreate} onClick={() => submit({ requestId: requestId(), settingsRevision: revision })}>プレビューを作成</Button>}
    {notice && <Alert>{notice}</Alert>}
    {status && <Text role="status">{status}</Text>}
    {readError && <Button onClick={() => setAttempt(value => value + 1)}>状態を再取得</Button>}
    {previousBinding && <Text>掲載先が切り替わりました。現在の宛先でプレビューを作成してください。</Text>}
    {preview && !previousBinding && <ConfirmedPreview rebinding={rebinding || busy || !!retry} key={preview.snapshotId + JSON.stringify(missing)} preview={preview} characterId={characterId} base={base} missing={missing} onAccepted={setApplyId} />}
    {applyId && <ApplyStatus key={applyId} base={base} requestId={applyId} preview={previousBinding ? null : preview} onDelivered={onDelivered} />}
  </Stack>
}

function ConfirmedPreview({ preview, characterId, base, missing, rebinding, onAccepted }: {
  preview: Preview; characterId: string; base: string; missing: RestoreChoice[]; rebinding: boolean; onAccepted: (id: string) => void
}) {
  const [loaded, setLoaded] = useState<Set<number>>(new Set())
  const [confirmed, setConfirmed] = useState(false)
  const [restore, setRestore] = useState<string[]>([])
  const restoreScope = missing.map(choice => choice.target + '_' + choice.missingGeneration).join('-')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [notice, setNotice] = useState('')
  const [id, setId] = useState('')
  useEffect(() => {
    const search = new URLSearchParams(window.location.search)
    if (search.get('applySnapshot') === preview.snapshotId && (search.get('restoreScope') ?? '') === restoreScope) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the approval intent from the browser URL after hydration.
      setId(search.get('applyIntent') ?? '')
      setSubmitted(!!search.get('applyId') && search.get('applyId') === search.get('applyIntent'))
    }
  }, [preview.snapshotId, restoreScope])
  function markPage(number: number, ok: boolean) {
    setLoaded(current => { const next = new Set(current); if (ok) next.add(number); else next.delete(number); return next })
    if (!ok) setNotice('画像を読み込めません。プレビューの状態を確認してください。')
  }
  async function submit() {
    const operation = id || requestId()
    setId(operation)
    const url = new URL(window.location.href)
    url.searchParams.set('applyIntent', operation)
    url.searchParams.set('applySnapshot', preview.snapshotId)
    url.searchParams.set('restoreScope', restoreScope)
    window.history.replaceState(window.history.state, '', url)
    setSubmitting(true)
    let status: number
    try { status = await applyDiscordSheet(characterId, { requestId: operation, snapshotId: preview.snapshotId,
      sourceToken: preview.sourceToken, settingsRevision: preview.settingsRevision, ...(missing.length ? { restoreMissing: missing } : {}) }) } catch { status = 502 }
    setSubmitting(false)
    if (status !== 202) {
      setNotice(status === 409 ? '内容または掲載状態が変わりました。新しいプレビューを確認してください。' :
        status >= 500 ? '受付結果を取得できません。同じ内容で再試行できます。' : 'このプレビューを反映できません。')
      if (status < 500) setSubmitted(true)
      return
    }
    setSubmitted(true)
    setNotice('')
    url.searchParams.set('applyId', operation)
    window.history.replaceState(window.history.state, '', url)
    onAccepted(operation)
  }
  return <Stack>
      <Text>画像と操作パネルの送信先スレッド {preview.threadId}</Text>
      <Text>判定結果の送信先（親チャンネル） {preview.parentId}</Text>
      <Text size="sm">親チャンネルへの表示例（架空の判定）　2D6 → 7［3, 4］</Text>
      {preview.pages.map(({ page }) => <img key={page} width="1200" style={{ maxWidth: '100%', height: 'auto' }}
        onLoad={() => markPage(page, true)} onError={() => markPage(page, false)}
        alt={'S' + preview.snapshotNumber + ' ' + page + 'ページ目'} src={base + '/previews/' + encodeURIComponent(preview.snapshotId) + '/pages/' + page} />)}
      {preview.requiresPdfBackgroundConfirmation && <Checkbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)} label="PDF原本に印刷された文字・画像も公開されることを確認しました" />}
      {preview.diagnostics?.map((d, i) => <Text key={i}>{d}</Text>)}
      <Title order={3}>操作パネル</Title>
      {preview.panel.resources.map((r, i) => <Text key={i}>{r.label} {r.value}</Text>)}
      {preview.panel.pinned.length > 0 && <><Text>よく使う判定</Text><ul>{preview.panel.pinned.map((label, i) => <li key={i}>{label}</li>)}</ul></>}
      {preview.panel.groups.map(g => <details key={g.label}><summary>{g.label}</summary><ul>{g.actions.map((label, i) => <li key={i}>{label}</li>)}</ul></details>)}
    {missing.map(choice => <Checkbox key={choice.target} label={(choice.target === 'view' ? '削除済みのシート画像' : '削除済みの操作パネル') + 'をこのスレッドに再作成して反映'}
      checked={restore.includes(choice.target)} onChange={event => setRestore(event.target.checked ? [...restore, choice.target] : restore.filter(v => v !== choice.target))} />)}
    <Button onClick={submit} disabled={rebinding || submitting || submitted || restore.length !== missing.length || !preview.pages.length || loaded.size !== preview.pages.length ||
      (preview.requiresPdfBackgroundConfirmation && !confirmed)}>この内容をDiscordに反映</Button>
    {notice && <Alert>{notice}</Alert>}
  </Stack>
}

export function ApplyStatus({ base, requestId, withdraw = false, repair = false, preview, onDelivered }: {
  base: string; requestId: string; withdraw?: boolean; repair?: boolean; preview?: Pick<Preview, 'snapshotId' | 'snapshotNumber'> | null
  onDelivered?: (signal: AbortSignal) => Promise<void>
}) {
  const [snapshotId, setSnapshotId] = useState<string>()
  const kind = repair ? 'repair' : withdraw ? 'withdraw' : 'apply'
  const [status, setStatus] = useState(withdraw ? '掲載停止を受け付けました。' : 'Discordへの反映を受け付けました。')
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const response = await fetch(base + '/requests/' + encodeURIComponent(requestId), { cache: 'no-store', signal: abort.signal })
        if (response.status === 404) { if (!abort.signal.aborted) setStatus('掲載要求を確認できません。'); return }
        if (!response.ok) throw new Error()
        const { data } = await response.json()
        if (abort.signal.aborted) return
        if (data.kind !== kind) { setStatus('掲載要求を確認できません。'); return }
        if (kind === 'apply') setSnapshotId(data.snapshotId)
        if (data.state === 'delivered') {
          await onDelivered?.(abort.signal)
          if (abort.signal.aborted) return
          setStatus(repair ? '指定した投稿の修復・照合が完了しました。' : withdraw ? '両投稿の掲載停止を確認しました。' : 'Discordへの反映を確認しました。')
          return
        }
        if (data.state === 'superseded') { setStatus('掲載停止が優先され、この反映要求は終了しました。'); return }
        if (data.state === 'rejected') { setStatus('掲載要求が競合しました。'); return }
        if (data.state === 'awaitingRepair') { setStatus(repair ? '指定した投稿を確認できませんでした。' : '掲載先の削除を確認しました。所有者による再作成の確認が必要です。'); return }
        if (kind === 'apply' && data.viewReason === 'preview-image-unavailable') {
          setStatus(unavailableApprovedImage)
        } else if (repair && data.peerLink) {
          const panelRestored = data.peerLink.target === 'view'
          const restored = panelRestored ? '操作パネル' : 'シート画像'
          const peer = panelRestored ? 'シート画像' : '操作パネル'
          const progress = data.peerLink.reason === 'discord-403' ? 'Discordの編集権限が戻ると更新します。' :
            data.peerLink.state === 'uncertain' || data.peerLink.state === 'blocked' ? '更新を確認できていません。' : '更新中です。'
          setStatus(restored + 'は再作成済みです。' + peer + '内のリンクは、' + progress)
        } else {
          const sides = [['画像', data.view], ['操作パネル', data.control]]
            .filter(([, state]) => state === 'blocked' || state === 'uncertain').map(([label]) => label)
          setStatus(withdraw ? (sides.length ? sides.join('・') + 'の停止を確認できていません。' : '画像と操作パネルの停止を確認中です。') :
            'Discordへの反映を確認中です。')
        }
      } catch {
        if (abort.signal.aborted) return
        setStatus('掲載状態を再取得しています。')
      }
      timer = setTimeout(poll, 2000)
    }
    void poll()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [base, requestId, withdraw, repair, kind, onDelivered])
  let heading: string | undefined
  if (kind === 'apply') {
    heading = '反映要求の状況'
    if (snapshotId && preview) heading = snapshotId === preview.snapshotId ? 'S' + preview.snapshotNumber + 'の反映状況' : '別のプレビューの反映状況'
  }
  return <Stack role={heading ? 'region' : undefined} aria-label={heading}>
    {heading && <Title order={3}>{heading}</Title>}
    <Text role="status">{status}</Text>
    {status.includes('再作成の確認が必要') && <Button variant="light" onClick={() => window.location.reload()}>削除された投稿を確認</Button>}
  </Stack>
}
