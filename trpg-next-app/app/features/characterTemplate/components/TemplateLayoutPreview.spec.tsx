/** @jest-environment jsdom */

jest.mock('../../../lib/pdf-layout-actions', () => ({ loadTemplatePdfRevision: jest.fn(), prepareTemplatePdfRevision: jest.fn() }))

import { MantineProvider } from '@mantine/core'
import { cleanup, render, screen } from '@testing-library/react'
import type { CharacterSheetTemplateEntity } from '../types/v3'
import { TemplateLayoutPreview } from './TemplateLayoutPreview'

jest.mock('../../characterSheet/TemplateFormRenderer.module.css', () => ({
  __esModule: true, default: { fieldContainer: 'fieldContainer', gridField: 'gridField', tableScroll: 'tableScroll' }
}))
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() })

const template: CharacterSheetTemplateEntity = {
  templateId: 'draft-preview', name: '下書き', version: '0.1.0', schemaVersion: 3,
  tags: [], visibility: 'private', authorDiscordUserId: 'author', status: 'draft', draftRevision: 1,
  layouts: [{ id: 'cards', name: '基本', base: { pattern: '02', columns: 2, valueSize: 'normal', description: 'inCard' } }],
  defaultLayoutId: 'cards', tables: [], settings: { rounding: 'floor' },
  sections: [{ id: 'stats', label: '能力値', fields: [
    { id: 'hp', uid: 'stats.hp', label: 'HP', type: 'scalar', valueType: 'number' },
    { id: 'double', uid: 'stats.double', label: 'HP二倍', type: 'computed', resultType: 'number', formula: '{stats.hp} * 2' }
  ] }]
}

afterEach(cleanup)

it('公開前でも試入力値と計算結果を描き、未入力を保存済みの0と主張しない', () => {
  const { container, rerender } = render(<MantineProvider><TemplateLayoutPreview template={template} values={{ 'stats.hp': 9 }} /></MantineProvider>)
  expect(container.querySelector('[data-view-value="stats.hp"]')?.textContent).toBe('9')
  expect(container.querySelector('[data-view-value="stats.double"]')?.textContent).toBe('18')
  rerender(<MantineProvider><TemplateLayoutPreview template={template} values={{}} /></MantineProvider>)
  expect(container.querySelector('[data-view-value="stats.hp"]')?.textContent).toBe('—')
})

it('保存応答なしで列数・説明・非表示の変更を反映する', () => {
  const { container, rerender } = render(<MantineProvider><TemplateLayoutPreview template={template} values={{ 'stats.hp': 9 }} /></MantineProvider>)
  expect(container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('2')
  const edited = { ...template, layouts: [{ ...template.layouts[0], base: { pattern: '02', columns: 4 }, items: { 'stats.hp': { show: false } } }] }
  rerender(<MantineProvider><TemplateLayoutPreview template={edited} values={{ 'stats.hp': 9 }} /></MantineProvider>)
  expect(container.querySelector('[data-sheet-cards-columns]')?.getAttribute('data-sheet-cards-columns')).toBe('4')
  expect(container.querySelector('[data-view-value="stats.hp"]')).toBeNull()
  expect(container.querySelector('[data-view-value="stats.double"]')?.textContent).toBe('18')
  expect(screen.queryByRole('switch', { name: '隠れている項目を表示する' })).toBeNull()
  rerender(<MantineProvider><TemplateLayoutPreview template={template} values={{ 'stats.hp': 9 }} /></MantineProvider>)
  expect(container.querySelector('[data-view-value="stats.hp"]')?.textContent).toBe('9')
})

it.each(['duplicate', 'invalid'] as const)('編集中の%sな見せ方は画面を落とさず案内する', (kind) => {
  const layouts = kind === 'duplicate' ? [template.layouts[0], template.layouts[0]] : [{ ...template.layouts[0], name: 123 }]
  render(<MantineProvider><TemplateLayoutPreview template={{ ...template, layouts } as CharacterSheetTemplateEntity} values={{}} /></MantineProvider>)
  expect(screen.getByRole('alert').textContent).toContain('見せ方の設定を確認してください')
})

it('空の新規テンプレートは項目追加を案内する', () => {
  render(<MantineProvider><TemplateLayoutPreview template={{ ...template, sections: [] }} values={{}} /></MantineProvider>)
  expect(screen.getByRole('alert').textContent).toContain('項目を追加してください')
})
