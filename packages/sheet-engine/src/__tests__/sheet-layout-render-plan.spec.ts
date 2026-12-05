import {
  buildSheetLayoutRenderPlan,
  type SheetLayout,
  type SheetTemplate,
} from '..';
import { baseTemplate } from './test-utils';

function renderTemplate(): SheetTemplate {
  return baseTemplate({
    sections: [
      {
        id: 'main',
        label: 'Main',
        layout: { preset: 'grid', columns: 3 },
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
            id: 'health',
            uid: 'uid_health',
            label: 'Health',
            type: 'track',
            min: 0,
            max: 10,
            style: 'gauge',
            layout: { span: 1 },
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
              {
                id: 'entry_value',
                uid: 'uid_entry_value',
                label: 'Entry value',
                type: 'track',
                min: 0,
                max: 5,
                style: 'checkboxes',
              },
            ],
          },
        ],
      },
      {
        id: 'stack',
        label: 'Stack',
        fields: [
          {
            id: 'stack_value',
            uid: 'uid_stack_value',
            label: 'Stack value',
            type: 'scalar',
            valueType: 'text',
            layout: { span: 2 },
          },
        ],
      },
      {
        id: 'table',
        label: 'Table',
        layout: { preset: 'table' },
        fields: [
          {
            id: 'table_value',
            uid: 'uid_table_value',
            label: 'Table value',
            type: 'scalar',
            valueType: 'number',
            layout: { span: 1 },
          },
        ],
      },
      {
        id: 'main',
        label: 'Empty duplicate id',
        layout: { preset: 'unknown' },
        fields: [],
      },
    ],
  });
}

function validLayout(
  id: string,
  pattern: string = 'stack',
  knobs: Record<string, unknown> = {},
): SheetLayout {
  return {
    id,
    name: `Layout ${id}`,
    base: { pattern, ...knobs },
  };
}

describe('buildSheetLayoutRenderPlan', () => {
  // Test intent: レイアウト 0 件でも、空のまとまりと非単純項目を落とさず U14 の現行描画を全列挙する。
  it('T-05/C-04: 0 件と null 既定は現行描画を警告なしで返す', () => {
    const result = buildSheetLayoutRenderPlan(renderTemplate(), [], null);

    expect(result).toEqual({
      appliedLayoutId: null,
      base: null,
      sections: [
        {
          sectionId: 'main',
          hidden: false,
          method: { kind: 'base' },
          knobs: {},
          sectionLayout: { mode: 'grid', columns: 3 },
          items: [
            {
              fieldIndex: 0,
              uid: 'uid_title',
              hidden: false,
              baseSpan: 2,
              collapsed: false,
            },
            {
              fieldIndex: 1,
              uid: 'uid_health',
              hidden: false,
              baseSpan: 'full',
              collapsed: false,
            },
            {
              fieldIndex: 2,
              uid: 'uid_entries',
              hidden: false,
              baseSpan: 'full',
              collapsed: false,
              columns: [
                { itemFieldIndex: 0, uid: 'uid_entry_label' },
                { itemFieldIndex: 1, uid: 'uid_entry_value' },
              ],
            },
          ],
        },
        {
          sectionId: 'stack',
          hidden: false,
          method: { kind: 'base' },
          knobs: {},
          sectionLayout: { mode: 'stack', columns: null },
          items: [
            {
              fieldIndex: 0,
              uid: 'uid_stack_value',
              hidden: false,
              baseSpan: null,
              collapsed: false,
            },
          ],
        },
        {
          sectionId: 'table',
          hidden: false,
          method: { kind: 'base' },
          knobs: {},
          sectionLayout: { mode: 'table', columns: null },
          items: [
            {
              fieldIndex: 0,
              uid: 'uid_table_value',
              hidden: false,
              baseSpan: null,
              collapsed: false,
            },
          ],
        },
        {
          sectionId: 'main',
          hidden: false,
          method: { kind: 'base' },
          knobs: {},
          sectionLayout: { mode: 'stack', columns: null },
          items: [],
        },
      ],
      warnings: [],
    });
  });

  // Test intent: 一時選択の不在を黙殺せず、その理由を残して作者の既定へ退化する。
  it('T-21/C-16: 選択 id が無ければ selection-missing を返して既定を採る', () => {
    const result = buildSheetLayoutRenderPlan(
      renderTemplate(),
      [validLayout('default', 'grid')],
      'default',
      { templateId: 'tpl', layoutId: 'missing' },
    );

    expect(result.appliedLayoutId).toBe('default');
    expect(result.base).toEqual({ pattern: 'grid', knobs: {} });
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-selection-missing',
        path: 'selection',
      }),
    ]);
  });

  // Test intent: 別ひな形の選択は黙って無視し、同じひな形の選択だけを既定より優先する。
  it('C-39: templateId 不一致は既定、一致は一時選択を採る', () => {
    const layouts = [
      validLayout('default', 'stack'),
      validLayout('selected', 'grid', { density: 'compact' }),
      { id: 'broken', name: 'Broken' },
    ];

    const mismatched = buildSheetLayoutRenderPlan(
      renderTemplate(),
      layouts,
      'default',
      { templateId: 'other-template', layoutId: 'selected' },
    );
    const matched = buildSheetLayoutRenderPlan(
      renderTemplate(),
      layouts,
      'default',
      { templateId: 'tpl', layoutId: 'selected' },
    );
    const matchedWithMissingDefault = buildSheetLayoutRenderPlan(
      renderTemplate(),
      layouts,
      'missing-default',
      { templateId: 'tpl', layoutId: 'selected' },
    );
    const matchedWithNullDefault = buildSheetLayoutRenderPlan(
      renderTemplate(),
      layouts,
      null,
      { templateId: 'tpl', layoutId: 'selected' },
    );
    const mismatchedMissing = buildSheetLayoutRenderPlan(
      renderTemplate(),
      layouts,
      'default',
      { templateId: 'other-template', layoutId: 'missing' },
    );
    const mismatchedBroken = buildSheetLayoutRenderPlan(
      renderTemplate(),
      layouts,
      'default',
      { templateId: 'other-template', layoutId: 'broken' },
    );

    expect(mismatched.appliedLayoutId).toBe('default');
    expect(mismatched.warnings).toEqual([]);
    expect(matched.appliedLayoutId).toBe('selected');
    expect(matched.base).toEqual({ pattern: 'grid', knobs: { density: 'compact' } });
    expect(matched.warnings).toEqual([]);
    expect(matchedWithMissingDefault.appliedLayoutId).toBe('selected');
    expect(matchedWithMissingDefault.warnings).toEqual([]);
    expect(matchedWithNullDefault.appliedLayoutId).toBe('selected');
    expect(matchedWithNullDefault.warnings).toEqual([]);
    expect(mismatchedMissing.appliedLayoutId).toBe('default');
    expect(mismatchedMissing.warnings).toEqual([]);
    expect(mismatchedBroken.appliedLayoutId).toBe('default');
    expect(mismatchedBroken.warnings).toEqual([]);
  });

  // Test intent: null、不在 id、壊れた要素の 3 種の既定を例外や部分利用にせず現行描画へ退化する。
  it('C-03: 解決できない既定は理由を 1 件返して現行描画へ退化する', () => {
    const template = renderTemplate();
    const currentSections = buildSheetLayoutRenderPlan(template, [], null).sections;
    const nullDefault = buildSheetLayoutRenderPlan(
      template,
      [validLayout('only')],
      null,
    );
    const missingDefault = buildSheetLayoutRenderPlan(
      template,
      [validLayout('other')],
      'missing',
    );
    const invalidDefault = buildSheetLayoutRenderPlan(
      template,
      [validLayout('other'), { id: 'broken', name: 'Broken' }],
      'broken',
    );

    expect(nullDefault).toEqual(expect.objectContaining({
      appliedLayoutId: null,
      base: null,
      warnings: [expect.objectContaining({
        code: 'sheet-layout-default-unresolved',
        path: 'defaultLayoutId',
      })],
    }));
    expect(missingDefault).toEqual(expect.objectContaining({
      appliedLayoutId: null,
      base: null,
      warnings: [expect.objectContaining({
        code: 'sheet-layout-default-unresolved',
        path: 'defaultLayoutId',
      })],
    }));
    expect(invalidDefault).toEqual(expect.objectContaining({
      appliedLayoutId: null,
      base: null,
      warnings: [expect.objectContaining({
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[1]',
      })],
    }));
    expect(nullDefault.sections).toEqual(currentSections);
    expect(missingDefault.sections).toEqual(currentSections);
    expect(invalidDefault.sections).toEqual(currentSections);
  });

  // Test intent: 壊れた選択を不在扱いせず既定へ進み、同じ壊れた既定を再検査して警告を重ねない。
  it('U-31: 壊れた選択は shape-invalid だけを返し、同じ壊れた既定は 1 度だけ報告する', () => {
    const broken = {
      id: 'broken',
      name: 'Broken',
      base: { pattern: 'grid' },
      sections: { main: { show: 'false' } },
    };
    const fallback = buildSheetLayoutRenderPlan(
      renderTemplate(),
      [validLayout('default'), broken],
      'default',
      { templateId: 'tpl', layoutId: 'broken' },
    );
    const sameBroken = buildSheetLayoutRenderPlan(
      renderTemplate(),
      [broken],
      'broken',
      { templateId: 'tpl', layoutId: 'broken' },
    );

    expect(fallback.appliedLayoutId).toBe('default');
    expect(fallback.base).toEqual({ pattern: 'stack', knobs: {} });
    expect(fallback.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-shape-invalid', path: 'layouts[1]' }),
    ]);
    expect(sameBroken.appliedLayoutId).toBeNull();
    expect(sameBroken.base).toBeNull();
    expect(sameBroken.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-shape-invalid', path: 'layouts[0]' }),
    ]);
  });

  // Test intent: K-18 の配列外残骸だけを shape-invalid とし、null と undefined は 0 件として扱う。
  it('U-31: 配列でない layouts は警告し、null と undefined は警告しない', () => {
    const invalid = buildSheetLayoutRenderPlan(renderTemplate(), { id: 'x' }, null);
    const nullLayouts = buildSheetLayoutRenderPlan(renderTemplate(), null, null);
    const undefinedLayouts = buildSheetLayoutRenderPlan(renderTemplate(), undefined, null);

    expect(invalid.warnings).toEqual([
      expect.objectContaining({ code: 'sheet-layout-shape-invalid', path: 'layouts' }),
    ]);
    expect(invalid.sections).toHaveLength(renderTemplate().sections.length);
    expect(nullLayouts.warnings).toEqual([]);
    expect(undefinedLayouts.warnings).toEqual([]);
  });

  // Test intent: K-18 の照合は自前の文字列 id に限り、重複は先頭を採って選ばれない壊れた要素を parse しない。
  it('U-31: 自前の id で先頭を採り、選ばれない壊れた要素を警告しない', () => {
    const result = buildSheetLayoutRenderPlan(
      renderTemplate(),
      [
        validLayout('same', 'stack', { source: 'first' }),
        { id: 'unrelated', name: 'Broken' },
        validLayout('same', 'grid', { source: 'second' }),
      ],
      'same',
    );
    const inheritedIdLayout = Object.assign(
      Object.create({ id: 'inherited' }),
      { name: 'Inherited', base: { pattern: 'stack' } },
    );
    const inherited = buildSheetLayoutRenderPlan(
      renderTemplate(),
      [inheritedIdLayout],
      'inherited',
    );

    expect(result.appliedLayoutId).toBe('same');
    expect(result.base).toEqual({ pattern: 'stack', knobs: { source: 'first' } });
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-id-duplicate',
        path: 'layouts[2].id',
      }),
    ]);
    expect(inherited).toEqual(expect.objectContaining({
      appliedLayoutId: null,
      warnings: [expect.objectContaining({
        code: 'sheet-layout-default-unresolved',
        path: 'defaultLayoutId',
      })],
    }));
  });

  // Test intent: 描画指示の構築が template・layouts・selection のいずれも書き換えない。
  it('U-31: すべての入力を呼出し前と deep equal に保つ', () => {
    const template = renderTemplate();
    const layouts = [validLayout('layout', 'grid', { options: { dense: true } })];
    const selection = { templateId: 'tpl', layoutId: 'layout' };
    const before = JSON.parse(JSON.stringify({ template, layouts, selection }));

    const result = buildSheetLayoutRenderPlan(template, layouts, 'layout', selection);

    expect({ template, layouts, selection }).toEqual(before);
    expect(result.sections).not.toBe(template.sections);
    expect(result.sections[0].items).not.toBe(template.sections[0].fields);
    expect(result.base?.knobs).not.toBe(layouts[0].base);
  });

  // Test intent: 型境界を越えて数値の既定が来ても例外にせず、不在の既定と同じ理由で退化する。
  it('U-31: 数値の defaultLayoutId は例外なしで default-unresolved にする', () => {
    const build = () => buildSheetLayoutRenderPlan(
      renderTemplate(),
      [validLayout('42')],
      42 as unknown as string,
    );
    const buildWithoutLayouts = () => buildSheetLayoutRenderPlan(
      renderTemplate(),
      [],
      42 as unknown as string,
    );

    expect(build).not.toThrow();
    expect(build()).toEqual(expect.objectContaining({
      appliedLayoutId: null,
      base: null,
      warnings: [expect.objectContaining({
        code: 'sheet-layout-default-unresolved',
        path: 'defaultLayoutId',
      })],
    }));
    expect(buildWithoutLayouts).not.toThrow();
    expect(buildWithoutLayouts()).toEqual(expect.objectContaining({
      appliedLayoutId: null,
      base: null,
      warnings: [expect.objectContaining({
        code: 'sheet-layout-default-unresolved',
        path: 'defaultLayoutId',
      })],
    }));
  });

  // Test intent: 選ばれた見せ方の禁止鍵を部分利用せず、候補の添字だけを理由にして現行描画へ退化する。
  it('U-32: 既定の見せ方のまとまりに自前の __proto__ があれば例外なく退化する', () => {
    const broken = JSON.parse('{"id":"broken","name":"Broken","base":{"pattern":"stack"},"sections":{"main":{"__proto__":{"rows":5}}}}');

    const result = buildSheetLayoutRenderPlan(
      renderTemplate(),
      [validLayout('other'), broken],
      'broken',
    );

    expect(result.appliedLayoutId).toBeNull();
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[1]',
      }),
    ]);
  });

  // Test intent: zod が例外を投げる対応表の形でも描画を例外で止めず（C-02）、候補の添字だけを理由にして現行描画へ退化する。
  it('U-33: 既定の見せ方の sections に値が null の自前の constructor 鍵があれば例外なく退化する', () => {
    const broken = JSON.parse('{"id":"broken","name":"Broken","base":{"pattern":"stack"},"sections":{"constructor":null}}');

    const result = buildSheetLayoutRenderPlan(
      renderTemplate(),
      [validLayout('other'), broken],
      'broken',
    );

    expect(result.appliedLayoutId).toBeNull();
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[1]',
      }),
    ]);
  });
});
