'use client'

import { Alert, Button, Group, Loader, Select, Stack, Text } from '@mantine/core'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pdfCanvasOptions, type PdfAsset } from '@trpg/sheet-engine'
import { pdfAssetUrl } from './pdf-layout-client'

const MAX_CANVAS_PIXELS = 16_777_216

export function boundedPdfCanvasSize(width: number, height: number, dpr: number) {
  const ratio = Math.min(Math.max(1, dpr), Math.sqrt(MAX_CANVAS_PIXELS / (width * height)))
  return { width: Math.max(1, Math.floor(width * ratio)), height: Math.max(1, Math.floor(height * ratio)) }
}

export interface PdfPageSurface {
  pageIndex: number
  width: number
  height: number
  scale: number
}

export function PdfSheetCanvas({ templateId, asset, children }: {
  templateId: string
  asset: PdfAsset
  children?: (surface: PdfPageSurface) => ReactNode
}) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null)
  const [pageIndex, setPageIndex] = useState(0)
  const [zoom, setZoom] = useState('1')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const activeDocumentRef = useRef<PDFDocumentProxy | null>(null)
  const metadata = asset.pages[pageIndex] ?? asset.pages[0]
  const scale = Number(zoom)
  const width = metadata.widthAtScale1 * scale
  const height = metadata.heightAtScale1 * scale

  useEffect(() => {
    let cancelled = false
    let task: ReturnType<typeof import('pdfjs-dist')['getDocument']> | undefined
    activeDocumentRef.current = null
    void import('pdfjs-dist').then((pdfjs) => {
      if (cancelled) return
      setLoading(true)
      setError(null)
      setDocument(null)
      pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs'
      task = pdfjs.getDocument({ url: pdfAssetUrl(templateId, asset.assetId), cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
        standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', enableXfa: false })
      return task.promise.then((pdf) => { if (!cancelled) { activeDocumentRef.current = pdf; setDocument(pdf) } })
    }).catch(() => { if (!cancelled) { setError('PDFを表示できませんでした。再試行するか、カード表示をご利用ください。'); setLoading(false) } })
    return () => { cancelled = true; activeDocumentRef.current = null; void task?.destroy().catch(() => {}) }
  }, [asset.assetId, attempt, templateId])

  useEffect(() => {
    // Activity can retain state while tearing down effects. Its old document has already been destroyed.
    if (!document || document !== activeDocumentRef.current) return
    let cancelled = false
    let render: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined
    void Promise.resolve().then(() => {
      if (cancelled || document !== activeDocumentRef.current) return null
      return document.getPage(pageIndex + 1)
    }).then(async (result) => {
      if (!result || cancelled || document !== activeDocumentRef.current || !canvasRef.current) return
      const page = result
      setLoading(true)
      const canvas = canvasRef.current
      const size = boundedPdfCanvasSize(width, height, window.devicePixelRatio || 1)
      canvas.width = size.width
      canvas.height = size.height
      const viewport = page.getViewport({ scale, rotation: page.rotate })
      render = page.render(pdfCanvasOptions(canvas, viewport, [size.width / width, 0, 0, size.height / height, 0, 0]))
      await render.promise
      if (!cancelled) setLoading(false)
    }).catch((reason: unknown) => {
      if (!cancelled && !(reason instanceof Error && reason.name === 'RenderingCancelledException')) { setError('このページを表示できませんでした。再試行してください。'); setLoading(false) }
    })
    return () => { cancelled = true; render?.cancel() }
  }, [document, height, pageIndex, scale, width])

  return <Stack gap="sm">
    <Group>
      <Select label="ページ" aria-label="PDFのページ" value={String(pageIndex)} allowDeselect={false}
        data={asset.pages.map((page) => ({ value: String(page.pageIndex), label: `${page.pageIndex + 1} ページ` }))}
        onChange={(value) => setPageIndex(Number(value))} />
      <Select label="表示倍率" value={zoom} allowDeselect={false} data={['0.5', '0.75', '1', '1.25', '1.5', '2'].map((value) => ({value, label: `${Number(value) * 100}%`}))} onChange={(value) => setZoom(value ?? '1')} />
      {loading ? <Loader size="sm" aria-label="PDFを描画中" /> : null}
    </Group>
    {error ? <Alert color="red"><Text>{error}</Text><Button variant="light" onClick={() => { setError(null); setAttempt((value) => value + 1) }}>PDFを再試行</Button></Alert> : null}
    <div style={{ overflow: 'auto', maxHeight: '75vh', background: '#343a40', padding: 12 }}>
      <div data-pdf-page={pageIndex} style={{ position: 'relative', width, height, background: 'white', color: '#111', flexShrink: 0 } as CSSProperties}>
        <canvas ref={canvasRef} style={{ width, height, display: 'block' }} aria-label={`PDF ${pageIndex + 1} ページの背景`} />
        {!error && children?.({ pageIndex, width, height, scale })}
      </div>
    </div>
    <Text size="xs" c="dimmed">元PDFのフォーム・注釈は表示しません。用紙本体に印刷された文字は残るため、空欄の用紙をご利用ください。</Text>
  </Stack>
}
