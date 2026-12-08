import { z } from 'zod';
import type { SheetLayoutIssue } from './types';

// 保存経路ごとに shape 検査が drift しないよう、engine を唯一の所有者にする。
// 未確定の値語彙を保存境界で失わないため、各 object schema は未知キーを保持する。
// Boundary: M-1（ひな形単位の名前つきレイアウト）は U14 の section.layout（layout-normalizer.ts／layout-resolver.ts）とは別の概念。
// Boundary: 値（width・display・pattern）を列挙型に絞らないのは、値の不正は C-15 で描画側が扱うため（ここで絞ると 400 になり契約に反する）。今の描画は値を不透明に素通しし、語彙の確かめは V-2 の後に描画側へ足す（U-31）。
// 例外を投げる `.parse()` の第 2 の入口を作らないため、zod 定数は公開しない（入口は parseSheetLayouts だけ）。
const sheetLayoutItemAdjustSchema = z.looseObject({
  display: z.string().optional(),
  width: z.union([z.string(), z.number()]).optional(),
  show: z.boolean().optional(),
  collapsed: z.boolean().optional(),
});
const sheetLayoutRowSchema = z.looseObject({ uid: z.string() }).extend(sheetLayoutItemAdjustSchema.shape);
const sheetLayoutSectionOverrideSchema = z.looseObject({
  pattern: z.string().optional(),
  show: z.boolean().optional(),
  // rows の有無が方式を表すので mode 鍵は持たない（U-19）。
  rows: z.array(sheetLayoutRowSchema).optional(),
});
const sheetLayoutSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  base: z.looseObject({ pattern: z.string() }),
  sections: z.record(z.string(), sheetLayoutSectionOverrideSchema).optional(),
  items: z.record(z.string(), sheetLayoutItemAdjustSchema).optional(),
  sectionOrder: z.array(z.string()).optional(),
  removedItemUids: z.array(z.string()).optional(),
});
const sheetLayoutsSchema = z.array(sheetLayoutSchema);
export type SheetLayoutRow = z.infer<typeof sheetLayoutRowSchema>;
export type SheetLayoutSectionOverride = z.infer<typeof sheetLayoutSectionOverrideSchema>;
export type SheetLayoutItemAdjust = z.infer<typeof sheetLayoutItemAdjustSchema>;
export type SheetLayout = z.infer<typeof sheetLayoutSchema>;

export type SheetLayoutParseResult =
  | { ok: true; layouts: SheetLayout[] }
  | { ok: false; issues: SheetLayoutIssue[] };

/**
 * 保存前の生入力を、sheet-layout の唯一の実行時 shape に変換する。
 *
 * Boundary: 後続の掃除と正規化（prepareSheetLayouts が、この parse の結果へ掛ける）と検査（validateSheetLayouts）は、この parse に成功した値だけを受け取る。
 */
export function parseSheetLayouts(input: unknown): SheetLayoutParseResult {
  const ownProtoIssues = findOwnProtoIssues(input);
  if (ownProtoIssues.length > 0) return { ok: false, issues: ownProtoIssues };

  let parsed: z.ZodSafeParseResult<SheetLayout[]>;
  try {
    parsed = sheetLayoutsSchema.safeParse(input);
  } catch {
    // External contract: zod 4.1.11 の record は入口の isPlainObject で自前の constructor 鍵の値の prototype を読むので、その値が null だと safeParse でも TypeError を投げる。
    // 同じ呼び出しは、1 つの見せ方かまとまりの issue が V8 の引数の上限（Node 24 の既定のスタックで約 125,000 件）を超えると issues.push の展開で、長い鍵を含む issue が多く ZodError の message が V8 の文字列の上限を超えると、RangeError も投げる。後者は HTTP の本文の大きさでも起きる。
    // Why: 描画を例外で止めず（C-02）保存を 400 にするため、zod の呼び出しから出た例外は種類で分けずに、位置を持たない形の崩れ 1 件に変える（U-33）。
    return { ok: false, issues: [{
      code: 'sheet-layout-shape-invalid',
      path: 'layouts',
      message: 'Invalid sheet layout shape: the input could not be checked.',
    }] };
  }
  if (parsed.success) return { ok: true, layouts: parsed.data };

  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({
      code: 'sheet-layout-shape-invalid',
      path: formatIssuePath(issue.path),
      message: `Invalid sheet layout shape: ${issue.message}`,
    })),
  };
}

// Invariant: parent をたどった鍵の並びが、そのままこの鍵の path になる。
interface PendingKey {
  readonly owner: object;
  readonly key: number | string;
  readonly parent: PendingKey | null;
}

/**
 * Why: zod は looseObject の未知キーを代入して出力の prototype を差し替え（検査されない継承値が後段に読まれる）、record では同じ鍵を捨て、つまみの入れ子では参照ごと残す。消すと書いたのに消える経路になる（C-11）ので、どの位置でも消さずに入口で拒否する。
 * Boundary: 深い入れ子でも呼び出しスタックを使わず、path は見つけたときだけ parent の鎖から組み立てる。
 * Boundary: 入力は JSON か bson から読んだ木（循環も共有された object もなく、配列は添字の要素だけ）を前提にし、訪問済みの記録を持たない。前提の外の入力では走査が完了しないことがある（循環と穴の多い巨大な配列はメモリを使い切ってプロセスが止まり、共有の多い入力は経路の数だけ歩き続ける）。
 */
function findOwnProtoIssues(input: unknown): SheetLayoutIssue[] {
  const issues: SheetLayoutIssue[] = [];
  const stack: PendingKey[] = [];
  pushKeys(stack, input, null);
  while (stack.length > 0) {
    const pending = stack.pop()!;
    if (pending.key === '__proto__') {
      issues.push({
        code: 'sheet-layout-shape-invalid',
        path: formatPendingKeyPath(pending),
        message: 'Invalid sheet layout shape: own "__proto__" keys are not allowed.',
      });
    } else {
      pushKeys(stack, Object.getOwnPropertyDescriptor(pending.owner, pending.key)?.value, pending);
    }
  }
  return issues;
}

// Why: 書き順の前順で取り出せるよう逆順に積む。配列は添字で積むので path の添字は数値のまま残る。
function pushKeys(stack: PendingKey[], value: unknown, parent: PendingKey | null): void {
  if (typeof value !== 'object' || value === null) return;
  const keys: Array<number | string> = Array.isArray(value) ? [...value.keys()] : Object.keys(value);
  for (let index = keys.length - 1; index >= 0; index -= 1) stack.push({ owner: value, key: keys[index], parent });
}

function formatPendingKeyPath(pending: PendingKey): string {
  const keys: Array<number | string> = [];
  for (let current: PendingKey | null = pending; current !== null; current = current.parent) keys.push(current.key);
  return formatIssuePath(keys.reverse());
}

function formatIssuePath(path: PropertyKey[]): string {
  return path.reduce<string>((formatted, segment) => (
    typeof segment === 'number' ? `${formatted}[${segment}]` : `${formatted}.${String(segment)}`
  ), 'layouts');
}
