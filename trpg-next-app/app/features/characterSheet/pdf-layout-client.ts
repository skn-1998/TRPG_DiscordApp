import { pdfLayoutDraftFromRevision, type PdfAsset, type PdfLayoutDraft } from '@trpg/sheet-engine'

export interface PdfEditorDraft {
  asset: PdfAsset
  draft: PdfLayoutDraft
  dirty: boolean
}

export type PdfEditorDrafts = Readonly<Record<string, PdfEditorDraft>>

export const editablePdfRevision = pdfLayoutDraftFromRevision

export function pdfAssetUrl(templateId: string, assetId: string): string {
  return `/pdf-api/sheet-templates/${encodeURIComponent(templateId)}/pdf-assets/${encodeURIComponent(assetId)}`
}

export async function uploadTemplatePdf(templateId: string, file: File, requestId: string): Promise<{ asset?: PdfAsset; error: string | null }> {
  const body = new FormData()
  body.set('file', file)
  body.set('requestId', requestId)
  const response = await fetch(`/pdf-api/sheet-templates/${encodeURIComponent(templateId)}/pdf-assets`, { method: 'POST', body })
  const result = await response.json() as { asset?: PdfAsset; error?: string | null }
  if (!response.ok || !result.asset) return { error: result.error ?? 'PDFを読み込めませんでした。再試行してください。' }
  return { asset: result.asset, error: null }
}

export function pdfDraftSignature(drafts: PdfEditorDrafts): string {
  return JSON.stringify(Object.entries(drafts).filter(([, entry]) => entry.dirty).map(([id, entry]) => [id, entry.draft]))
}
