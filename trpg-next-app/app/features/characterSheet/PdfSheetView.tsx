'use client'

import dynamic from 'next/dynamic'
import { Alert, Button, Stack, Text } from '@mantine/core'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { evaluateTemplate, fitPdfValue, pdfOverlayStyle, resolvePdfPlacementValues, type PdfAsset, type PdfLayoutDraft, type PdfPlacement, type SheetTemplate } from '@trpg/sheet-engine'
import { loadTemplatePdfRevision } from '../../lib/pdf-layout-actions'
import type { PdfEditorDraft } from './pdf-layout-client'

const PdfSheetCanvas = dynamic(() => import('./PdfSheetCanvas').then((module) => module.PdfSheetCanvas), { ssr: false })

function PdfValue({ placement, scale, text, onOverflow }: { placement: PdfPlacement; scale: number; text: string; onOverflow:(id:string,overflow:boolean)=>void }) {
  const element = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = element.current
    if (!node) return
    onOverflow(placement.placementId, fitPdfValue(node, placement.appearance, scale).overflow)
  }, [onOverflow, placement, scale, text])
  return <div ref={element} data-pdf-value={placement.number} title={text} style={pdfOverlayStyle(placement.rect, placement.appearance, scale)}>{text}</div>
}

export function PdfSheetView({ template, values, revisionId, draft, fallback }: {
  template: SheetTemplate
  values: Readonly<Record<string, unknown>>
  revisionId?: string
  draft?: PdfEditorDraft
  fallback: React.ReactNode
}) {
  const [loaded, setLoaded] = useState<{ asset: PdfAsset; draft: PdfLayoutDraft; revisionId:string } | null>(null)
  const [error, setError] = useState<{revisionId:string;message:string} | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [showCards, setShowCards] = useState(false)
  const [overflowIds, setOverflowIds] = useState<ReadonlySet<string>>(new Set())
  const reportOverflow = useCallback((id:string, overflow:boolean) => setOverflowIds((current) => {
    if (current.has(id) === overflow) return current
    const next = new Set(current); if (overflow) next.add(id); else next.delete(id); return next
  }), [])
  useEffect(() => {
    if (draft || !revisionId) return
    let cancelled = false
    void loadTemplatePdfRevision(template.templateId, revisionId).then((result) => {
      if (cancelled) return
      setError(null)
      if (result.asset && result.revision) setLoaded({ asset: result.asset, draft: result.revision, revisionId })
      else setError({revisionId,message:result.error ?? 'PDFの配置を取得できませんでした。'})
    }).catch(() => { if (!cancelled) setError({revisionId,message:'PDFの配置を取得できませんでした。'}) })
    return () => { cancelled = true }
  }, [attempt, draft, revisionId, template.templateId])
  const current = draft ?? (loaded?.revisionId === revisionId ? loaded : null)
  const currentError = !draft && error && error.revisionId === revisionId ? error.message : null
  const resolved = useMemo(() => {
    if (!current) return null
    let rows: ReturnType<typeof evaluateTemplate>['rows'] | undefined
    let errorFieldUids:ReadonlySet<string> | undefined
    try { rows = evaluateTemplate(template, { values }).rows } catch {
      rows = undefined
      errorFieldUids = new Set(template.sections.flatMap((section) => section.fields.flatMap((field) => field.type === 'computed' ? [field.uid] : field.type === 'list' ? field.itemFields.filter((column) => column.type === 'computed').map((column) => column.uid) : [])))
    }
    return resolvePdfPlacementValues(template, values, current.draft, { rows, errorFieldUids })
  }, [current, template, values])
  const resolvedById = useMemo(() => new Map(resolved?.placements.map((value) => [value.placementId,value]) ?? []), [resolved])
  const overflowNumbers = current?.draft.placements.filter((placement) => overflowIds.has(placement.placementId) && !['hidden','invalid','unmapped'].includes(resolvedById.get(placement.placementId)?.status ?? 'unmapped')).map((placement) => placement.number) ?? []

  return <Stack gap="sm">
    <Button variant="light" size="xs" onClick={() => setShowCards((value) => !value)}>{showCards ? 'PDF表示に戻る' : 'カードで全項目を表示'}</Button>
    {currentError ? <Alert color="yellow"><Text>{currentError}</Text><Button variant="subtle" onClick={() => setAttempt((value) => value + 1)}>PDFを再試行</Button></Alert> : null}
    {showCards || currentError ? fallback : current ? <>
      {overflowNumbers.length ? <Alert color="yellow">枠 {overflowNumbers.join('・')} は文字が収まりません。枠を広げるか文字サイズを調整してください。カード表示で全文を確認できます。</Alert> : null}
      {resolved?.placements.some((placement) => placement.status === 'hidden') ? <Alert color="yellow">条件付き表示は現在未対応のため、条件が設定された項目はPDFに表示していません。テンプレートの設定を確認してください。</Alert> : null}
      {resolved?.warnings.length ? <Alert color="yellow">{resolved.warnings.map((warning, index) => <Text key={index} size="sm">{warning.code === 'unmapped-list-rows' ? `PDFに配置されていない行が${warning.count}件あります。カード表示で全件を確認できます。` : warning.code === 'binding-invalid' ? '削除・変更された項目への対応付けがあります。値を表示せず、配置の修正を待っています。' : '表示できない値または選択肢があります。項目の設定を確認してください。'}</Text>)}</Alert> : null}
      <PdfSheetCanvas key={current.asset.assetId} templateId={template.templateId} asset={current.asset}>{({ pageIndex, scale }) => current.draft.placements.filter((placement) => placement.pageIndex === pageIndex).map((placement) => {
        const value = resolvedById.get(placement.placementId)
        if (!value || value.status === 'unmapped' || value.status === 'invalid' || value.status === 'hidden') return null
        return <PdfValue key={placement.placementId} placement={placement} scale={scale} text={value.status === 'missing' ? '—' : value.text} onOverflow={reportOverflow} />
      })}</PdfSheetCanvas>
    </> : <Text c="dimmed">PDFを読み込んでいます…</Text>}
  </Stack>
}
