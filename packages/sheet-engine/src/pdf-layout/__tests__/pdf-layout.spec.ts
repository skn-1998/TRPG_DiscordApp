import {
  addPdfManualPlacement, createPdfLayoutDraft, deletePdfPlacement, normalizePdfDragRect,
  pdfAssetSchema, pdfLayoutDraftFromRevision, pdfLayoutDraftSchema, pdfRectSchema,
  redetectPdfWidgets, validatePdfLayoutDraft,
  type PdfAsset, type PdfLayoutDraft, type PdfLayoutRevision,
} from '..';

const rect = { x: 10000, y: 20000, width: 200000, height: 30000 };
function asset(): PdfAsset {
  return {
    assetId: 'asset', templateId: 'template', ownerId: 'owner', byteSize: 100, sha256: 'a'.repeat(64),
    detectorVersion: 'pdfjs-test', createdAt: '2026-11-30T00:00:00.000Z',
    pages: [{ pageIndex: 0, widthAtScale1: 600, heightAtScale1: 800, rotation: 0, cropBox: [0, 0, 600, 800], userUnit: 1 }],
    widgets: [{ sourceWidgetId: 'later', pageIndex: 0, kind: 'text', rect: { ...rect, y: 40000 } },
      { sourceWidgetId: 'first', pageIndex: 0, kind: 'checkbox', rect }],
  };
}
function revision(draft: PdfLayoutDraft): PdfLayoutRevision {
  return { ...draft, pdfRevisionId: 'revision', templateId: 'template', ownerId: 'owner', createdAt: '2026-11-30T00:00:00.000Z' };
}

describe('PDF placement contracts', () => {
  it('numbers each widget in visible page order without importing source values', () => {
    const draft = createPdfLayoutDraft(asset());
    expect(draft.placements.map((item) => [item.source, item.number, item.binding])).toEqual([
      [{ kind: 'widget', sourceWidgetId: 'first' }, 1, null],
      [{ kind: 'widget', sourceWidgetId: 'later' }, 2, null],
    ]);
  });
  it('accepts zero widgets and permits manual placement', () => {
    const source = { ...asset(), widgets: [] };
    const draft = addPdfManualPlacement(createPdfLayoutDraft(source), 0, rect);
    expect(validatePdfLayoutDraft(draft, source)).toEqual([]);
    expect(draft.placements[0].source.kind).toBe('manual');
  });
  it('never reuses the highest deleted number after serialization', () => {
    let draft = createPdfLayoutDraft(asset());
    draft = deletePdfPlacement(draft, draft.placements[1].placementId);
    draft = pdfLayoutDraftSchema.parse(JSON.parse(JSON.stringify(draft)));
    const next = addPdfManualPlacement(draft, 0, rect);
    expect(next.placements[next.placements.length - 1].number).toBe(3);
  });
  it('keeps manual changes, mappings and deletion intent on re-detection', () => {
    let draft = createPdfLayoutDraft(asset());
    draft.placements[0] = { ...draft.placements[0], rect: { ...rect, x: 50000 }, binding: { kind: 'field', fieldUid: 'hp', expectedType: 'scalar:number' } };
    draft = deletePdfPlacement(draft, draft.placements[1].placementId);
    draft = addPdfManualPlacement(draft, 0, rect);
    expect(redetectPdfWidgets(draft, asset())).toEqual(draft);
  });
  it('refuses re-detection against a replacement asset', () => {
    expect(() => redetectPdfWidgets(createPdfLayoutDraft(asset()), { ...asset(), assetId: 'replacement' })).toThrow();
  });
  it.each([
    { ...rect, width: 0 }, { ...rect, x: -1 }, { ...rect, x: NaN }, { ...rect, y: Infinity },
    { ...rect, x: 999999 }, { ...rect, height: 0.5 },
  ])('rejects invalid canonical rectangle %p', (invalid) => {
    expect(pdfRectSchema.safeParse(invalid).success).toBe(false);
  });
  it('normalizes reverse drag edges once and clamps to canonical page', () => {
    expect(normalizePdfDragRect(90, 80, -10, 20, 100, 100)).toEqual({ x: 0, y: 200000, width: 900000, height: 600000 });
    expect(normalizePdfDragRect(1, 1, 1, 1, 100, 100)).toBeNull();
    expect(normalizePdfDragRect(0, 0, 1, 1, 0, 100)).toBeNull();
  });
  it('rejects nonexistent pages and duplicate numbers', () => {
    const draft = createPdfLayoutDraft(asset());
    expect(validatePdfLayoutDraft({ ...draft, placements: [{ ...draft.placements[0], pageIndex: 1 }] }, asset())[0].code).toBe('page-missing');
    draft.placements[1].number = 1;
    expect(pdfLayoutDraftSchema.safeParse(draft).success).toBe(false);
  });
  it('rejects reused retired numbers and changed existing numbers against a base', () => {
    const base = revision(createPdfLayoutDraft(asset()));
    const draft = pdfLayoutDraftFromRevision(base);
    draft.placements = [{ ...draft.placements[0], placementId: 'new' }];
    expect(validatePdfLayoutDraft(draft, asset(), base).some((issue) => issue.code === 'number-reused')).toBe(true);
    draft.placements = [{ ...base.placements[0], number: 2 }];
    expect(validatePdfLayoutDraft(draft, asset(), base).some((issue) => issue.code === 'number-reused')).toBe(true);
  });
  it('refuses an absent or unrelated base without altering the input', () => {
    const base = revision(createPdfLayoutDraft(asset()));
    const draft = pdfLayoutDraftFromRevision(base);
    const before = JSON.stringify(draft);
    expect(validatePdfLayoutDraft(draft, asset())[0].code).toBe('base-missing');
    expect(validatePdfLayoutDraft(draft, asset(), { ...base, ownerId: 'other' })[0].code).toBe('base-mismatch');
    expect(JSON.stringify(draft)).toBe(before);
  });
  it('allows shared immutable assets after a same-owner fork', () => {
    const base = { ...revision(createPdfLayoutDraft(asset())), templateId: 'fork' };
    expect(validatePdfLayoutDraft(pdfLayoutDraftFromRevision(base), asset(), base)).toEqual([]);
  });
  it('enforces viewport and widget catalog limits', () => {
    const source = asset();
    source.pages[0].widthAtScale1 = 16385;
    expect(pdfAssetSchema.safeParse(source).success).toBe(false);
    expect(pdfAssetSchema.safeParse({ ...asset(), widgets: [asset().widgets[0], asset().widgets[0]] }).success).toBe(false);
  });
});
