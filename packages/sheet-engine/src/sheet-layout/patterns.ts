// Why: schema を所有する engine に語彙を集めることで、値の語彙による退化の警告（未実装）と front の dist 経由の読み取りが同じ定数を共有できる。
// Boundary: 案 02（カード）の下地のつまみ 3 つの描画時の退化（C-15 の前半）だけを担う。警告（描画時・保存応答）はまだ出さず、値の不正は保存時も拒否しない（C-15・T-20・T-52）。

// Why: 案 id は設計文書（sheet-view-patterns-2026-09-20.md）の案番号。U14 の preset 名（stack・grid・table）は案 id にしない（layout-phase-b-decisions-2026-11-01.md の S7 の節）。
export const SHEET_LAYOUT_PATTERN_CARDS = '02' as const;

export const CARDS_COLUMNS = [2, 3, 4] as const;
export const CARDS_VALUE_SIZES = ['normal', 'large'] as const;
export const CARDS_DESCRIPTIONS = ['inCard', 'onNameClick'] as const;

export type CardsKnobs = {
  columns: (typeof CARDS_COLUMNS)[number];
  valueSize: (typeof CARDS_VALUE_SIZES)[number];
  description: (typeof CARDS_DESCRIPTIONS)[number];
};

export const CARDS_KNOB_DEFAULTS: Readonly<CardsKnobs> = Object.freeze({
  columns: 3,
  valueSize: 'normal',
  description: 'onNameClick',
});

// Invariant: 3 キーは互いに独立して退化し、自前の鍵かつ語彙と型が完全一致する値だけを読む。
export function readCardsKnobs(knobs: unknown): CardsKnobs {
  const source = typeof knobs === 'object' && knobs !== null && !Array.isArray(knobs)
    ? knobs as Record<string, unknown>
    : null;

  const columns = source !== null
    && Object.prototype.hasOwnProperty.call(source, 'columns')
    && CARDS_COLUMNS.includes(source.columns as CardsKnobs['columns'])
    ? source.columns as CardsKnobs['columns']
    : CARDS_KNOB_DEFAULTS.columns;
  const valueSize = source !== null
    && Object.prototype.hasOwnProperty.call(source, 'valueSize')
    && CARDS_VALUE_SIZES.includes(source.valueSize as CardsKnobs['valueSize'])
    ? source.valueSize as CardsKnobs['valueSize']
    : CARDS_KNOB_DEFAULTS.valueSize;
  const description = source !== null
    && Object.prototype.hasOwnProperty.call(source, 'description')
    && CARDS_DESCRIPTIONS.includes(source.description as CardsKnobs['description'])
    ? source.description as CardsKnobs['description']
    : CARDS_KNOB_DEFAULTS.description;

  return { columns, valueSize, description };
}
