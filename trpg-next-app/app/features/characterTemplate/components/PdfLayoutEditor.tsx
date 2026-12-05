'use client'

import dynamic from 'next/dynamic'
import { Alert, Button, Checkbox, Group, NumberInput, Select, SimpleGrid, Stack, Text } from '@mantine/core'
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { addPdfManualPlacement, clearInvalidPdfBindings, createPdfLayoutDraft, deletePdfPlacement, PDF_LAYOUT_LIMITS, pdfBindingType, redetectPdfWidgets, type PdfBinding, type PdfPlacement, type PdfRect, type SheetField } from '@trpg/sheet-engine'
import { loadTemplatePdfRevision } from '../../../lib/pdf-layout-actions'
import type { CharacterSheetTemplateEntity } from '../types/v3'
import { toSheetTemplate } from '../utils/v3Template'
import { editablePdfRevision, uploadTemplatePdf, type PdfEditorDraft } from '../../characterSheet/pdf-layout-client'
import { isPresentablePartsKey } from '../../characterSheet/parts-key-visibility'

const PdfSheetCanvas = dynamic(() => import('../../characterSheet/PdfSheetCanvas').then((module) => module.PdfSheetCanvas), { ssr: false })
const U = 1_000_000

export function constrainPdfRect(rect: PdfRect): PdfRect {
  const width = Math.max(1, Math.min(U, Math.round(rect.width)))
  const height = Math.max(1, Math.min(U, Math.round(rect.height)))
  return { x: Math.max(0, Math.min(U - width, Math.round(rect.x))), y: Math.max(0, Math.min(U - height, Math.round(rect.y))), width, height }
}

type BindingFieldOption = {value:string; label:string; field:SheetField; listUid?:string}
function bindingFieldOptions(template: CharacterSheetTemplateEntity): BindingFieldOption[] {
  return template.sections.flatMap((section) => section.fields.flatMap<BindingFieldOption>((field) => {
    const supported = (candidate: SheetField) => !['list', 'relation', 'tag'].includes(candidate.type)
    if (field.type === 'list') return field.itemFields.filter(supported).map((column) => ({ value: `list:${field.uid}:${column.uid}`, label: `${section.label} / ${field.label} / ${column.label}`, field: column, listUid: field.uid }))
    return supported(field) ? [{ value: `field:${field.uid}`, label: `${section.label} / ${field.label}`, field, listUid: undefined }] : []
  }))
}

export function PdfLayoutEditor({ template, layoutId, revisionId, entry, readOnly, onChange, onReplace }: {
  template: CharacterSheetTemplateEntity
  layoutId: string
  revisionId?: string
  entry?: PdfEditorDraft
  readOnly: boolean
  onChange: (entry: PdfEditorDraft) => void
  onReplace?: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draw, setDraw] = useState(false)
  const [transient, setTransient] = useState<{ id?: string; rect: PdfRect } | null>(null)
  const transientRef = useRef<{ id?: string; rect: PdfRect } | null>(null)
  const dragRef = useRef<{ startX: number; startY: number; rect?: PdfRect; id?: string; mode: 'draw' | 'move' | 'resize' } | null>(null)
  const selected = entry?.draft.placements.find((placement) => placement.placementId === selectedId)
  const options = useMemo(() => bindingFieldOptions(template), [template])
  const selectedOption = options.find((option) => selected?.binding?.kind === 'field' ? option.value === `field:${selected.binding.fieldUid}` : selected?.binding?.kind === 'listCell' ? option.value === `list:${selected.binding.listFieldUid}:${selected.binding.columnFieldUid}` : false)
  const partOptions = selectedOption?.field.type === 'scalar' ? [
    ...(selected?.binding?.kind === 'listCell' ? [] : [{value:'base',label:'基本値'},{value:'other',label:'その他'}]),
    ...Array.from(new Map((selectedOption.field.partsKeys ?? []).filter((part) => isPresentablePartsKey(part.id)).map((part) => [part.id,{value:part.id,label:part.label}])).values())
  ] : []
  useEffect(() => {
    if (entry || !revisionId) return
    let cancelled = false
    void loadTemplatePdfRevision(template.templateId, revisionId).then((result) => {
      if (cancelled) return
      if (result.asset && result.revision) onChange({ asset: result.asset, draft: editablePdfRevision(result.revision), dirty: false })
      else setError(result.error ?? 'PDFの配置を読み込めませんでした。')
    }).catch(() => { if (!cancelled) setError('PDFの配置を読み込めませんでした。') })
    return () => { cancelled = true }
  }, [attempt, entry, onChange, revisionId, template.templateId])

  const commit = (draft: PdfEditorDraft['draft']) => {
    if (!entry || readOnly) return
    const cleared = clearInvalidPdfBindings(toSheetTemplate(template), draft)
    if (cleared.warnings.length) setError('削除・変更された項目の対応付けを外しました。項目を選び直してください。')
    onChange({ ...entry, draft: cleared.draft, dirty: true })
  }
  const patch = (placementId: string, update: Partial<PdfPlacement>) => {
    if (!entry) return
    commit({ ...entry.draft, placements: entry.draft.placements.map((placement) => placement.placementId === placementId ? { ...placement, ...update } : placement) })
  }
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return { x: Math.max(0, Math.min(U, (event.clientX - bounds.left) / bounds.width * U)), y: Math.max(0, Math.min(U, (event.clientY - bounds.top) / bounds.height * U)) }
  }

  return <Stack gap="sm" data-pdf-layout-editor={layoutId}>
    {error ? <Alert color="yellow"><Text>{error}</Text><Button variant="subtle" onClick={() => { setError(null); setAttempt((value) => value + 1) }}>再試行</Button></Alert> : null}
    {!entry ? <Text>PDFの配置を読み込んでいます…</Text> : <>
      {entry.asset.warnings?.length ? <Alert color="yellow"><Text size="sm">PDFの読み込みに関する案内です。検出されなかった入力欄は手動で枠を追加してください。</Text>{entry.asset.warnings.map((warning,index) => <Text key={index} size="xs">{warning}</Text>)}</Alert> : null}
      <Group>
        <Button variant={draw ? 'filled' : 'light'} disabled={readOnly || entry.draft.placements.length >= PDF_LAYOUT_LIMITS.placements} onClick={() => setDraw((value) => !value)}>{draw ? '枠を描くモード中' : 'ドラッグで枠を追加'}</Button>
        <Button variant="light" disabled={readOnly} onClick={() => { try { commit(redetectPdfWidgets(entry.draft, entry.asset)) } catch { setError('入力欄を再検出できませんでした。配置数やPDFの設定を確認してください。') } }}>入力欄を再検出</Button>
        {onReplace ? <Button variant="subtle" disabled={readOnly} onClick={onReplace}>PDFを差し替え</Button> : null}
      </Group>
      <Text size="sm" c="dimmed">番号の枠を選び、表示する項目を割り当てます。枠の右下をドラッグすると大きさを変えられます。</Text>
      {entry.draft.placements.length >= PDF_LAYOUT_LIMITS.placements ? <Alert color="yellow">配置できる枠は{PDF_LAYOUT_LIMITS.placements}個までです。追加するには不要な枠を削除してください。</Alert> : null}
      {entry.draft.placements.length === 0 ? <Alert color="blue">入力欄がありません。「ドラッグで枠を追加」で表示する位置を指定してください。</Alert> : null}
      <SimpleGrid cols={{ base: 1, lg: 2 }} style={{ alignItems: 'start', minWidth: 0 }}>
        <PdfSheetCanvas key={entry.asset.assetId} templateId={template.templateId} asset={entry.asset}>{({ pageIndex }) => <div style={{ position: 'absolute', inset: 0, touchAction: 'none', cursor: draw ? 'crosshair' : 'default' }}
          onPointerDown={(event) => {
            if (readOnly || !draw || entry.draft.placements.length >= PDF_LAYOUT_LIMITS.placements || event.target !== event.currentTarget) return
            const p = point(event); dragRef.current = { startX: p.x, startY: p.y, mode: 'draw' }; event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current; if (!drag) return
            const p = point(event)
            const rect = drag.mode === 'draw' ? { x: Math.min(p.x, drag.startX), y: Math.min(p.y, drag.startY), width: Math.abs(p.x - drag.startX), height: Math.abs(p.y - drag.startY) }
              : drag.mode === 'move' ? { ...drag.rect!, x: drag.rect!.x + p.x - drag.startX, y: drag.rect!.y + p.y - drag.startY }
              : { ...drag.rect!, width: drag.rect!.width + p.x - drag.startX, height: drag.rect!.height + p.y - drag.startY }
            const next = { id: drag.id, rect: constrainPdfRect(rect) }
            transientRef.current = next
            setTransient(next)
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current; if (!drag) return
            const final = transientRef.current
            if (final && final.rect.width >= 1000 && final.rect.height >= 1000) {
              if (drag.id) patch(drag.id, { rect: final.rect })
              else { try { const next = addPdfManualPlacement(entry.draft, pageIndex, final.rect); commit(next); setSelectedId(next.placements.at(-1)?.placementId ?? null) } catch { setError('枠を追加できませんでした。配置数や位置を確認してください。') } }
            }
            dragRef.current = null; transientRef.current = null; setTransient(null); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          }} onPointerCancel={() => { dragRef.current = null; transientRef.current = null; setTransient(null) }}>
          {entry.draft.placements.filter((placement) => placement.pageIndex === pageIndex).map((placement) => {
            const rect = transient?.id === placement.placementId ? transient.rect : placement.rect
            return <div key={placement.placementId} role="button" tabIndex={0} aria-label={`PDFの枠 ${placement.number}`} onClick={() => setSelectedId(placement.placementId)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(placement.placementId) } }}
              onPointerDown={(event) => { event.stopPropagation(); setSelectedId(placement.placementId); if (readOnly || draw) return; const surface = event.currentTarget.parentElement!; const bounds = surface.getBoundingClientRect(); dragRef.current = { startX: (event.clientX - bounds.left) / bounds.width * U, startY: (event.clientY - bounds.top) / bounds.height * U, rect: placement.rect, id: placement.placementId, mode: (event.target as HTMLElement).dataset.resize ? 'resize' : 'move' }; surface.setPointerCapture(event.pointerId) }}
              style={{ position: 'absolute', left: `${rect.x / 10000}%`, top: `${rect.y / 10000}%`, width: `${rect.width / 10000}%`, height: `${rect.height / 10000}%`, border: `2px solid ${selectedId === placement.placementId ? '#e67700' : '#1971c2'}`, background: 'rgba(25,113,194,.12)', cursor: readOnly ? 'default' : 'move', boxSizing: 'border-box', color: '#111' }}>
              <span style={{ fontSize: 11, background: 'white', verticalAlign: 'top' }}>{placement.number}{placement.binding ? '' : ' 未対応'}</span>
              {!readOnly ? <span data-resize="true" style={{ position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, background: '#1971c2', cursor: 'nwse-resize' }} /> : null}
            </div>
          })}
          {transient && !transient.id ? <div style={{ position: 'absolute', left: `${transient.rect.x / 10000}%`, top: `${transient.rect.y / 10000}%`, width: `${transient.rect.width / 10000}%`, height: `${transient.rect.height / 10000}%`, border: '2px dashed #e67700', pointerEvents: 'none' }} /> : null}
        </div>}</PdfSheetCanvas>
        <Stack gap="xs">
          <Select label="番号から枠を選ぶ" searchable value={selectedId} data={entry.draft.placements.map((placement) => ({ value: placement.placementId, label: `${placement.number}（${placement.pageIndex + 1}ページ）` }))} onChange={setSelectedId} />
          {selected ? <>
            <Text fw={700}>枠 {selected.number}</Text>
            <Select label="表示する項目" searchable clearable disabled={readOnly} value={selectedOption?.value ?? null} data={options.map(({ value, label }) => ({ value, label }))} onChange={(value) => {
              const option = options.find((candidate) => candidate.value === value)
              const binding: PdfBinding | null = !option ? null : option.listUid ? { kind: 'listCell', listFieldUid: option.listUid, columnFieldUid: option.field.uid, rowIndex: 1, expectedType: pdfBindingType(option.field)! } : { kind: 'field', fieldUid: option.field.uid, expectedType: pdfBindingType(option.field)! }
              patch(selected.placementId, { binding })
            }} />
            {selected.binding?.kind === 'listCell' ? <><NumberInput label="表示順の何行目（1始まり）" min={1} max={512} allowDecimal={false} disabled={readOnly} value={selected.binding.rowIndex} onChange={(value) => { if (typeof value === 'number' && selected.binding?.kind === 'listCell') patch(selected.placementId, { binding: { ...selected.binding, rowIndex: value } }) }} /><Text size="xs">行を並べ替えると、この位置の値も変わります。</Text></> : null}
            {selectedOption?.field.type === 'scalar' && selectedOption.field.valueType === 'number' && (selectedOption.field.parts === true || selectedOption.field.partsKeys !== undefined) ? <Select label="数値の内訳" clearable disabled={readOnly} placeholder="合計" value={selected.binding?.part ?? null} data={partOptions} onChange={(part) => { if (!selected.binding) return; const binding = { ...selected.binding }; if (part) binding.part = part; else delete binding.part; patch(selected.placementId, { binding }) }} /> : null}
            <SimpleGrid cols={2}>{(['x', 'y', 'width', 'height'] as const).map((key) => <NumberInput key={key} label={{x:'左位置 (%)',y:'上位置 (%)',width:'幅 (%)',height:'高さ (%)'}[key]} value={selected.rect[key] / 10000} min={0} max={100} decimalScale={3} disabled={readOnly} onChange={(value) => { if (typeof value === 'number') patch(selected.placementId, { rect: constrainPdfRect({ ...selected.rect, [key]: value * 10000 }) }) }} />)}</SimpleGrid>
            <NumberInput label="文字サイズ" min={1} max={144} value={selected.appearance.fontSizeAtScale1} disabled={readOnly} onChange={(value) => { if (typeof value === 'number') patch(selected.placementId, { appearance: { ...selected.appearance, fontSizeAtScale1: value, minFontSizeAtScale1: Math.min(value, selected.appearance.minFontSizeAtScale1) } }) }} />
            <Select label="文字揃え" disabled={readOnly} value={selected.appearance.align} allowDeselect={false} data={[{value:'left',label:'左'},{value:'center',label:'中央'},{value:'right',label:'右'}]} onChange={(value) => patch(selected.placementId, { appearance: { ...selected.appearance, align: value as 'left'|'center'|'right' } })} />
            <Checkbox label="複数行で表示" disabled={readOnly} checked={selected.appearance.multiline} onChange={(event) => patch(selected.placementId, { appearance: { ...selected.appearance, multiline: event.currentTarget.checked } })} />
            <Button color="red" variant="light" disabled={readOnly} onClick={() => { commit(deletePdfPlacement(entry.draft, selected.placementId)); setSelectedId(null) }}>この枠を削除</Button>
          </> : <Text size="sm" c="dimmed">PDF上の番号付き枠を選んでください。</Text>}
        </Stack>
      </SimpleGrid>
    </>}
  </Stack>
}

export function PdfUploadButton({ templateId, onUploaded, disabled, label = 'PDFを使う見せ方を追加' }: {
  templateId: string
  onUploaded: (entry: PdfEditorDraft) => void
  disabled: boolean
  label?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef<{file:File; requestId:string} | null>(null)
  const onUploadedRef = useRef(onUploaded)
  const mountedRef = useRef(false)
  useEffect(() => { onUploadedRef.current = onUploaded }, [onUploaded])
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false } }, [])
  const upload = async (file: File) => {
    if (file.size > 20 * 1024 * 1024) { setError('PDFは20MiB以下にしてください。'); return }
    setLoading(true); setError(null)
    if (requestRef.current?.file !== file) requestRef.current = { file, requestId: crypto.randomUUID() }
    try {
      const result = await uploadTemplatePdf(templateId, file, requestRef.current.requestId)
      if (!mountedRef.current) return
      if (result.asset) { onUploadedRef.current({ asset: result.asset, draft: createPdfLayoutDraft(result.asset), dirty: true }); requestRef.current = null }
      else setError(result.error)
    } catch { if (mountedRef.current) setError('PDFのアップロードに失敗しました。再試行してください。') }
    finally { if (mountedRef.current) { setLoading(false); if (input.current) input.current.value = '' } }
  }
  return <Stack gap="xs">
    <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) void upload(file) }} />
    <Button loading={loading} disabled={disabled} variant="light" onClick={() => input.current?.click()}>{label}</Button>
    {error ? <Alert color="red"><Text>{error}</Text><Button variant="subtle" disabled={loading} onClick={() => { if (requestRef.current) void upload(requestRef.current.file); else input.current?.click() }}>同じPDFで再試行</Button></Alert> : null}
  </Stack>
}
