import { Alert, Button, Container, Stack, Text } from '@mantine/core'
import { IconArrowLeft } from '@tabler/icons-react'
import Link from 'next/link'

export function SheetUnavailableAlert({ message }: { message: string }) {
  return (
    <Container size="sm" py="xl">
      <Alert color="yellow">
        <Stack gap="sm">
          <Text>{message}</Text>
          <Link href="/user/character">
            <Button component="span" variant="subtle" leftSection={<IconArrowLeft size={16} />}>
              一覧へ
            </Button>
          </Link>
        </Stack>
      </Alert>
    </Container>
  )
}
