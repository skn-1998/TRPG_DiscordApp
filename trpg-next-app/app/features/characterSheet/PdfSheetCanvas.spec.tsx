/** @jest-environment jsdom */

import { Activity } from 'react'
import { MantineProvider } from '@mantine/core'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { PdfAsset } from '@trpg/sheet-engine'
import { PdfSheetCanvas } from './PdfSheetCanvas'
import { getDocument } from 'pdfjs-dist'

jest.mock('pdfjs-dist', () => ({ getDocument: jest.fn(), GlobalWorkerOptions: {}, AnnotationMode: { DISABLE: 0 } }))

const asset: PdfAsset = { assetId: 'asset', templateId: 'template', ownerId: 'owner', byteSize: 100,
  sha256: 'a'.repeat(64), detectorVersion: 'test', createdAt: '2026-12-01T00:00:00.000Z', widgets: [],
  pages: [{ pageIndex: 0, widthAtScale1: 600, heightAtScale1: 800, rotation: 0, cropBox: [0, 0, 600, 800], userUnit: 1 }] }

afterEach(cleanup)

test('restoring a hidden canvas loads a fresh PDF without reading its destroyed document', async () => {
  const documents: { destroyed: boolean; staleReads: number; rendered: number }[] = []
  jest.mocked(getDocument).mockImplementation(() => {
    const state = { destroyed: false, staleReads: 0, rendered: 0 }
    documents.push(state)
    return { promise: Promise.resolve({ getPage: () => {
      if (state.destroyed) { state.staleReads++; throw new Error('destroyed PDF transport') }
      return Promise.resolve({ rotate: 0, getViewport: () => ({}), render: () => {
        state.rendered++
        return { promise: Promise.resolve(), cancel: jest.fn() }
      } })
    } }), destroy: async () => { state.destroyed = true } } as unknown as ReturnType<typeof getDocument>
  })
  const view = (mode: 'visible' | 'hidden') => <MantineProvider><Activity mode={mode}>
    <PdfSheetCanvas templateId="template" asset={asset} />
  </Activity></MantineProvider>
  const { rerender } = render(view('visible'))
  await act(async () => {})
  expect(documents[0].rendered).toBe(1)
  rerender(view('hidden'))
  expect(documents[0].destroyed).toBe(true)
  rerender(view('visible'))
  await act(async () => {})
  expect(documents.map(document => document.staleReads)).toEqual([0, 0])
  expect(documents[1].rendered).toBe(1)
  expect(screen.queryByRole('alert')).toBeNull()
})
