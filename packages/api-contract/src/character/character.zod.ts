/**
 * character ドメインの永続化境界スキーマ（TRPG-SERVER 内部形）。
 *
 * ここで検証しているのは mongoose 永続化直前のドメインオブジェクトであり、
 * **HTTP wire の形ではない**（z.date() は Date インスタンス・.strict() は _id 等の
 * 実行時キーを拒否する）。フロントエンド／ブラウザでこのスキーマを parse しないこと。
 * wire 用の型が必要になったら character.wire.ts として別途書き下ろす（S4 指針）。
 */
import { z } from 'zod'
import { discordSheetDraftSchema } from './discord-sheet'

const finiteNumberSchema = z.number().finite()
const PALETTE_MAX_ENTRIES = 512

export const attributeValueSchema = z
  .object({
    name: z.string().optional(),
    index: finiteNumberSchema.optional(),
    values: z.record(z.string(), finiteNumberSchema).optional(),
    description: z.string().optional(),
    dice: z.string().optional(),
    isVisible: z.boolean().optional()
  })
  .strict()

export const attributeSectionSchema = z.record(z.string(), attributeValueSchema)

export const characterSheetVisibilitySchema = z.enum(['private', 'public'])
export type CharacterSheetVisibility = z.infer<typeof characterSheetVisibilitySchema>

export const characterSheetStateSchema = z
  .object({
    templateId: z.string().min(1),
    templateVersion: z.string().min(1),
    revision: z.number().int().positive(),
    visibility: characterSheetVisibilitySchema,
    values: z.record(z.string(), z.unknown())
  })
  .strict()

export const characterTemplatePinSchema = z
  .object({
    templateId: z.string().min(1),
    templateVersion: z.string().min(1),
    pinnedBy: z.string().min(1)
  })
  .strict()

const paletteFieldRefSchema = z
  .object({
    uid: z.string().min(1),
    // Why: palette は server 発行値の echo で、保存時の rowId 形式は engine が検査する。
    // 読取側を engine pattern へ強化すると api-contract の挙動変更になるため、ここは意図的に min(1) のままにする。
    rowId: z.string().min(1).optional()
  })
  .strict()

const rollPaletteEntrySchema = z
  .object({
    key: z.string().min(1),
    fieldRef: paletteFieldRefSchema,
    label: z.string(),
    kind: z.literal('roll'),
    notation: z.string().min(1),
    group: z.string()
  })
  .strict()

const resourcePaletteEntrySchema = z
  .object({
    key: z.string().min(1),
    fieldRef: paletteFieldRefSchema,
    label: z.string(),
    kind: z.literal('resource'),
    deltas: z.array(finiteNumberSchema),
    group: z.string()
  })
  .strict()

export const characterPaletteEntrySchema = z.discriminatedUnion('kind', [
  rollPaletteEntrySchema,
  resourcePaletteEntrySchema
])

export const characterHubStatusSchema = z.enum(['none', 'publishing', 'active', 'error'])

export const characterHubSchema = z
  .object({
    status: characterHubStatusSchema,
    opId: z.string().optional(),
    messageId: z.string().optional(),
    threadId: z.string().optional(),
    pendingRevision: z.number().int().nonnegative().optional(),
    appliedRevision: z.number().int().nonnegative().optional(),
    retryAt: z.date().optional(),
    errorCode: z.string().optional()
  })
  .strict()

const computedCacheSchema = z.record(z.string(), z.union([finiteNumberSchema, z.string(), z.boolean()]))

const appliedInteractionIdsSchema = z.array(z.string().min(1)).max(20)

const revisionSchema = z.number().int().nonnegative()
const deliverySchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('none'), reason: z.string().optional() }).strict(),
  z.object({ state: z.literal('reserved'), opId: z.string(), attempts: revisionSchema.optional(), retryAt: z.date().optional() }).strict(),
  z.object({ state: z.literal('sending'), opId: z.string(), messageId: z.string().optional(), attempts: revisionSchema.optional() }).strict(),
  z.object({ state: z.literal('uncertain'), opId: z.string(), messageId: z.string().optional(), attempts: revisionSchema.optional(), closedPost: z.literal(true).optional() }).strict(),
  z.object({ state: z.literal('missing'), opId: z.string(), missingGeneration: revisionSchema, messageId: z.string().optional() }).strict(),
  z.object({ state: z.literal('delivered'), opId: z.string(), messageId: z.string(), attempts: revisionSchema.optional(),
    linkedMessageId: z.string().optional(), linkBlockedReason: z.string().optional(), linkAttempts: revisionSchema.optional(), linkRetryAt: z.date().optional() }).strict()
])
const sideIntent = z.object({
  state: z.enum(['reserved', 'sending', 'confirmed', 'blocked', 'uncertain']),
  opId: z.string(), messageId: z.string().optional(), attempts: revisionSchema.optional(), retryAt: z.date().optional(),
  reason: z.string().optional(), valueRevision: revisionSchema.optional(), linkedMessageId: z.string().optional(),
  imageConfirmed: z.boolean().optional(), historyBefore: z.string().optional(), historyMatch: z.string().optional()
}).strict()
const imageReference = z.object({
  snapshotId: z.string(), attemptId: z.string(), snapshotNumber: revisionSchema, sourceToken: z.string().optional(),
  pages: z.array(z.object({ bytes: z.number().int().positive(), sha256: z.string() }).strict()).min(1).max(6),
  createdAt: z.date(), characterName: z.string(), layoutName: z.string(), sheetRevision: revisionSchema
}).strict()

const threadBinding = z.object({ threadId: z.string(), parentId: z.string(), guildId: z.string() }).strict()
const selection = z.object({ candidateRef: z.string().uuid(), generation: revisionSchema, target: threadBinding }).strict()
const stopSide = sideIntent.extend({ predecessorOpId: z.string().optional(), predecessorLinkId: z.string().optional() })

export const discordSheetPublicationSchema = z.object({
  createdThreadId: z.string().optional(),
  deletedThreadId: z.string().optional(),
  rebindCandidate: selection.optional(),
  pendingRebind: selection.extend({ view: stopSide, control: stopSide, reason: z.string().optional() }).optional(),
  reservedThreadIds: z.array(z.string()).max(2).optional(),
  lastStoppedBinding: z.object({ generation: revisionSchema, binding: threadBinding, view: stopSide, control: stopSide }).strict().optional(),
  lastRebindResult: selection.extend({ outcome: z.enum(['switched', 'cancelled', 'ineligible']) }).optional(),
  schemaVersion: z.literal(1),
  publicationId: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  publicationState: z.enum(['unpublished', 'guide', 'applying', 'published', 'awaitingRepair', 'withdrawing', 'withdrawn']),
  revokedThroughSnapshotNumber: revisionSchema.optional(),
  repair: z.object({ requestId: z.string(), attemptId: z.string(), payloadDigest: z.string(),
    target: z.enum(['view', 'control']), mode: z.enum(['restore', 'reconcile']), candidateMessageId: z.string().optional(),
    evidenceOpId: z.string(), original: deliverySchema, message: sideIntent, peer: sideIntent }).strict().optional(),
  withdrawal: z.object({ requestId: z.string(), attemptId: z.string(), payloadDigest: z.string(),
    view: stopSide, control: stopSide
  }).strict().optional(),
  acceptedOperations: z.array(z.object({
    requestId: z.string(), attemptId: z.string(), payloadDigest: z.string(), state: z.enum(['accepted', 'rejected', 'delivered', 'awaitingRepair', 'superseded'])
  }).strict()).optional(),
  pendingDeltas: z.array(z.object({ _id: z.string(), actorId: z.string(), characterId: z.string(), publicationId: z.string(),
    threadId: z.string(), parentId: z.string(), state: z.enum(['applied', 'rejected']), before: z.number().optional(),
    after: z.number().optional(), revision: revisionSchema.optional(), expireAt: z.date() }).strict()).max(256).optional(),
  pendingRolls: z.array(z.object({
    _id: z.string(), attemptId: z.string(), characterId: z.string(), publicationId: z.string(), actorId: z.string(),
    parentId: z.string(), threadId: z.string(), notation: z.string(), label: z.string(), createdAt: z.date(), state: z.literal('accepted'),
    encryptedReplyToken: z.string().optional()
  }).strict()).max(256).optional(),
  approvedActionKeys: z.array(z.string()).optional(),
  previousControls: z.object({ generation: revisionSchema, keys: z.array(z.string()) }).strict().optional(),
  activeSettings: discordSheetDraftSchema.optional(),
  activeSettingsRevision: revisionSchema.optional(),
  actionScope: z.object({ templateId: z.string(), templateVersion: z.string(), bindingGeneration: revisionSchema, digest: z.string() }).strict().optional(),
  effectivePanelRefs: z.array(z.object({ key: z.string(), fieldRef: paletteFieldRefSchema }).strict()).optional(),
  publishedImage: imageReference.optional(),
  deliveredPanelRevision: revisionSchema.optional(),
  controlMetadataRevision: revisionSchema.optional(), appliedControlMetadataRevision: revisionSchema.optional(),
  observedImageSource: z.string().optional(), imageFreshnessReason: z.string().optional(),
  unconfirmedMessageReads: z.partialRecord(z.enum(['view', 'control']), z.object({
    messageId: z.string(), opId: z.string(), bindingGeneration: revisionSchema
  }).strict()).optional(),
  panelSync: z.object({ opId: z.string(), state: z.enum(['sending', 'waiting', 'uncertain', 'blocked']),
    attempts: revisionSchema.optional(), retryAt: z.date().optional(), reason: z.string().optional() }).strict().optional(),
  transition: imageReference.extend({
    requestId: z.string(), requestAttemptId: z.string(), payloadDigest: z.string(),
    settings: discordSheetDraftSchema, settingsRevision: revisionSchema, actionKeys: z.array(z.string()), commonActionKeys: z.array(z.string()).optional(),
    phase: z.enum(['remove', 'apply']), view: sideIntent, control: sideIntent
  }).strict().optional(),
  binding: threadBinding.optional(),
  pendingInitialization: z.object({ interactionId: z.string(), generation: revisionSchema }).strict().optional(),
  publicationVersion: revisionSchema,
  operationFenceVersion: revisionSchema,
  bindingGeneration: revisionSchema,
  settingsRevision: revisionSchema,
  draftSettings: discordSheetDraftSchema.optional(),
  actionGeneration: revisionSchema,
  cleanupRevision: revisionSchema.optional(),
  nextSnapshotNumber: z.number().int().positive(),
  currentPreview: z.object({
    snapshotId: z.string(), generation: revisionSchema, expiresAt: z.date()
  }).strict().optional(),
  imageJob: z.object({
    snapshotId: z.string(), requestId: z.string(), settingsRevision: revisionSchema
  }).strict().optional(),
  viewMessage: deliverySchema,
  controlDelivery: deliverySchema
}).strict()
export type DiscordSheetPublication = z.infer<typeof discordSheetPublicationSchema>

/**
 * 永続化境界の検証スキーマ（server 内部形）。
 *
 * z.date()/.strict() のため HTTP wire を parse できない。
 * フロントエンドで import・parse しないこと。
 * wire 型は @trpg/api-contract 内に S4 で新設予定の character.wire.ts を使う
 * （front から使う場合は trpg-next-app/eslint.config.mjs の no-restricted-imports（`@trpg/api-contract` の allowImportNames）への追加が必要）。
 */
export const characterEntitySchema = z
  .object({
    characterId: z.string().min(1),
    characterName: z.string().min(1),
    gameSystemId: z.string(),
    discordUserId: z.string(),
    discordChannelId: z.string(),
    discordThreadId: z.string().optional(),
    status: attributeSectionSchema,
    skill: attributeSectionSchema.optional(),
    parameter: attributeSectionSchema.optional(),
    item: attributeSectionSchema.optional(),
    description: attributeSectionSchema.optional(),
    sheet: characterSheetStateSchema.optional(),
    templatePin: characterTemplatePinSchema.optional(),
    computedCache: computedCacheSchema.optional(),
    palette: z.array(characterPaletteEntrySchema).max(PALETTE_MAX_ENTRIES).optional(),
    hub: characterHubSchema.optional(),
    appliedInteractionIds: appliedInteractionIdsSchema.optional(),
    createdAt: z.date().optional(),
    updatedAt: z.date().optional()
  })
  .strict()

/**
 * 永続化境界の検証スキーマ（server 内部形）。
 *
 * z.date()/.strict() のため HTTP wire を parse できない。
 * フロントエンドで import・parse しないこと。
 * wire 型は @trpg/api-contract 内に S4 で新設予定の character.wire.ts を使う
 * （front から使う場合は trpg-next-app/eslint.config.mjs の no-restricted-imports（`@trpg/api-contract` の allowImportNames）への追加が必要）。
 */
export const materializedCharacterEntitySchema = characterEntitySchema.omit({ templatePin: true }).extend({
  discordSheet: discordSheetPublicationSchema.optional(),
  templatePin: z.never().optional(),
  sheet: characterSheetStateSchema,
  computedCache: computedCacheSchema,
  palette: z.array(characterPaletteEntrySchema).max(PALETTE_MAX_ENTRIES),
  hub: characterHubSchema,
  appliedInteractionIds: appliedInteractionIdsSchema,
  status: attributeSectionSchema,
  skill: attributeSectionSchema,
  parameter: attributeSectionSchema,
  item: attributeSectionSchema,
  description: attributeSectionSchema
})

export const saveSheetMaterializedPayloadSchema = z
  .object({
    values: z.record(z.string(), z.unknown()),
    computedCache: computedCacheSchema,
    palette: z.array(characterPaletteEntrySchema).max(PALETTE_MAX_ENTRIES),
    status: attributeSectionSchema,
    skill: attributeSectionSchema,
    parameter: attributeSectionSchema,
    item: attributeSectionSchema,
    description: attributeSectionSchema,
    pendingRevision: z.number().int().positive(),
    appliedInteractionIds: z.array(z.string().min(1))
  })
  .strict()
