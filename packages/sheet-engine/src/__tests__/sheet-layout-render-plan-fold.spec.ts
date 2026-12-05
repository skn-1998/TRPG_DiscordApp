import {
  buildSheetLayoutRenderPlan,
  type SheetField,
  type SheetLayout,
  type SheetSection,
  type SheetTemplate,
} from '..';
import { baseTemplate } from './test-utils';

type ScalarField = Extract<SheetField, { type: 'scalar' }>;
type ListField = Extract<SheetField, { type: 'list' }>;

function scalar(uid: string, overrides: Partial<ScalarField> = {}): ScalarField {
  return {
    id: `id_${uid}`,
    uid,
    label: uid,
    type: 'scalar',
    valueType: 'text',
    ...overrides,
  };
}

function list(uid: string, columnUids: string[] = [`${uid}_column`]): ListField {
  return {
    id: `id_${uid}`,
    uid,
    label: uid,
    type: 'list',
    itemFields: columnUids.map((columnUid) => scalar(columnUid)),
  };
}

function section(
  id: string,
  fields: SheetField[],
  layout?: unknown,
): SheetSection {
  return { id, label: id, fields, ...(layout === undefined ? {} : { layout }) };
}

function template(...sections: SheetSection[]): SheetTemplate {
  return baseTemplate({ sections });
}

function layout(overrides: Record<string, unknown> = {}): SheetLayout {
  return {
    id: 'layout',
    name: 'Layout',
    base: { pattern: 'sheet-base' },
    ...overrides,
  } as SheetLayout;
}

function render(sheet: SheetTemplate, applied: SheetLayout) {
  return buildSheetLayoutRenderPlan(sheet, [applied], applied.id);
}

function item(fieldIndex: number, uid: string, overrides: Record<string, unknown> = {}) {
  return {
    fieldIndex,
    uid,
    hidden: false,
    baseSpan: null,
    collapsed: false,
    ...overrides,
  };
}

function listItem(
  fieldIndex: number,
  uid: string,
  columnUids: string[],
  overrides: Record<string, unknown> = {},
) {
  return item(fieldIndex, uid, {
    columns: columnUids.map((columnUid, itemFieldIndex) => ({ itemFieldIndex, uid: columnUid })),
    ...overrides,
  });
}

function renderedSection(
  sectionId: string,
  items: unknown[],
  overrides: Record<string, unknown> = {},
) {
  return {
    sectionId,
    hidden: false,
    method: { kind: 'base' },
    knobs: {},
    sectionLayout: { mode: 'stack', columns: null },
    items,
    ...overrides,
  };
}

describe('buildSheetLayoutRenderPlan layout folding', () => {
  // Test intent: rows の指定順を fieldIndex の並べ替えへ写し、未記載項目を宣言順で補う。
  it('T-71: rows の c・a の後ろへ未記載の b・d をひな形順で置く', () => {
    const sheet = template(section('main', [scalar('a'), scalar('b'), scalar('c'), scalar('d')]));
    const result = render(sheet, layout({
      sections: { main: { rows: [{ uid: 'c', width: 3 }, { uid: 'a' }] } },
    }));
    const differingOrderSheet = template(section('main', [
      scalar('z'), scalar('y'), scalar('x'), scalar('w'),
    ]));
    const differingOrder = render(differingOrderSheet, layout({
      sections: { main: { rows: [{ uid: 'x' }] } },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [
        item(2, 'c', { width: 3 }),
        item(0, 'a'),
        item(1, 'b'),
        item(3, 'd'),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(result.warnings).toEqual([]);
    expect(differingOrder.sections).toEqual([
      renderedSection('main', [
        item(2, 'x'), item(0, 'z'), item(1, 'y'), item(3, 'w'),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(differingOrder.warnings).toEqual([]);
  });

  // Test intent: 欄も rows の対象として並べ、未記載時と記載時の位置および受ける調整を区別する。
  it('U-15: 欄は未記載なら残りの宣言順、記載なら rows の位置で display と collapsed を受ける', () => {
    const sheet = template(section('main', [scalar('a'), list('entries', ['column']), scalar('b')]));
    const omitted = render(sheet, layout({
      sections: { main: { rows: [{ uid: 'b' }] } },
    }));
    const placed = render(sheet, layout({
      sections: {
        main: { rows: [{ uid: 'entries', display: 'ledger', collapsed: true }] },
      },
    }));
    const leadingListSheet = template(section('main', [
      list('leading_entries', ['leading_column']), scalar('a'), scalar('b'),
    ]));
    const leadingList = render(leadingListSheet, layout({
      sections: { main: { rows: [{ uid: 'b' }] } },
    }));

    expect(omitted.sections).toEqual([
      renderedSection('main', [
        item(2, 'b'),
        item(0, 'a'),
        listItem(1, 'entries', ['column']),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(placed.sections).toEqual([
      renderedSection('main', [
        listItem(1, 'entries', ['column'], { display: 'ledger', collapsed: true }),
        item(0, 'a'),
        item(2, 'b'),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(leadingList.sections).toEqual([
      renderedSection('main', [
        item(2, 'b'),
        listItem(0, 'leading_entries', ['leading_column']),
        item(1, 'a'),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(omitted.warnings).toEqual([]);
    expect(placed.warnings).toEqual([]);
    expect(leadingList.warnings).toEqual([]);
  });

  // Test intent: 見せ方作成後に増えた項目を allowlist の外へ落とさず、方式に応じた既定位置へ残す。
  it('T-62: 後から足した項目は rows の末尾、pattern のまとまりではひな形順に残る', () => {
    const rowsLayout = layout({ sections: { main: { rows: [{ uid: 'b' }] } } });
    const patternLayout = layout({ sections: { main: { pattern: 'cards' } } });
    const sheet = template(section('main', [scalar('a'), scalar('b'), scalar('added')]));
    const rows = render(sheet, rowsLayout);
    const pattern = render(sheet, patternLayout);

    expect(rows.sections).toEqual([
      renderedSection('main', [item(1, 'b'), item(0, 'a'), item(2, 'added')], {
        method: { kind: 'rows' },
      }),
    ]);
    expect(pattern.sections).toEqual([
      renderedSection('main', [item(0, 'a'), item(1, 'b'), item(2, 'added')], {
        method: { kind: 'pattern', pattern: 'cards' },
      }),
    ]);
  });

  // Test intent: 各種の参照残骸だけを無視し、同じ見せ方の有効な調整と全項目を残す。
  it('T-02/C-02: 消えたまとまり・項目と rows の範囲外 4 種を場所つきで警告する', () => {
    const sheet = template(
      section('main', [scalar('a'), scalar('b'), list('entries', ['column'])]),
      section('other', [scalar('other_item')]),
    );
    const result = render(sheet, layout({
      sections: {
        gone_section: { show: false, rows: [{ uid: 'inner_gone' }] },
        main: {
          rows: [
            { uid: 'a', width: 2 },
            { uid: 'gone_row' },
            { uid: 'column' },
            { uid: 'other_item' },
            { uid: 'rowId' },
          ],
        },
      },
      items: {
        gone_item: { show: false },
        b: { display: 'badge' },
      },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [
        item(0, 'a', { width: 2 }),
        item(1, 'b', { display: 'badge' }),
        listItem(2, 'entries', ['column']),
      ], { method: { kind: 'rows' } }),
      renderedSection('other', [item(0, 'other_item')]),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].sections.gone_section' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].sections.main.rows[1].uid' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].sections.main.rows[2].uid' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].sections.main.rows[3].uid' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].sections.main.rows[4].uid' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].items.gone_item' }),
    ]);
  });

  // Test intent: pattern と rows の併記では rows を完全に読まず、下地・隠す指定・つまみ・items だけを使う。
  it('C-13: 併記の残骸は base へ退化し、rows の参照警告や重複判定を出さない', () => {
    const sheet = template(section('main', [scalar('a'), scalar('b')]));
    const result = render(sheet, layout({
      sections: {
        main: {
          pattern: 'cards',
          rows: [{ uid: 'missing' }, { uid: 'a', width: 2 }],
          show: false,
          columns: 3,
        },
      },
      items: { a: { width: 4 } },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [item(0, 'a', { width: 4 }), item(1, 'b')], {
        hidden: true,
        method: { kind: 'base' },
        knobs: { columns: 3 },
      }),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-pattern-rows-conflict',
        path: 'layouts[0].sections.main',
      }),
    ]);
  });

  // Test intent: rows 内は先勝ち、items との重なりは rows 勝ちとし、pattern の items は捨てない。
  it('U-31: 重複は捨てる側の場所で警告し、rows の先頭の調整を採る', () => {
    const sheet = template(section('main', [scalar('a')]));
    const rows = render(sheet, layout({
      sections: { main: { rows: [{ uid: 'a', width: 2 }, { uid: 'a', width: 3 }] } },
      items: { a: { width: 4 } },
    }));
    const pattern = render(sheet, layout({
      sections: { main: { pattern: 'cards' } },
      items: { a: { width: 5 } },
    }));
    const listSheet = template(section('main', [list('entries', ['column'])]));
    const overlappingList = render(listSheet, layout({
      sections: { main: { rows: [{ uid: 'entries', display: 'row-ledger' }] } },
      items: { entries: { display: 'item-ledger' } },
    }));

    expect(rows.sections).toEqual([
      renderedSection('main', [item(0, 'a', { width: 2 })], { method: { kind: 'rows' } }),
    ]);
    expect(rows.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-duplicate-target', path: 'layouts[0].sections.main.rows[1].uid' }),
      expect.objectContaining({ code: 'sheet-layout-duplicate-target', path: 'layouts[0].items.a' }),
    ]);
    expect(pattern.sections).toEqual([
      renderedSection('main', [item(0, 'a', { width: 5 })], {
        method: { kind: 'pattern', pattern: 'cards' },
      }),
    ]);
    expect(pattern.warnings).toEqual([]);
    expect(overlappingList.sections).toEqual([
      renderedSection('main', [
        listItem(0, 'entries', ['column'], { display: 'row-ledger' }),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(overlappingList.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-duplicate-target',
        path: 'layouts[0].items.entries',
      }),
    ]);
  });

  // Test intent: 1 つの rows に混在する調整・参照・重複の警告を行の添字順に保つ。
  it('U-31: rows の異なる警告を行の添字順で返す', () => {
    const sheet = template(section('main', [scalar('a'), scalar('b')]));
    const result = render(sheet, layout({
      sections: {
        main: {
          rows: [
            { uid: 'a', collapsed: true },
            { uid: 'missing' },
            { uid: 'a' },
            { uid: 'b', trailingUnknown: 1 },
          ],
        },
      },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [item(0, 'a'), item(1, 'b')], { method: { kind: 'rows' } }),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-key-ignored',
        path: 'layouts[0].sections.main.rows[0].collapsed',
      }),
      expect.objectContaining({
        code: 'sheet-layout-ref-missing',
        path: 'layouts[0].sections.main.rows[1].uid',
      }),
      expect.objectContaining({
        code: 'sheet-layout-duplicate-target',
        path: 'layouts[0].sections.main.rows[2].uid',
      }),
      expect.objectContaining({
        code: 'sheet-layout-key-ignored',
        path: 'layouts[0].sections.main.rows[3].trailingUnknown',
      }),
    ]);
  });

  // Test intent: 対象種別ごとの許可鍵だけを受け、同じ調整に併記した有効鍵は効かせたまま残りを警告する。
  it('U-22: 固定項目・欄・欄の列の読まない鍵を items と rows の各 path で警告する', () => {
    const sheet = template(section('main', [
      scalar('fixed'),
      list('item_list', ['column']),
      list('row_list', ['row_column']),
      scalar('row_fixed'),
    ]));
    const result = render(sheet, layout({
      sections: {
        main: {
          rows: [{
            uid: 'row_list',
            display: 'row-ledger',
            collapsed: true,
            width: 8,
            rowUnknown: 'ignored',
          }, {
            uid: 'row_fixed',
            width: 2,
            display: 'badge',
            show: false,
            collapsed: true,
            rowFixedUnknown: 'x',
          }],
        },
      },
      items: {
        fixed: { width: 2, collapsed: true, fixedUnknown: 'ignored', uid: 'x', anotherUnknown: 'x' },
        item_list: {
          display: 'item-ledger',
          collapsed: true,
          width: 7,
          listUnknown: 'ignored',
        },
        column: { width: 3, show: false, display: 'badge', collapsed: true },
      },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [
        listItem(2, 'row_list', ['row_column'], {
          display: 'row-ledger',
          collapsed: true,
        }),
        item(3, 'row_fixed', { hidden: true, width: 2, display: 'badge' }),
        item(0, 'fixed', { width: 2 }),
        listItem(1, 'item_list', ['column'], {
          display: 'item-ledger',
          collapsed: true,
          columns: [{ itemFieldIndex: 0, uid: 'column', width: 3 }],
        }),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].sections.main.rows[0].width' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].sections.main.rows[0].rowUnknown' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].sections.main.rows[1].collapsed' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].sections.main.rows[1].rowFixedUnknown' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.fixed.collapsed' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.fixed.fixedUnknown' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.fixed.uid' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.fixed.anotherUnknown' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.item_list.width' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.item_list.listUnknown' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.column.display' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.column.show' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.column.collapsed' }),
    ]);
  });

  // Test intent: 欄への show: false を items と rows の両方で無視し、欄自身は残して理由を返す。
  it('C-44: 欄の隠す指定は list-hidden にして hidden を付けない', () => {
    const sheet = template(section('main', [
      list('item_list', ['item_column']),
      list('row_list', ['row_column']),
    ]));
    const result = render(sheet, layout({
      sections: {
        main: { rows: [{ uid: 'row_list', show: false, display: 'row-ledger' }] },
      },
      items: { item_list: { show: false, display: 'item-ledger' } },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [
        listItem(1, 'row_list', ['row_column'], { display: 'row-ledger' }),
        listItem(0, 'item_list', ['item_column'], { display: 'item-ledger' }),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-list-hidden', path: 'layouts[0].sections.main.rows[0].show' }),
      expect.objectContaining({ code: 'sheet-layout-list-hidden', path: 'layouts[0].items.item_list.show' }),
    ]);
  });

  // Test intent: show: true はまとまり・固定項目・欄・欄の列のどこでも無操作かつ無警告にする。
  it('U-31: show true は全対象で描画指示を変えず警告しない', () => {
    const sheet = template(section('main', [scalar('fixed'), list('entries', ['column'])]));
    const result = render(sheet, layout({
      sections: {
        main: { show: true, rows: [{ uid: 'fixed', show: true }, { uid: 'entries', show: true }] },
      },
      items: { column: { show: true } },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [item(0, 'fixed'), listItem(1, 'entries', ['column'])], {
        method: { kind: 'rows' },
      }),
    ]);
    expect(result.warnings).toEqual([]);
  });

  // Test intent: 欄そのものではなく欄を含むまとまりを隠し、欄の描画情報は保持する。
  it('T-74: 欄を含むまとまりの show false はまとまりだけを hidden にする', () => {
    const sheet = template(section('main', [list('entries', ['column'])]));
    const result = render(sheet, layout({ sections: { main: { show: false } } }));

    expect(result.sections).toEqual([
      renderedSection('main', [listItem(0, 'entries', ['column'])], { hidden: true }),
    ]);
    expect(result.warnings).toEqual([]);
  });

  // Test intent: まとまりのつまみを base・pattern・rows・併記の各方式で失わず、つまみ自体は警告しない。
  it('U-31: つまみは 4 方式すべてで素通しする', () => {
    const sheet = template(section('main', [scalar('a')]));
    const base = render(sheet, layout({ sections: { main: { columns: 3 } } }));
    const pattern = render(sheet, layout({
      sections: { main: { pattern: 'cards', columns: 2 } },
    }));
    const rows = render(sheet, layout({
      sections: { main: { rows: [{ uid: 'a' }], show: false, stripe: 'zebra' } },
    }));
    const conflict = render(sheet, layout({
      sections: { main: { pattern: 'cards', rows: [{ uid: 'a' }], gap: 1 } },
    }));

    expect(base.sections).toEqual([
      renderedSection('main', [item(0, 'a')], { knobs: { columns: 3 } }),
    ]);
    expect(pattern.sections).toEqual([
      renderedSection('main', [item(0, 'a')], {
        method: { kind: 'pattern', pattern: 'cards' }, knobs: { columns: 2 },
      }),
    ]);
    expect(rows.sections).toEqual([
      renderedSection('main', [item(0, 'a')], {
        hidden: true, method: { kind: 'rows' }, knobs: { stripe: 'zebra' },
      }),
    ]);
    expect(conflict.sections).toEqual([
      renderedSection('main', [item(0, 'a')], { knobs: { gap: 1 } }),
    ]);
    expect(base.warnings).toEqual([]);
    expect(pattern.warnings).toEqual([]);
    expect(rows.warnings).toEqual([]);
    expect(conflict.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-pattern-rows-conflict' }),
    ]);
  });

  // Test intent: pattern と下地に従うまとまりでも items の width・display・show を適用する。
  it('C-43: 案で描くまとまりと下地に従うまとまりの items を捨てない', () => {
    const sheet = template(
      section('pattern_section', [scalar('pattern_item')]),
      section('base_section', [scalar('base_item')]),
    );
    const result = render(sheet, layout({
      sections: { pattern_section: { pattern: 'cards' } },
      items: {
        pattern_item: { width: 2, display: 'badge', show: false },
        base_item: { width: 'narrow', display: 'plain', show: false },
      },
    }));

    expect(result.sections).toEqual([
      renderedSection('pattern_section', [
        item(0, 'pattern_item', { hidden: true, width: 2, display: 'badge' }),
      ], { method: { kind: 'pattern', pattern: 'cards' } }),
      renderedSection('base_section', [
        item(0, 'base_item', { hidden: true, width: 'narrow', display: 'plain' }),
      ]),
    ]);
    expect(result.warnings).toEqual([]);
  });

  // Test intent: レイアウトごとの width を baseSpan と field.layout.span から独立させる。
  it('T-65: 同じ固定項目へ別の width を持つ 2 見せ方を独立に畳む', () => {
    const sheet = template(section('main', [scalar('a', { layout: { span: 2 } })], {
      preset: 'grid',
      columns: 3,
    }));
    const layouts = [
      layout({ id: 'wide', items: { a: { width: 3 } } }),
      layout({ id: 'narrow', items: { a: { width: 1 } } }),
    ];
    const wide = buildSheetLayoutRenderPlan(sheet, layouts, 'wide');
    const narrow = buildSheetLayoutRenderPlan(sheet, layouts, 'narrow');

    expect(wide.sections).toEqual([
      renderedSection('main', [item(0, 'a', { baseSpan: 2, width: 3 })], {
        sectionLayout: { mode: 'grid', columns: 3 },
      }),
    ]);
    expect(narrow.sections).toEqual([
      renderedSection('main', [item(0, 'a', { baseSpan: 2, width: 1 })], {
        sectionLayout: { mode: 'grid', columns: 3 },
      }),
    ]);
    expect(sheet.sections[0].fields[0].layout).toEqual({ span: 2 });
  });

  // Test intent: grid の基準幅を rows の並べ替えや pattern の個別 width から独立して項目ごとに保つ。
  it('C-45: grid の上書き後も各項目の baseSpan をひな形の幅として保つ', () => {
    const sheet = template(section('main', [
      scalar('a', { layout: { span: 2 } }),
      scalar('b', { layout: { span: 1 } }),
      list('entries', ['column']),
    ], { preset: 'grid', columns: 3 }));
    const rows = render(sheet, layout({
      sections: { main: { rows: [{ uid: 'b' }, { uid: 'entries' }] } },
    }));
    const pattern = render(sheet, layout({
      sections: { main: { pattern: 'cards' } },
      items: { a: { width: 1 } },
    }));

    expect(rows.sections).toEqual([
      renderedSection('main', [
        item(1, 'b', { baseSpan: 1 }),
        listItem(2, 'entries', ['column'], { baseSpan: 'full' }),
        item(0, 'a', { baseSpan: 2 }),
      ], {
        method: { kind: 'rows' },
        sectionLayout: { mode: 'grid', columns: 3 },
      }),
    ]);
    expect(pattern.sections).toEqual([
      renderedSection('main', [
        item(0, 'a', { baseSpan: 2, width: 1 }),
        item(1, 'b', { baseSpan: 1 }),
        listItem(2, 'entries', ['column'], { baseSpan: 'full' }),
      ], {
        method: { kind: 'pattern', pattern: 'cards' },
        sectionLayout: { mode: 'grid', columns: 3 },
      }),
    ]);
    expect(rows.warnings).toEqual([]);
    expect(pattern.warnings).toEqual([]);
  });

  // Test intent: 表示名である id を改名しても、不変 uid への調整を切らさない。
  it('T-07: 項目 id の改名後も同じ uid の調整を適用する', () => {
    const sheet = template(section('main', [scalar('stable_uid', { id: 'renamed_id' })]));
    const result = render(sheet, layout({ items: { stable_uid: { display: 'badge' } } }));

    expect(result.sections).toEqual([
      renderedSection('main', [item(0, 'stable_uid', { display: 'badge' })]),
    ]);
    expect(result.warnings).toEqual([]);
  });

  // Test intent: 欄の display を欄単位へ載せ、値の rowId を参照にせず、行ごとの描画鍵を作らない。
  it('T-61: 欄の方式は欄の項目だけに載り、rowId の items は ref-missing にする', () => {
    const sheet = template(section('main', [list('entries', ['column'])]));
    const result = render(sheet, layout({
      items: { entries: { display: 'ledger' }, rowId: { width: 2 } },
    }));

    expect(result.sections).toEqual([
      renderedSection('main', [listItem(0, 'entries', ['column'], { display: 'ledger' })]),
    ]);
    expect(Object.keys(result.sections[0].items[0]).sort()).toEqual([
      'baseSpan', 'collapsed', 'columns', 'display', 'fieldIndex', 'hidden', 'uid',
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].items.rowId' }),
    ]);
  });

  // Test intent: Object.prototype の名前を継承調整として拾わず、自前で書いた同名 uid だけを適用する。
  it('C-30: 継承名の uid は Map の自前の鍵だけで照合する', () => {
    const sheet = template(section('main', [
      scalar('toString'), scalar('valueOf'), scalar('hasOwnProperty'),
    ]));
    const rows = render(sheet, layout({
      sections: {
        main: { rows: [{ uid: 'toString' }, { uid: 'valueOf' }, { uid: 'hasOwnProperty' }] },
      },
      items: {},
    }));
    const ownItems = render(sheet, layout({
      items: {
        toString: { width: 1 },
        valueOf: { width: 2 },
        hasOwnProperty: { width: 3 },
      },
    }));
    const missingInheritedNames = render(
      template(section('main', [scalar('a')])),
      layout({
        sections: { main: { rows: [{ uid: 'toString' }] } },
        items: { valueOf: { width: 2 } },
      }),
    );

    expect(rows.sections).toEqual([
      renderedSection('main', [
        item(0, 'toString'), item(1, 'valueOf'), item(2, 'hasOwnProperty'),
      ], { method: { kind: 'rows' } }),
    ]);
    expect(rows.warnings).toEqual([]);
    expect(ownItems.sections).toEqual([
      renderedSection('main', [
        item(0, 'toString', { width: 1 }),
        item(1, 'valueOf', { width: 2 }),
        item(2, 'hasOwnProperty', { width: 3 }),
      ]),
    ]);
    expect(ownItems.warnings).toEqual([]);
    expect(missingInheritedNames.sections).toEqual([
      renderedSection('main', [item(0, 'a')], { method: { kind: 'rows' } }),
    ]);
    expect(missingInheritedNames.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-ref-missing',
        path: 'layouts[0].sections.main.rows[0].uid',
      }),
      expect.objectContaining({
        code: 'sheet-layout-ref-missing',
        path: 'layouts[0].items.valueOf',
      }),
    ]);
  });

  // Test intent: 同じ id の全まとまりへ上書きを効かせつつ、rows は各まとまり自身の項目だけを並べる。
  it('U-31: 同じ id のまとまりへ方式・hidden・つまみを共有し rows の警告を重ねない', () => {
    const sheet = template(
      section('duplicate', [scalar('a1'), scalar('a2')]),
      section('duplicate', [scalar('b1'), scalar('b2')]),
    );
    const pattern = render(sheet, layout({
      sections: { duplicate: { pattern: 'cards', show: false, columns: 2 } },
    }));
    const rows = render(sheet, layout({
      sections: {
        duplicate: {
          rows: [
            { uid: 'b2' }, { uid: 'a2' }, { uid: 'b1' }, { uid: 'a1' }, { uid: 'missing' },
          ],
        },
      },
    }));

    expect(pattern.sections).toEqual([
      renderedSection('duplicate', [item(0, 'a1'), item(1, 'a2')], {
        hidden: true, method: { kind: 'pattern', pattern: 'cards' }, knobs: { columns: 2 },
      }),
      renderedSection('duplicate', [item(0, 'b1'), item(1, 'b2')], {
        hidden: true, method: { kind: 'pattern', pattern: 'cards' }, knobs: { columns: 2 },
      }),
    ]);
    expect(rows.sections).toEqual([
      renderedSection('duplicate', [item(1, 'a2'), item(0, 'a1')], {
        method: { kind: 'rows' },
      }),
      renderedSection('duplicate', [item(1, 'b2'), item(0, 'b1')], {
        method: { kind: 'rows' },
      }),
    ]);
    expect(pattern.warnings).toEqual([]);
    expect(rows.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-ref-missing',
        path: 'layouts[0].sections.duplicate.rows[4].uid',
      }),
    ]);
  });

  // Test intent: 部分集合を渡した場合は、ひな形全体なら正当な別まとまり上書きも残骸として観測する。
  it('U-31: ひな形の部分集合では含まれないまとまりへの上書きを ref-missing にする', () => {
    const subset = template(section('visible', [scalar('a')]));
    const result = render(subset, layout({
      sections: { outside_subset: { pattern: 'cards' } },
    }));

    expect(result.sections).toEqual([
      renderedSection('visible', [item(0, 'a')]),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-ref-missing',
        path: 'layouts[0].sections.outside_subset',
      }),
    ]);
  });

  // Test intent: rows・items・入れ子のつまみを畳んでも template・layouts・selection を書き換えない。
  it('U-31: 畳み込みの前後で全入力を deep equal に保つ', () => {
    const sheet = template(section('main', [scalar('a'), list('entries', ['column'])]));
    const layouts = [layout({
      base: { pattern: 'sheet-base', options: { density: 'compact' } },
      sections: {
        main: { rows: [{ uid: 'entries', display: 'ledger' }], knobs: { gap: 2 } },
      },
      items: { a: { width: 2 }, column: { width: 1 } },
    })];
    const selection = { templateId: 'tpl', layoutId: 'layout' };
    const before = structuredClone({ sheet, layouts, selection });

    const result = buildSheetLayoutRenderPlan(sheet, layouts, null, selection);

    expect({ sheet, layouts, selection }).toEqual(before);
    expect(result.sections).toEqual([
      renderedSection('main', [
        listItem(1, 'entries', ['column'], {
          display: 'ledger',
          columns: [{ itemFieldIndex: 0, uid: 'column', width: 1 }],
        }),
        item(0, 'a', { width: 2 }),
      ], { method: { kind: 'rows' }, knobs: { knobs: { gap: 2 } } }),
    ]);
  });

  // Test intent: 入口の警告の後へ sections の書き順・rows の添字順・items の書き順で診断を並べる。rows の警告はそのまとまりの位置に入る。
  it('U-31: 種類の違う警告を契約順の配列で返す', () => {
    const sheet = template(
      section('main', [scalar('a')]),
      section('lists', [list('entries', ['column'])]),
    );
    const templateOrderApplied = layout({
      sections: {
        missing_section: { rows: [{ uid: 'missing_inner' }] },
        main: { rows: [{ uid: 'a' }, { uid: 'a' }] },
        lists: { pattern: 'cards', rows: [{ uid: 'entries', show: false }] },
      },
      items: {
        a: { width: 2 },
        missing_item: { width: 2 },
        entries: { show: false },
        column: { display: 'badge' },
      },
    });
    const templateOrderDuplicate = { ...templateOrderApplied, name: 'Duplicate' };
    const applied = layout({
      sections: {
        missing_section: { rows: [{ uid: 'missing_inner' }] },
        lists: { pattern: 'cards', rows: [{ uid: 'entries', show: false }] },
        main: { rows: [{ uid: 'a' }, { uid: 'a' }] },
      },
      items: {
        a: { width: 2 },
        missing_item: { width: 2 },
        entries: { show: false },
        column: { display: 'badge' },
      },
    });
    const duplicate = { ...applied, name: 'Duplicate' };
    const standby = layout({ id: 'standby', name: 'Standby' });

    const templateOrder = buildSheetLayoutRenderPlan(sheet, [templateOrderApplied, templateOrderDuplicate], 'layout');
    const result = buildSheetLayoutRenderPlan(sheet, [standby, applied, duplicate], 'layout');
    const goneSectionLast = render(sheet, layout({
      sections: {
        main: { rows: [{ uid: 'a' }, { uid: 'a' }] },
        gone_section: { show: false },
      },
    }));

    expect(templateOrder.sections).toEqual([
      renderedSection('main', [item(0, 'a')], { method: { kind: 'rows' } }),
      renderedSection('lists', [listItem(0, 'entries', ['column'])]),
    ]);
    expect(templateOrder.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-id-duplicate', path: 'layouts[1].id' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].sections.missing_section' }),
      expect.objectContaining({ code: 'sheet-layout-duplicate-target', path: 'layouts[0].sections.main.rows[1].uid' }),
      expect.objectContaining({ code: 'sheet-layout-pattern-rows-conflict', path: 'layouts[0].sections.lists' }),
      expect.objectContaining({ code: 'sheet-layout-duplicate-target', path: 'layouts[0].items.a' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].items.missing_item' }),
      expect.objectContaining({ code: 'sheet-layout-list-hidden', path: 'layouts[0].items.entries.show' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[0].items.column.display' }),
    ]);
    expect(result.sections).toEqual([
      renderedSection('main', [item(0, 'a')], { method: { kind: 'rows' } }),
      renderedSection('lists', [listItem(0, 'entries', ['column'])]),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-id-duplicate', path: 'layouts[2].id' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[1].sections.missing_section' }),
      expect.objectContaining({ code: 'sheet-layout-pattern-rows-conflict', path: 'layouts[1].sections.lists' }),
      expect.objectContaining({ code: 'sheet-layout-duplicate-target', path: 'layouts[1].sections.main.rows[1].uid' }),
      expect.objectContaining({ code: 'sheet-layout-duplicate-target', path: 'layouts[1].items.a' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[1].items.missing_item' }),
      expect.objectContaining({ code: 'sheet-layout-list-hidden', path: 'layouts[1].items.entries.show' }),
      expect.objectContaining({ code: 'sheet-layout-key-ignored', path: 'layouts[1].items.column.display' }),
    ]);
    expect(goneSectionLast.sections).toEqual([
      renderedSection('main', [item(0, 'a')], { method: { kind: 'rows' } }),
      renderedSection('lists', [listItem(0, 'entries', ['column'])]),
    ]);
    expect(goneSectionLast.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-duplicate-target', path: 'layouts[0].sections.main.rows[1].uid' }),
      expect.objectContaining({ code: 'sheet-layout-ref-missing', path: 'layouts[0].sections.gone_section' }),
    ]);
  });

  // Test intent: C-30／F-07: ひな形のまとまり id が Object.prototype の名前（constructor・__proto__）でも、見せ方が名指ししていないまとまりは継承値を上書きとして拾わず素のまま描き、名指しした main だけが隠れる（照合は Object.entries で作った Map の自前の鍵）。
  // publish は constructor を予約語、__proto__ を SHEET_ID_PATTERN で拒否するが、DB に直接入った文書と engine を直接呼ぶ書き手は通るので描画側でも守る。見せ方側では、自前の __proto__ 鍵（どの位置でも・U-32）と sections／items の鍵としての自前の constructor 鍵（値が普通の object のとき・U-33。値の prototype に自前の isPrototypeOf がある object は zod の plain object 判定を通る）を parse が形の崩れとして退化させるため、ここでは上書きの鍵にしない。
  it('P-6: Object.prototype の名前のまとまり id は名指しした上書きだけで照合する', () => {
    const sheet = template(
      section('constructor', [scalar('constructor_item')]),
      section('__proto__', [scalar('proto_item')]),
      section('main', [scalar('main_item')]),
    );
    const result = render(sheet, layout({ sections: { main: { show: false } } }));

    expect(result.sections).toEqual([
      renderedSection('constructor', [item(0, 'constructor_item')]),
      renderedSection('__proto__', [item(0, 'proto_item')]),
      renderedSection('main', [item(0, 'main_item')], { hidden: true }),
    ]);
    expect(result.warnings).toEqual([]);
  });
});
