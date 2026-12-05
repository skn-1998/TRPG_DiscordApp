import { normalizeSheetLayouts, type SheetLayout, type SheetTemplate } from '..';
import { baseTemplate } from './test-utils';

function layoutTemplate(): SheetTemplate {
  return baseTemplate({
    sections: [
      {
        id: 'main',
        label: 'Main',
        layout: { preset: 'grid', columns: 4 },
        fields: [
          {
            id: 'title',
            uid: 'uid_title',
            label: 'Title',
            type: 'scalar',
            valueType: 'text',
            layout: { span: 2 },
          },
          {
            id: 'summary',
            uid: 'uid_summary',
            label: 'Summary',
            type: 'scalar',
            valueType: 'text',
            layout: { span: 1 },
          },
          {
            id: 'plain',
            uid: 'uid_plain',
            label: 'Plain',
            type: 'scalar',
            valueType: 'text',
          },
          {
            id: 'entries',
            uid: 'uid_entries',
            label: 'Entries',
            type: 'list',
            layout: { span: 'full' },
            itemFields: [
              {
                id: 'entry_label',
                uid: 'uid_entry_label',
                label: 'Entry label',
                type: 'scalar',
                valueType: 'text',
                layout: { span: 'full' },
              },
            ],
          },
        ],
      },
      {
        id: 'other',
        label: 'Other',
        fields: [
          {
            id: 'other_value',
            uid: 'uid_other',
            label: 'Other value',
            type: 'scalar',
            valueType: 'text',
            layout: { span: 1 },
          },
        ],
      },
    ],
  });
}

describe('normalizeSheetLayouts', () => {
  // Test intent: 同値 pattern や欄 row の値を消し、後段の拒否・警告を隠す退行を検出する。
  it('U-22/U-24: rows の同値 pattern と欄 row の全キーを残す', () => {
    const listRow = { uid: 'uid_entries', width: 'full', show: true, future: 'keep' };
    const layout: SheetLayout = {
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      sections: { main: { pattern: 'stack', rows: [{ uid: 'uid_title' }, listRow] } },
    };
    const normalized = normalizeSheetLayouts(layoutTemplate(), [layout])[0].sections?.main;

    expect(normalized?.pattern).toBe('stack');
    expect(normalized?.rows?.[1]).toEqual(listRow);
  });

  // Test intent: grid 直下の単純項目だけを幅比較の対象にし、stack・欄・欄の列を除く各条件の退行を検出する。grid 判定を消し列数を既定値で補う実装（sectionLayout?.columns ?? 2）でも赤にする。
  it('U-25: grid 単純項目の同値幅だけを除き、stack・欄・欄の列の width を残す', () => {
    const layouts: SheetLayout[] = [
      {
        id: 'layout_a',
        name: 'Layout A',
        base: { pattern: 'stack' },
        items: { uid_summary: { width: 1 } },
      },
      {
        id: 'layout_b', name: 'Layout B', base: { pattern: 'stack' },
        items: { uid_summary: { width: 2 } },
      },
      {
        id: 'layout_c', name: 'Layout C', base: { pattern: 'stack' },
        items: { uid_other: { width: 'full' } },
      },
      {
        id: 'layout_d', name: 'Layout D', base: { pattern: 'stack' },
        items: {
          uid_entries: { width: 'full' },
          uid_entry_label: { width: 'full' },
        },
      },
      {
        id: 'layout_e', name: 'Layout E', base: { pattern: 'stack' },
        items: { uid_other: { width: 1 } },
      },
    ];
    const normalized = normalizeSheetLayouts(layoutTemplate(), layouts);

    expect(normalized.map((layout) => layout.items)).toEqual([
      undefined,
      { uid_summary: { width: 2 } },
      { uid_other: { width: 'full' } },
      {
        uid_entries: { width: 'full' },
        uid_entry_label: { width: 'full' },
      },
      { uid_other: { width: 1 } },
    ]);
  });

  // Test intent: U14 の既定補完を掛けずに保存したひな形でも既定と同値の width が消えること。生の span と比べる実装へ戻すと赤。
  it('U-25: span 未記載の grid 単純項目は解決済み既定 1 と比べる', () => {
    const layouts: SheetLayout[] = [
      {
        id: 'layout_a', name: 'Layout A', base: { pattern: 'stack' },
        items: { uid_plain: { width: 1 } },
      },
      {
        id: 'layout_b', name: 'Layout B', base: { pattern: 'stack' },
        items: { uid_plain: { width: 2 } },
      },
      {
        id: 'layout_c', name: 'Layout C', base: { pattern: 'stack' },
        sections: { main: { rows: [{ uid: 'uid_plain', width: 1 }] } },
      },
      {
        id: 'layout_d', name: 'Layout D', base: { pattern: 'stack' },
        items: { uid_plain: { width: 'full' } },
      },
    ];
    const normalized = normalizeSheetLayouts(layoutTemplate(), layouts);

    expect(normalized[0].items).toBeUndefined();
    expect(normalized[1].items).toEqual({ uid_plain: { width: 2 } });
    expect(normalized[2].sections?.main?.rows?.[0]).toEqual({ uid: 'uid_plain' });
    expect(normalized[3].items).toEqual({ uid_plain: { width: 'full' } });
  });

  // Test intent: 下地の解決を id 鍵の Map（後勝ち）に戻すと、並び順のどちらかで stack 側の ua の width が消える退行を検出する。
  it.each(['stack-first', 'grid-first'] as const)(
    'U-25: 同じ id のまとまりが並ぶひな形でも、各項目は自分のまとまりの下地と比べる（%s）',
    (sectionOrder) => {
      const stackSection: SheetTemplate['sections'][number] = {
        id: 'dup',
        label: 'Stack',
        fields: [
          { id: 'ua', uid: 'ua', label: 'A', type: 'scalar', valueType: 'text' },
        ],
      };
      const gridSection: SheetTemplate['sections'][number] = {
        id: 'dup',
        label: 'Grid',
        layout: { preset: 'grid', columns: 2 },
        fields: [
          {
            id: 'ub',
            uid: 'ub',
            label: 'B',
            type: 'scalar',
            valueType: 'text',
            layout: { span: 1 },
          },
        ],
      };
      const template = baseTemplate({
        sections: sectionOrder === 'stack-first'
          ? [stackSection, gridSection]
          : [gridSection, stackSection],
      });
      const layouts: SheetLayout[] = [{
        id: 'layout_a',
        name: 'Layout A',
        base: { pattern: 'stack' },
        items: { ua: { width: 1 }, ub: { width: 1 } },
      }];

      expect(normalizeSheetLayouts(template, layouts)[0].items).toEqual({ ua: { width: 1 } });
    },
  );

  // Test intent: 同じ id の先頭（または末尾）のまとまりの項目だけを rows の照合に登録する退行で、もう一方の行の show と width が残って赤。
  it.each(['stack-first', 'grid-first'] as const)(
    'U-25/U-15: 同じ id のまとまりの rows は和集合で照合し、各行を自分のまとまりの下地と比べる（%s）',
    (sectionOrder) => {
      const stackSection: SheetTemplate['sections'][number] = {
        id: 'dup',
        label: 'Stack',
        fields: [
          { id: 'ua', uid: 'ua', label: 'A', type: 'scalar', valueType: 'text' },
        ],
      };
      const gridSection: SheetTemplate['sections'][number] = {
        id: 'dup',
        label: 'Grid',
        layout: { preset: 'grid', columns: 2 },
        fields: [
          {
            id: 'ub',
            uid: 'ub',
            label: 'B',
            type: 'scalar',
            valueType: 'text',
            layout: { span: 1 },
          },
        ],
      };
      const template = baseTemplate({
        sections: sectionOrder === 'stack-first'
          ? [stackSection, gridSection]
          : [gridSection, stackSection],
      });
      const layouts: SheetLayout[] = [{
        id: 'layout_a',
        name: 'Layout A',
        base: { pattern: 'stack' },
        sections: {
          dup: {
            rows: [
              { uid: 'ua', width: 1, show: true },
              { uid: 'ub', width: 1, show: true },
            ],
          },
        },
      }];

      expect(normalizeSheetLayouts(template, layouts)[0].sections?.dup?.rows).toEqual([
        { uid: 'ua', width: 1 },
        { uid: 'ub' },
      ]);
    },
  );

  // Test intent: rows の照合をまとまりの対象で絞らず、別のまとまりの項目を指す行まで正規化して、validate が拒否する前に要求を書き換える退行（U-15）を検出する。
  it('U-15: 別のまとまりの項目を指す rows は正規化しない', () => {
    expect(normalizeSheetLayouts(layoutTemplate(), [{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      sections: {
        main: {
          rows: [
            { uid: 'uid_title', show: true },
            { uid: 'uid_other', show: true },
          ],
        },
      },
    }])).toEqual([{
      id: 'layout_a',
      name: 'Layout A',
      base: { pattern: 'stack' },
      sections: {
        main: {
          rows: [
            { uid: 'uid_title' },
            { uid: 'uid_other', show: true },
          ],
        },
      },
    }]);
  });

  // Test intent: 下地と同値の指定だけを消し、差分・未知参照・未確定語彙まで消す退行を検出する。
  it('T-59: 同値の pattern・width・show true だけを除き、異なる値と未知参照を保持する', () => {
    const template = layoutTemplate();
    const layouts: SheetLayout[] = [
      {
        id: 'layout_a',
        name: 'Layout A',
        base: { pattern: 'stack' },
        sections: {
          main: {
            rows: [
              { uid: 'uid_title', width: 2, show: true, display: 'card' },
              { uid: 'uid_summary', width: 2 },
            ],
            custom: 'keep',
          },
          other: { pattern: 'stack', show: true },
          missing: { pattern: 'stack', show: true },
        },
        items: {
          uid_title: { width: 2, show: true },
          uid_summary: { width: 2, show: true, display: 'compact' },
          uid_entries: { show: true, collapsed: true },
          ghost: { width: 1, show: true },
        },
      },
    ];

    expect(normalizeSheetLayouts(template, layouts)).toEqual([
      {
        id: 'layout_a',
        name: 'Layout A',
        base: { pattern: 'stack' },
        sections: {
          main: {
            rows: [
              { uid: 'uid_title', display: 'card' },
              { uid: 'uid_summary', width: 2 },
            ],
            custom: 'keep',
          },
          missing: { pattern: 'stack', show: true },
        },
        items: {
          uid_summary: { width: 2, display: 'compact' },
          uid_entries: { collapsed: true },
          ghost: { width: 1, show: true },
        },
      },
    ]);
  });

  // Test intent: 正規化が入力を書き換えたり、2 回目に別の差分を作ったりする退行を検出する。
  it('T-26: 入力を変更せず、差分正規化を 2 回適用しても結果が変わらない', () => {
    const template = layoutTemplate();
    const layouts: SheetLayout[] = [
      {
        id: 'layout_a',
        name: 'Layout A',
        base: { pattern: 'stack' },
        sections: { other: { pattern: 'stack', show: true } },
        items: { uid_title: { width: 2, show: true } },
      },
    ];
    const original = structuredClone(layouts);

    const once = normalizeSheetLayouts(template, layouts);
    const twice = normalizeSheetLayouts(template, once);

    expect(once).toEqual([{ id: 'layout_a', name: 'Layout A', base: { pattern: 'stack' } }]);
    expect(twice).toEqual(once);
    expect(layouts).toEqual(original);
    expect(once).not.toBe(layouts);
    expect(once[0]).not.toBe(layouts[0]);
  });
});
