import {
  resolveGridSpan,
  resolveSectionLayout,
  type ResolvedSectionLayout,
} from '../layout-resolver';
import type {
  SHEET_FIELD_LAYOUT_SPANS,
  SheetField,
  SheetTemplate,
} from '../types';
import {
  parseSheetLayouts,
  type SheetLayout,
  type SheetLayoutItemAdjust,
  type SheetLayoutSectionOverride,
} from './schema';
import { indexLayoutReferences } from './reference-index';
import { SHEET_LAYOUT_PATTERN_CARDS } from './patterns';

/** 閲覧中の一時選択。templateId が描くひな形と違えば無視して既定で描く。 */
export interface SheetLayoutSelection {
  readonly templateId: string;
  readonly layoutId: string;
}

export interface SheetLayoutRenderPlan {
  /** 適用したレイアウトの id。null = 現行の描き方。 */
  readonly appliedLayoutId: string | null;
  /** 下地。null = 現行の描き方。案 id とつまみの語彙はこの段では解釈しない。 */
  readonly base: {
    readonly pattern: string;
    readonly knobs: Readonly<Record<string, unknown>>;
  } | null;
  /** Invariant: template.sections と同数・同順。添字が annotation の sections と対応する。 */
  readonly sections: readonly SheetLayoutRenderSection[];
  /** カードの表示順を宣言 index で指す。未指定は宣言順。 */
  readonly cardSectionIndexes?: readonly number[];
  /** layouts 全体の形・選択と既定の照合で分かったこと・適用した見せ方の残骸だけを含む。照合しなかった要素の崩れは含まない。 */
  readonly warnings: readonly SheetLayoutRenderWarning[];
}

export type SheetLayoutRenderMethod =
  /** 下地に従う。まとまりの方式の上書きが無い場合と、方式を併記した残骸。 */
  | { readonly kind: 'base' }
  /** 指定した案で描く。案 id はこの段では不透明に扱う。 */
  | { readonly kind: 'pattern'; readonly pattern: string }
  /** 1 行ずつ指定する。並びは items の fieldIndex に畳み込み済み。 */
  | { readonly kind: 'rows' };

export interface SheetLayoutRenderSection {
  readonly sectionId: string;
  /** 隠す場合も項目を落とさず、描画側が一時的に再表示できる形を保つ。 */
  readonly hidden: boolean;
  readonly method: SheetLayoutRenderMethod;
  /** pattern・show・rows 以外のまとまりのつまみ。方式を問わず不透明に素通しする。 */
  readonly knobs: Readonly<Record<string, unknown>>;
  /** U14 の下地。レイアウトは section.layout を書き換えない。 */
  readonly sectionLayout: ResolvedSectionLayout;
  /** Invariant: section.fields の添字の並べ替えであり、欠けも重複も持たない。 */
  readonly items: readonly SheetLayoutRenderItem[];
}

export interface SheetLayoutRenderItem {
  /** section.fields の添字。annotation の fieldBlocks を引く鍵でもある。 */
  readonly fieldIndex: number;
  readonly uid: string;
  /** 固定の項目の show: false。欄は直接隠さない。 */
  readonly hidden: boolean;
  /** 配置から外された固定項目。閲覧時の非表示解除でも復帰しない。 */
  readonly removed?: true;
  /** grid のまとまりでは、非単純項目を含む全項目に U14 の幅を持ち、grid 以外は null。 */
  readonly baseSpan: (typeof SHEET_FIELD_LAYOUT_SPANS)[number] | null;
  /** レイアウトに書かれた横幅。不透明な値として clamp せず載せる。 */
  readonly width?: NonNullable<SheetLayoutItemAdjust['width']>;
  /** レイアウトに書かれた表示方法。不透明な値として載せる。 */
  readonly display?: NonNullable<SheetLayoutItemAdjust['display']>;
  /** 欄の折りたたみ初期状態。欄以外は常に false。 */
  readonly collapsed: boolean;
  /** 欄だけが持ち、itemFields と同数・同順にする。 */
  readonly columns?: readonly SheetLayoutRenderColumn[];
}

export interface SheetLayoutRenderColumn {
  readonly itemFieldIndex: number;
  readonly uid: string;
  readonly width?: NonNullable<SheetLayoutItemAdjust['width']>;
}

/** Invariant: 保存と同じ条件の 7 個は types.ts の SheetLayoutIssueCode と同じ文字列にする（保存の code の名前を変えるときはここも直す）。selection-missing と key-ignored は描画だけの code。 */
export type SheetLayoutRenderWarningCode =
  | 'sheet-layout-shape-invalid'
  | 'sheet-layout-selection-missing'
  | 'sheet-layout-default-unresolved'
  | 'sheet-layout-id-duplicate'
  | 'sheet-layout-ref-missing'
  | 'sheet-layout-duplicate-target'
  | 'sheet-layout-pattern-rows-conflict'
  | 'sheet-layout-list-hidden'
  | 'sheet-layout-key-ignored';

/** Why: 保存応答の SheetLayoutWarning と同じ形だが別の型にし、保存の警告の種類に描画用の code を混ぜない。 */
export interface SheetLayoutRenderWarning {
  readonly code: SheetLayoutRenderWarningCode;
  /** 保存時と同じ添字形式、または selection・defaultLayoutId・layouts。 */
  readonly path: string;
  /** 診断用の英文。利用者向けの文言は呼び手が所有する。 */
  readonly message: string;
}

type SheetLayoutPickResult =
  | { readonly kind: 'found'; readonly layout: SheetLayout; readonly index: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' };

interface AppliedSectionOverride {
  readonly hidden: boolean;
  readonly method: SheetLayoutRenderMethod;
  readonly knobs: Readonly<Record<string, unknown>>;
  readonly rowsByUid: ReadonlyMap<string, RenderAdjustment>;
}

interface RenderAdjustment {
  hidden?: true;
  width?: NonNullable<SheetLayoutItemAdjust['width']>;
  display?: NonNullable<SheetLayoutItemAdjust['display']>;
  collapsed?: boolean;
}

type AdjustmentTargetKind = 'fixed' | 'list' | 'column';

/**
 * 選択、作者の既定、現行描画の順で、描画指示を組み立てる。
 *
 * Why: 名前に resolve を使わず、U14 の resolveSectionLayout と責務を区別する。
 * Boundary: layouts は parse 前の読取値なので unknown で受け、選んだ 1 要素だけを parse する。
 * Boundary: template はひな形全体を渡す（部分集合を渡すと、他のまとまりへの正当な調整が残骸として警告される）。
 * Boundary: 戻り値は読み取り専用だが、knobs の入れ子の値は入力と参照を共有しうる。
 */
export function buildSheetLayoutRenderPlan(
  template: SheetTemplate,
  layouts: unknown,
  defaultLayoutId: string | null,
  selection?: SheetLayoutSelection | null,
): SheetLayoutRenderPlan {
  const warnings: SheetLayoutRenderWarning[] = [];
  const candidates = readLayoutCandidates(layouts, warnings);
  let invalidSelectionLayoutId: string | null = null;

  let appliedLayout: Extract<SheetLayoutPickResult, { kind: 'found' }> | null = null;
  // C-39: 選択は templateId と組で持ち、別のひな形を開いて前の選択が残るのは通常の操作で退化ではないため、理由を出さず作者の既定へ進む。
  if (selection && selection.templateId === template.templateId) {
    const picked = pickSheetLayout(candidates, selection.layoutId, warnings);
    if (picked.kind === 'found') {
      appliedLayout = picked;
    } else if (picked.kind === 'missing') {
      warnings.push({
        code: 'sheet-layout-selection-missing',
        path: 'selection',
        message: `Selected sheet layout "${selection.layoutId}" was not found.`,
      });
    } else {
      // shape-invalid は pickSheetLayout が発行済みなので、ここでは既定での再検査を防ぐ id だけを残す。
      invalidSelectionLayoutId = selection.layoutId;
    }
  }

  // 公開型は string | null だが、読取値の境界では別の型も例外にせず退化させる。
  const runtimeDefaultLayoutId: unknown = defaultLayoutId;
  if (!appliedLayout && typeof runtimeDefaultLayoutId === 'string') {
    // 同じ壊れた候補を選択と既定で読み直すと、同じ理由を二重に返してしまう。
    if (invalidSelectionLayoutId !== runtimeDefaultLayoutId) {
      const picked = pickSheetLayout(candidates, runtimeDefaultLayoutId, warnings);
      if (picked.kind === 'found') {
        appliedLayout = picked;
      } else if (picked.kind === 'missing') {
        warnings.push(defaultUnresolvedWarning(runtimeDefaultLayoutId));
      }
    }
  } else if (!appliedLayout && (runtimeDefaultLayoutId !== null || candidates.length > 0)) {
    warnings.push(defaultUnresolvedWarning(runtimeDefaultLayoutId));
  }

  if (!appliedLayout) {
    return {
      appliedLayoutId: null,
      base: null,
      sections: buildCurrentRenderSections(template),
      warnings,
    };
  }

  const { pattern, ...knobs } = appliedLayout.layout.base;
  const sectionOrder = pattern === SHEET_LAYOUT_PATTERN_CARDS ? appliedLayout.layout.sectionOrder : undefined;
  return {
    appliedLayoutId: appliedLayout.layout.id,
    base: { pattern, knobs },
    sections: foldAppliedLayout(
      template,
      appliedLayout.layout,
      appliedLayout.index,
      warnings,
    ),
    ...(sectionOrder?.length ? { cardSectionIndexes: orderCardSectionIndexes(template.sections, sectionOrder) } : {}),
    warnings,
  };
}

export function orderCardSectionIndexes(
  sections: readonly Pick<SheetTemplate['sections'][number], 'id'>[],
  sectionOrder: readonly string[] = [],
): number[] {
  const indexes = sections.map((_, index) => index);
  if (sectionOrder.length === 0) return indexes;
  const ranks = new Map<string, number>();
  for (const id of sectionOrder) {
    if (!ranks.has(id)) ranks.set(id, ranks.size);
  }
  // 同じ ID の旧セクションと未指定のセクションは、それぞれ宣言順を保つ。
  return indexes.sort((a, b) => (
    (ranks.get(sections[a].id) ?? ranks.size) - (ranks.get(sections[b].id) ?? ranks.size)
  ));
}

function readLayoutCandidates(
  layouts: unknown,
  warnings: SheetLayoutRenderWarning[],
): readonly unknown[] {
  if (Array.isArray(layouts)) return layouts;
  if (layouts === null || layouts === undefined) return [];

  warnings.push({
    code: 'sheet-layout-shape-invalid',
    path: 'layouts',
    message: 'Sheet layouts must be an array.',
  });
  return [];
}

function pickSheetLayout(
  layouts: readonly unknown[],
  layoutId: string,
  warnings: SheetLayoutRenderWarning[],
): SheetLayoutPickResult {
  let firstIndex: number | null = null;

  layouts.forEach((candidate, index) => {
    if (!hasOwnMatchingId(candidate, layoutId)) return;
    if (firstIndex === null) {
      firstIndex = index;
      return;
    }

    warnings.push({
      code: 'sheet-layout-id-duplicate',
      path: `layouts[${index}].id`,
      message: `Sheet layout id "${layoutId}" is duplicated; the first entry is used.`,
    });
  });

  if (firstIndex === null) return { kind: 'missing' };

  const parsed = parseSheetLayouts([layouts[firstIndex]]);
  if (!parsed.ok) {
    warnings.push({
      code: 'sheet-layout-shape-invalid',
      path: `layouts[${firstIndex}]`,
      message: `Sheet layout at layouts[${firstIndex}] has an invalid shape.`,
    });
    return { kind: 'invalid' };
  }

  return { kind: 'found', layout: parsed.layouts[0], index: firstIndex };
}

function hasOwnMatchingId(candidate: unknown, layoutId: string): boolean {
  if (typeof candidate !== 'object' || candidate === null) {
    return false;
  }
  // Boundary: layoutId は選択の実行時の値との照合境界なので、公開型を越えた値を文字列 id と扱わない。
  return typeof layoutId === 'string'
    && Object.prototype.hasOwnProperty.call(candidate, 'id')
    && (candidate as { id?: unknown }).id === layoutId;
}

function defaultUnresolvedWarning(defaultLayoutId: unknown): SheetLayoutRenderWarning {
  return {
    code: 'sheet-layout-default-unresolved',
    path: 'defaultLayoutId',
    message: `Default sheet layout "${String(defaultLayoutId)}" could not be resolved.`,
  };
}

/** Why: 残骸の各分岐で診断 object の形を重ねず、code・path・理由だけを近くに置く。 */
function renderWarning(
  code: SheetLayoutRenderWarningCode,
  path: string,
  message: string,
): SheetLayoutRenderWarning {
  return { code, path, message };
}

/**
 * 適用した見せ方だけを、ひな形の添字を保つ描画指示へ畳み込む。
 *
 * Why: section 上書きを先に読むことで、警告を sections の書き順から items の書き順へ安定させる。
 * Invariant: 1 行ずつの指定はまとまりの並びそのものなので、rows は並びと調整の両方で items より優先し、rows 内は保存の確かめと同じく後から来た行を重なりとして扱い、同じ場所の警告は重ねない。
 * Boundary: uid が toString などのひな形も publish を通るため、見せ方の sections／items は Object.entries（自前の鍵だけ）で列挙し、ひな形の uid からの照合は自前の鍵で作った Map で引く。Object.prototype の関数を調整として拾わない。
 */
function foldAppliedLayout(
  template: SheetTemplate,
  layout: SheetLayout,
  layoutIndex: number,
  warnings: SheetLayoutRenderWarning[],
): SheetLayoutRenderSection[] {
  const references = indexLayoutReferences(template);
  const sectionOverrides = indexAppliedSectionOverrides(
    Object.entries(layout.sections ?? {}),
    layoutIndex,
    references,
    warnings,
  );
  const itemAdjustments = new Map<string, RenderAdjustment>();
  const columnAdjustments = new Map<string, RenderAdjustment>();
  const removedItemUids = new Set(
    layout.base.pattern === SHEET_LAYOUT_PATTERN_CARDS ? layout.removedItemUids : undefined,
  );

  for (const [uid, adjust] of Object.entries(layout.items ?? {})) {
    const itemPath = `layouts[${layoutIndex}].items.${uid}`;
    const entry = references.fields.get(uid);
    if (!entry) {
      warnings.push(renderWarning('sheet-layout-ref-missing', itemPath,
        `Item "${uid}" does not exist in the template.`));
      continue;
    }

    const sectionOverride = sectionOverrides.get(entry.sectionId);
    if (
      sectionOverride?.method.kind === 'rows'
      && sectionOverride.rowsByUid.has(uid)
    ) {
      warnings.push(renderWarning('sheet-layout-duplicate-target', itemPath,
        `Target "${uid}" is specified in both items and rows; rows is used.`));
      continue;
    }

    const targetKind = entry.parentListUid !== undefined
      ? 'column'
      : entry.field.type === 'list' ? 'list' : 'fixed';
    const target = targetKind === 'column' ? columnAdjustments : itemAdjustments;
    target.set(uid, readAdjustment(adjust, targetKind, itemPath, warnings));
  }

  return template.sections.map((section) => {
    const sectionLayout = resolveSectionLayout(section.layout);
    const override = sectionOverrides.get(section.id);
    const fieldIndexes = orderFieldIndexes(section.fields, override);

    return {
      sectionId: section.id,
      hidden: override?.hidden ?? false,
      method: override?.method ?? { kind: 'base' },
      knobs: override?.knobs ?? {},
      sectionLayout,
      items: fieldIndexes.map((fieldIndex) => {
        const field = section.fields[fieldIndex];
        const adjustment = override?.rowsByUid.get(field.uid) ?? itemAdjustments.get(field.uid);
        const item = buildRenderItem(
          field,
          fieldIndex,
          sectionLayout,
          adjustment,
          columnAdjustments,
        );
        return field.type !== 'list' && removedItemUids.has(field.uid)
          ? { ...item, removed: true as const }
          : item;
      }),
    };
  });
}

/**
 * section id ごとに上書きを一度だけ読み、重複 id のまとまりへ共有する。
 *
 * Why: section の個数ごとに同じ残骸警告を重ねず、id 参照の意味どおり全まとまりへ効かせるため。
 * Invariant: pattern と rows の併記は方式を決められない残骸なので、rows の並び・調整・警告・items との重複判定を一切読まずに下地へ戻す（rows の調整や警告だけが効く半端な状態を作らない）。
 * Boundary: rows の実在判定は id 単位の和集合だが、実際の並びは各まとまり自身の項目だけで決める。
 */
function indexAppliedSectionOverrides(
  sections: Iterable<readonly [string, SheetLayoutSectionOverride]>,
  layoutIndex: number,
  references: ReturnType<typeof indexLayoutReferences>,
  warnings: SheetLayoutRenderWarning[],
): Map<string, AppliedSectionOverride> {
  const indexed = new Map<string, AppliedSectionOverride>();

  for (const [sectionId, override] of sections) {
    const sectionPath = `layouts[${layoutIndex}].sections.${sectionId}`;
    if (!references.sectionIds.has(sectionId)) {
      warnings.push(renderWarning('sheet-layout-ref-missing', sectionPath,
        `Section "${sectionId}" does not exist in the template.`));
      continue;
    }

    const hasPattern = override.pattern !== undefined;
    const hasRows = override.rows !== undefined;
    let method: SheetLayoutRenderMethod = { kind: 'base' };
    const rowsByUid = new Map<string, RenderAdjustment>();

    if (hasPattern && hasRows) {
      warnings.push(renderWarning('sheet-layout-pattern-rows-conflict', sectionPath,
        `Section "${sectionId}" specifies both pattern and rows; base is used.`));
    } else if (hasRows) {
      method = { kind: 'rows' };
      const rowTargets = references.rowTargetUidsBySection.get(sectionId) ?? new Set<string>();
      // Boundary: 行の uid は参照で、調整の鍵ではない。
      for (const [rowIndex, { uid, ...adjust }] of (override.rows ?? []).entries()) {
        const rowPath = `${sectionPath}.rows[${rowIndex}]`;
        if (!rowTargets.has(uid)) {
          warnings.push(renderWarning('sheet-layout-ref-missing', `${rowPath}.uid`,
            `Row target "${uid}" is outside section "${sectionId}".`));
          continue;
        }
        if (rowsByUid.has(uid)) {
          warnings.push(renderWarning('sheet-layout-duplicate-target', `${rowPath}.uid`,
            `Row target "${uid}" is repeated; the first row is used.`));
          continue;
        }

        const entry = references.fields.get(uid);
        const targetKind: AdjustmentTargetKind = entry?.field.type === 'list' ? 'list' : 'fixed';
        rowsByUid.set(uid, readAdjustment(adjust, targetKind, rowPath, warnings));
      }
    } else if (hasPattern) {
      method = { kind: 'pattern', pattern: override.pattern as string };
    }

    const knobs = Object.fromEntries(
      Object.entries(override).filter(([key]) => !['pattern', 'show', 'rows'].includes(key)),
    );
    indexed.set(sectionId, {
      hidden: override.show === false,
      method,
      knobs,
      rowsByUid,
    });
  }

  return indexed;
}

/**
 * 項目・欄・欄の列が読める鍵だけを描画指示へ移す。
 *
 * Why: 保存を迂回した残骸も、受ける鍵を適用しながら読まない鍵だけを場所つきで観測可能にするため。
 * Invariant: show: true は全対象で無操作、欄の show: false は警告して描き、固定項目だけを隠せる。
 * Boundary: width と display の値語彙はここでは検査も clamp もしない。1 つの調整の警告は parse 出力の鍵順（宣言キー display・width・show・collapsed の後に未知キーの書き順）で返す。
 */
function readAdjustment(
  adjust: SheetLayoutItemAdjust,
  targetKind: AdjustmentTargetKind,
  path: string,
  warnings: SheetLayoutRenderWarning[],
): RenderAdjustment {
  const result: RenderAdjustment = {};

  for (const [key, value] of Object.entries(adjust)) {
    if (key === 'show' && value === true) continue;
    if (key === 'show' && targetKind === 'fixed') {
      if (value === false) result.hidden = true;
      continue;
    }
    if (key === 'show' && targetKind === 'list') {
      warnings.push(renderWarning('sheet-layout-list-hidden', `${path}.show`,
        'Lists cannot be hidden directly; the list remains visible.'));
      continue;
    }
    if (key === 'width' && targetKind !== 'list') {
      result.width = value as NonNullable<SheetLayoutItemAdjust['width']>;
      continue;
    }
    if (key === 'display' && targetKind !== 'column') {
      result.display = value as NonNullable<SheetLayoutItemAdjust['display']>;
      continue;
    }
    if (key === 'collapsed' && targetKind === 'list') {
      result.collapsed = value as boolean;
      continue;
    }

    warnings.push(renderWarning('sheet-layout-key-ignored', `${path}.${key}`,
      `Key "${key}" is ignored for a ${targetKind} layout target.`));
  }

  return result;
}

/**
 * rows の順を各まとまり自身の fieldIndex へ写し、未記載項目を宣言順で補う。
 *
 * Why: 同じ id の別まとまりを指す行はそちらで並ぶため、ここでは警告せず飛ばす。
 * Invariant: 戻り値は 0..fields.length-1 の欠けも重複もない並べ替え。
 * Boundary: rows 方式でないまとまりは宣言順を保つ。
 */
function orderFieldIndexes(
  fields: readonly SheetField[],
  override: AppliedSectionOverride | undefined,
): number[] {
  if (override?.method.kind !== 'rows') return fields.map((_, index) => index);

  const indexesByUid = new Map(fields.map((field, index) => [field.uid, index]));
  const ordered: number[] = [];
  const used = new Set<number>();
  for (const uid of override.rowsByUid.keys()) {
    const index = indexesByUid.get(uid);
    if (index === undefined) continue;
    ordered.push(index);
    used.add(index);
  }
  fields.forEach((_, index) => {
    if (!used.has(index)) ordered.push(index);
  });
  return ordered;
}

function buildCurrentRenderSections(template: SheetTemplate): SheetLayoutRenderSection[] {
  return template.sections.map((section) => {
    const sectionLayout = resolveSectionLayout(section.layout);
    return {
      sectionId: section.id,
      hidden: false,
      method: { kind: 'base' },
      knobs: {},
      sectionLayout,
      items: section.fields.map((field, fieldIndex) => (
        buildRenderItem(field, fieldIndex, sectionLayout)
      )),
    };
  });
}

function buildRenderItem(
  field: SheetField,
  fieldIndex: number,
  sectionLayout: ResolvedSectionLayout,
  adjustment?: RenderAdjustment,
  columnAdjustments: ReadonlyMap<string, RenderAdjustment> = new Map(),
): SheetLayoutRenderItem {
  const baseItem = {
    fieldIndex,
    uid: field.uid,
    hidden: adjustment?.hidden ?? false,
    baseSpan: sectionLayout.mode === 'grid'
      ? resolveGridSpan(field, sectionLayout.columns)
      : null,
    ...(adjustment?.width === undefined ? {} : { width: adjustment.width }),
    ...(adjustment?.display === undefined ? {} : { display: adjustment.display }),
    collapsed: field.type === 'list' ? (adjustment?.collapsed ?? false) : false,
  };

  if (field.type !== 'list') return baseItem;

  return {
    ...baseItem,
    // Boundary: publish が拒否する欄の中の欄には、さらに内側の列を置く描画指示がないため、直下の列だけを扱う。
    columns: field.itemFields.map((itemField, itemFieldIndex) => {
      const columnAdjustment = columnAdjustments.get(itemField.uid);
      return {
        itemFieldIndex,
        uid: itemField.uid,
        ...(columnAdjustment?.width === undefined ? {} : { width: columnAdjustment.width }),
      };
    }),
  };
}
