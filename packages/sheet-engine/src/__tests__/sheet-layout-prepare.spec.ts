import {
  buildSheetLayoutRenderPlan,
  parseSheetLayouts,
  prepareSheetLayouts,
  validateSheetLayouts,
  type SheetLayout,
  type SheetTemplate,
} from '..';
import { baseTemplate } from './test-utils';

describe('card section order and removed items', () => {
  const limits = { maxLayouts: 10, maxTotalBytes: 10000 };

  it('prunes deleted references and preserves unknown keys and other layouts', () => {
    const { before, after, layouts: [layout] } = fixtures();
    const cards: SheetLayout = {
      ...layout, base: { pattern: '02' }, sectionOrder: ['removed_section', 'main'],
      removedItemUids: ['uid_removed_item', 'uid_plain'], future: { enabled: false },
    };
    const pdf: SheetLayout = { id: 'pdf', name: 'PDF', base: { pattern: 'pdf', pdfRevisionId: 'r1' } };
    const result = prepareSheetLayouts(before, after, [cards, pdf]);
    if (!result.ok) throw new Error('expected prepared layouts');
    expect(result.layouts).toEqual([{
      id: layout.id, name: layout.name, base: cards.base, sections: { main: { show: false } },
      sectionOrder: ['main'], removedItemUids: ['uid_plain'], future: cards.future,
    }, pdf]);
    expect(result.warnings.map(({ path }) => path)).toEqual(expect.arrayContaining([
      'layouts[0].sectionOrder[0]', 'layouts[0].removedItemUids[0]',
    ]));
    expect(validateSheetLayouts(after, result.layouts, cards.id, limits).ok).toBe(true);
    expect(prepareSheetLayouts(after, after, result.layouts)).toEqual({
      ok: true, layouts: result.layouts, warnings: [],
    });
  });

  it('rejects duplicate, unrelated and list targets, and keeps rejecting list show:false', () => {
    const { after, layouts: [layout] } = fixtures();
    after.sections[0].fields.push({
      type: 'list', id: 'gear', uid: 'gear', label: 'Gear',
      itemFields: [{ type: 'scalar', id: 'item', uid: 'item', label: 'Item', valueType: 'text' }],
    });
    const cards = {
      id: layout.id, name: layout.name, base: { pattern: '02' },
      sectionOrder: ['main', 'missing', 'main'],
      removedItemUids: ['gear', 'item', 'uid_plain', 'uid_plain'],
      items: { gear: { show: false } },
    };
    const result = validateSheetLayouts(after, [cards], cards.id, limits);
    expect(result.issues.map(({ code, path }) => [code, path])).toEqual([
      ['sheet-layout-ref-missing', 'layouts[0].sectionOrder[1]'],
      ['sheet-layout-duplicate-target', 'layouts[0].sectionOrder[2]'],
      ['sheet-layout-ref-missing', 'layouts[0].removedItemUids[0]'],
      ['sheet-layout-ref-missing', 'layouts[0].removedItemUids[1]'],
      ['sheet-layout-duplicate-target', 'layouts[0].removedItemUids[3]'],
      ['sheet-layout-list-hidden', 'layouts[0].items.gear.show'],
    ]);
    expect(parseSheetLayouts([{ ...cards, sectionOrder: [0] }]).ok).toBe(false);
  });

  it('keeps declaration indexes in the render plan, groups duplicate IDs, and appends new cards', () => {
    const { after, layouts: [layout] } = fixtures();
    const main = after.sections[0];
    after.sections = [
      main,
      { id: 'second', label: 'Second', fields: [] },
      { id: 'main', label: 'Legacy duplicate', fields: [] },
      { id: 'added', label: 'Added', fields: [] },
    ];
    const cards = {
      id: layout.id, name: layout.name, base: { pattern: '02' },
      sectionOrder: ['second', 'main'], removedItemUids: ['uid_plain'],
    };
    const result = validateSheetLayouts(after, [cards], cards.id, limits);
    expect(result.ok).toBe(true);
    const plan = buildSheetLayoutRenderPlan(after, [cards], cards.id);
    expect(plan.sections.map(({ sectionId }) => sectionId)).toEqual(['main', 'second', 'main', 'added']);
    expect(plan.cardSectionIndexes).toEqual([1, 0, 2, 3]);
    expect(plan.sections[0].items[1]).toMatchObject({ uid: 'uid_plain', hidden: false, removed: true });
    const legacy = buildSheetLayoutRenderPlan(after, [layout], layout.id);
    expect(legacy.cardSectionIndexes).toBeUndefined();
  });
});

function fixtures(): {
  before: SheetTemplate;
  after: SheetTemplate;
  layouts: SheetLayout[];
} {
  const after = baseTemplate({
    sections: [{
      id: 'main',
      label: 'Main',
      layout: { preset: 'grid', columns: 4 },
      fields: [
        {
          id: 'wide',
          uid: 'uid_wide',
          label: 'Wide',
          type: 'scalar',
          valueType: 'text',
          layout: { span: 2 },
        },
        {
          id: 'plain',
          uid: 'uid_plain',
          label: 'Plain',
          type: 'scalar',
          valueType: 'text',
        },
      ],
    }],
  });
  const before: SheetTemplate = {
    ...after,
    sections: [
      {
        ...after.sections[0],
        fields: [
          ...after.sections[0].fields,
          {
            id: 'removed_item',
            uid: 'uid_removed_item',
            label: 'Removed item',
            type: 'scalar',
            valueType: 'text',
          },
        ],
      },
      { id: 'removed_section', label: 'Removed section', fields: [] },
    ],
  };
  const layouts: SheetLayout[] = [{
    id: 'layout_a',
    name: 'Layout A',
    base: { pattern: 'stack' },
    sections: {
      removed_section: { show: false },
      main: { show: false },
    },
    items: {
      uid_removed_item: { show: false },
      uid_wide: { width: 2 },
    },
  }];

  return { before, after, layouts };
}

// Test intent: layout-s8-decisions-2026-11-03.md の節「大粒度レビュー③の所見と決めたこと（2026-11-17）」の項「見せ方を整える順の写し」に対し、
// 保存する見せ方を整える 3 段（parse → 消えた参照の掃除 → 正規化）を、この関数がこの順で掛けることを固定する。掃除の規則は契約 C-30、差分の形は契約 C-41。
describe('prepareSheetLayouts', () => {
  it.each([
    [null],
    [[{}]],
  ])('parse に通らない入力は issues を返し、掃除と正規化へ進まない', (input: unknown) => {
    const result = prepareSheetLayouts(null, fixtures().after, input);
    const parsed = parseSheetLayouts(input);

    expect(result.ok).toBe(false);
    expect(parsed.ok).toBe(false);
    if (result.ok || parsed.ok) throw new Error('expected invalid layouts');
    expect(result.issues.length).toBeGreaterThanOrEqual(1);
    expect(result.issues).toEqual(parsed.issues);
  });

  it('前の状態にあって今の状態に無い参照を除いてから差分の形に正規化し、掃除の警告を返す', () => {
    const { before, after, layouts } = fixtures();

    const result = prepareSheetLayouts(before, after, layouts);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected prepared layouts');
    expect(result.layouts).toEqual([{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      sections: { main: { show: false } },
    }]);
    expect(result.warnings).toEqual([
      {
        code: 'sheet-layout-ref-removed',
        path: 'layouts[0].sections.removed_section',
        message: 'Removed the override for section "removed_section" because the section no longer exists.',
      },
      {
        code: 'sheet-layout-ref-removed',
        path: 'layouts[0].items.uid_removed_item',
        message: 'Removed the adjustment for item "uid_removed_item" because the item no longer exists.',
      },
    ]);
  });

  it('前の状態が null のときは何も除かず、警告は空になる', () => {
    const { after, layouts } = fixtures();

    const result = prepareSheetLayouts(null, after, layouts);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected prepared layouts');
    expect(result.warnings).toEqual([]);
    expect(result.layouts).toEqual([{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      sections: {
        removed_section: { show: false },
        main: { show: false },
      },
      items: { uid_removed_item: { show: false } },
    }]);
  });

  it('入力の layouts を書き換えない', () => {
    const { before, after, layouts } = fixtures();
    const beforeCall = JSON.stringify(layouts);

    prepareSheetLayouts(before, after, layouts);

    expect(JSON.stringify(layouts)).toBe(beforeCall);
  });

  // Test intent: 契約 C-41（下地から解決される値と同じ指定は、保存時の正規化で除く。下地の値には、ひな形の field.layout を含む）に対し、正規化へ渡すひな形が今の状態（保存する側のひな形）であることを固定する。
  // 前の状態と今の状態で、同じ項目の幅を変える。前の状態の幅で比べる実装は、今の幅と同じ指定を残し、今の幅と違う指定を黙って消すので、ここで赤になる。
  it('正規化は今の状態のひな形の幅で比べ、前の状態の幅は使わない', () => {
    const after = baseTemplate({
      sections: [{
        id: 'main',
        label: 'Main',
        layout: { preset: 'grid', columns: 4 },
        fields: [
          {
            id: 'narrowed',
            uid: 'uid_narrowed',
            label: 'Narrowed',
            type: 'scalar',
            valueType: 'text',
            layout: { span: 2 },
          },
          {
            id: 'unspanned',
            uid: 'uid_unspanned',
            label: 'Unspanned',
            type: 'scalar',
            valueType: 'text',
          },
        ],
      }],
    });
    const before: SheetTemplate = {
      ...after,
      sections: [{
        ...after.sections[0],
        fields: [
          { ...after.sections[0].fields[0], layout: { span: 3 } },
          { ...after.sections[0].fields[1], layout: { span: 3 } },
        ],
      }],
    };
    const layouts: SheetLayout[] = [{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      items: {
        uid_narrowed: { width: 2 },
        uid_unspanned: { width: 3 },
      },
    }];

    const result = prepareSheetLayouts(before, after, layouts);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected prepared layouts');
    expect(result.warnings).toEqual([]);
    expect(result.layouts).toEqual([{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      items: { uid_unspanned: { width: 3 } },
    }]);
  });
});
