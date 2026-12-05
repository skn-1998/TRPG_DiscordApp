/** 未知キーの扱いと wire 型の所在は characterSheetTemplateEntitySchema の doc を参照。 */
import { z } from 'zod'

const semverSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)

export const sheetTemplateStatusSchema = z.enum(['draft', 'published', 'deprecated'])

export const sheetTemplateVisibilitySchema = z.enum(['private', 'unlisted', 'public'])

export const sheetTemplateSettingsSchema = z
  .object({
    rounding: z.enum(['floor', 'ceil', 'round'])
  })
  .passthrough()

export const sheetTemplateForkedFromSchema = z.object({
  templateId: z.string().min(1),
  version: semverSchema
})

/**
 * 永続化境界の検証スキーマ（server 内部形）。
 *
 * z.object は最上位と forkedFrom の未知キーを出力から除く。settings（passthrough）と
 * sections／tables の要素（z.record）は未知キーを保持し、layouts の要素（z.unknown）は形を確かめずにそのまま通す（U-20）。ブラウザでは parse しないこと（z.date() は Date インスタンスを要求するため）。
 * ひな形の HTTP wire 型は api-contract にまだ無い（character.wire.ts は Character 系だけ）。
 * ひな形の wire 型を新設して front から使う場合は trpg-next-app/eslint.config.mjs の no-restricted-imports
 * （`@trpg/api-contract` の allowImportNames）への追加が必要。
 */
export const characterSheetTemplateEntitySchema = z.object({
  templateId: z.string().min(1),
  status: sheetTemplateStatusSchema,
  version: semverSchema,
  schemaVersion: z.literal(3),
  name: z.string().min(1),
  gameSystemId: z.string().min(1).optional(),
  tags: z.array(z.string()),
  visibility: sheetTemplateVisibilitySchema,
  authorDiscordUserId: z.string().min(1),
  forkedFrom: sheetTemplateForkedFromSchema.optional(),
  license: z.string().min(1).optional(),
  sections: z.array(z.record(z.string(), z.unknown())),
  // Why: create は組み立て、旧文書は repository 読取境界で 2 キーを補い、default で writer の書き忘れを隠さない。
  // Boundary: 見せ方の要素の形は engine の parseSheetLayouts だけが確かめる（U-20）。ここで要素を record として確かめ直すと、engine が保持する未知キー（自前の constructor など）で writer ごとに 400・500・保存が分かれる。
  layouts: z.array(z.unknown()),
  defaultLayoutId: z.string().nullable(),
  tables: z.array(z.record(z.string(), z.unknown())),
  settings: sheetTemplateSettingsSchema,
  draftRevision: z.number().int().min(0),
  publishedAt: z.date().optional(),
  createdAt: z.date().optional(),
  updatedAt: z.date().optional()
})

export type CharacterSheetTemplateEntityInput = z.infer<typeof characterSheetTemplateEntitySchema>
