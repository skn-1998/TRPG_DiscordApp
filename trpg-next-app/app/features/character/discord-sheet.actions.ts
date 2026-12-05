'use server'

import type { DiscordSheetDraft, SuccessEnvelope } from '@trpg/api-contract'
import { apiClient } from '../../lib/api-client.server'
import { requireJwt } from '../../lib/auth-guard.server'
import { getResponseStatus } from '../../lib/api-response.util'

export async function saveDiscordSheetDraft(id: string, revision: number, settings: DiscordSheetDraft) {
  await requireJwt()
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return { status: 404 } as const
  try {
    const result = await apiClient.put<SuccessEnvelope<{ settingsRevision: number }>>('/characters/' + id + '/discord-sheet/draft',
      { baseSettingsRevision: revision, settings })
    return { status: result.status, revision: result.data.data.settingsRevision } as const
  } catch (error) { return { status: getResponseStatus(error) ?? 502 } as const }
}

export type RestoreChoice = { target: 'view' | 'control'; missingGeneration: number }
export async function applyDiscordSheet(id: string, intent: { requestId: string; snapshotId: string; settingsRevision: number; sourceToken: string; restoreMissing?: RestoreChoice[] }) {
  await requireJwt()
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return 404
  try {
    const result = await apiClient.post('/characters/' + id + '/discord-sheet/apply', intent)
    return result.status
  } catch (error) { return getResponseStatus(error) ?? 502 }
}

export async function rebindDiscordSheet(id: string, intent: { expectedBindingGeneration: number; candidateRef?: string }) {
  await requireJwt()
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return 404
  const action = intent.candidateRef === undefined ? 'rebind/resume' : 'rebind'
  try { return (await apiClient.post('/characters/' + id + '/discord-sheet/' + action, intent)).status }
  catch (error) { return getResponseStatus(error) ?? 502 }
}

export type RepairIntent = { requestId: string; target: 'view' | 'control'; missingGeneration?: number; candidateMessageId?: string }
export async function repairDiscordSheet(id: string, intent: RepairIntent) {
  await requireJwt()
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return 404
  try { return (await apiClient.post('/characters/' + id + '/discord-sheet/repair', intent)).status }
  catch (error) { return getResponseStatus(error) ?? 502 }
}

export async function withdrawDiscordSheet(id: string, intent: { requestId: string; expectedPublicationVersion: number }) {
  await requireJwt()
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return 404
  try { return (await apiClient.post('/characters/' + id + '/discord-sheet/withdraw', intent)).status }
  catch (error) { return getResponseStatus(error) ?? 502 }
}

export async function createDiscordSheetPreview(id: string, intent: { requestId: string; settingsRevision: number }) {
  await requireJwt()
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return 404
  try {
    const result = await apiClient.post('/characters/' + id + '/discord-sheet/previews', intent)
    return result.status
  } catch (error) { return getResponseStatus(error) ?? 502 }
}
