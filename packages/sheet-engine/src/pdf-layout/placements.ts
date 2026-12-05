import {
  PDF_COORDINATE_MAX, PDF_LAYOUT_LIMITS, pdfAssetSchema, pdfLayoutDraftSchema, pdfRectSchema,
  type PdfAppearance, type PdfAsset, type PdfLayoutDraft, type PdfLayoutIssue,
  type PdfLayoutRevision, type PdfPlacement, type PdfRect,
} from './schema';

export const DEFAULT_PDF_APPEARANCE: Readonly<PdfAppearance> = Object.freeze({
  kind: 'text', fontSizeAtScale1: 12, minFontSizeAtScale1: 9,
  align: 'left', multiline: false, overflow: 'shrink',
});

export function validatePdfLayoutDraft(
  input: unknown, asset: PdfAsset, base?: PdfLayoutRevision | null,
): PdfLayoutIssue[] {
  const parsed = pdfLayoutDraftSchema.safeParse(input);
  if (!parsed.success) return parsed.error.issues.map((issue) => ({
    code: 'shape-invalid', path: issue.path.join('.'), message: issue.message,
  }));
  const draft = parsed.data;
  const issues: PdfLayoutIssue[] = [];
  const issue = (code: string, path: string, message: string) => issues.push({ code, path, message });
  if (new TextEncoder().encode(JSON.stringify(draft)).byteLength > PDF_LAYOUT_LIMITS.layoutBytes) {
    issue('layout-too-large', '', 'Serialized PDF layout exceeds the byte limit.');
  }
  if (asset.assetId !== draft.assetId) issue('asset-mismatch', 'assetId', 'Layout belongs to a different asset.');
  const pages = new Set(asset.pages.map((page) => page.pageIndex));
  const widgets = new Map(asset.widgets.map((widget) => [widget.sourceWidgetId, widget]));
  draft.placements.forEach((placement, index) => {
    if (!pages.has(placement.pageIndex)) issue('page-missing', `placements.${index}.pageIndex`, 'Page does not exist.');
    if (placement.source.kind === 'widget') {
      const widget = widgets.get(placement.source.sourceWidgetId);
      if (!widget || widget.pageIndex !== placement.pageIndex) {
        issue('widget-missing', `placements.${index}.source`, 'Widget must belong to the same page.');
      }
    }
  });
  draft.ignoredWidgetIds.forEach((widgetId, index) => {
    if (!widgets.has(widgetId)) issue('widget-missing', `ignoredWidgetIds.${index}`, 'Ignored widget does not exist.');
  });
  if (base) {
    if (base.assetId !== asset.assetId || base.ownerId !== asset.ownerId
      || draft.basePdfRevisionId !== base.pdfRevisionId) {
      issue('base-mismatch', 'basePdfRevisionId', 'Base revision must match the template, owner and asset.');
    }
    if (draft.nextPlacementNumber < base.nextPlacementNumber) issue('number-reused', 'nextPlacementNumber', 'Next number cannot decrease.');
    const old = new Map(base.placements.map((placement) => [placement.placementId, placement]));
    draft.placements.forEach((placement, index) => {
      const previous = old.get(placement.placementId);
      if (previous ? previous.number !== placement.number : placement.number < base.nextPlacementNumber) {
        issue('number-reused', `placements.${index}.number`, 'Existing numbers cannot change and retired numbers cannot be reused.');
      }
    });
  } else if (draft.basePdfRevisionId !== null) {
    issue('base-missing', 'basePdfRevisionId', 'Base revision is required.');
  }
  return issues;
}

export function createPdfLayoutDraft(asset: PdfAsset): PdfLayoutDraft {
  pdfAssetSchema.parse(asset);
  return redetectPdfWidgets({
    assetId: asset.assetId, basePdfRevisionId: null, schemaVersion: 1,
    coordinateSpace: 'page-view-v1', nextPlacementNumber: 1, placements: [], ignoredWidgetIds: [],
  }, asset);
}

export function redetectPdfWidgets(draft: PdfLayoutDraft, asset: PdfAsset): PdfLayoutDraft {
  if (draft.assetId !== asset.assetId) throw new Error('Cannot redetect widgets from another PDF asset.');
  pdfLayoutDraftSchema.parse(draft);
  const placed = new Set(draft.placements.flatMap((placement) => placement.source.kind === 'widget' ? [placement.source.sourceWidgetId] : []));
  const ignored = new Set(draft.ignoredWidgetIds);
  let next = draft.nextPlacementNumber;
  const usedIds = new Set(draft.placements.map((placement) => placement.placementId));
  const additions = [...asset.widgets]
    .sort((a, b) => a.pageIndex - b.pageIndex || a.rect.y - b.rect.y || a.rect.x - b.rect.x || a.sourceWidgetId.localeCompare(b.sourceWidgetId))
    .filter((widget) => !placed.has(widget.sourceWidgetId) && !ignored.has(widget.sourceWidgetId))
    .map((widget): PdfPlacement => {
      const number = next++;
      const placementId = unusedPlacementId(`widget-${widget.sourceWidgetId}`, usedIds);
      return { placementId, number, pageIndex: widget.pageIndex, rect: { ...widget.rect },
        source: { kind: 'widget', sourceWidgetId: widget.sourceWidgetId }, binding: null,
        appearance: { ...DEFAULT_PDF_APPEARANCE, kind: widget.kind } };
    });
  return pdfLayoutDraftSchema.parse({ ...draft, placements: [...draft.placements, ...additions], nextPlacementNumber: next });
}

export function addPdfManualPlacement(
  draft: PdfLayoutDraft, pageIndex: number, rect: PdfRect, placementId?: string,
): PdfLayoutDraft {
  const used = new Set(draft.placements.map((placement) => placement.placementId));
  const next: PdfPlacement = {
    placementId: placementId ?? unusedPlacementId(`manual-${draft.nextPlacementNumber}`, used),
    number: draft.nextPlacementNumber, pageIndex, rect: pdfRectSchema.parse(rect),
    source: { kind: 'manual' }, binding: null, appearance: { ...DEFAULT_PDF_APPEARANCE },
  };
  return pdfLayoutDraftSchema.parse({ ...draft, placements: [...draft.placements, next], nextPlacementNumber: draft.nextPlacementNumber + 1 });
}

export function deletePdfPlacement(draft: PdfLayoutDraft, placementId: string): PdfLayoutDraft {
  const removed = draft.placements.find((placement) => placement.placementId === placementId);
  const ignoredWidgetIds = removed?.source.kind === 'widget'
    ? [...new Set([...draft.ignoredWidgetIds, removed.source.sourceWidgetId])] : [...draft.ignoredWidgetIds];
  // Invariant: deleting the highest number never lowers the persisted counter.
  return { ...draft, placements: draft.placements.filter((placement) => placement.placementId !== placementId), ignoredWidgetIds };
}

function unusedPlacementId(seed: string, used: Set<string>): string {
  const prefix = seed.slice(0, 220);
  let candidate = prefix;
  let suffix = 1;
  while (used.has(candidate)) candidate = `${prefix}-${suffix++}`;
  used.add(candidate);
  return candidate;
}

/** Boundary: normalize edges before taking differences; reverse drags use the same integer box. */
export function normalizePdfDragRect(x1: number, y1: number, x2: number, y2: number, width: number, height: number): PdfRect | null {
  if (![x1, y1, x2, y2, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const edge = (position: number, size: number) => Math.round(Math.max(0, Math.min(1, position / size)) * PDF_COORDINATE_MAX);
  const left = edge(Math.min(x1, x2), width), right = edge(Math.max(x1, x2), width);
  const top = edge(Math.min(y1, y2), height), bottom = edge(Math.max(y1, y2), height);
  const parsed = pdfRectSchema.safeParse({ x: left, y: top, width: right - left, height: bottom - top });
  return parsed.success ? parsed.data : null;
}
