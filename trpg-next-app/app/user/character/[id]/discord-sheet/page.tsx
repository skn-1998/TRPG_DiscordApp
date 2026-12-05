import { Container } from '@mantine/core'
import { notFound, redirect } from 'next/navigation'
import type { SuccessEnvelope } from '@trpg/api-contract'
import { DiscordSheetSettings, type SettingsState } from '../../../../features/character/components/DiscordSheetSettings'
import { getCharacter } from '../../../../features/character/api/character.service.server'
import { getSheetTemplateRevision } from '../../../../features/characterTemplate/api/sheetTemplateApi.server'
import { requireJwt } from '../../../../lib/auth-guard.server'
import { apiClient } from '../../../../lib/api-client.server'
import { getResponseStatus } from '../../../../lib/api-response.util'

export default async function DiscordSheetPage({ params }: { params: Promise<{ id: string }> }) {
  await requireJwt()
  const { id } = await params
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) notFound()
  const state = await apiClient.get<SuccessEnvelope<SettingsState>>('/characters/' + id + '/discord-sheet').catch(error => {
    const status = getResponseStatus(error)
    if (status === 401) redirect('/login')
    if (status === 403 || status === 404) notFound()
    throw error
  })
  const character = await getCharacter(id)
  const sheet = character.sheet
  if (!sheet) notFound()
  const template = await getSheetTemplateRevision(sheet.templateId, sheet.templateVersion).catch(error => {
    const status = getResponseStatus(error)
    if (status === 401) redirect('/login')
    if (status === 403 || status === 404 || status === 409) return null
    throw error
  })
  const images = (template?.sections ?? []).flatMap(section => section.fields.flatMap(field => {
    if (field.type !== 'list') return [{ label: field.label, ref: { uid: field.uid } }]
    const rows = sheet.values[field.uid]
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row, i) => row && typeof row.rowId === 'string' ? field.itemFields.map(column => ({
      label: [field.label, (i + 1) + '行目', column.label].join(' · '),
      ref: { uid: field.uid, rowId: row.rowId as string, columnUid: column.uid }
    })) : [])
  }))
  return <Container size="sm" py="xl"><DiscordSheetSettings characterId={id} characterName={character.characterName}
    threadId={character.discordThreadId} initial={state.data.data} templateUnavailable={!template} layouts={(template?.layouts ?? []).map(({ id, name }) => ({ id, name }))}
    images={images} palette={(character.palette ?? []).map(({ key, fieldRef, label, kind }) => ({ key, fieldRef, label, kind }))} /></Container>
}
