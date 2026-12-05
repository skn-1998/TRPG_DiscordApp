/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import DiscordSheetPage from './page'
import { getSheetTemplateRevision } from '../../../../features/characterTemplate/api/sheetTemplateApi.server'

jest.mock('../../../../lib/auth-guard.server', () => ({ requireJwt: async () => 'test' }))
jest.mock('../../../../lib/api-client.server', () => ({ apiClient: { get: async () => ({ data: { data: {
  publicationState: 'published', expectedPublicationVersion: 2, settingsRevision: 1, draftSettings: null
} } }) } }))
jest.mock('../../../../features/character/api/character.service.server', () => ({ getCharacter: async () => ({
  characterName: 'ルカ', sheet: { templateId: 'template', templateVersion: '1', values: {} }
}) }))
jest.mock('../../../../features/characterTemplate/api/sheetTemplateApi.server', () => ({ getSheetTemplateRevision: jest.fn() }))
jest.mock('../../../../features/character/discord-sheet.actions', () => ({}))

it.each([403, 404, 409])('固定版の取得が%sでも所有者は掲載を停止できる', async status => {
  jest.mocked(getSheetTemplateRevision).mockRejectedValueOnce({ response: { status } })
  render(<MantineProvider>{await DiscordSheetPage({ params: Promise.resolve({ id: 'one' }) })}</MantineProvider>)
  expect(screen.getByText(/固定されたテンプレート版を確認できません/)).toBeTruthy()
  expect(screen.getByRole('button', { name: /掲載を停止/ })).toBeTruthy()
  expect((screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement).disabled).toBe(true)
})
