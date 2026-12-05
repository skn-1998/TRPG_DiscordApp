import { prepareSheetLayouts, validateSheetLayouts } from '@trpg/sheet-engine'
import type { SheetLayoutLimits, SheetLayoutWarning } from '@trpg/sheet-engine'
import type { CharacterSheetTemplateEntity } from '../models/character-sheet-template.entity'
import { toEngineTemplate } from '../validation/sheet-engine-template.mapper'
import { formatValidationIssue } from '../validation/sheet-engine-template-validation.service'

// TODO: DQ-09 の裁定で更新 - 差分形 1 件は概算 1 KB 未満（設計見本 table_play は compact JSON で 285 B）。
// External contract: 上限超過 layouts が 413 より先に 400 になるのは本体全体が 102400 bytes 以下のとき。layouts が 65536 bytes 付近なら残りは 102400 - 65536 = 36864 bytes（約 36 KiB）までで、全体が 102400 bytes を超えると 413 が先になる。
export const SHEET_LAYOUT_LIMITS: SheetLayoutLimits = {
  maxLayouts: 20,
  maxTotalBytes: 65536
}

// Why: 本体上限まで空 object を並べた入力から約 10 万件・10 MB 超の応答が生じる増幅を HTTP 境界で止める。
const MAX_REPORTED_LAYOUT_ISSUES = 20

export interface SheetLayoutSaveReport {
  warnings: SheetLayoutWarning[]
}

export type CharacterSheetTemplateSaveResponse = CharacterSheetTemplateEntity & {
  layoutReport: SheetLayoutSaveReport
}

export type SheetLayoutPreparation =
  | {
      ok: true
      entity: CharacterSheetTemplateEntity
      report: SheetLayoutSaveReport
    }
  | {
      ok: false
      issues: string[]
    }

/**
 * 永続化直前の entity に、全 writer 共通のレイアウト検査と正規化を適用する。
 *
 * Why: create／draft update／layouts だけの update／fork／seed の一部だけが検査を迂回しないよう入口を 1 つにする。
 * Boundary: entity と engine の変換は既存の toEngineTemplate を経由する。
 * この plain module は Nest 外の seed からも同じ関数を呼べるよう provider にしない。
 */
export function prepareSheetLayoutsForSave(
  before: CharacterSheetTemplateEntity | null,
  candidate: CharacterSheetTemplateEntity
): SheetLayoutPreparation {
  // Boundary: 整える関数と validate は、呼び出し側が shape を保証した sections（before は同じ検査を通った保存済み値、save は validateForSave、seed は固定定数）を前提とする。生 JSON の layouts の形は、整える関数が最初の parse で保証する。
  // Why: parse → 消えた参照の掃除 → 正規化の順は engine の prepareSheetLayouts だけが持つ。front も、画面の状態を保存の応答と同じ形に保つために同じ関数を呼ぶので、ここに順を書くと写しが 2 本になる。
  const candidateEngine = toEngineTemplate(candidate)
  const beforeEngine = before === null ? null : toEngineTemplate(before)
  const prepared = prepareSheetLayouts(beforeEngine, candidateEngine, candidate.layouts)
  if (!prepared.ok) {
    return { ok: false, issues: formatReportedIssues(prepared.issues) }
  }

  const validation = validateSheetLayouts(
    candidateEngine,
    prepared.layouts,
    candidate.defaultLayoutId,
    SHEET_LAYOUT_LIMITS
  )

  if (!validation.ok) {
    return { ok: false, issues: formatReportedIssues(validation.issues) }
  }

  return {
    ok: true,
    entity: { ...candidate, layouts: prepared.layouts },
    report: { warnings: [...prepared.warnings, ...validation.warnings] }
  }
}

function formatReportedIssues(issues: Array<{ path?: string; message: string }>): string[] {
  const reported = issues.slice(0, MAX_REPORTED_LAYOUT_ISSUES).map(formatValidationIssue)
  const omittedCount = issues.length - reported.length
  return omittedCount === 0
    ? reported
    : [...reported, `layouts: 他 ${omittedCount} 件の不正`]
}
