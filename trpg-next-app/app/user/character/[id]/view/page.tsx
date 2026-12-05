import { Alert, Container, Stack } from '@mantine/core'
import { loadPinnedSheet } from '../../../../features/character/api/load-pinned-sheet.server'
import { SheetUnavailableAlert } from '../../../../features/character/components/SheetUnavailableAlert'
import { CharacterSheetViewClient } from '../../../../features/character/components/CharacterSheetViewClient'
import { requireJwt } from '../../../../lib/auth-guard.server'

interface CharacterSheetViewPageProps {
  params: Promise<{ id: string }>
}

export default async function CharacterSheetViewPage({ params }: CharacterSheetViewPageProps) {
  await requireJwt()
  const { id } = await params
  const loaded = await loadPinnedSheet(id)

  if (loaded.status === 'no-sheet') {
    return <SheetUnavailableAlert message="materialized キャラクターではありません" />
  }

  if (loaded.status === 'template-unresolvable') {
    return <SheetUnavailableAlert message="このシートが固定しているテンプレート版を取得できません" />
  }

  const { character, template } = loaded

  return (
    <Stack gap={0}>
      {/* Invariant: 注記の箱は CharacterSheetViewClient の外枠と同じ size にそろえる（左右の端をそろえるため）。 */}
      {template.status === 'deprecated' && (
        <Container size="lg" pt="xl" w="100%">
          <Alert color="yellow">このシートは非推奨版のテンプレートに固定されています</Alert>
        </Container>
      )}
      {/* Why: 見せ方の選択と隠れたものの表示が、別のキャラクターへまたいで残らないようにする。 */}
      <CharacterSheetViewClient key={character.characterId} character={character} sheet={loaded.sheet} template={template} />
    </Stack>
  )
}
