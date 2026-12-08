// Boundary: 永続化対象には prepareSheetLayouts（parse → 消えた参照の掃除 → 正規化。順を持つのは prepare.ts だけ）→ validateSheetLayouts の順で適用し、検査失敗時は文書を変更しない。
// Boundary: publish 検証と engine の評価はレイアウトを見ない。保存時の構造・識別検査だけをこの境界が担う。
import {
  MAX_LABEL_LENGTH,
  nonBlankLabelSchema,
  SHEET_ID_PATTERN,
  SHEET_RESERVED_ID_VALUES,
} from '../publish';
import type { SheetTemplate } from '../types';
import { SHEET_LAYOUT_PATTERN_CARDS } from './patterns';
import { indexLayoutReferences } from './reference-index';
import type { SheetLayout, SheetLayoutSectionOverride } from './schema';
import type {
  SheetLayoutIssue,
  SheetLayoutLimits,
  SheetLayoutValidationResult,
  SheetLayoutWarning,
} from './types';

const RESERVED_LAYOUT_IDS = new Set<string>(SHEET_RESERVED_ID_VALUES);
const CARD_LAYOUT_REFERENCES = [
  ['sectionOrder', 'sectionIds'],
  ['removedItemUids', 'fixedItemUids'],
] as const;

/**
 * 保存後のひな形を基準に、識別・参照・矛盾・保存予算を検査する。
 *
 * pattern / display / width の選択肢の語彙は別の裁定で決まり、描画側が解釈する。
 * 上限値は呼び手の server がポリシーとして渡し、engine は既定値を持たない。
 * Boundary: layouts は parseSheetLayouts を通った実行時の形を前提とする。
 */
export function validateSheetLayouts(
  template: SheetTemplate,
  layouts: readonly SheetLayout[],
  defaultLayoutId: string | null,
  limits: SheetLayoutLimits,
): SheetLayoutValidationResult {
  const issues: SheetLayoutIssue[] = [];
  const warnings: SheetLayoutWarning[] = [];
  const references = indexLayoutReferences(template);
  const firstLayoutIndexById = new Map<string, number>();
  const firstLayoutIndexByName = new Map<string, number>();

  validateLimits(layouts, limits, issues);

  for (const [layoutIndex, layout] of layouts.entries()) {
    const layoutPath = `layouts[${layoutIndex}]`;

    if (!SHEET_ID_PATTERN.test(layout.id) || RESERVED_LAYOUT_IDS.has(layout.id)) {
      issues.push({
        code: 'sheet-layout-id-invalid',
        path: `${layoutPath}.id`,
        message: `Layout id "${layout.id}" must match ${SHEET_ID_PATTERN} and must not be reserved.`,
      });
    }

    const firstIdIndex = firstLayoutIndexById.get(layout.id);
    if (firstIdIndex !== undefined) {
      issues.push({
        code: 'sheet-layout-id-duplicate',
        path: `${layoutPath}.id`,
        message: `Layout id "${layout.id}" duplicates layouts[${firstIdIndex}].id.`,
      });
    } else {
      firstLayoutIndexById.set(layout.id, layoutIndex);
    }

    if (!nonBlankLabelSchema.safeParse(layout.name).success) {
      issues.push({
        code: 'sheet-layout-name-invalid',
        path: `${layoutPath}.name`,
        message: `Layout name must be non-blank and at most ${MAX_LABEL_LENGTH} characters.`,
      });
    }

    const firstNameIndex = firstLayoutIndexByName.get(layout.name);
    if (firstNameIndex !== undefined) {
      warnings.push({
        code: 'sheet-layout-name-duplicate',
        path: `${layoutPath}.name`,
        message: `Layout name "${layout.name}" duplicates layouts[${firstNameIndex}].name.`,
      });
    } else {
      firstLayoutIndexByName.set(layout.name, layoutIndex);
    }

    validateLayoutReferences(layout, layoutIndex, references, issues);
  }

  validateDefaultLayout(layouts, defaultLayoutId, issues);

  return { ok: issues.length === 0, issues, warnings };
}

/**
 * 保存前に存在し保存後に消えた参照だけを除く。
 *
 * before にも無い参照は要求由来の不正なので残し、validateSheetLayouts に拒否させる。
 * 入力は変更せず、呼び手が安全に後続の normalize を適用できる新しい配列とオブジェクトを返す。
 * Boundary: layouts は parseSheetLayouts を通った実行時の形を前提とする。
 */
export function pruneSheetLayoutRefs(
  before: SheetTemplate | null,
  after: SheetTemplate,
  layouts: readonly SheetLayout[],
): { layouts: SheetLayout[]; warnings: SheetLayoutWarning[] } {
  // 除去も値警告と同じ形なら、呼び手は作者向け通知を 1 本の経路で扱える。
  const warnings: SheetLayoutWarning[] = [];
  const afterReferences = indexLayoutReferences(after);
  // Why: before が無い（作成・複製・seed）ときは除く参照が無いので、after の索引を before にも使って同じ写しの経路を通す（写しを 2 通りに書かない）。
  const beforeReferences = before === null ? afterReferences : indexLayoutReferences(before);
  const prunedLayouts = layouts.map((layout, layoutIndex) => {
    const prunedLayout: SheetLayout = { ...layout, base: { ...layout.base } };

    if (layout.base.pattern === SHEET_LAYOUT_PATTERN_CARDS) {
      for (const [key, targets] of CARD_LAYOUT_REFERENCES) {
        const ids = layout[key];
        if (ids === undefined) continue;
        prunedLayout[key] = ids.filter((id, index) => {
          if (!beforeReferences[targets].has(id) || afterReferences[targets].has(id)) return true;
          warnings.push({
            code: 'sheet-layout-ref-removed',
            path: `layouts[${layoutIndex}].${key}[${index}]`,
            message: `Removed reference "${id}" because it is no longer a card target.`,
          });
          return false;
        });
      }
    }

    if (layout.sections !== undefined) {
      prunedLayout.sections = Object.fromEntries(
        Object.entries(layout.sections).flatMap(([sectionId, override]) => {
          const sectionPath = `layouts[${layoutIndex}].sections.${sectionId}`;
          if (
            beforeReferences.sectionIds.has(sectionId)
            && !afterReferences.sectionIds.has(sectionId)
          ) {
            warnings.push({
              code: 'sheet-layout-ref-removed',
              path: sectionPath,
              message: `Removed the override for section "${sectionId}" because the section no longer exists.`,
            });
            return [];
          }

          return [[sectionId, pruneRows(
            sectionId,
            override,
            layoutIndex,
            beforeReferences.rowTargetUidsBySection,
            afterReferences.rowTargetUidsBySection,
            warnings,
          )]];
        }),
      );
    }

    if (layout.items !== undefined) {
      prunedLayout.items = Object.fromEntries(
        Object.entries(layout.items).flatMap(([uid, adjust]) => {
          if (beforeReferences.itemUids.has(uid) && !afterReferences.itemUids.has(uid)) {
            const path = `layouts[${layoutIndex}].items.${uid}`;
            warnings.push({
              code: 'sheet-layout-ref-removed',
              path,
              message: `Removed the adjustment for item "${uid}" because the item no longer exists.`,
            });
            return [];
          }
          return [[uid, { ...adjust }]];
        }),
      );
    }

    return prunedLayout;
  });

  return { layouts: prunedLayouts, warnings };
}

function validateLimits(
  layouts: readonly SheetLayout[],
  limits: SheetLayoutLimits,
  issues: SheetLayoutIssue[],
): void {
  if (layouts.length > limits.maxLayouts) {
    issues.push({
      code: 'sheet-layout-limit-exceeded',
      path: 'layouts',
      message: `Layout count ${layouts.length} exceeds the limit ${limits.maxLayouts}.`,
    });
  }

  // HTTP/永続化の予算と同じ単位にするため、UTF-16 文字数ではなく UTF-8 で数える。
  const totalBytes = new TextEncoder().encode(JSON.stringify(layouts)).length;
  if (totalBytes > limits.maxTotalBytes) {
    issues.push({
      code: 'sheet-layout-limit-exceeded',
      path: 'layouts',
      message: `Serialized layouts size ${totalBytes} bytes exceeds the limit ${limits.maxTotalBytes} bytes.`,
    });
  }
}

function validateDefaultLayout(
  layouts: readonly SheetLayout[],
  defaultLayoutId: string | null,
  issues: SheetLayoutIssue[],
): void {
  const layoutIds = new Set(layouts.map((layout) => layout.id));
  const isUnresolved = layouts.length === 0
    ? defaultLayoutId !== null
    : defaultLayoutId === null || !layoutIds.has(defaultLayoutId);

  if (isUnresolved) {
    issues.push({
      code: 'sheet-layout-default-unresolved',
      path: 'defaultLayoutId',
      message: 'defaultLayoutId must resolve to one layout, or be null when layouts is empty.',
    });
  }
}

function validateLayoutReferences(
  layout: SheetLayout,
  layoutIndex: number,
  references: ReturnType<typeof indexLayoutReferences>,
  issues: SheetLayoutIssue[],
): void {
  const layoutPath = `layouts[${layoutIndex}]`;
  const itemTargets = new Set(Object.keys(layout.items ?? {}));

  if (layout.base.pattern === SHEET_LAYOUT_PATTERN_CARDS) {
    for (const [key, targets] of CARD_LAYOUT_REFERENCES) {
      const seen = new Set<string>();
      for (const [index, id] of (layout[key] ?? []).entries()) {
        const path = `${layoutPath}.${key}[${index}]`;
        if (!references[targets].has(id)) {
          issues.push({ code: 'sheet-layout-ref-missing', path, message: `"${id}" is not a valid ${key} target.` });
        }
        if (seen.has(id)) {
          issues.push({ code: 'sheet-layout-duplicate-target', path, message: `"${id}" is repeated in ${key}.` });
        }
        seen.add(id);
      }
    }
  }

  // Set membership and Object.entries intentionally ignore inherited names such as `constructor` (C-30).
  for (const [sectionId, override] of Object.entries(layout.sections ?? {})) {
    const sectionPath = `${layoutPath}.sections.${sectionId}`;
    if (!references.sectionIds.has(sectionId)) {
      issues.push({
        code: 'sheet-layout-ref-missing',
        path: sectionPath,
        message: `Section "${sectionId}" does not exist in the template.`,
      });
    }

    // rows の有無を normalize と同じ述語にし、rows: undefined の同一プロセス入力でも単独と pipeline の結果を一致させる。
    if (override.pattern !== undefined && override.rows !== undefined) {
      issues.push({
        code: 'sheet-layout-pattern-rows-conflict',
        path: sectionPath,
        message: `Section "${sectionId}" cannot specify both pattern and rows.`,
      });
    }

    const seenRowUids = new Set<string>();
    for (const [rowIndex, row] of (override.rows ?? []).entries()) {
      const rowPath = `${sectionPath}.rows[${rowIndex}]`;
      const rowTargets = references.rowTargetUidsBySection.get(sectionId);
      if (rowTargets === undefined || !rowTargets.has(row.uid)) {
        issues.push({
          code: 'sheet-layout-ref-missing',
          path: `${rowPath}.uid`,
          message: `Row target "${row.uid}" is not a fixed item or list in section "${sectionId}".`,
        });
      }

      if (seenRowUids.has(row.uid)) {
        issues.push({
          code: 'sheet-layout-duplicate-target',
          path: `${rowPath}.uid`,
          message: `Row target "${row.uid}" is repeated in section "${sectionId}".`,
        });
      }
      seenRowUids.add(row.uid);

      if (itemTargets.has(row.uid)) {
        issues.push({
          code: 'sheet-layout-duplicate-target',
          path: `${rowPath}.uid`,
          message: `Target "${row.uid}" is specified in both items and rows.`,
        });
      }

      if (references.listUids.has(row.uid) && row.show === false) {
        issues.push({
          code: 'sheet-layout-list-hidden',
          path: `${rowPath}.show`,
          message: `List "${row.uid}" cannot be hidden directly.`,
        });
      }
    }
  }

  for (const [uid, adjust] of Object.entries(layout.items ?? {})) {
    const itemPath = `${layoutPath}.items.${uid}`;
    if (!references.itemUids.has(uid)) {
      issues.push({
        code: 'sheet-layout-ref-missing',
        path: itemPath,
        message: `Item "${uid}" does not exist in the template.`,
      });
    }

    if (references.listUids.has(uid) && adjust.show === false) {
      issues.push({
        code: 'sheet-layout-list-hidden',
        path: `${itemPath}.show`,
        message: `List "${uid}" cannot be hidden directly.`,
      });
    }
  }
}

function pruneRows(
  sectionId: string,
  override: SheetLayoutSectionOverride,
  layoutIndex: number,
  beforeRowsBySection: ReadonlyMap<string, ReadonlySet<string>>,
  afterRowsBySection: ReadonlyMap<string, ReadonlySet<string>>,
  warnings: SheetLayoutWarning[],
): SheetLayoutSectionOverride {
  const prunedOverride: SheetLayoutSectionOverride = { ...override };
  if (override.rows === undefined) return prunedOverride;

  const beforeRowUids = beforeRowsBySection.get(sectionId);
  const afterRowUids = afterRowsBySection.get(sectionId);
  prunedOverride.rows = override.rows.flatMap((row, rowIndex) => {
    if (
      beforeRowUids?.has(row.uid) === true
      && afterRowUids?.has(row.uid) !== true
    ) {
      const path = `layouts[${layoutIndex}].sections.${sectionId}.rows[${rowIndex}]`;
      warnings.push({
        code: 'sheet-layout-ref-removed',
        path,
        message: `Removed row target "${row.uid}" because it no longer exists in section "${sectionId}".`,
      });
      return [];
    }
    return [{ ...row }];
  });
  return prunedOverride;
}
