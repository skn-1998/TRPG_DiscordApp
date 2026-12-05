import { editablePdfRevision, pdfAssetUrl, pdfDraftSignature } from './pdf-layout-client'

test('editable revision removes immutable metadata and uses attached revision as base', () => {
  const result=editablePdfRevision({pdfRevisionId:'rev',templateId:'t',ownerId:'o',assetId:'asset',basePdfRevisionId:null,schemaVersion:1,coordinateSpace:'page-view-v1',nextPlacementNumber:7,placements:[],ignoredWidgetIds:[],createdAt:'2026-11-30T00:00:00.000Z'})
  expect(result.basePdfRevisionId).toBe('rev')
  expect(Object.keys(result)).not.toContain('ownerId')
  expect(Object.keys(result)).not.toContain('pdfRevisionId')
  expect(pdfDraftSignature({})).toBe('[]')
})

test('PDF requests use authenticated Next route outside nginx API prefix', () => {
  expect(pdfAssetUrl('t/1','a/2')).toBe('/pdf-api/sheet-templates/t%2F1/pdf-assets/a%2F2')
})
