import { parseSheetLayouts, validateSheetLayouts, type SheetLayout } from '..';

function parseInvalid(input: unknown) {
  const result = parseSheetLayouts(input);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected shape issues');
  return result.issues;
}

function validInput(overrides: Record<string, unknown> = {}): unknown {
  return [{ id: 'table_play', name: '卓用', base: { pattern: '01' }, ...overrides }];
}

const invalidKnownKeyCases: Array<[caseName: string, input: unknown, path: string]> = [
  ['row uid', validInput({ sections: { main: { rows: [{ uid: 1 }] } } }), 'layouts[0].sections.main.rows[0].uid'],
  ['row width', validInput({ sections: { main: { rows: [{ uid: 'uid_x', width: true }] } } }), 'layouts[0].sections.main.rows[0].width'],
  ['row display', validInput({ sections: { main: { rows: [{ uid: 'uid_x', display: 1 }] } } }), 'layouts[0].sections.main.rows[0].display'],
  ['row show', validInput({ sections: { main: { rows: [{ uid: 'uid_x', show: 'false' }] } } }), 'layouts[0].sections.main.rows[0].show'],
  ['row collapsed', validInput({ sections: { main: { rows: [{ uid: 'uid_x', collapsed: 'false' }] } } }), 'layouts[0].sections.main.rows[0].collapsed'],
  ['section pattern', validInput({ sections: { main: { pattern: 1 } } }), 'layouts[0].sections.main.pattern'],
  ['section show', validInput({ sections: { main: { show: 'false' } } }), 'layouts[0].sections.main.show'],
  ['section rows', validInput({ sections: { main: { rows: 'x' } } }), 'layouts[0].sections.main.rows'],
  ['item display', validInput({ items: { uid_x: { display: 1 } } }), 'layouts[0].items.uid_x.display'],
  ['item width', validInput({ items: { uid_x: { width: true } } }), 'layouts[0].items.uid_x.width'],
  ['item show', validInput({ items: { uid_x: { show: 'false' } } }), 'layouts[0].items.uid_x.show'],
  ['item collapsed', validInput({ items: { uid_x: { collapsed: 'false' } } }), 'layouts[0].items.uid_x.collapsed'],
  ['layout id', validInput({ id: 1 }), 'layouts[0].id'],
  ['layout name', validInput({ name: 1 }), 'layouts[0].name'],
  ['layout base', validInput({ base: 'x' }), 'layouts[0].base'],
  ['base pattern', validInput({ base: { pattern: 1 } }), 'layouts[0].base.pattern'],
  ['layout sections', validInput({ sections: [] }), 'layouts[0].sections'],
  ['layout items', validInput({ items: [] }), 'layouts[0].items'],
];

const ownProtoCases: Array<[caseName: string, input: string, path: string]> = [
  [
    '見せ方の直下',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"__proto__":{}}]',
    'layouts[0].__proto__',
  ],
  [
    'base',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01","__proto__":{}}}]',
    'layouts[0].base.__proto__',
  ],
  [
    'sections の鍵',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"sections":{"__proto__":{}}}]',
    'layouts[0].sections.__proto__',
  ],
  [
    'まとまりの上書き',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"sections":{"main":{"__proto__":{}}}}]',
    'layouts[0].sections.main.__proto__',
  ],
  [
    'rows の要素',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"sections":{"main":{"rows":[{"uid":"uid_x","__proto__":{}}]}}}]',
    'layouts[0].sections.main.rows[0].__proto__',
  ],
  [
    'items の鍵',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"items":{"__proto__":{}}}]',
    'layouts[0].items.__proto__',
  ],
  [
    '項目の調整',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"items":{"uid_x":{"__proto__":{}}}}]',
    'layouts[0].items.uid_x.__proto__',
  ],
  [
    'つまみの入れ子',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01","opts":{"__proto__":{}}}}]',
    'layouts[0].base.opts.__proto__',
  ],
  [
    'つまみの配列の中の配列',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01","opts":[[{"__proto__":{}}]]}}]',
    'layouts[0].base.opts[0][0].__proto__',
  ],
  [
    'rows の 11 番目の要素のつまみ',
    '[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"sections":{"main":{"rows":[{"uid":"u0"},{"uid":"u1"},{"uid":"u2"},{"uid":"u3"},{"uid":"u4"},{"uid":"u5"},{"uid":"u6"},{"uid":"u7"},{"uid":"u8"},{"uid":"u9"},{"uid":"u10","opts":{"__proto__":{}}}]}}}]',
    'layouts[0].sections.main.rows[10].opts.__proto__',
  ],
];

describe('parseSheetLayouts', () => {
  // Test intent: 必須キー欠落が例外になったり、欠落箇所を特定できなくなったりする退行を検出する。
  it('U-20: 必須キーのない要素を shape issue として投げずに返す', () => {
    expect(() => parseSheetLayouts([{}])).not.toThrow();
    const issues = parseInvalid([{}]);
    expect(issues.every((issue) => issue.code === 'sheet-layout-shape-invalid')).toBe(true);
    expect(issues.map((issue) => issue.path)).toEqual(expect.arrayContaining([
      'layouts[0].id', 'layouts[0].name', 'layouts[0].base',
    ]));
  });
  // Test intent: looseObject を外したとき、未確定の columns と未知キーが保存前 parse で失われる退行を検出する。
  it('U-20: 卓用レイアウトの columns と各階層の未知キーを保持する', () => {
    const input = [{
      id: 'table_play', name: '卓用',
      base: { pattern: '01', baseFuture: true },
      sections: { skill: { pattern: '03', columns: 3 } },
      items: { lgc_str: { width: 2, itemFuture: 'keep' } },
      layoutFuture: { keep: true },
    }];
    expect(parseSheetLayouts(input)).toEqual({ ok: true, layouts: input });
  });
  // Test intent: name 型・row uid・配列境界の各 1 キーを外したとき、不完全な入力が後段へ到達する退行を検出する。
  it.each([
    ['数値の name', [{ id: 'table_play', name: 1, base: { pattern: '01' } }], 'layouts[0].name'],
    [
      'uid のない row',
      [{ id: 'table_play', name: '卓用', base: { pattern: '01' }, sections: { skill: { rows: [{}] } } }],
      'layouts[0].sections.skill.rows[0].uid',
    ],
    ['配列でない入力', { id: 'table_play' }, 'layouts'],
  ])('U-20: %s を拒否する', (_case, input, path) => {
    expect(parseInvalid(input)).toContainEqual(expect.objectContaining({ path }));
  });
  // Test intent: 既知キーの宣言を 1 つ外し、誤った型が未知キーとして通る退行を正しい path ごとに検出する。
  it.each(invalidKnownKeyCases)('U-20: 誤った型の %s だけを拒否する', (_case, input, path) => {
    expect(parseInvalid(input)).toEqual([
      expect.objectContaining({ code: 'sheet-layout-shape-invalid', path }),
    ]);
  });
  // Test intent: row schema を z.object（strip）や strictObject に変え、将来キーが失われる／拒否される退行を検出する。
  it('U-20: row の未知キーを保持する', () => {
    const result = parseSheetLayouts(validInput({
      sections: { main: { rows: [{ uid: 'uid_x', future: 'keep' }] } },
    }));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected parsed layouts');
    expect(result.layouts[0].sections?.main.rows?.[0].future).toBe('keep');
  });
  // Test intent: schema 由来の SheetLayout と validator の要素型が別々に drift する退行を型検査で検出する。
  it('U-20: schema infer と validateSheetLayouts の引数要素型を相互代入できる', () => {
    type ValidatorLayout = Parameters<typeof validateSheetLayouts>[1][number];
    const inferredLayout = { id: 'table_play', name: '卓用', base: { pattern: '01' } } satisfies SheetLayout;
    const acceptedByValidator: ValidatorLayout = inferredLayout;
    const acceptedBySchema: SheetLayout = acceptedByValidator;
    expect(acceptedBySchema).toBe(inferredLayout);
  });

  // Test intent: zod の位置ごとに異なる __proto__ の扱いを、入口で同じ shape issue に揃える。
  it.each(ownProtoCases)('U-32: %sの自前の __proto__ 鍵を拒否する', (_case, input, path) => {
    expect(parseInvalid(JSON.parse(input))).toEqual([
      expect.objectContaining({
        code: 'sheet-layout-shape-invalid',
        path,
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      }),
    ]);
  });

  // Test intent: 複数の違反を配列と object の書き順に沿う深さ優先の前順で全件返す。
  it('U-32: 複数の自前の __proto__ 鍵を深さ優先の書き順で返す', () => {
    const issues = parseInvalid(JSON.parse('[{"id":"first","name":"First","base":{"pattern":"01"},"sections":{"main":{"__proto__":{}}}},{"id":"second","name":"Second","base":{"pattern":"01"},"__proto__":{}}]'));

    expect(issues).toEqual([
      expect.objectContaining({ path: 'layouts[0].sections.main.__proto__' }),
      expect.objectContaining({ path: 'layouts[1].__proto__' }),
    ]);
  });

  // Test intent: 禁止鍵の値を解釈せず、外側の違反だけを報告する。
  it('U-32: 自前の __proto__ 鍵の値の中へは降りない', () => {
    const issues = parseInvalid(JSON.parse('[{"id":"table_play","name":"卓用","base":{"pattern":"01","opts":{"__proto__":{"__proto__":{}}}}}]'));

    expect(issues).toEqual([
      expect.objectContaining({ path: 'layouts[0].base.opts.__proto__' }),
    ]);
  });

  // Test intent: つまみの値が極端に深くても呼び出しスタックを消費せず shape を読める。
  it('U-32: 100,000 段の配列を持つ入力を例外なく受理する', () => {
    const nestedValue: unknown[] = [];
    let cursor = nestedValue;
    for (let depth = 0; depth < 100_000; depth += 1) {
      const next: unknown[] = [];
      cursor.push(next);
      cursor = next;
    }

    const result = parseSheetLayouts(validInput({
      base: { pattern: '01', opts: nestedValue },
    }));

    expect(result.ok).toBe(true);
  });

  // Test intent: U-32 の禁止対象を __proto__ 以外へ広げず、looseObject の未知キー保持を保つ。
  it('U-32: 見せ方直下の未知キー constructor を保持する', () => {
    const result = parseSheetLayouts(JSON.parse('[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"constructor":{"keep":true}}]'));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected parsed layouts');
    expect(result.layouts[0].constructor).toEqual({ keep: true });
  });

  // Test intent: 値の型で zod の扱い（prototype が配列・null になる、鍵が黙って消える）が分かれる位置でも、値を見ずに鍵だけで拒否する。
  it.each([
    ['配列', '[]'],
    ['null', 'null'],
    ['数', '1'],
    ['文字列', '"x"'],
    ['真偽値', 'true'],
  ])('U-32: 値が%sの自前の __proto__ 鍵も拒否する', (_type, value) => {
    const input = JSON.parse(`[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"sections":{"main":{"__proto__":${value}}}}]`);

    expect(parseInvalid(input)).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].sections.main.__proto__',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
    ]);
  });

  // Test intent: 同じ object の中でも前の鍵の中身を先に返し、持ち主の鍵を並べた時点で記録する退行を検出する。
  it('U-32: 同じ object の中では前の鍵の中の違反を後ろの __proto__ 鍵より先に返す', () => {
    const issues = parseInvalid(JSON.parse('[{"id":"first","name":"First","base":{"pattern":"01"},"sections":{"main":{"__proto__":{}}},"__proto__":{}}]'));

    expect(issues).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].sections.main.__proto__',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].__proto__',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
    ]);
  });

  // Test intent: 自前の __proto__ 鍵があれば zod を呼ばずに返し（数値の name を報告しない）、鍵を入力から消して通す退行（C-11）を JSON.stringify の一致で検出する。
  it('U-32: 自前の __proto__ 鍵があれば zod の issue を足さず入力も変えない', () => {
    const raw = '[{"id":"table_play","name":1,"base":{"pattern":"01"},"__proto__":{}}]';
    const input = JSON.parse(raw);

    expect(parseInvalid(input)).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].__proto__',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
    ]);
    expect(JSON.stringify(input)).toBe(raw);
  });

  // Test intent: 拒否する鍵を __proto__ 以外へ広げる退行を検出し、prototype という名前の未知キーも looseObject の未知キーとして保持する。
  it('U-32: 見せ方直下の未知キー prototype を保持する', () => {
    const result = parseSheetLayouts(JSON.parse('[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"prototype":{"keep":true}}]'));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected parsed layouts');
    expect(result.layouts[0].prototype).toEqual({ keep: true });
  });

  // Test intent: __proto__ を見つけた持ち主の残りの鍵を捨てる退行を、後ろの兄弟の鍵の中の違反で検出する。
  it('U-32: 同じ object の中では __proto__ 鍵の後ろの鍵の中の違反も続けて返す', () => {
    const issues = parseInvalid(JSON.parse('[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"__proto__":{},"sections":{"main":{"__proto__":{}}}}]'));

    expect(issues).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].__proto__',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].sections.main.__proto__',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
    ]);
  });

  // Test intent: 深さに上限を設けて底まで降りない退行と、深い path の組み立ての誤りを検出する。
  it('U-32: 100,000 段の配列の底にある自前の __proto__ 鍵をその位置の path で拒否する', () => {
    const nestedValue: unknown[] = [];
    let cursor = nestedValue;
    for (let depth = 0; depth < 100_000; depth += 1) {
      const next: unknown[] = [];
      cursor.push(next);
      cursor = next;
    }
    cursor.push(JSON.parse('{"__proto__":{}}'));

    const issues = parseInvalid(validInput({
      base: { pattern: '01', opts: nestedValue },
    }));

    expect(issues).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: `layouts[0].base.opts${'[0]'.repeat(100_001)}.__proto__`,
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
    ]);
  });

  // Test intent: bson の DBRef のように prototype が Object.prototype でない object へ降りない退行を検出する（DB に直接入った文書から作れる形）。
  it('U-32: prototype が Object.prototype でない object の中の自前の __proto__ 鍵も拒否する', () => {
    class Ref {
      constructor(readonly oid: unknown) {}
    }
    const issues = parseInvalid(validInput({
      base: { pattern: '01', opts: new Ref(JSON.parse('{"__proto__":{}}')) },
    }));

    expect(issues).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].base.opts.oid.__proto__',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
    ]);
  });

  // Test intent: zod の record が safeParse でも例外を投げる、値が null の自前の constructor 鍵を、例外にせず位置を持たない形の崩れ 1 件として返す。
  it.each(['sections', 'items'])('U-33: %s に値が null の自前の constructor 鍵があれば例外にせず根の形の崩れ 1 件を返す', (position) => {
    const input = JSON.parse(`[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"${position}":{"constructor":null}}]`);

    expect(parseInvalid(input)).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts',
        message: 'Invalid sheet layout shape: the input could not be checked.',
      },
    ]);
  });

  // Test intent: 例外の扱いが zod の issue まで飲み込む退行を検出し、値が null でない constructor は今までどおり record の位置の issue で返す。
  it.each([
    ['object', '{}'],
    ['数', '1'],
    ['文字列', '"x"'],
    ['配列', '[]'],
  ])('U-33: sections の自前の constructor 鍵の値が%sなら zod の issue のまま返す', (_type, value) => {
    const input = JSON.parse(`[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"sections":{"constructor":${value}}}]`);

    expect(parseInvalid(input)).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts[0].sections',
        message: expect.stringMatching(/^Invalid sheet layout shape: /),
      },
    ]);
  });

  // Test intent: 見せ方の直下（looseObject の位置）の constructor は、値が null でも拒否や例外の扱いに巻き込まず、未知キーとして値ごと保持する。
  it('U-33: 見せ方直下の値が null の未知キー constructor を保持する', () => {
    const result = parseSheetLayouts(JSON.parse('[{"id":"table_play","name":"卓用","base":{"pattern":"01"},"constructor":null}]'));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected parsed layouts');
    expect(result.layouts[0].constructor).toBeNull();
  });

  // Test intent: zod の呼び出しから出た例外を種類で分けずに根の 1 件にする（TypeError だけを捕まえると、この入力の RangeError が抜ける）。
  // External contract: この入力で zod 4.1.11 が RangeError を投げるのは、issues.push の展開が V8 の引数の上限（Node 24 の既定のスタックで約 125,000 件）を超えるため。zod か Node を上げてこの入力が投げなくなると issue が 200,000 件返って赤になるので、そのときは投げる入力に作り直す。
  it('U-33: zod が RangeError を投げる入力も例外にせず根の形の崩れ 1 件を返す', () => {
    const input = validInput({ sections: { main: { rows: Array.from({ length: 200_000 }, () => ({})) } } });

    expect(parseInvalid(input)).toEqual([
      {
        code: 'sheet-layout-shape-invalid',
        path: 'layouts',
        message: 'Invalid sheet layout shape: the input could not be checked.',
      },
    ]);
  });
});
