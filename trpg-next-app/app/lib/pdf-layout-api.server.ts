import 'server-only'

import type { PdfAssetResponse, PdfLayoutRevisionResponse, PreparePdfLayoutRequest } from '@trpg/api-contract'
import { apiClient } from './api-client.server'

const path = (templateId: string) => `/sheet-templates/${encodeURIComponent(templateId)}`

export async function readPdfRevision(templateId: string, revisionId: string) {
  return (await apiClient.get<PdfLayoutRevisionResponse>(`${path(templateId)}/pdf-layout-revisions/${encodeURIComponent(revisionId)}`)).data.data
}

export async function readPdfAsset(templateId: string, assetId: string) {
  return (await apiClient.get<PdfAssetResponse>(`${path(templateId)}/pdf-assets/${encodeURIComponent(assetId)}/metadata`)).data.data
}

export async function preparePdfRevision(templateId: string, request: PreparePdfLayoutRequest) {
  return (await apiClient.post<PdfLayoutRevisionResponse>(`${path(templateId)}/pdf-layout-revisions`, request)).data.data
}

export async function sendPdfAsset(templateId: string, requestId: string, file: File) {
  const form = new FormData()
  form.append('file', file, 'character-sheet.pdf')
  return (await apiClient.post<PdfAssetResponse>(`${path(templateId)}/pdf-assets`, form, {
    headers: { 'Content-Type': 'multipart/form-data', 'x-pdf-request-id': requestId },
    timeout: 30000, maxBodyLength: 21 * 1024 * 1024
  })).data.data
}

export async function readPdfBytes(templateId: string, assetId: string): Promise<ArrayBuffer> {
  return (await apiClient.get<ArrayBuffer>(`${path(templateId)}/pdf-assets/${encodeURIComponent(assetId)}`, {
    responseType: 'arraybuffer', maxContentLength: 20 * 1024 * 1024
  })).data
}
