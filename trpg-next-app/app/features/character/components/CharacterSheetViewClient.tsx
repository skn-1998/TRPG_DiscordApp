'use client'

import { Button, Container, Group, Stack, Text, Title } from '@mantine/core'
import { IconArrowLeft } from '@tabler/icons-react'
import type { CharacterWire } from '@trpg/api-contract'
import Link from 'next/link'
import { useMemo } from 'react'
import type { CharacterSheetTemplateEntity } from '../../characterTemplate/types/v3'
import { toSheetTemplate } from '../../characterTemplate/utils/v3Template'
import { SheetLayoutView } from '../../characterSheet/SheetLayoutView'

interface CharacterSheetViewClientProps {
  character: CharacterWire
  sheet: NonNullable<CharacterWire['sheet']>
  template: CharacterSheetTemplateEntity
}

export function CharacterSheetViewClient({ character, sheet, template }: CharacterSheetViewClientProps) {
  const sheetTemplate = useMemo(() => ({ ...toSheetTemplate(template), layouts: template.layouts ?? [], defaultLayoutId: template.defaultLayoutId ?? null }), [template])
  return (
    <Container size="lg" py="xl">
      <Stack gap="lg">
        <Group justify="space-between">
          <div>
            <Title order={2}>{character.characterName} のシート</Title>
            <Text size="sm" c="dimmed">{template.name} v{sheet.templateVersion}</Text>
          </div>
          <Button component={Link} href="/user/character" variant="subtle" leftSection={<IconArrowLeft size={16} />}>
            一覧へ
          </Button>
        </Group>
        <SheetLayoutView template={sheetTemplate} values={sheet.values} />
      </Stack>
    </Container>
  )
}
