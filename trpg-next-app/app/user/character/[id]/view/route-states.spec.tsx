/** @jest-environment jsdom */

jest.mock('server-only', () => ({}))

jest.mock('next/navigation', () => ({
  redirect: jest.fn()
}))

jest.mock('../../../../features/character/api/character.service.server', () => ({
  getCharacter: jest.fn()
}))

jest.mock('../../../../features/character/components/CharacterSheetViewClient', () => ({
  CharacterSheetViewClient: () => <div data-testid="sheet-view" />
}))

// Test intent: layout-phase-b-decisions-2026-11-01.md の V-1（表示専用は見るだけ）。page が公開設定（編集の部品）を描けば
// 「取得成功時は表示面だけを描き、公開設定を描かない」が赤になるよう、sheet の spec と同じ marker で置く（page はこの module を import しない）。
jest.mock('../../../../features/character/components/SheetVisibilityToggle', () => ({
  SheetVisibilityToggle: () => <div data-testid="sheet-visibility-toggle" />
}))

jest.mock('../../../../features/characterTemplate/api/sheetTemplateApi.server', () => ({
  getSheetTemplateRevision: jest.fn()
}))

jest.mock('../../../../lib/auth-guard.server', () => ({
  requireJwt: jest.fn()
}))

import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { redirect } from 'next/navigation'
import { GENERIC_DATA_LOAD_ERROR_MESSAGE } from '../../../../components/DataLoadError'
import { getCharacter } from '../../../../features/character/api/character.service.server'
import { getSheetTemplateRevision } from '../../../../features/characterTemplate/api/sheetTemplateApi.server'
import { requireJwt } from '../../../../lib/auth-guard.server'
import CharacterSheetViewError from './error'
import CharacterSheetViewLoading from './loading'
import CharacterSheetViewPage from './page'

const mockedRedirect = jest.mocked(redirect)
const mockedGetCharacter = jest.mocked(getCharacter)
const mockedGetSheetTemplateRevision = jest.mocked(getSheetTemplateRevision)
const mockedRequireJwt = jest.mocked(requireJwt)

const pinnedCharacter = {
  characterId: 'character-1',
  sheet: {
    templateId: 'template-1',
    templateVersion: '1.2.0',
    revision: 1,
    visibility: 'private',
    values: {}
  }
} as never

afterEach(cleanup)

describe('character sheet view route states', () => {
  it('定型エラーと手動再試行を表示し、内部のエラー文言は表示しない', () => {
    const reset = jest.fn()
    const retry = jest.fn()
    const rawErrorMessage = 'connect ECONNREFUSED internal-api:3000'
    render(
      <MantineProvider>
        <CharacterSheetViewError error={new Error(rawErrorMessage)} reset={reset} retry={retry} />
      </MantineProvider>
    )

    expect(screen.getByText(GENERIC_DATA_LOAD_ERROR_MESSAGE)).toBeTruthy()
    expect(document.body.textContent ?? '').not.toContain(rawErrorMessage)
    fireEvent.click(screen.getByRole('button', { name: '再試行' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(reset).not.toHaveBeenCalled()
  })

  it('表示専用シートのスケルトンを表示する', () => {
    const { container } = render(
      <MantineProvider>
        <CharacterSheetViewLoading />
      </MantineProvider>
    )

    expect(container.querySelectorAll('.mantine-Skeleton-root')).toHaveLength(3)
    expect(screen.getByRole('status', { name: 'キャラクターシートを読み込み中' })).toBeTruthy()
  })
})

/**
 * Test intent: front AI.md「シート描画・編集」の「シートを開く page の取得と表示値は共有の関数 2 つ」と
 * load-pinned-sheet.server.ts の行き止まり分類どおりに route が状態を描き分けることを固定する。
 */
describe('character sheet view page', () => {
  beforeEach(() => {
    mockedRedirect.mockReset()
    mockedGetCharacter.mockReset()
    mockedGetSheetTemplateRevision.mockReset()
    mockedRequireJwt.mockReset().mockResolvedValue(undefined)
  })

  // Test intent: front AI.md「JWT / 認証」の「保護 page は処理の先頭で requireJwt() を明示的に呼ぶ」。
  // page の描画で 1 回呼ばれることだけを固定する（呼ぶ場所と順序は見ない。loader で呼ばない決まりは loadPinnedSheet の JSDoc）。
  it('page は requireJwt を 1 回呼ぶ', async () => {
    mockedGetCharacter.mockResolvedValue({ sheet: undefined } as never)

    await CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })

    expect(mockedRequireJwt).toHaveBeenCalledTimes(1)
  })

  it('getCharacter の 401 は login へ redirect する', async () => {
    const authError = { response: { status: 401 } }
    mockedGetCharacter.mockRejectedValue(authError)

    await expect(
      CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })
    ).rejects.toBe(authError)
    expect(mockedRedirect).toHaveBeenCalledWith('/login')
  })

  it('getCharacter の 404 は redirect せず page から投げる', async () => {
    const notFoundError = { response: { status: 404 } }
    mockedGetCharacter.mockRejectedValue(notFoundError)

    await expect(
      CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })
    ).rejects.toBe(notFoundError)
    expect(mockedRedirect).not.toHaveBeenCalled()
  })

  it('最新版ではなく sheet が pin した版のテンプレートを取得する', async () => {
    mockedGetCharacter.mockResolvedValue(pinnedCharacter)
    mockedGetSheetTemplateRevision.mockResolvedValue({ status: 'published' } as never)

    await CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })

    expect(mockedGetSheetTemplateRevision).toHaveBeenCalledTimes(1)
    expect(mockedGetSheetTemplateRevision).toHaveBeenCalledWith('template-1', '1.2.0')
  })

  it('sheet が無いときは materialized ではない注記を出して表示面を描かない', async () => {
    mockedGetCharacter.mockResolvedValue({ sheet: undefined } as never)

    const page = await CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })
    render(<MantineProvider>{page}</MantineProvider>)

    expect(screen.getByText('materialized キャラクターではありません')).toBeTruthy()
    expect(screen.queryByTestId('sheet-view')).toBeNull()
  })

  it.each([409, 404])('pin 版を解決できない %i は注記を出して表示面を描かない', async (status) => {
    mockedGetCharacter.mockResolvedValue(pinnedCharacter)
    mockedGetSheetTemplateRevision.mockRejectedValue({ response: { status } })

    const page = await CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })
    render(<MantineProvider>{page}</MantineProvider>)

    expect(screen.getByText('このシートが固定しているテンプレート版を取得できません')).toBeTruthy()
    expect(screen.queryByTestId('sheet-view')).toBeNull()
  })

  it('取得成功時は表示面だけを描き、公開設定を描かない', async () => {
    mockedGetCharacter.mockResolvedValue(pinnedCharacter)
    mockedGetSheetTemplateRevision.mockResolvedValue({ status: 'published' } as never)

    const page = await CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })
    render(<MantineProvider>{page}</MantineProvider>)

    expect(screen.getByTestId('sheet-view')).toBeTruthy()
    expect(screen.queryByTestId('sheet-visibility-toggle')).toBeNull()
  })

  it('pin 版が deprecated のときだけ非推奨注記を表示する', async () => {
    mockedGetCharacter.mockResolvedValue(pinnedCharacter)
    mockedGetSheetTemplateRevision.mockResolvedValue({ status: 'deprecated' } as never)

    const deprecatedPage = await CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })
    render(<MantineProvider>{deprecatedPage}</MantineProvider>)
    expect(screen.getByText('このシートは非推奨版のテンプレートに固定されています')).toBeTruthy()

    cleanup()
    mockedGetSheetTemplateRevision.mockResolvedValue({ status: 'published' } as never)
    const publishedPage = await CharacterSheetViewPage({ params: Promise.resolve({ id: 'character-1' }) })
    render(<MantineProvider>{publishedPage}</MantineProvider>)
    expect(screen.queryByText('このシートは非推奨版のテンプレートに固定されています')).toBeNull()
  })
})
