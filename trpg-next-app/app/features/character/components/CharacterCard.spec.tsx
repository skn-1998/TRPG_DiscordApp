/** @jest-environment jsdom */

jest.mock('../../discord/actions', () => ({
  loadDiscordServers: jest.fn(),
  postCharacterToDiscord: jest.fn()
}))

import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CharacterSummaryWire } from '@trpg/api-contract'
import { CharacterCard } from './CharacterCard'

const visibilityNotice =
  '公開閲覧の提供は準備中。Web では現在自分だけが見られます。Discord hub の表示はチャンネル権限に従います。公開閲覧の開始時には、公開内容の確認をあらためて求めます'

function createCharacter(
  visibility: CharacterSummaryWire['visibility'],
  hub?: CharacterSummaryWire['hub']
): CharacterSummaryWire {
  return {
    characterId: 'character-1',
    characterName: 'テスト探索者',
    gameSystemId: 'Cthulhu7th',
    visibility,
    hub
  }
}

function renderCard(character: CharacterSummaryWire) {
  return render(
    <MantineProvider>
      <CharacterCard character={character} />
    </MantineProvider>
  )
}

afterEach(cleanup)

describe('CharacterCard', () => {
  it.each([
    ['public', '公開'],
    ['private', '非公開']
  ] as const)('visibility %s のバッジを表示する', (visibility, label) => {
    renderCard(createCharacter(visibility))

    expect(screen.getByText(label, { exact: true })).toBeTruthy()
  })

  it('visibility バッジの Tooltip に正本固定の注記全文を表示する', async () => {
    renderCard(createCharacter('public'))
    const visibilityBadge = screen.getByText('公開', { exact: true }).closest('.mantine-Badge-root')
    if (!visibilityBadge) throw new Error('visibility バッジが見つかりません')

    fireEvent.mouseEnter(visibilityBadge)

    expect(await screen.findByText(visibilityNotice, { exact: true })).toBeTruthy()
  })

  // Test intent: layout-phase-b-decisions-2026-11-01.md の節「S7d-2 の指示書を下書きするときに Fable が決めたこと」の「一覧のカード」に対し、一覧から表示専用画面へ進む導線を固定する。
  it('シートを見るリンクがキャラクターの表示専用画面を指す', () => {
    renderCard(createCharacter('private'))

    expect(screen.getByRole('link', { name: 'シートを見る' }).getAttribute('href')).toBe(
      '/user/character/character-1/view'
    )
  })

  it('旧ハブのエラーが残っていても所有者に旧投稿の修復を求めない', () => {
    renderCard(createCharacter('private', { status: 'error' }))
    expect(screen.queryByText('Discord hub の更新に失敗しています')).toBeNull()
    expect(screen.getByRole('link', { name: 'シートを見る' })).toBeTruthy()
  })

  it('hub がなくてもシート編集導線と Discord ActionIcon の両方を表示する', () => {
    renderCard(createCharacter('private'))

    const editLink = screen.getByRole('link', { name: 'シート編集' })
    expect(editLink.getAttribute('href')).toBe('/user/character/character-1/sheet')
    expect(screen.getByRole('button', { name: 'Discord サーバーに追加' })).toBeTruthy()
  })

  it.each(['private', 'public'] as const)(
    'Discord ActionIcon は visibility=%s に関係なく表示する',
    (visibility) => {
      renderCard(createCharacter(visibility, { status: 'active' }))

      expect(screen.getByRole('button', { name: 'Discord サーバーに追加' })).toBeTruthy()
    }
  )
})
