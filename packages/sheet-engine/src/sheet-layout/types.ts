export type SheetLayoutIssueCode =
  | 'sheet-layout-shape-invalid'
  | 'sheet-layout-id-invalid'
  | 'sheet-layout-id-duplicate'
  | 'sheet-layout-default-unresolved'
  | 'sheet-layout-name-invalid'
  | 'sheet-layout-ref-missing'
  | 'sheet-layout-duplicate-target'
  | 'sheet-layout-pattern-rows-conflict'
  | 'sheet-layout-list-hidden'
  | 'sheet-layout-limit-exceeded'

export type SheetLayoutWarningCode =
  | 'sheet-layout-name-duplicate'
  | 'sheet-layout-ref-removed'

export interface SheetLayoutIssue {
  code: SheetLayoutIssueCode
  path: string
  message: string
}

export interface SheetLayoutWarning {
  code: SheetLayoutWarningCode
  path: string
  message: string
}

export interface SheetLayoutValidationResult {
  ok: boolean
  issues: SheetLayoutIssue[]
  warnings: SheetLayoutWarning[]
}

export interface SheetLayoutLimits {
  maxLayouts: number
  // JSON 直列化した layouts の UTF-8 バイト数。
  maxTotalBytes: number
}
