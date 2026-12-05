import {
  CARDS_COLUMNS,
  CARDS_DESCRIPTIONS,
  CARDS_KNOB_DEFAULTS,
  CARDS_VALUE_SIZES,
  readCardsKnobs,
  SHEET_LAYOUT_PATTERN_CARDS,
} from '..';

describe('sheet-layout cards pattern vocabulary', () => {
  // Test intent: C-15／2026-11-01 裁定 V-2 の既定は、つまみとして読めない入力の種類に左右されない。
  it.each([undefined, null, {}, [], 'x', 1])(
    'P-1: %p はカードのつまみの既定へ退化する',
    (input) => {
      expect(readCardsKnobs(input)).toEqual(CARDS_KNOB_DEFAULTS);
    },
  );

  // Test intent: C-15／2026-11-01 裁定 V-2 の既定は、呼び手が返り値を書き換えても変化しない。
  it('P-1: 既定を凍結し、返り値は入力 object と共有しない', () => {
    const input = {};
    const result = readCardsKnobs(input);

    expect(Object.isFrozen(CARDS_KNOB_DEFAULTS)).toBe(true);
    expect(result).not.toBe(input);
    result.columns = 2;
    expect(CARDS_KNOB_DEFAULTS.columns).toBe(3);
  });

  // Test intent: 2026-11-01 裁定 V-2 の語彙と既定を literal で固定する。P-1 は既定の定数と比べ、P-2 は定数そのものを回すので、定数の削除・追加・順の変更・既定値の変更には盲目。
  it('P-2: 語彙と既定は裁定 V-2 の値そのものである', () => {
    expect(CARDS_COLUMNS).toEqual([2, 3, 4]);
    expect(CARDS_VALUE_SIZES).toEqual(['normal', 'large']);
    expect(CARDS_DESCRIPTIONS).toEqual(['inCard', 'onNameClick']);
    expect(CARDS_KNOB_DEFAULTS).toEqual({ columns: 3, valueSize: 'normal', description: 'onNameClick' });
  });

  // Test intent: C-15／2026-11-01 裁定 V-2 で許可した一段の個数は変換せず保持する。
  it.each(CARDS_COLUMNS)('P-2: columns=%p をそのまま返す', (columns) => {
    expect(readCardsKnobs({ columns }).columns).toBe(columns);
  });

  // Test intent: C-15／2026-11-01 裁定 V-2 で許可した値の大きさは完全一致で保持する。
  it.each(CARDS_VALUE_SIZES)('P-2: valueSize=%p をそのまま返す', (valueSize) => {
    expect(readCardsKnobs({ valueSize }).valueSize).toBe(valueSize);
  });

  // Test intent: C-15／2026-11-01 裁定 V-2 で許可した説明の出し方は完全一致で保持する。
  it.each(CARDS_DESCRIPTIONS)('P-2: description=%p をそのまま返す', (description) => {
    expect(readCardsKnobs({ description }).description).toBe(description);
  });

  // Test intent: C-15／2026-11-01 裁定 V-2 の選択肢外・型違いは、そのキーだけを既定へ退化させる。文字列は変換せず完全一致で読む（既定と違う値になる例で確かめる）。
  it.each([
    [{ columns: 1, valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: 5, valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: 9, valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: '3', valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: '2', valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: 3.5, valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: null, valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: true, valueSize: 'large', description: 'inCard' }, { columns: 3, valueSize: 'large', description: 'inCard' }],
    [{ columns: 2, valueSize: 'huge', description: 'inCard' }, { columns: 2, valueSize: 'normal', description: 'inCard' }],
    [{ columns: 2, valueSize: 'NORMAL', description: 'inCard' }, { columns: 2, valueSize: 'normal', description: 'inCard' }],
    [{ columns: 2, valueSize: 'LARGE', description: 'inCard' }, { columns: 2, valueSize: 'normal', description: 'inCard' }],
    [{ columns: 2, valueSize: 1, description: 'inCard' }, { columns: 2, valueSize: 'normal', description: 'inCard' }],
    [{ columns: 2, valueSize: 'large', description: true }, { columns: 2, valueSize: 'large', description: 'onNameClick' }],
    [{ columns: 2, valueSize: 'large', description: 'always' }, { columns: 2, valueSize: 'large', description: 'onNameClick' }],
    [{ columns: 2, valueSize: 'large', description: 'INCARD' }, { columns: 2, valueSize: 'large', description: 'onNameClick' }],
  ])('P-3: %p はキーごとに独立して %p へ退化する', (input, expected) => {
    expect(readCardsKnobs(input)).toEqual(expected);
  });

  // Test intent: C-15／2026-11-01 裁定 V-2 の読み取り境界では、prototype から継承したつまみを採用しない。
  it('P-4: 継承した鍵を読まず、自前の鍵だけを採用する', () => {
    const inheritedOnly = Object.create({ columns: 4, valueSize: 'large' });
    const ownColumns = Object.assign(Object.create({ valueSize: 'large' }), { columns: 2 });

    expect(readCardsKnobs(inheritedOnly)).toEqual(CARDS_KNOB_DEFAULTS);
    expect(readCardsKnobs(Object.create({ description: 'inCard' }))).toEqual(CARDS_KNOB_DEFAULTS);
    expect(readCardsKnobs(ownColumns)).toEqual({
      columns: 2,
      valueSize: 'normal',
      description: 'onNameClick',
    });
  });

  // Test intent: 2026-11-01 裁定 V-2 の案番号を、preset 名や近似した文字列へ読み替えない。
  it('P-5: カード案 id は完全一致する 02 だけである', () => {
    expect(SHEET_LAYOUT_PATTERN_CARDS).toBe('02');
  });

  // Test intent: C-15／2026-11-01 裁定 V-2 の読み取りは未知キーを解釈せず、保存元の object も変更しない。
  it('P-7: 未知の鍵を戻り値へ含めず、入力はそのまま保つ', () => {
    const input = { columns: 2, foo: 1 };
    const before = { ...input };
    const result = readCardsKnobs(input);

    expect(result).toEqual({ columns: 2, valueSize: 'normal', description: 'onNameClick' });
    expect(result).not.toHaveProperty('foo');
    expect(input).toEqual(before);
  });
});
