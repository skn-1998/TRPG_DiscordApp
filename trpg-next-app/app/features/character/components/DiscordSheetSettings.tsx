'use client'

import { useCallback, useState } from 'react'
import { saveDiscordSheetDraft } from '../discord-sheet.actions'
import { DiscordSheetPreview, unavailableApprovedImage } from './DiscordSheetPreview'
import { DiscordSheetWithdrawal } from './DiscordSheetWithdrawal'
import { DiscordSheetRepair } from './DiscordSheetRepair'
import { DiscordSheetRebind } from './DiscordSheetRebind'
import type { DiscordSheetDraft } from '@trpg/api-contract'
import { Alert, Button, Checkbox, Group, Stack, Text, Title } from '@mantine/core'

type ImageRef = DiscordSheetDraft['imageOutputRefs'][number]
type PanelRef = DiscordSheetDraft['panelPaletteRefs'][number]
interface DeliveryStatus {
  state: string
  opId?: string
  messageId?: string
  reason?: string
  retryAt?: string
  missingGeneration?: number
}
function describeDelivery(side: DeliveryStatus, observation?: 'present' | 'unconfirmed') {
  switch (side.state) {
    case 'none': return side.reason ? '未投稿（' + side.reason + '）' : '未投稿'
    case 'reserved': return side.retryAt ? '再開待ち（' + new Date(side.retryAt).toLocaleString('ja-JP') + '）' : '準備中'
    case 'sending': return '投稿確認中'
    case 'uncertain': return '送達未確認' + (side.opId ? '（' + side.opId + '）' : '')
    case 'delivered': return observation === 'present' ? '投稿済み（Discordで確認済み）' :
      observation === 'unconfirmed' ? '投稿済み（現在の状態は未確認）' : '投稿済み'
    case 'missing': return '削除済み'
    case 'blocked':
      if (side.reason === 'preview-image-unavailable') return unavailableApprovedImage
      return side.reason === 'discord-403' ? '権限不足（編集を保留中）' : '反映を保留中'
    default: return '状態を確認してください'
  }
}
type Candidate = { candidateRef: string; generation: number; target: { guildId: string; parentId: string; threadId: string } }
export interface SettingsState {
  bindingGeneration?: number
  rebindCandidate?: Candidate | null
  pendingRebind?: (Candidate & { view: string; control: string; reason?: string; viewReason?: string; controlReason?: string }) | null
  lastRebindResult?: (Candidate & { outcome: 'switched' | 'cancelled' | 'ineligible' }) | null
  observations?: Partial<Record<'view' | 'control', 'present' | 'unconfirmed'>>
  viewMessage?: DeliveryStatus
  controlDelivery?: DeliveryStatus
  threadId?: string
  settingsRevision: number
  draftSettings: DiscordSheetDraft | null
  publicationState: string
  publishedImage?: { snapshotNumber: number; createdAt: string }
  imageFreshnessReason?: string
  expectedPublicationVersion?: number
  activeSettingsRevision?: number
  requiresPreviewApproval?: boolean
  repair?: { requestId: string; target: 'view' | 'control' }
  withdrawal?: { requestId: string; view: string; control: string; viewReason?: string; controlReason?: string }
}
interface Props {
  characterId: string
  characterName: string
  threadId?: string
  initial: SettingsState
  templateUnavailable?: boolean
  layouts: { id: string; name: string }[]
  images: { ref: ImageRef; label: string }[]
  palette: (PanelRef & { label: string; kind: 'roll' | 'resource' })[]
}
function imageKey(ref: ImageRef) { return JSON.stringify([ref.uid, ref.rowId, ref.columnUid]) }
function emptyDraft(layoutId: string): DiscordSheetDraft {
  return { layoutId, imageOutputRefs: [], panelPaletteRefs: [], pinnedRollRefs: null }
}

export function DiscordSheetSettings({ characterId, characterName, threadId, initial: firstState, layouts, images, palette, templateUnavailable }: Props) {
  const [initial, setOwnerState] = useState(firstState)
  const blank = () => emptyDraft(layouts[0]?.id ?? '')
  const [draft, setDraft] = useState(initial.draftSettings ?? blank())
  const [revision, setRevision] = useState(initial.settingsRevision)
  const [saved, setSaved] = useState(initial.draftSettings)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const base = '/sheet-api/' + encodeURIComponent(characterId)

  const [checkingPosts, setCheckingPosts] = useState(false)

  const readOwnerState = useCallback(async (signal?: AbortSignal, path = '') => {
    const result = await fetch(base + path, { cache: 'no-store', signal })
    if (!result.ok) throw new Error()
    const { data } = await result.json() as { data: SettingsState }
    if (!signal?.aborted) setOwnerState(current => (current.expectedPublicationVersion ?? 0) > (data.expectedPublicationVersion ?? 0) ? current : data)
  }, [base])

  async function checkPosts() {
    setCheckingPosts(true)
    try {
      await readOwnerState(undefined, '/messages')
    } catch {
      setMessage('Discordの投稿を確認できませんでした。')
    } finally { setCheckingPosts(false) }
  }

  async function save() {
    setSaving(true)
    setMessage('')
    try {
      const result = await saveDiscordSheetDraft(characterId, revision, draft)
      if (result.status === 409) {
        const latest = await fetch(base, { cache: 'no-store' })
        if (!latest.ok) throw new Error()
        const { data } = await latest.json() as { data: SettingsState }
        setDraft(data.draftSettings ?? blank())
        setSaved(data.draftSettings)
        setRevision(data.settingsRevision)
        setMessage('別のタブで保存された設定を読み込みました。内容を確認してください。')
      } else {
        if (result.revision === undefined) throw new Error()
        setRevision(result.revision)
        setSaved(draft)
        setMessage('下書きを保存しました。')
      }
    } catch {
      setMessage('下書きを保存できませんでした。設定と接続を確認してください。')
    } finally { setSaving(false) }
  }
  const pins = draft.pinnedRollRefs
  function movePin(index: number, offset: number) {
    const ordered = [...(pins ?? [])]
    const [entry] = ordered.splice(index, 1)
    ordered.splice(index + offset, 0, entry)
    setDraft({ ...draft, pinnedRollRefs: ordered })
  }
  return <Stack>
    <Title order={1}>{characterName}のDiscord表示</Title>
    {initial.publishedImage && <Text>公開中のシート画像 S{initial.publishedImage.snapshotNumber}（作成日時 <time dateTime={initial.publishedImage.createdAt}>{new Date(initial.publishedImage.createdAt).toLocaleString('ja-JP')}</time>）</Text>}
    {initial.imageFreshnessReason && <Alert>{initial.imageFreshnessReason === 'image-source-changed'
      ? '画像作成後に表示内容が変更されています。'
      : '画像の見せ方またはPDF原本を確認できません。'}</Alert>}
    {(initial.threadId ?? threadId) && <Text>送信先スレッド {initial.threadId ?? threadId}</Text>}
    {initial.viewMessage && <Text>シート画像　{describeDelivery(initial.viewMessage, initial.observations?.view)}</Text>}
    {initial.controlDelivery && <Text>操作パネル　{describeDelivery(initial.controlDelivery, initial.observations?.control)}</Text>}
    {(initial.viewMessage?.messageId || initial.controlDelivery?.messageId) &&
      <Button variant="light" loading={checkingPosts} onClick={checkPosts}>Discordの既存投稿を確認</Button>}
    {templateUnavailable && <Alert>固定されたテンプレート版を確認できません。公開中の掲載はここから停止できます。</Alert>}
    <fieldset disabled={saving || templateUnavailable}><legend>表示設定</legend><Stack>
      <label>レイアウト <select value={draft.layoutId} onChange={event => setDraft({ ...draft, layoutId: event.target.value })}>
        {layouts.map(layout => <option key={layout.id} value={layout.id}>{layout.name}</option>)}
      </select></label>
      {!templateUnavailable && !layouts.length && <Alert>固定されたテンプレート版にレイアウトがありません。</Alert>}
      <fieldset><legend>画像に載せる項目</legend>{images.map(({ ref, label }) => {
        const key = imageKey(ref)
        return <Checkbox key={key} label={label} checked={draft.imageOutputRefs.some(item => imageKey(item) === key)}
          onChange={e => setDraft({ ...draft, imageOutputRefs: e.target.checked ? [...draft.imageOutputRefs, ref] : draft.imageOutputRefs.filter(item => imageKey(item) !== key) })} />
      })}</fieldset>
      <fieldset><legend>操作パネルに載せる項目</legend>{palette.map(({ key, fieldRef, label }) =>
        <Checkbox key={key} label={label} checked={draft.panelPaletteRefs.some(item => item.key === key)}
          onChange={e => setDraft({ ...draft, panelPaletteRefs: e.target.checked ? [...draft.panelPaletteRefs, { key, fieldRef }] : draft.panelPaletteRefs.filter(item => item.key !== key),
            pinnedRollRefs: e.target.checked || pins == null ? pins : pins.filter(item => item.key !== key) })} />)}</fieldset>
      <fieldset><legend>よく使う判定</legend>
        <Checkbox label="先頭の判定を最大5件まで自動で表示" checked={pins == null} onChange={e => setDraft({ ...draft, pinnedRollRefs: e.target.checked ? null : [] })} />
        {pins != null && <>
          {palette.filter(p => p.kind === 'roll' && draft.panelPaletteRefs.some(item => item.key === p.key)).map(p =>
            <Checkbox key={p.key} label={'固定する ' + p.label} checked={pins.some(item => item.key === p.key)}
              disabled={pins.length >= 5 && !pins.some(item => item.key === p.key)}
              onChange={e => setDraft({ ...draft, pinnedRollRefs: e.target.checked ? [...pins, { key: p.key, fieldRef: p.fieldRef }] : pins.filter(item => item.key !== p.key) })} />)}
          <ol>{pins.map((pin, index) => <li key={pin.key}><Group>
            {palette.find(p => p.key === pin.key)?.label}
            <button type="button" disabled={index === 0} onClick={() => movePin(index, -1)}>上へ</button>
            <button type="button" disabled={index === pins.length - 1} onClick={() => movePin(index, 1)}>下へ</button>
          </Group></li>)}</ol>
        </>}
      </fieldset>
      <Button disabled={!draft.layoutId || saving} onClick={save}>下書きを保存</Button>
    </Stack></fieldset>
    {message && <Text role="status">{message}</Text>}
    <DiscordSheetRebind characterId={characterId} state={initial} update={setOwnerState} />
    {initial.requiresPreviewApproval && <Alert>反映中に投稿の削除を確認しました。プレビューを確認して、削除された投稿を再作成してください。</Alert>}
    <DiscordSheetPreview characterId={characterId} revision={revision} bindingGeneration={initial.bindingGeneration} rebinding={!!initial.pendingRebind}
      onDelivered={readOwnerState}
      canCreate={!templateUnavailable && !initial.pendingRebind && !saving && !!saved && JSON.stringify(saved) === JSON.stringify(draft)}
      missing={(['view', 'control'] as const).flatMap(target => {
        const side = target === 'view' ? initial.viewMessage : initial.controlDelivery
        return side?.state === 'missing' && side.missingGeneration !== undefined ? [{ target, missingGeneration: side.missingGeneration }] : []
      })} />
    {!initial.pendingRebind && <DiscordSheetRepair characterId={characterId} initial={initial} onDelivered={readOwnerState} />}
    <DiscordSheetWithdrawal characterId={characterId} initial={initial} onDelivered={readOwnerState} />
  </Stack>
}
