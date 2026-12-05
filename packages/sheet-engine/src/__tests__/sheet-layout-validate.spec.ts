import {
  normalizeSheetLayouts,
  pruneSheetLayoutRefs,
  validateSheetLayouts,
  type SheetLayout,
  type SheetLayoutIssueCode,
  type SheetLayoutLimits,
  type SheetTemplate,
} from '..';
import { baseTemplate } from './test-utils';

const generousLimits: SheetLayoutLimits = {
  maxLayouts: 10,
  maxTotalBytes: 100_000,
};

function layoutTemplate(): SheetTemplate {
  return baseTemplate({
    sections: [
      {
        id: 'main',
        label: 'Main',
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
          },
          {
            id: 'entries',
            uid: 'uid_entries',
            label: 'Entries',
            type: 'list',
            itemFields: [
              {
                id: 'entry_label',
                uid: 'uid_entry_label',
                label: 'Entry label',
                type: 'scalar',
                valueType: 'text',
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
          },
        ],
      },
    ],
  });
}

function validLayout(overrides: Partial<SheetLayout> = {}): SheetLayout {
  return {
    id: 'layout_a',
    name: 'Layout A',
    base: { pattern: 'stack' },
    ...overrides,
  };
}

function issueCodes(
  layouts: readonly SheetLayout[],
  defaultLayoutId: string | null = layouts[0]?.id ?? null,
  template: SheetTemplate = layoutTemplate(),
  limits: SheetLayoutLimits = generousLimits,
): SheetLayoutIssueCode[] {
  return validateSheetLayouts(template, layouts, defaultLayoutId, limits)
    .issues
    .map((issue) => issue.code);
}

function expectRemovalWarning(
  result: ReturnType<typeof pruneSheetLayoutRefs>,
  path: string,
): void {
  expect(result.warnings).toEqual([
    expect.objectContaining({ code: 'sheet-layout-ref-removed', path }),
  ]);
}

describe('validateSheetLayouts', () => {
  // Test intent: 重複 id が別レイアウトとして保存可能になる退行を検出する。
  it('T-06: 同じ id の 2 件目を sheet-layout-id-duplicate で拒否する', () => {
    const layouts = [validLayout(), validLayout({ name: 'Layout B' })];
    const result = validateSheetLayouts(
      layoutTemplate(),
      layouts,
      'layout_a',
      generousLimits,
    );

    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: 'sheet-layout-id-duplicate', path: 'layouts[1].id' }),
    ]);
  });

  // Test intent: 固定項目・欄・欄の列だけを受理し、未知の section/item 参照を同時に報告できなくなる退行を検出する。
  it('T-08: 実在する 3 種の item 参照を受け、未知の section と item を R5 で拒否する', () => {
    const layout = validLayout({
      sections: { main: {}, missing: {} },
      items: {
        uid_title: {},
        uid_entries: {},
        uid_entry_label: {},
        missing_uid: {},
      },
    });
    const result = validateSheetLayouts(
      layoutTemplate(),
      [layout],
      layout.id,
      generousLimits,
    );

    expect(result.issues.filter((issue) => issue.code === 'sheet-layout-ref-missing')).toEqual([
      expect.objectContaining({ path: 'layouts[0].sections.missing' }),
      expect.objectContaining({ path: 'layouts[0].items.missing_uid' }),
    ]);
  });

  // Test intent: Object.prototype の継承名を実在 section/item と誤認する退行を検出する。
  it('T-08: constructor と toString を section・item の自前キーにしても R5 で拒否する', () => {
    const inheritedNames = Object.fromEntries([
      ['constructor', {}],
      ['toString', {}],
    ]);
    const result = validateSheetLayouts(
      layoutTemplate(),
      [validLayout({ sections: inheritedNames, items: inheritedNames })],
      'layout_a',
      generousLimits,
    );

    expect(result.issues.filter((issue) => issue.code === 'sheet-layout-ref-missing')).toHaveLength(4);
  });

  // Test intent: id の形式・予約語のどれかが検査から抜ける退行を 5 入力で検出する。
  it.each([
    'constructor',
    'prototype',
    'Table_view',
    '',
    'a'.repeat(33),
  ])('T-40: 不正な layout id "%s" を R1 で拒否する', (id) => {
    expect(issueCodes([validLayout({ id })], id)).toContain('sheet-layout-id-invalid');
  });

  // Test intent: 空・空白・上限超過の名前のどれかが保存可能になる退行を検出する。
  it.each([
    '',
    '   ',
    'a'.repeat(129),
  ])('T-41: 不正な layout name を R4 で拒否する (%#)', (name) => {
    expect(issueCodes([validLayout({ name })])).toContain('sheet-layout-name-invalid');
  });

  // Test intent: 同名を拒否したり、警告を複数重ねたりする退行を検出する。
  it('T-42: 同じ name の 2 件を受理し、sheet-layout-name-duplicate を 1 件返す', () => {
    const layouts = [validLayout(), validLayout({ id: 'layout_b' })];
    const result = validateSheetLayouts(layoutTemplate(), layouts, 'layout_a', generousLimits);

    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-name-duplicate', path: 'layouts[1].name' }),
    ]);
  });

  // Test intent: 同じ id のまとまりの rows を id 単位の和集合で照合し、両方の直下項目を受理する。
  it('U-15: 同じ id のまとまりの rows を id 単位の和集合で照合する', () => {
    const source = layoutTemplate();
    const sheet = {
      ...source,
      sections: [
        { ...source.sections[0], id: 'shared', fields: [source.sections[0].fields[0]] },
        { ...source.sections[1], id: 'shared' },
      ],
    };
    const layout = validLayout({
      sections: { shared: { rows: [{ uid: 'uid_title' }, { uid: 'uid_other' }] } },
    });
    const result = validateSheetLayouts(sheet, [layout], layout.id, generousLimits);

    expect(result.ok).toBe(true);
    expect(result.issues.filter((issue) => issue.code === 'sheet-layout-ref-missing')).toEqual([]);
  });

  // Test intent: rows が rowId・他 section・欄の列まで参照できてしまう退行を検出する。
  it('T-60: rows の rowId 相当・他 section uid・欄の列 uid を R5 で拒否する', () => {
    const layout = validLayout({
      sections: {
        main: {
          rows: [
            { uid: 'row_123' },
            { uid: 'uid_other' },
            { uid: 'uid_entry_label' },
          ],
        },
      },
    });
    const result = validateSheetLayouts(layoutTemplate(), [layout], layout.id, generousLimits);

    expect(result.issues.filter((issue) => issue.code === 'sheet-layout-ref-missing')).toHaveLength(3);
  });

  // Test intent: 欄の hide 拒否、collapsed と未確定キーの受理のいずれかが崩れる退行を検出する。
  it('U-22/T-63: 欄の show false だけを拒否し、collapsed・width・未知キーを受理する', () => {
    const hiddenByItem = validLayout({ items: { uid_entries: { show: false } } });
    const hiddenByRow = validLayout({
      sections: { main: { rows: [{ uid: 'uid_entries', show: false }] } },
    });
    const collapsedItem = validLayout({ items: { uid_entries: { collapsed: true } } });
    const collapsedRow = validLayout({
      sections: { main: { rows: [{ uid: 'uid_entries', collapsed: true }] } },
    });
    const futureRow = validLayout({
      sections: { main: { rows: [{ uid: 'uid_entries', width: 2, future: 'keep' }] } },
    });

    expect(issueCodes([hiddenByItem])).toContain('sheet-layout-list-hidden');
    expect(issueCodes([hiddenByRow])).toContain('sheet-layout-list-hidden');
    expect(issueCodes([collapsedItem])).not.toContain('sheet-layout-list-hidden');
    expect(issueCodes([collapsedRow])).not.toContain('sheet-layout-list-hidden');
    expect(validateSheetLayouts(layoutTemplate(), [futureRow], futureRow.id, generousLimits).ok)
      .toBe(true);
  });

  // Test intent: pattern と rows の併記を値警告へ退化させ、保存できてしまう退行を検出する。
  it('T-66: 1 まとまりの pattern と rows の併記を R7 で拒否する', () => {
    const template = layoutTemplate();
    const layout = validLayout({
      sections: { main: { pattern: 'stack', rows: [{ uid: 'uid_title' }] } },
    });
    const pruned = pruneSheetLayoutRefs(template, template, [layout]);
    const normalized = normalizeSheetLayouts(template, pruned.layouts);

    expect(issueCodes(normalized)).toContain('sheet-layout-pattern-rows-conflict');
  });

  // Test intent: items×rows と同じ rows 内の重複のどちらかが保存可能になる退行を検出する。
  it('T-70: items×rows と rows 内の uid 重複をそれぞれ R6 で拒否する', () => {
    const itemsAndRows = validLayout({
      sections: { main: { rows: [{ uid: 'uid_title' }] } },
      items: { uid_title: { width: 2 } },
    });
    const repeatedRows = validLayout({
      sections: { main: { rows: [{ uid: 'uid_title' }, { uid: 'uid_title' }] } },
    });

    expect(issueCodes([itemsAndRows])).toContain('sheet-layout-duplicate-target');
    expect(issueCodes([repeatedRows])).toContain('sheet-layout-duplicate-target');
  });

  // Test intent: 非空 layouts＋null／不在 id と空 layouts＋id を受理する退行を検出し、空＋null の正常系も固定する。
  it('T-73: defaultLayoutId が layouts と解決しない 3 状態を R3 で拒否する', () => {
    expect(issueCodes([validLayout()], null)).toContain('sheet-layout-default-unresolved');
    expect(issueCodes([], 'layout_a')).toContain('sheet-layout-default-unresolved');
    expect(issueCodes([validLayout()], 'layout_b')).toContain('sheet-layout-default-unresolved');
    expect(issueCodes([], null)).not.toContain('sheet-layout-default-unresolved');
  });

  // Test intent: 欄を含むまとまり全体の非表示まで欄単体の禁止へ巻き込む退行を検出する。
  it('T-74: 欄を含むまとまりの show false は受理する', () => {
    const layout = validLayout({ sections: { main: { show: false } } });

    expect(validateSheetLayouts(layoutTemplate(), [layout], layout.id, generousLimits).ok).toBe(true);
  });

  // Test intent: engine 内の固定上限に逃げず、件数と UTF-8 バイト数の両上限を使うことを固定する。
  it('T-46: 引数の maxLayouts と UTF-8 maxTotalBytes を超えた状態を R9 で拒否する', () => {
    const layouts = [validLayout({ name: '卓用' })];
    const serializedCharacters = JSON.stringify(layouts).length;
    const serializedBytes = new TextEncoder().encode(JSON.stringify(layouts)).length;

    expect(serializedBytes).toBeGreaterThan(serializedCharacters);

    expect(issueCodes(layouts, 'layout_a', layoutTemplate(), {
      maxLayouts: 0,
      maxTotalBytes: serializedBytes,
    })).toContain('sheet-layout-limit-exceeded');
    expect(issueCodes(layouts, 'layout_a', layoutTemplate(), {
      maxLayouts: 1,
      maxTotalBytes: serializedCharacters,
    })).toContain('sheet-layout-limit-exceeded');
  });
});

describe('pruneSheetLayoutRefs', () => {
  // Test intent: 同じ layout id の新規内容へ、以前の同名 layout の調整を合成する退行を検出する。
  it('T-37: 同じ id で作り直した layout に古い調整を復元しない', () => {
    const template = layoutTemplate();
    const recreated = [validLayout({ items: { uid_summary: { width: 2 } } })];

    expect(pruneSheetLayoutRefs(template, template, recreated).layouts).toEqual(recreated);
    expect(pruneSheetLayoutRefs(template, template, recreated).layouts[0].items)
      .not.toHaveProperty('uid_title');
  });

  // Test intent: 保存前に実在した固定項目の削除で調整を除けず、入力まで破壊する退行を検出する。
  it('T-67: after から消えた固定項目 X の items 調整だけを除き warning を 1 件返す', () => {
    const before = layoutTemplate();
    const after = withoutField(before, 'uid_title');
    const layouts = [validLayout({
      items: { uid_title: { width: 2 }, unknown_uid: { display: 'keep' } },
    })];
    const original = structuredClone(layouts);

    const result = pruneSheetLayoutRefs(before, after, layouts);

    expect(result.layouts[0].items).toEqual({ unknown_uid: { display: 'keep' } });
    expectRemovalWarning(result, 'layouts[0].items.uid_title');
    expect(layouts).toEqual(original);
    expect(result.layouts).not.toBe(layouts);
  });

  // Test intent: rows の参照だけが削除対象から漏れる退行を検出する。
  it('T-67: after の同じまとまりから消えた rows の uid を除く', () => {
    const before = layoutTemplate();
    const after = withoutField(before, 'uid_title');
    const layouts = [validLayout({
      sections: {
        main: { rows: [{ uid: 'uid_title' }, { uid: 'uid_entries' }] },
      },
    })];

    const result = pruneSheetLayoutRefs(before, after, layouts);

    expect(result.layouts[0].sections?.main.rows).toEqual([{ uid: 'uid_entries' }]);
    expectRemovalWarning(result, 'layouts[0].sections.main.rows[0]');
  });

  // Test intent: まとまり削除時にその上書きが残り、後段 validate で保存不能になる退行を検出する。
  it('T-68: after から消えたまとまり S の上書きを除き warning を 1 件返す', () => {
    const before = layoutTemplate();
    const after = {
      ...before,
      sections: before.sections.filter((section) => section.id !== 'main'),
    };
    const result = pruneSheetLayoutRefs(
      before,
      after,
      [validLayout({ sections: { main: { show: false } } })],
    );

    expect(result.layouts[0].sections).toEqual({});
    expectRemovalWarning(result, 'layouts[0].sections.main');
  });

  // Test intent: section id の改名を削除＋追加として扱わず、旧 id の上書きを残す退行を検出する。
  it('T-69: まとまり S の id 改名で旧 id の上書きを除く', () => {
    const before = layoutTemplate();
    const after = {
      ...before,
      sections: before.sections.map((section) => (
        section.id === 'main' ? { ...section, id: 'renamed' } : section
      )),
    };
    const result = pruneSheetLayoutRefs(
      before,
      after,
      [validLayout({ sections: { main: { pattern: 'grid' } } })],
    );

    expect(result.layouts[0].sections).toEqual({});
    expectRemovalWarning(result, 'layouts[0].sections.main');
  });

  // Test intent: create/fork/seed の before=null で要求内容を勝手に掃除する退行を検出する。
  it('T-67: before が null なら参照を除かず、新しいオブジェクトだけを返す', () => {
    const layouts = [validLayout({
      sections: { missing: { rows: [{ uid: 'missing_uid' }] } },
      items: { missing_uid: { width: 2 } },
    })];
    const result = pruneSheetLayoutRefs(null, layoutTemplate(), layouts);

    expect(result.layouts).toEqual(layouts);
    expect(result.layouts).not.toBe(layouts);
    expect(result.layouts[0]).not.toBe(layouts[0]);
    expect(result.warnings).toEqual([]);
  });

  // Test intent: before にも無い要求由来の参照を prune が隠さず、validate が R5 で拒否する境界を固定する。
  it('T-08/T-67: before に無い参照は残し、後段 validate が R5 を返す', () => {
    const template = layoutTemplate();
    const layouts = [validLayout({ items: { missing_uid: { width: 2 } } })];
    const pruned = pruneSheetLayoutRefs(template, template, layouts);
    const validated = validateSheetLayouts(
      template,
      pruned.layouts,
      'layout_a',
      generousLimits,
    );

    expect(pruned.layouts).toEqual(layouts);
    expect(pruned.warnings).toEqual([]);
    expect(validated.issues).toEqual([
      expect.objectContaining({ code: 'sheet-layout-ref-missing' }),
    ]);
  });

  // Test intent: before にも無い section／row 参照を prune が消し、R5 の拒否を隠す退行を検出する。
  it.each([
    [validLayout({ sections: { missing: { show: false } } }), 'layouts[0].sections.missing'],
    [
      validLayout({ sections: { main: { rows: [{ uid: 'missing_uid' }] } } }),
      'layouts[0].sections.main.rows[0].uid',
    ],
  ])('R5: before にも無い参照 %# は残して validate で拒否する', (layout, path) => {
    const template = layoutTemplate();
    const pruned = pruneSheetLayoutRefs(template, template, [layout]);
    const validated = validateSheetLayouts(
      template,
      pruned.layouts,
      'layout_a',
      generousLimits,
    );

    expect(pruned.warnings).toEqual([]);
    expect(validated.issues).toContainEqual(expect.objectContaining({
      code: 'sheet-layout-ref-missing',
      path,
    }));
  });

  // Test intent: pruneRows が override を複製せず参照削除で入力を書き換える退行と、normalize の入力破壊を検出する。
  it('prune と normalize は入力を変えない: rows の参照を 1 件除く', () => {
    const before = layoutTemplate();
    const after = withoutField(before, 'uid_title');
    const layouts = [validLayout({
      sections: {
        main: { rows: [{ uid: 'uid_title', display: 'card' }, { uid: 'uid_summary', show: true }] },
      },
    })];
    const original = structuredClone(layouts);

    const pruned = pruneSheetLayoutRefs(before, after, layouts);
    const beforeNormalize = structuredClone(pruned.layouts);
    normalizeSheetLayouts(after, pruned.layouts);

    expect(structuredClone(layouts)).toStrictEqual(original);
    expect(pruned.layouts[0].sections?.main.rows).toStrictEqual([{ uid: 'uid_summary', show: true }]);
    expect(pruned.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-ref-removed' }),
    ]);
    expect(structuredClone(pruned.layouts)).toStrictEqual(beforeNormalize);
  });
});

function withoutField(template: SheetTemplate, uid: string): SheetTemplate {
  return {
    ...template,
    sections: template.sections.map((section) => ({
      ...section,
      fields: section.fields.filter((field) => field.uid !== uid),
    })),
  };
}
