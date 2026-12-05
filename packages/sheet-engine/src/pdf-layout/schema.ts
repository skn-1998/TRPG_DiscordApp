import { z } from 'zod';

export const PDF_COORDINATE_MAX = 1_000_000;
export const PDF_LAYOUT_LIMITS = Object.freeze({
  fileBytes: 20 * 1024 * 1024,
  pages: 20,
  placements: 2000,
  rowIndex: 512,
  layoutBytes: 1024 * 1024,
  viewportSide: 16384,
  viewportPixels: 16777216,
});

const id = z.string().min(1).max(256);
const positiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const coordinate = z.number().int().min(0).max(PDF_COORDINATE_MAX);
export const pdfRectSchema = z.object({
  x: coordinate,
  y: coordinate,
  width: coordinate.positive(),
  height: coordinate.positive(),
}).strict().refine((rect) => rect.x + rect.width <= PDF_COORDINATE_MAX
  && rect.y + rect.height <= PDF_COORDINATE_MAX, 'Rectangle must remain inside the page.');

export const pdfPageSchema = z.object({
  pageIndex: z.number().int().min(0).max(PDF_LAYOUT_LIMITS.pages - 1),
  widthAtScale1: z.number().positive().max(PDF_LAYOUT_LIMITS.viewportSide),
  heightAtScale1: z.number().positive().max(PDF_LAYOUT_LIMITS.viewportSide),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  cropBox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  userUnit: z.number().positive(),
}).strict().refine((page) => page.widthAtScale1 * page.heightAtScale1 <= PDF_LAYOUT_LIMITS.viewportPixels,
  'Page viewport exceeds the pixel budget.')
  .refine((page) => page.cropBox[0] < page.cropBox[2] && page.cropBox[1] < page.cropBox[3],
    'Crop box must have positive width and height.');

export const pdfWidgetSchema = z.object({
  sourceWidgetId: id,
  pageIndex: z.number().int().nonnegative(),
  kind: z.enum(['text', 'checkbox']),
  rect: pdfRectSchema,
  fieldName: z.string().max(4096).optional(),
}).strict();

export const pdfAssetSchema = z.object({
  assetId: id,
  templateId: id,
  ownerId: id,
  byteSize: positiveInteger.max(PDF_LAYOUT_LIMITS.fileBytes),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  detectorVersion: id,
  pages: z.array(pdfPageSchema).min(1).max(PDF_LAYOUT_LIMITS.pages),
  widgets: z.array(pdfWidgetSchema).max(PDF_LAYOUT_LIMITS.placements),
  warnings: z.array(z.string().max(512)).max(100).optional(),
  createdAt: z.string().datetime(),
}).strict().superRefine((asset, context) => {
  const pageIds = new Set(asset.pages.map((page) => page.pageIndex));
  if (asset.pages.some((page, index) => page.pageIndex !== index)) {
    context.addIssue({ code: 'custom', path: ['pages'], message: 'Pages must be consecutive and ordered from zero.' });
  }
  const widgetIds = new Set<string>();
  asset.widgets.forEach((widget, index) => {
    if (!pageIds.has(widget.pageIndex) || widgetIds.has(widget.sourceWidgetId)) {
      context.addIssue({ code: 'custom', path: ['widgets', index], message: 'Widget page must exist and widget ID must be unique.' });
    }
    widgetIds.add(widget.sourceWidgetId);
  });
});

// Boundary: the value source contains no PDF coordinates, renderer state, or expressions.
export const pdfBindingTypeSchema = z.enum([
  'scalar:number', 'scalar:text', 'scalar:boolean', 'scalar:select',
  'computed:number', 'computed:text', 'computed:boolean', 'computed:dice', 'roll', 'track',
]);
export const pdfBindingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('field'), fieldUid: id, expectedType: pdfBindingTypeSchema, part: id.optional() }).strict(),
  z.object({
    kind: z.literal('listCell'), listFieldUid: id, columnFieldUid: id,
    rowIndex: positiveInteger.max(PDF_LAYOUT_LIMITS.rowIndex), expectedType: pdfBindingTypeSchema, part: id.optional(),
  }).strict(),
]);

export const pdfAppearanceSchema = z.object({
  kind: z.enum(['text', 'checkbox']),
  fontSizeAtScale1: z.number().positive().max(512),
  minFontSizeAtScale1: z.number().positive().max(512),
  align: z.enum(['left', 'center', 'right']),
  multiline: z.boolean(),
  overflow: z.enum(['shrink', 'clip']),
}).strict().refine((appearance) => appearance.minFontSizeAtScale1 <= appearance.fontSizeAtScale1,
  'Minimum font size must not exceed font size.');

export const pdfPlacementSchema = z.object({
  placementId: id,
  number: positiveInteger,
  pageIndex: z.number().int().nonnegative(),
  rect: pdfRectSchema,
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('widget'), sourceWidgetId: id }).strict(),
    z.object({ kind: z.literal('manual') }).strict(),
  ]),
  binding: pdfBindingSchema.nullable(),
  appearance: pdfAppearanceSchema,
}).strict();

const draftShape = {
  assetId: id,
  basePdfRevisionId: id.nullable(),
  schemaVersion: z.literal(1),
  coordinateSpace: z.literal('page-view-v1'),
  nextPlacementNumber: positiveInteger,
  placements: z.array(pdfPlacementSchema).max(PDF_LAYOUT_LIMITS.placements),
  ignoredWidgetIds: z.array(id).max(PDF_LAYOUT_LIMITS.placements),
};

function checkNumbering(draft: {
  placements: Array<{ placementId: string; number: number; source: { kind: string; sourceWidgetId?: string } }>;
  nextPlacementNumber: number; ignoredWidgetIds: string[];
}, context: z.RefinementCtx): void {
  const ids = new Set<string>();
  const numbers = new Set<number>();
  const sources = new Set<string>();
  draft.placements.forEach((placement, index) => {
    if (ids.has(placement.placementId) || numbers.has(placement.number)
      || placement.number >= draft.nextPlacementNumber) {
      context.addIssue({ code: 'custom', path: ['placements', index], message: 'Placement IDs/numbers must be unique and below the next number.' });
    }
    ids.add(placement.placementId);
    numbers.add(placement.number);
    if (placement.source.kind === 'widget' && placement.source.sourceWidgetId) {
      const widgetId = placement.source.sourceWidgetId;
      if (sources.has(widgetId) || draft.ignoredWidgetIds.includes(widgetId)) {
        context.addIssue({ code: 'custom', path: ['placements', index, 'source'], message: 'A widget cannot be repeated or ignored while placed.' });
      }
      sources.add(widgetId);
    }
  });
  if (new Set(draft.ignoredWidgetIds).size !== draft.ignoredWidgetIds.length) {
    context.addIssue({ code: 'custom', path: ['ignoredWidgetIds'], message: 'Ignored widget IDs must be unique.' });
  }
}

export const pdfLayoutDraftSchema = z.object(draftShape).strict().superRefine(checkNumbering);
export const pdfLayoutRevisionSchema = z.object({
  ...draftShape,
  pdfRevisionId: id,
  templateId: id,
  ownerId: id,
  createdAt: z.string().datetime(),
}).strict().superRefine(checkNumbering);

export type PdfRect = z.infer<typeof pdfRectSchema>;
export type PdfPage = z.infer<typeof pdfPageSchema>;
export type PdfWidget = z.infer<typeof pdfWidgetSchema>;
export type PdfAsset = z.infer<typeof pdfAssetSchema>;
export type PdfBinding = z.infer<typeof pdfBindingSchema>;
export type PdfBindingType = z.infer<typeof pdfBindingTypeSchema>;
export type PdfPlacement = z.infer<typeof pdfPlacementSchema>;
export type PdfAppearance = z.infer<typeof pdfAppearanceSchema>;

/** 描画に渡すPDF配置。式・binding・character全体は含めない。原本は別のバイト入力。 */
export const pdfImageDocumentSchema = z.object({
  kind: z.literal('pdf'),
  overlays: z.array(z.object({
    pageIndex: z.number().int().min(0).max(PDF_LAYOUT_LIMITS.pages - 1),
    rect: pdfRectSchema, appearance: pdfAppearanceSchema, text: z.string(),
  }).strict()).max(PDF_LAYOUT_LIMITS.placements),
}).strict();
export type PdfImageDocument = z.infer<typeof pdfImageDocumentSchema>;
export type PdfLayoutDraft = z.infer<typeof pdfLayoutDraftSchema>;
export type PdfLayoutRevision = z.infer<typeof pdfLayoutRevisionSchema>;

export interface PdfLayoutIssue { code: string; path: string; message: string }

export function pdfLayoutDraftFromRevision(revision: PdfLayoutRevision): PdfLayoutDraft {
  const { pdfRevisionId, templateId: _templateId, ownerId: _ownerId, createdAt: _createdAt, ...draft } = revision;
  return { ...draft, basePdfRevisionId: pdfRevisionId };
}
