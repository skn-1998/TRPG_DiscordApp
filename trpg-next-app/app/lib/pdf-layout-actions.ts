'use server'

import { pdfLayoutDraftSchema, type PdfAsset, type PdfLayoutDraft, type PdfLayoutRevision } from '@trpg/sheet-engine'
import { requireJwt } from './auth-guard.server'
import { extractApiErrorMessages, GENERIC_NETWORK_ERROR_MESSAGE, getResponseStatus } from './api-response.util'
import { preparePdfRevision, readPdfAsset, readPdfRevision } from './pdf-layout-api.server'

function message(error: unknown): string {
  return getResponseStatus(error) === undefined ? GENERIC_NETWORK_ERROR_MESSAGE : extractApiErrorMessages(error).join(' / ')
}

export async function loadTemplatePdfRevision(templateId: string, pdfRevisionId: string): Promise<{
  error: string | null; asset?: PdfAsset; revision?: PdfLayoutRevision
}> {
  await requireJwt()
  try {
    const revision = await readPdfRevision(templateId, pdfRevisionId)
    const asset = await readPdfAsset(templateId, revision.assetId)
    return { error: null, revision, asset }
  } catch (error) { return { error: message(error) } }
}

export async function prepareTemplatePdfRevision(templateId: string, requestId: string, draft: PdfLayoutDraft): Promise<{
  error: string | null; pdfRevisionId?: string; revision?: PdfLayoutRevision; conflict?: boolean
}> {
  await requireJwt()
  const parsed = pdfLayoutDraftSchema.safeParse(draft)
  if (!parsed.success) return { error: 'PDF配置に不正な値があります。枠と項目の設定を確認してください。' }
  try {
    const revision = await preparePdfRevision(templateId, { requestId, draft: parsed.data })
    return { error: null, pdfRevisionId: revision.pdfRevisionId, revision }
  } catch (error) { return { error: message(error), conflict: getResponseStatus(error) === 409 } }
}
