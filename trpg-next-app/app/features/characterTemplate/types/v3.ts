import type { LookupTable, RoundingMode, SheetField, SheetLayout, SheetSection, SheetTemplate } from '@trpg/sheet-engine'

type SheetTemplateStatus = 'draft' | 'published' | 'deprecated'

type SheetTemplateVisibility = 'private' | 'unlisted' | 'public'

type V3ScalarEditorType = 'number' | 'text' | 'select' | 'checkbox'

export type V3EditorFieldType = V3ScalarEditorType | 'computed' | 'roll' | 'track'

export interface CharacterSheetTemplateEntity extends SheetTemplate {
  status: SheetTemplateStatus
  draftRevision: number
  layouts: SheetLayout[]
  defaultLayoutId: string | null
  publishedAt?: string | Date
  createdAt?: string | Date
  updatedAt?: string | Date
}

export type CharacterSheetTemplateSummary = Pick<
  CharacterSheetTemplateEntity,
  | 'templateId'
  | 'status'
  | 'version'
  | 'schemaVersion'
  | 'name'
  | 'gameSystemId'
  | 'tags'
  | 'visibility'
  | 'authorDiscordUserId'
  | 'forkedFrom'
  | 'license'
  | 'draftRevision'
  | 'publishedAt'
  | 'createdAt'
  | 'updatedAt'
>

export interface CreateSheetTemplateRequest {
  name: string
  version?: string
  schemaVersion?: 3
  gameSystemId?: string
  tags?: string[]
  visibility?: SheetTemplateVisibility
  forkedFrom?: { templateId: string; version: string }
  license?: string
  sections?: SheetSection[]
  layouts?: SheetLayout[]
  defaultLayoutId?: string | null
  tables?: LookupTable[]
  settings?: { rounding: RoundingMode }
}

export interface UpdateSheetTemplateRequest extends Partial<CreateSheetTemplateRequest> {
  draftRevision: number
}

// External contract: server の PATCH `:id/layouts` は 3 キーのどれかが欠けると 400 にし、PUT と共用の DTO が宣言するほかの鍵（name・sections など）に値があっても 400 にする。DTO に無い鍵（status など）は、server の検証の pipe が 400 にせず黙って捨てる（契約 C-28・C-29）。PUT の要求と違い、どの鍵も省けない。
export interface UpdateSheetTemplateLayoutsRequest {
  draftRevision: number
  layouts: SheetLayout[]
  defaultLayoutId: string | null
}

export interface TemplateValidationMessage {
  code?: string
  fieldId?: string
  path?: string
  message: string
}

export interface PreviewValues {
  [fieldUid: string]: unknown
}

export type { LookupTable, SheetField, SheetSection, SheetTemplate }
