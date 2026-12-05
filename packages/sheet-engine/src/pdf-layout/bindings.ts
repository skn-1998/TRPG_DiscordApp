import { resolveNumberValue } from '../evaluator';
import { isPartsRecordValue } from '../parts-value';
import { canonicalFieldPath, readAliasedValue } from '../template-index';
import type { EvaluationResult, SheetField, SheetTemplate } from '../types';
import { pdfBindingSchema, type PdfBinding, type PdfBindingType, type PdfLayoutDraft, type PdfLayoutIssue } from './schema';

interface BindingTarget { field: SheetField; parent?: SheetField; sectionId: string }
export interface PdfBindingWarning {
  code: 'binding-invalid' | 'value-invalid' | 'select-option-missing' | 'unmapped-list-rows';
  placementId?: string;
  listFieldUid?: string;
  rowIndexes?: number[];
  count?: number;
}
export interface PdfPlacementValue {
  placementId: string;
  status: 'value' | 'missing' | 'error' | 'unmapped' | 'invalid' | 'hidden';
  text: string;
  checked?: boolean;
}
export interface PdfValueResolutionOptions {
  /** Boundary: caller supplies its common display policy, including `when`; this is not an authorization callback. */
  canDisplay?: (field: SheetField, binding: PdfBinding) => boolean;
  rows?: EvaluationResult['rows'];
  errorFieldUids?: ReadonlySet<string>;
}

function findTarget(template: SheetTemplate, binding: PdfBinding): BindingTarget | undefined {
  for (const section of template.sections) {
    if (binding.kind === 'field') {
      const field = section.fields.find((candidate) => candidate.uid === binding.fieldUid);
      if (field) return { field, sectionId: section.id };
    } else {
      const parent = section.fields.find((candidate) => candidate.uid === binding.listFieldUid);
      if (parent?.type !== 'list') continue;
      const field = parent.itemFields.find((candidate) => candidate.uid === binding.columnFieldUid);
      if (field) return { field, parent, sectionId: section.id };
    }
  }
  return undefined;
}

export function pdfBindingType(field: SheetField): PdfBindingType | null {
  if (field.type === 'scalar') return `scalar:${field.valueType}`;
  if (field.type === 'computed') return `computed:${field.resultType}`;
  if (field.type === 'roll' || field.type === 'track') return field.type;
  return null;
}

function validPart(target: BindingTarget, part: string | undefined): boolean {
  if (part === undefined) return true;
  const { field, parent } = target;
  if (field.type !== 'scalar' || field.valueType !== 'number') return false;
  if (parent) {
    // Boundary: list cells accept declared keys only; base/other belong to section-level resource updates.
    return part !== 'base' && part !== 'other' && field.partsKeys?.some((candidate) => candidate.id === part) === true;
  }
  return (field.parts === true || field.partsKeys !== undefined)
    && (part === 'base' || part === 'other' || field.partsKeys?.some((candidate) => candidate.id === part) === true);
}

export function validatePdfBindings(template: SheetTemplate, layout: Pick<PdfLayoutDraft, 'placements'>): PdfLayoutIssue[] {
  const issues: PdfLayoutIssue[] = [];
  layout.placements.forEach((placement, index) => {
    if (placement.binding === null) return;
    const parsed = pdfBindingSchema.safeParse(placement.binding);
    const target = parsed.success ? findTarget(template, parsed.data) : undefined;
    if (!target || pdfBindingType(target.field) !== placement.binding.expectedType || !validPart(target, placement.binding.part)) {
      issues.push({ code: 'binding-invalid', path: `placements.${index}.binding`,
        message: 'Binding must reference a supported field and a declared numeric part in this template.' });
    }
  });
  return issues;
}

/** Only server-generated copies and explicit editor repair call this; new submitted bindings must be rejected. */
export function clearInvalidPdfBindings<T extends Pick<PdfLayoutDraft, 'placements'>>(
  template: SheetTemplate, draft: T,
): { draft: T; warnings: PdfBindingWarning[] } {
  const invalid = new Set(validatePdfBindings(template, draft).map((issue) => Number(issue.path.split('.')[1])));
  return {
    draft: { ...draft, placements: draft.placements.map((placement, index) => invalid.has(index) ? { ...placement, binding: null } : placement) },
    warnings: [...invalid].map((index) => ({ code: 'binding-invalid', placementId: draft.placements[index].placementId })),
  };
}

/**
 * Values are the existing display-value snapshot, never a second evaluation of character data.
 * Boundary: access to template, asset, revision and character must already be checked by the owner-only API.
 */
export function resolvePdfPlacementValues(
  template: SheetTemplate, values: Readonly<Record<string, unknown>>,
  layout: Pick<PdfLayoutDraft, 'placements'>, options: PdfValueResolutionOptions = {},
): { placements: PdfPlacementValue[]; warnings: PdfBindingWarning[] } {
  const warnings: PdfBindingWarning[] = [];
  const representedRows = new Map<string, Set<number>>();
  const invalidIndexes = new Set(validatePdfBindings(template, layout).map((issue) => Number(issue.path.split('.')[1])));
  const placements = layout.placements.map((placement, index): PdfPlacementValue => {
    const result = (status: PdfPlacementValue['status'], text = '', checked?: boolean): PdfPlacementValue => ({
      placementId: placement.placementId, status, text, ...(checked === undefined ? {} : { checked }),
    });
    const binding = placement.binding;
    if (binding === null) return result('unmapped');
    if (invalidIndexes.has(index)) {
      warnings.push({ code: 'binding-invalid', placementId: placement.placementId });
      return result('invalid');
    }
    const target = findTarget(template, binding)!;
    const canDisplay = (field: SheetField) => {
      try { return options.canDisplay ? options.canDisplay(field, binding) : !field.when; }
      catch { return false; }
    };
    // Fail closed for conditional fields until the caller supplies the shared condition policy.
    if (!canDisplay(target.field) || (target.parent && !canDisplay(target.parent))) return result('hidden');
    let raw: unknown;
    if (binding.kind === 'field') {
      raw = readFieldValue(values, target.field, target.sectionId);
    } else {
      const rowSet = representedRows.get(binding.listFieldUid) ?? new Set<number>();
      rowSet.add(binding.rowIndex);
      representedRows.set(binding.listFieldUid, rowSet);
      const rows = readFieldValue(values, target.parent!, target.sectionId);
      // Boundary: a fixed slot beyond the character's rows is blank, not a missing scalar or a calculation failure.
      if (!Array.isArray(rows) || binding.rowIndex > rows.length) return result('unmapped');
      const row = rows[binding.rowIndex - 1];
      if (isRecord(row)) raw = readAliasedValue(row, [target.field.uid, target.field.id]);
      if (target.field.type === 'computed' || target.field.type === 'roll') {
        const evaluatedRow = own(options.rows, binding.listFieldUid)?.[binding.rowIndex - 1];
        const evaluatedValue = own(evaluatedRow, target.field.uid);
        if (evaluatedValue) raw = evaluatedValue.value;
      }
    }
    if (options.errorFieldUids?.has(target.field.uid)) return result('error', 'Error');
    if (raw === undefined || raw === null || raw === '') return result('missing');
    if (binding.part !== undefined) {
      raw = isPartsRecordValue(raw) ? own(raw.parts, binding.part) : undefined;
      if (raw === undefined || raw === null || raw === '') return result('missing');
    }
    const field = target.field;
    const type = field.type === 'scalar' ? field.valueType : field.type === 'computed' ? field.resultType : 'number';
    if (type === 'boolean') {
      if (typeof raw === 'boolean') return result('value', raw ? '✓' : '', raw);
    } else if (type === 'select' && field.type === 'scalar') {
      const option = field.options?.find((candidate) => candidate.value === raw);
      if (option) return result('value', option.label);
      warnings.push({ code: 'select-option-missing', placementId: placement.placementId });
      return result('error');
    } else if (type === 'number') {
      try {
        const number = resolveNumberValue(field.uid, raw);
        if (Number.isFinite(number)) return result('value', String(number));
      } catch { /* Invalid raw values stay distinguishable from missing and zero. */ }
    } else if (typeof raw === 'string') {
      return result('value', raw);
    }
    warnings.push({ code: 'value-invalid', placementId: placement.placementId });
    return result('error', 'Error');
  });
  for (const [listFieldUid, indexes] of representedRows) {
    const parent = template.sections.flatMap((section) => section.fields.map((field) => ({ section, field })))
      .find(({ field }) => field.uid === listFieldUid);
    const rows = parent ? readFieldValue(values, parent.field, parent.section.id) : undefined;
    if (!Array.isArray(rows)) continue;
    const rowIndexes = Array.from({ length: rows.length }, (_, index) => index + 1).filter((index) => !indexes.has(index));
    if (rowIndexes.length) warnings.push({ code: 'unmapped-list-rows', listFieldUid, rowIndexes, count: rowIndexes.length });
  }
  return { placements, warnings };
}

function readFieldValue(values: Readonly<Record<string, unknown>>, field: SheetField, sectionId: string): unknown {
  return readAliasedValue(values as Record<string, unknown>, [field.uid, canonicalFieldPath(sectionId, field.id), field.id]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own<T>(object: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return object && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}
