import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { Document } from 'mongoose'
import type { SheetLayout } from '@trpg/sheet-engine'
import {
  SheetTemplateForkedFrom,
  SheetTemplateSection,
  SheetTemplateSettings,
  SheetTemplateStatus,
  SheetTemplateTable,
  SheetTemplateVisibility
} from './character-sheet-template.entity'

export type CharacterSheetTemplateDocument = CharacterSheetTemplate & Document

/**
 * シートテンプレートスキーマ定義（persistence 専用）
 *
 * 公開型は character-sheet-template.entity.ts の plain interface を使う。
 */
// Invariant: 空の object の値も全 writer で同じに残す（minimize を切る）。insert だけが空の object を落とすと、作成と fork では見せ方の未知キーが消え、PUT と PATCH では残る（C-11・C-18）。
@Schema({ timestamps: true, minimize: false })
export class CharacterSheetTemplate {
  @Prop({ required: true, unique: true, index: true })
  templateId: string

  @Prop({ required: true, enum: ['draft', 'published', 'deprecated'], default: 'draft', index: true })
  status: SheetTemplateStatus

  @Prop({ required: true })
  version: string

  @Prop({ required: true, default: 3 })
  schemaVersion: 3

  @Prop({ required: true })
  name: string

  @Prop()
  gameSystemId?: string

  @Prop({ type: [String], default: [] })
  tags: string[]

  @Prop({ required: true, enum: ['private', 'unlisted', 'public'], default: 'private', index: true })
  visibility: SheetTemplateVisibility

  @Prop({ required: true, index: true })
  authorDiscordUserId: string

  @Prop({ type: Object })
  forkedFrom?: SheetTemplateForkedFrom

  @Prop()
  license?: string

  @Prop({ type: [Object], default: [] })
  sections: SheetTemplateSection[]

  // Invariant: @Prop の default は new Model（create・seed）で付き、lean 読取は repository の withLayoutDefaults が補完する。
  @Prop({ type: [Object], default: [] })
  layouts: SheetLayout[]

  @Prop({ type: String, default: null })
  defaultLayoutId: string | null

  @Prop({ type: [Object], default: [] })
  tables: SheetTemplateTable[]

  @Prop({ type: Object, default: { rounding: 'floor' } })
  settings: SheetTemplateSettings

  @Prop({ required: true, default: 1 })
  draftRevision: number

  @Prop()
  publishedAt?: Date
}

export const CharacterSheetTemplateSchema = SchemaFactory.createForClass(CharacterSheetTemplate)

export const CHARACTER_SHEET_TEMPLATE_MODEL = 'CharacterSheetTemplate'

export const CHARACTER_SHEET_TEMPLATE_COLLECTION = 'trpg-CharacterSheetTemplate'
