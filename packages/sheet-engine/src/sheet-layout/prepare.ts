import type { SheetTemplate } from '../types';
import { normalizeSheetLayouts } from './normalize';
import { parseSheetLayouts, type SheetLayout } from './schema';
import type { SheetLayoutIssue, SheetLayoutWarning } from './types';
import { pruneSheetLayoutRefs } from './validate';

export type SheetLayoutPrepareResult =
  | { ok: true; layouts: SheetLayout[]; warnings: SheetLayoutWarning[] }
  | { ok: false; issues: SheetLayoutIssue[] };

/**
 * 保存する見せ方を parse、消えた参照の掃除、正規化の順で整える。
 *
 * Why: この順を持つのはここだけにする。server の保存と、画面の状態を保存の応答と同じ形に保つ front が同じ関数を呼ぶことで、片方だけ順や引数がずれることを防ぐ。
 * Boundary: validateSheetLayouts は含めない。検査して拒むのは保存する server だけで、front は検査せずに画面の状態を整える。
 * Boundary: before と after は呼び手が形を保証したひな形を渡す。生の入力を受けるのは layouts だけで、最初の parse が形を保証する。
 */
export function prepareSheetLayouts(
  before: SheetTemplate | null,
  after: SheetTemplate,
  layouts: unknown,
): SheetLayoutPrepareResult {
  const parsed = parseSheetLayouts(layouts);
  if (!parsed.ok) return { ok: false, issues: parsed.issues };

  const pruned = pruneSheetLayoutRefs(before, after, parsed.layouts);
  const normalized = normalizeSheetLayouts(after, pruned.layouts);
  return { ok: true, layouts: normalized, warnings: pruned.warnings };
}
