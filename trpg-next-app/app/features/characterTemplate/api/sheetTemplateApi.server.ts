import 'server-only'

import { apiClient } from '../../../lib/api-client.server'
import type {
  CharacterSheetTemplateEntity,
  CharacterSheetTemplateSummary,
  CreateSheetTemplateRequest,
  UpdateSheetTemplateLayoutsRequest,
  UpdateSheetTemplateRequest
} from '../types/v3'

// Why: 保存応答の layoutReport は作者向け通知で entity と別物。editor の state に混ぜると createEditorSignature が拾い、初回保存直後に autosave が 1 回余分に走るため、表示を足すまではここで分けて捨てる。
function stripLayoutReport(
  data: CharacterSheetTemplateEntity & { layoutReport?: unknown }
): CharacterSheetTemplateEntity {
  const entity = { ...data }
  delete entity.layoutReport
  return entity
}

export async function getSheetTemplateSummaries(): Promise<CharacterSheetTemplateSummary[]> {
  const response = await apiClient.get<CharacterSheetTemplateSummary[]>('/sheet-templates')
  return response.data
}

export async function getSheetTemplate(templateId: string): Promise<CharacterSheetTemplateEntity> {
  const response = await apiClient.get<CharacterSheetTemplateEntity>(`/sheet-templates/${templateId}`)
  // ResponseInterceptor は sheet-templates controller に適用されないため、応答は封筒なしの entity。
  return response.data
}

export async function getSheetTemplateRevision(
  templateId: string,
  version: string
): Promise<CharacterSheetTemplateEntity> {
  // version はテンプレート作成時にユーザーが自由記述できる文字列なので、パス区切りを壊さないよう encode する
  // （templateId は server 側で採番または固定される path 安全な語彙に限るため既存関数と同じく素で埋める）。
  const response = await apiClient.get<CharacterSheetTemplateEntity>(
    `/sheet-templates/${templateId}/revisions/${encodeURIComponent(version)}`
  )
  // ResponseInterceptor は sheet-templates controller に適用されないため、応答は封筒なしの entity。
  return response.data
}

export async function createSheetTemplate(
  request: CreateSheetTemplateRequest
): Promise<CharacterSheetTemplateEntity> {
  const response = await apiClient.post<CharacterSheetTemplateEntity>('/sheet-templates', request)
  return stripLayoutReport(response.data)
}

export async function updateSheetTemplate(
  templateId: string,
  request: UpdateSheetTemplateRequest
): Promise<CharacterSheetTemplateEntity> {
  const response = await apiClient.put<CharacterSheetTemplateEntity>(`/sheet-templates/${templateId}`, request)
  return stripLayoutReport(response.data)
}

// External contract: sheet-templates の controller には ResponseInterceptor が掛からないので、応答は封筒なしの entity と layoutReport で、PUT の下書きの保存と同じ形。
export async function updateSheetTemplateLayouts(
  templateId: string,
  request: UpdateSheetTemplateLayoutsRequest
): Promise<CharacterSheetTemplateEntity> {
  const response = await apiClient.patch<CharacterSheetTemplateEntity>(
    `/sheet-templates/${templateId}/layouts`,
    request
  )
  return stripLayoutReport(response.data)
}

export async function publishSheetTemplate(templateId: string): Promise<CharacterSheetTemplateEntity> {
  const response = await apiClient.post<CharacterSheetTemplateEntity>(
    `/sheet-templates/${templateId}/publish`,
    undefined
  )
  return response.data
}

export async function forkSheetTemplate(templateId: string): Promise<CharacterSheetTemplateEntity & { pdfRepairCount?: number }> {
  const response = await apiClient.post<CharacterSheetTemplateEntity & { layoutReport?: { warnings?: Array<{ path?: string }> } }>(
    `/sheet-templates/${templateId}/fork`,
    undefined
  )
  // The warning is transient navigation state; never include it in editor signatures or persistence.
  const pdfRepairCount = response.data.layoutReport?.warnings?.filter(warning => warning.path?.endsWith('.base.pdfRevisionId')).length ?? 0
  const entity = stripLayoutReport(response.data)
  return pdfRepairCount > 0 ? { ...entity, pdfRepairCount } : entity
}

export async function deleteSheetTemplate(templateId: string): Promise<unknown> {
  const response = await apiClient.delete<unknown>(`/sheet-templates/${templateId}`)
  return response.data
}
