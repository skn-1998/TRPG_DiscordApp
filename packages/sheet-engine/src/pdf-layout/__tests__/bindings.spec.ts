import {
  addPdfManualPlacement, clearInvalidPdfBindings, createPdfLayoutDraft, pdfBindingSchema,
  pdfBindingType, resolvePdfPlacementValues, validatePdfBindings, type PdfBinding,
} from '..';
import type { PdfAsset } from '../schema';
import type { SheetField, SheetTemplate } from '../../types';
import { validatePublishTemplate } from '../../publish';

const field = (uid: string, valueType: 'number' | 'boolean' | 'text' | 'select' = 'number'): SheetField => ({
  id: uid, uid, label: uid, type: 'scalar', valueType,
});
const fields: SheetField[] = [field('hp'), field('ready', 'boolean'),
  { ...field('bonus'), type: 'scalar', valueType: 'number', partsKeys: [{ id: 'gear', label: 'Gear' }] },
  { ...field('choice', 'select'), type: 'scalar', valueType: 'select', options: [{ value: 'a', label: '日本語' }] },
  { id: 'items', uid: 'items', label: 'Items', type: 'list', itemFields: [field('name', 'text'), field('count')] },
  { ...field('secret'), when: 'false', visibleTo: 'owner' },
  { id: 'computed', uid: 'computed', label: 'computed', type: 'computed', resultType: 'number', formula: '1' },
  { id: 'tags', uid: 'tags', label: 'tags', type: 'tag' },
];
const template: SheetTemplate = {
  templateId: 'template', name: 'Sheet', version: '1', schemaVersion: 3, tags: [], visibility: 'private',
  authorDiscordUserId: 'owner', sections: [{ id: 'main', label: 'Main', fields }], tables: [], settings: { rounding: 'floor' },
};
function layout(bindings: Array<PdfBinding | null>) {
  const asset: PdfAsset = { assetId: 'a', templateId: 'template', ownerId: 'owner', byteSize: 1, sha256: 'a'.repeat(64), detectorVersion: 'test',
    createdAt: '2026-11-30T00:00:00.000Z', widgets: [],
    pages: [{ pageIndex: 0, widthAtScale1: 600, heightAtScale1: 800, rotation: 0, cropBox: [0, 0, 600, 800], userUnit: 1 }] };
  let draft = createPdfLayoutDraft(asset);
  for (const binding of bindings) {
    draft = addPdfManualPlacement(draft, 0, { x: 0, y: 0, width: 100000, height: 100000 });
    draft.placements[draft.placements.length - 1].binding = binding;
  }
  return draft;
}
const bind = (fieldUid: string): PdfBinding => ({
  kind: 'field', fieldUid, expectedType: pdfBindingType(fields.find((item) => item.uid === fieldUid) ?? field(fieldUid)) ?? 'scalar:text',
});

describe('PDF binding resolution', () => {
  it('keeps missing, zero, false and true distinct', () => {
    const number = layout([bind('hp')]);
    expect(resolvePdfPlacementValues(template, {}, number).placements[0].status).toBe('missing');
    expect(resolvePdfPlacementValues(template, { hp: 0 }, number).placements[0]).toMatchObject({ status: 'value', text: '0' });
    const boolean = layout([bind('ready')]);
    expect(resolvePdfPlacementValues(template, {}, boolean).placements[0].status).toBe('missing');
    expect(resolvePdfPlacementValues(template, { ready: false }, boolean).placements[0]).toMatchObject({ status: 'value', text: '', checked: false });
    expect(resolvePdfPlacementValues(template, { ready: true }, boolean).placements[0]).toMatchObject({ checked: true, text: '✓' });
  });
  it('uses existing numeric parts semantics and explicit parts without writing values', () => {
    expect(validatePublishTemplate({ ...template, sections: [{ id: 'main', label: 'Main', fields: [fields[2]] }] }).ok).toBe(true);
    const values = { bonus: { parts: { base: 1, gear: 2, other: -1 } } };
    const before = JSON.stringify(values);
    const result = resolvePdfPlacementValues(template, values, layout([bind('bonus'), { ...bind('bonus'), part: 'gear' }]));
    expect(result.placements.map((item) => item.text)).toEqual(['2', '2']);
    expect(JSON.stringify(values)).toBe(before);
  });
  it('allows section-level base/other in declared-parts and free-parts modes', () => {
    const values = { bonus: { parts: { base: 3, other: -1 } } };
    for (const freeParts of [false, true]) {
      const numeric: SheetField = { ...field('bonus'), type: 'scalar', valueType: 'number',
        ...(freeParts ? { parts: true } : { partsKeys: [{ id: 'gear', label: 'Gear' }] }) };
      const candidate = { ...template, sections: [{ id: 'main', label: 'Main', fields: [numeric] }] };
      expect(validatePublishTemplate(candidate).ok).toBe(true);
      const draft = layout(['base', 'other'].map((part) => ({ ...bind('bonus'), part })));
      expect(validatePdfBindings(candidate, draft)).toEqual([]);
      expect(resolvePdfPlacementValues(candidate, values, draft).placements.map((item) => item.text)).toEqual(['3', '-1']);
    }
  });
  it('allows declared numeric list parts but refuses section-only base/other', () => {
    const numeric: SheetField = { ...field('amount'), type: 'scalar', valueType: 'number', partsKeys: [{ id: 'gear', label: 'Gear' }] };
    const candidate = { ...template, sections: [{ id: 'main', label: 'Main', fields: [
      { id: 'items', uid: 'items', label: 'Items', type: 'list' as const, itemFields: [numeric] },
    ] }] };
    expect(validatePublishTemplate(candidate).ok).toBe(true);
    const binding: PdfBinding = { kind: 'listCell', listFieldUid: 'items', columnFieldUid: 'amount', rowIndex: 1, expectedType: 'scalar:number', part: 'gear' };
    expect(validatePdfBindings(candidate, layout([binding]))).toEqual([]);
    expect(resolvePdfPlacementValues(candidate, { items: [{ amount: { parts: { gear: 9 } } }] }, layout([binding])).placements[0].text).toBe('9');
    for (const part of ['base', 'other', 'deleted']) expect(validatePdfBindings(candidate, layout([{ ...binding, part }]))).toHaveLength(1);
  });
  it('renders select labels and warns on unresolved options', () => {
    const draft = layout([bind('choice')]);
    expect(resolvePdfPlacementValues(template, { choice: 'a' }, draft).placements[0].text).toBe('日本語');
    expect(resolvePdfPlacementValues(template, { choice: 'removed' }, draft).warnings[0].code).toBe('select-option-missing');
  });
  it('allows the same UID in multiple placements', () => {
    expect(resolvePdfPlacementValues(template, { hp: 7 }, layout([bind('hp'), bind('hp')])).placements.map((item) => item.text)).toEqual(['7', '7']);
  });
  it('warns about row holes as well as overflow and follows current row order', () => {
    const bindings: PdfBinding[] = [1, 5].map((rowIndex) => ({ kind: 'listCell', listFieldUid: 'items', columnFieldUid: 'name', rowIndex, expectedType: 'scalar:text' }));
    const items = Array.from({ length: 7 }, (_, index) => ({ name: `Row ${index + 1}` }));
    const result = resolvePdfPlacementValues(template, { items }, layout(bindings));
    expect(result.placements.map((item) => item.text)).toEqual(['Row 1', 'Row 5']);
    expect(result.warnings[0]).toMatchObject({ code: 'unmapped-list-rows', rowIndexes: [2, 3, 4, 6, 7], count: 5 });
    expect(resolvePdfPlacementValues(template, { items: [...items].reverse() }, layout(bindings)).placements[0].text).toBe('Row 7');
  });
  it('keeps nonexistent fixed rows blank even when their computed column has an evaluation error', () => {
    const candidate = { ...template, sections: [{ id: 'main', label: 'Main', fields: [
      { id: 'items', uid: 'items', label: 'Items', type: 'list' as const, itemFields: [
        { id: 'result', uid: 'result', label: 'Result', type: 'computed' as const, resultType: 'number' as const, formula: '1' },
      ] },
    ] }] };
    const binding: PdfBinding = { kind: 'listCell', listFieldUid: 'items', columnFieldUid: 'result', rowIndex: 2, expectedType: 'computed:number' };
    const options = { errorFieldUids: new Set(['result']) };
    for (const values of [{}, { items: [] }, { items: [{}] }]) {
      expect(resolvePdfPlacementValues(candidate, values, layout([binding]), options).placements[0])
        .toMatchObject({ status: 'unmapped', text: '' });
    }
    expect(resolvePdfPlacementValues(candidate, { items: [{}, {}] }, layout([binding]), options).placements[0])
      .toMatchObject({ status: 'error', text: 'Error' });
  });
  it('distinguishes a missing value in an existing row from a nonexistent row', () => {
    const binding: PdfBinding = { kind: 'listCell', listFieldUid: 'items', columnFieldUid: 'name', rowIndex: 1, expectedType: 'scalar:text' };
    expect(resolvePdfPlacementValues(template, { items: [{}] }, layout([binding])).placements[0].status).toBe('missing');
    expect(resolvePdfPlacementValues(template, { items: [] }, layout([binding])).placements[0].status).toBe('unmapped');
  });
  it.each([0, -1, 1.5, 513])('rejects invalid row index %p', (rowIndex) => {
    expect(pdfBindingSchema.safeParse({ kind: 'listCell', listFieldUid: 'items', columnFieldUid: 'name', rowIndex, expectedType: 'scalar:text' }).success).toBe(false);
  });
  it('does not display invalid retained bindings and only clears copies explicitly', () => {
    const draft = layout([bind('deleted'), bind('tags'), { ...bind('bonus'), part: 'removed' }]);
    expect(validatePdfBindings(template, draft)).toHaveLength(3);
    expect(resolvePdfPlacementValues(template, { deleted: 'old' }, draft).placements.every((item) => item.status === 'invalid' && item.text === '')).toBe(true);
    const copy = clearInvalidPdfBindings(template, draft);
    expect(copy.draft.placements.every((item) => item.binding === null)).toBe(true);
    expect(draft.placements[0].binding).not.toBeNull();
  });
  it('does not expose conditional fields without an explicit display policy', () => {
    const draft = layout([bind('secret')]);
    expect(resolvePdfPlacementValues(template, { secret: 12 }, draft).placements[0].status).toBe('hidden');
    expect(resolvePdfPlacementValues(template, { secret: 12 }, draft, { canDisplay: () => true }).placements[0].text).toBe('12');
  });
  it('invalidates a retained binding when the same UID changes from text to number', () => {
    const draft = layout([{ kind: 'field', fieldUid: 'hp', expectedType: 'scalar:text' }]);
    expect(validatePdfBindings(template, draft)).toHaveLength(1);
    expect(resolvePdfPlacementValues(template, { hp: 7 }, draft).placements[0].status).toBe('invalid');
  });
  it('keeps evaluation failure and unmapped boxes distinguishable', () => {
    const result = resolvePdfPlacementValues(template, {}, layout([bind('computed'), null]), { errorFieldUids: new Set(['computed']) });
    expect(result.placements.map((item) => item.status)).toEqual(['error', 'unmapped']);
  });
  it('does not treat object prototype keys as values', () => {
    const custom = { ...template, sections: [{ id: 'main', label: 'Main', fields: [field('toString', 'text')] }] };
    expect(resolvePdfPlacementValues(custom, {}, layout([{ kind: 'field', fieldUid: 'toString', expectedType: 'scalar:text' }])).placements[0].status).toBe('missing');
  });
});
