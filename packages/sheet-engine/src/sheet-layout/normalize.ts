// Boundary: 永続化対象には prepareSheetLayouts（parse → 消えた参照の掃除 → 正規化。順を持つのは prepare.ts だけ）→ validateSheetLayouts の順で適用し、検査失敗時は文書を変更しない。
// Boundary: publish 検証と engine の評価はレイアウトを見ない。ここでは保存差分だけを正規化する。
import { isSimpleField, resolveGridSpan, resolveSectionLayout } from '../layout-resolver';
import { isSectionLevelEntry } from '../template-index';
import type { SheetField, SheetTemplate } from '../types';
import { SHEET_LAYOUT_PATTERN_CARDS } from './patterns';
import { indexLayoutReferences } from './reference-index';
import type {
  SheetLayout,
  SheetLayoutItemAdjust,
  SheetLayoutRow,
  SheetLayoutSectionOverride,
} from './schema';

interface FieldNormalizationContext {
  field: SheetField;
  resolvedWidth?: string | number;
}

/**
 * 下地とひな形に等しい指定だけを除き、レイアウトを差分形へ正規化する。
 *
 * 入力を変更せず、同じ結果へ再適用しても変化しない新しい配列とオブジェクトを返す。
 * Boundary: layouts は parseSheetLayouts を通った実行時の形を前提とする。
 */
export function normalizeSheetLayouts(
  template: SheetTemplate,
  layouts: readonly SheetLayout[],
): SheetLayout[] {
  const fields = indexFieldNormalization(template);

  return layouts.map((layout) => {
    const normalized: SheetLayout = { ...layout, base: { ...layout.base } };
    if (layout.base.pattern === SHEET_LAYOUT_PATTERN_CARDS) {
      if (normalized.sectionOrder?.length === 0) delete normalized.sectionOrder;
      if (normalized.removedItemUids?.length === 0) delete normalized.removedItemUids;
    }

    if (layout.sections !== undefined) {
      const sectionEntries = Object.entries(layout.sections).flatMap(([sectionId, override]) => {
        const normalizedOverride = normalizeSectionOverride(
          override,
          layout.base.pattern,
          fields.rowTargetUidsBySection.get(sectionId),
          fields.byUid,
        );
        return Object.keys(normalizedOverride).length === 0
          ? []
          : [[sectionId, normalizedOverride] as const];
      });

      if (sectionEntries.length === 0) {
        delete normalized.sections;
      } else {
        normalized.sections = Object.fromEntries(sectionEntries);
      }
    }

    if (layout.items !== undefined) {
      const itemEntries = Object.entries(layout.items).flatMap(([uid, adjust]) => {
        const normalizedAdjust = normalizeItemProperties(adjust, fields.byUid.get(uid));
        return Object.keys(normalizedAdjust).length === 0
          ? []
          : [[uid, normalizedAdjust] as const];
      });

      if (itemEntries.length === 0) {
        delete normalized.items;
      } else {
        normalized.items = Object.fromEntries(itemEntries);
      }
    }

    return normalized;
  });
}

function normalizeSectionOverride(
  override: SheetLayoutSectionOverride,
  basePattern: string,
  rowTargetUids: ReadonlySet<string> | undefined,
  fieldsByUid: ReadonlyMap<string, FieldNormalizationContext>,
): SheetLayoutSectionOverride {
  if (rowTargetUids === undefined) {
    return {
      ...override,
      ...(override.rows === undefined
        ? {}
        : { rows: override.rows.map((row) => ({ ...row })) }),
    };
  }

  const normalized: SheetLayoutSectionOverride = { ...override };
  // pattern と rows の矛盾を後段の検査から隠さない。
  if (override.rows === undefined && normalized.pattern === basePattern) delete normalized.pattern;
  if (normalized.show === true) delete normalized.show;
  if (override.rows !== undefined) {
    normalized.rows = override.rows.map((row) => {
      const context = rowTargetUids.has(row.uid) ? fieldsByUid.get(row.uid) : undefined;
      // 欄の行に残る値の不正を描画側が警告できるよう、正規化では一切触れない。
      if (context?.field.type === 'list') return { ...row };
      return normalizeItemProperties(row, context);
    });
  }
  return normalized;
}

function normalizeItemProperties<T extends SheetLayoutItemAdjust | SheetLayoutRow>(
  value: T,
  context: FieldNormalizationContext | undefined,
): T {
  const normalized = { ...value };
  // 未知参照は validate に拒否させるため、正規化で消して正常な要求へ変えない。
  if (context === undefined) return normalized;

  if (normalized.show === true) delete normalized.show;
  if (context.resolvedWidth !== undefined && normalized.width === context.resolvedWidth) {
    delete normalized.width;
  }
  return normalized;
}

function indexFieldNormalization(template: SheetTemplate) {
  // Why: rows が指せる対象は validate と同じ索引から読み、まとまりの id ごとの和集合を 2 か所で作らない。
  const references = indexLayoutReferences(template);
  const fields = references.fields;
  // section id は template 上一意でないため、下地の解決はまとまりの添字で持つ（publish は重複 section id を拒否しない = annotation-runtime.ts の注釈と同じ前提）。
  const resolvedSections = template.sections.map(
    (section) => resolveSectionLayout(section.layout),
  );
  const byUid = new Map<string, FieldNormalizationContext>();

  for (const [uid, entry] of fields) {
    const context: FieldNormalizationContext = { field: entry.field };
    const sectionLayout = resolvedSections[entry.sectionIndex];
    if (
      isSectionLevelEntry(entry)
      && sectionLayout?.mode === 'grid'
      && isSimpleField(entry.field)
    ) {
      // U14 の既定補完を呼ぶかどうかで差分形が変わらないよう、解決済み span と比較する。
      // 解決値は columns 以上の span を 'full' に丸める（clamp）ため、span が columns 以上の項目では 2 列 grid の width: 2 が残り 'full' が消える。
      context.resolvedWidth = resolveGridSpan(entry.field, sectionLayout.columns);
    }

    byUid.set(uid, context);
  }

  return { byUid, rowTargetUidsBySection: references.rowTargetUidsBySection };
}
