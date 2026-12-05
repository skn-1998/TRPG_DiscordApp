import { Container, Skeleton, Stack } from '@mantine/core'

export default function CharacterSheetViewLoading() {
  // Invariant: 骨組みの箱は CharacterSheetViewClient の外枠と同じ size にそろえる（読み込みの前後で箱の幅を変えないため）。
  return (
    <Container size="lg" py="xl">
      <Stack gap="lg" role="status" aria-label="キャラクターシートを読み込み中">
        <Skeleton height={36} width="55%" />
        <Skeleton height={48} radius="md" />
        <Skeleton height={320} radius="md" />
      </Stack>
    </Container>
  )
}
