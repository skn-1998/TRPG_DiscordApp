'use client'

import { Alert, Stack, Text } from '@mantine/core'
import { parseSheetLayouts } from '@trpg/sheet-engine'
import { useMemo } from 'react'
import { SheetLayoutView } from '../../characterSheet/SheetLayoutView'
import type { CharacterSheetTemplateEntity, PreviewValues } from '../types/v3'
import { toSheetTemplate } from '../utils/v3Template'
import type { PdfEditorDrafts } from '../../characterSheet/pdf-layout-client'

interface TemplateLayoutPreviewProps {
  template: CharacterSheetTemplateEntity
  values: PreviewValues
  pdfDrafts?: PdfEditorDrafts
}

export function TemplateLayoutPreview({ template, values, pdfDrafts }: TemplateLayoutPreviewProps) {
  const sheetTemplate = useMemo(() => toSheetTemplate(template), [template])
  // 下書きは保存検証前。閲覧画面が前提にする配列の形と id の一意性をここで確認し、
  // Mantine Select に重複 value を渡してエディタごと落ちることを防ぐ。
  const parsed = useMemo(() => parseSheetLayouts(template.layouts), [template.layouts])
  if (!parsed.ok || new Set(parsed.layouts.map((layout) => layout.id)).size !== parsed.layouts.length) {
    return <Alert color="yellow">見せ方の設定を確認してください。識別子の重複や設定の誤りを直すとプレビューできます。</Alert>
  }
  if (!template.sections.some((section) => section.fields.length > 0) && !template.layouts.some((layout) => layout.base.pattern === 'pdf')) {
    return <Alert color="blue">表示する項目がありません。「テンプレート編集」で項目を追加してください。</Alert>
  }

  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        編集中のレイアウトを表示しています。値は「テンプレート編集」の「入力プレビュー」で試しに入力できます。
        プレビューの入力値は保存されません。
      </Text>
      <SheetLayoutView template={sheetTemplate} values={values} pdfDrafts={pdfDrafts} />
    </Stack>
  )
}
