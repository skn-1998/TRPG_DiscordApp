import { TypedEventService } from '../../core/events/typed-event.service'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common'
import { isDeepStrictEqual } from 'node:util'
import { v4 as uuidv4 } from 'uuid'
import { SYSTEM_TEMPLATE_AUTHOR } from './character-sheet-template.constants'
import { CreateCharacterSheetTemplateDto } from './dto/create-character-sheet-template.dto'
import { UpdateCharacterSheetTemplateDto } from './dto/update-character-sheet-template.dto'
import { prepareSheetLayoutsForSave } from './layout/prepare-sheet-layouts'
import type {
  CharacterSheetTemplateSaveResponse,
  SheetLayoutSaveReport
} from './layout/prepare-sheet-layouts'
import {
  CharacterSheetTemplateEntity,
  CharacterSheetTemplateSummary,
  SheetTemplateSettings
} from './models/character-sheet-template.entity'
import { CharacterSheetTemplateRepository } from './repositories/character-sheet-template.repository'
import { characterSheetTemplateEntitySchema } from './schemas/character-sheet-template.zod'
import { TEMPLATE_VALIDATION_PORT, TemplateValidationPort } from './validation/template-validation.port'
import { PdfLayoutService } from './pdf/pdf-layout.service'

const LAYOUTS_ONLY_KEYS = ['draftRevision', 'layouts', 'defaultLayoutId'] as const

type DeleteCharacterSheetTemplateResult =
  { templateId: string; status: 'draft'; deleted: true } | CharacterSheetTemplateEntity

@Injectable()
export class CharacterSheetTemplateService {
  constructor(
    private readonly repository: CharacterSheetTemplateRepository,
    @Inject(TEMPLATE_VALIDATION_PORT)
    private readonly validationPort: TemplateValidationPort,
    private readonly pdfLayouts: PdfLayoutService,
    private readonly events: TypedEventService
  ) {}

  async create(
    dto: CreateCharacterSheetTemplateDto,
    authorDiscordUserId: string
  ): Promise<CharacterSheetTemplateSaveResponse> {
    return this.createAtId(dto, authorDiscordUserId, uuidv4())
  }

  private async createAtId(
    dto: CreateCharacterSheetTemplateDto,
    authorDiscordUserId: string,
    templateId: string
  ): Promise<CharacterSheetTemplateSaveResponse> {
    this.assertSchemaVersion(dto.schemaVersion)

    const entity: CharacterSheetTemplateEntity = {
      templateId,
      status: 'draft',
      version: dto.version ?? '0.1.0',
      schemaVersion: 3,
      name: dto.name,
      gameSystemId: dto.gameSystemId,
      tags: dto.tags ?? [],
      visibility: dto.visibility ?? 'private',
      authorDiscordUserId,
      forkedFrom: dto.forkedFrom,
      license: dto.license,
      sections: dto.sections ?? [],
      layouts: dto.layouts ?? [],
      defaultLayoutId: dto.defaultLayoutId ?? null,
      tables: dto.tables ?? [],
      settings: this.normalizeSettings(dto.settings),
      draftRevision: 1
    }

    // Why: create／draft update とも、prepare が sections を走査する前に構造不正を 400 として確定し、JSON 取込のエラー契約を保つ。
    await this.validationPort.validateForSave(entity)
    const prepared = this.prepareLayoutsOrReject(null, entity)
    this.assertZodValid(prepared.entity)
    await this.pdfLayouts.validateReferences(null, prepared.entity)
    const created = await this.repository.create(prepared.entity)
    // Invariant: layoutReport は応答専用であり、repository へ渡す entity には含めない。
    return { ...created, layoutReport: prepared.report }
  }

  async fork(templateId: string, requesterDiscordUserId: string): Promise<CharacterSheetTemplateSaveResponse> {
    const source = await this.findExisting(templateId)

    // 自分所有は status を検査せず draft も許可する。
    // allowedStatuses 必須の resolveForCreate / resolvePinnedRevision を再利用すると、自分の draft が 409 になる。
    this.assertRevisionReadableBy(source, requesterDiscordUserId)
    // system 特例は複製元の読み取りだけで、mutation は所有者限定のまま。元は更新せず要求者名義で新規作成する。
    if (source.authorDiscordUserId !== requesterDiscordUserId && source.status !== 'published') {
      throw new ConflictException('only published system sheet templates can be forked')
    }

    // visibility は継承元を信用しない独立防御として payload から省き、
    // create() の既定値 dto.visibility ?? 'private' で private にする。
    // legacy-coc は published かつ private の seed 反例で、publish() は DB 全行の visibility を保証しない。
    const targetTemplateId = uuidv4()
    const copied = await this.pdfLayouts.forkLayouts(source, targetTemplateId, requesterDiscordUserId)
    const created = await this.createAtId(
      {
        name: `${source.name} のコピー`,
        version: source.version,
        schemaVersion: 3,
        gameSystemId: source.gameSystemId,
        tags: source.tags,
        forkedFrom: { templateId: source.templateId, version: source.version },
        license: source.license,
        sections: source.sections,
        layouts: copied.layouts,
        defaultLayoutId: source.defaultLayoutId,
        tables: source.tables,
        settings: source.settings
      },
      requesterDiscordUserId,
      targetTemplateId
    )
    return { ...created, layoutReport: { warnings: [...created.layoutReport.warnings, ...copied.warnings] } }
  }

  async findSummaries(requesterDiscordUserId: string): Promise<CharacterSheetTemplateSummary[]> {
    return this.repository.findListedSummariesForRequester(requesterDiscordUserId)
  }

  async findOne(templateId: string, requesterDiscordUserId: string): Promise<CharacterSheetTemplateEntity> {
    const template = await this.findExisting(templateId)
    this.assertOwner(template, requesterDiscordUserId)
    return template
  }

  async resolveForCreate(
    templateId: string,
    version: string,
    requesterDiscordUserId: string
  ): Promise<CharacterSheetTemplateEntity> {
    return this.resolveReadableRevision(
      templateId,
      version,
      requesterDiscordUserId,
      ['published'],
      'sheet template for create must be published at the requested version'
    )
  }

  async resolvePinnedRevision(
    templateId: string,
    version: string,
    requesterDiscordUserId: string
  ): Promise<CharacterSheetTemplateEntity> {
    return this.resolveReadableRevision(
      templateId,
      version,
      requesterDiscordUserId,
      ['published', 'deprecated'],
      'pinned sheet template revision must be published or deprecated at the requested version'
    )
  }

  private changed<T extends CharacterSheetTemplateEntity>(template: T): T {
    void this.events.emit('character.sheet.template.changed', { templateId: template.templateId }).catch(() => undefined)
    return template
  }

  async update(
    templateId: string,
    dto: UpdateCharacterSheetTemplateDto,
    requesterDiscordUserId: string
  ): Promise<CharacterSheetTemplateSaveResponse> {
    const current = await this.findExisting(templateId)
    this.assertOwner(current, requesterDiscordUserId)
    this.assertSchemaVersion(dto.schemaVersion)

    if (current.status !== 'draft') {
      // Why: 構造キー同梱時は既存の構造衝突 409 を優先し、編集画面の競合契約を安定させる。
      if (this.hasStructuralUpdate(dto)) {
        throw new ConflictException('published/deprecated template structure is immutable')
      }
      // Why: published/deprecated の一般更新で黙って捨てると 2xx 後にレイアウトが消える。
      // レイアウト専用の保存経路とは分け、一般更新への混入を経路違いの 400 として明示する。
      if (dto.layouts !== undefined || dto.defaultLayoutId !== undefined) {
        throw new BadRequestException('layouts must be updated via the layouts route')
      }
      const metadataPatch = this.pickMetadataPatch(dto)
      const patched = await this.repository.patchMetadata(templateId, requesterDiscordUserId, metadataPatch)
      if (!patched) {
        throw new NotFoundException('sheet template not found')
      }
      return this.changed({ ...patched, layoutReport: { warnings: [] } })
    }

    if (dto.draftRevision === undefined) {
      throw new BadRequestException('draftRevision is required for draft autosave')
    }
    if (dto.draftRevision !== current.draftRevision) {
      throw new ConflictException('draftRevision conflict')
    }

    const updateData = this.pickDraftUpdate(dto)
    const merged: CharacterSheetTemplateEntity = {
      ...current,
      ...updateData,
      draftRevision: current.draftRevision
    }

    await this.validationPort.validateForSave(merged)
    const prepared = this.prepareLayoutsOrReject(current, merged)
    this.assertZodValid(prepared.entity)

    await this.pdfLayouts.validateReferences(current, prepared.entity)

    // Why: 省略したキーを既定値で戻さず、prune／normalize の差分を永続化し、dto の生値は正規化済みで置き換える。
    if (dto.layouts !== undefined || !isDeepStrictEqual(current.layouts, prepared.entity.layouts)) {
      updateData.layouts = prepared.entity.layouts
    }
    // Why: prepare が差し替えるのは layouts だけ。defaultLayoutId は pickDraftUpdate が入れた値をそのまま $set する。

    const updated = await this.repository.updateDraft(templateId, requesterDiscordUserId, dto.draftRevision, updateData)
    if (!updated) {
      throw new ConflictException('draftRevision conflict')
    }
    // Invariant: layoutReport は応答専用であり、repository の $set へ含めない。
    return this.changed({ ...updated, layoutReport: prepared.report })
  }

  async updateLayouts(
    templateId: string,
    dto: UpdateCharacterSheetTemplateDto,
    requesterDiscordUserId: string
  ): Promise<CharacterSheetTemplateSaveResponse> {
    // Why: published の値と publish に効く構造を変えずに、表示の 2 キーだけを置換保存する経路（C-14・C-28）。
    const current = await this.findExisting(templateId)
    this.assertOwner(current, requesterDiscordUserId)

    // Why: deprecated は凍結し、draft は編集ページから published と同じ経路で保存できるよう受ける。
    if (current.status === 'deprecated') {
      throw new ConflictException('deprecated template layouts are immutable')
    }

    if (dto.draftRevision === undefined || dto.layouts === undefined || dto.defaultLayoutId === undefined) {
      throw new BadRequestException('draftRevision, layouts and defaultLayoutId are required')
    }

    // Why: DTO の定義済みキーを黙って捨てると 2xx 後に変更が消えたように見えるため、3 キー以外は 400 にする。
    // Why: 未送信の宣言済みキーが undefined の own property になりうる（useDefineForClassFields）ため、キーでなく値で判定する。
    const hasUnsupportedKey = Object.entries(dto).some(
      ([key, value]) =>
        value !== undefined && !LAYOUTS_ONLY_KEYS.includes(key as (typeof LAYOUTS_ONLY_KEYS)[number])
    )
    if (hasUnsupportedKey) {
      throw new BadRequestException('layouts route accepts only draftRevision, layouts and defaultLayoutId')
    }

    // Why: draft の一般 PUT と同じ版を鍵にし、2 つの writer の後勝ちを防ぐ。
    if (dto.draftRevision !== current.draftRevision) {
      throw new ConflictException('draftRevision conflict')
    }

    const merged: CharacterSheetTemplateEntity = {
      ...current,
      layouts: dto.layouts,
      defaultLayoutId: dto.defaultLayoutId
    }
    // Boundary: 構造キーは変えず current は検査済みの永続値なので、prepare 側の sections 前提を満たす。
    // layouts の形は prepare の parse が保証するため、validateForSave・assertZodValid は重ねない。
    const prepared = this.prepareLayoutsOrReject(current, merged)
    await this.pdfLayouts.validateReferences(current, prepared.entity)
    const updated = await this.repository.updateLayouts(templateId, requesterDiscordUserId, dto.draftRevision, {
      layouts: prepared.entity.layouts,
      defaultLayoutId: prepared.entity.defaultLayoutId
    })
    // Why: 状態の競合（読取後の deprecated 化）も filter 不一致で同じ 409 にする。
    if (!updated) {
      throw new ConflictException('draftRevision conflict')
    }
    return this.changed({ ...updated, layoutReport: prepared.report })
  }

  async publish(templateId: string, requesterDiscordUserId: string): Promise<CharacterSheetTemplateEntity> {
    const current = await this.findExisting(templateId)
    this.assertOwner(current, requesterDiscordUserId)

    if (current.status !== 'draft') {
      throw new ConflictException('only draft templates can be published')
    }

    await this.validationPort.validateForPublish(current)
    const published = await this.repository.publish(
      templateId,
      requesterDiscordUserId,
      current.draftRevision,
      new Date()
    )
    if (!published) {
      throw new ConflictException('draftRevision conflict')
    }
    return this.changed(published)
  }

  async remove(templateId: string, requesterDiscordUserId: string): Promise<DeleteCharacterSheetTemplateResult> {
    const current = await this.findExisting(templateId)
    this.assertOwner(current, requesterDiscordUserId)

    if (current.status === 'draft') {
      const removed = await this.repository.removeDraft(templateId, requesterDiscordUserId)
      if (!removed) {
        throw new NotFoundException('sheet template not found')
      }
      return { templateId, status: 'draft', deleted: true }
    }

    if (current.status === 'published') {
      const deprecated = await this.repository.deprecatePublished(templateId, requesterDiscordUserId)
      if (!deprecated) {
        throw new NotFoundException('sheet template not found')
      }
      return this.changed(deprecated)
    }

    return current
  }

  private async findExisting(templateId: string): Promise<CharacterSheetTemplateEntity> {
    const template = await this.repository.findById(templateId)
    if (!template) {
      throw new NotFoundException('sheet template not found')
    }
    return template
  }

  private async resolveReadableRevision(
    templateId: string,
    version: string,
    requesterDiscordUserId: string,
    allowedStatuses: readonly CharacterSheetTemplateEntity['status'][],
    conflictMessage: string
  ): Promise<CharacterSheetTemplateEntity> {
    const template = await this.findExisting(templateId)
    this.assertRevisionReadableBy(template, requesterDiscordUserId)

    // Phase 2 は templateId ごとに単一バージョンのみを保持する。
    // 複数バージョン共存は Phase 4 の repository/schema 変更で扱う。
    if (!allowedStatuses.includes(template.status) || template.version !== version) {
      throw new ConflictException(conflictMessage)
    }

    return template
  }

  private assertRevisionReadableBy(template: CharacterSheetTemplateEntity, requesterDiscordUserId: string): void {
    // system 所有テンプレートの配布特例は版解決の読み取り限定。mutation は所有者限定のまま変更しない。
    if (
      template.authorDiscordUserId !== requesterDiscordUserId &&
      template.authorDiscordUserId !== SYSTEM_TEMPLATE_AUTHOR
    ) {
      throw new ForbiddenException('sheet template owner mismatch')
    }
  }

  private assertOwner(template: CharacterSheetTemplateEntity, requesterDiscordUserId: string): void {
    if (template.authorDiscordUserId !== requesterDiscordUserId) {
      throw new ForbiddenException('sheet template owner mismatch')
    }
  }

  private normalizeSettings(settings?: Record<string, unknown>): SheetTemplateSettings {
    return { rounding: 'floor', ...(settings ?? {}) } as SheetTemplateSettings
  }

  private assertSchemaVersion(schemaVersion?: number): void {
    if (schemaVersion !== undefined && schemaVersion !== 3) {
      throw new BadRequestException('schemaVersion must be 3')
    }
  }

  private assertZodValid(template: CharacterSheetTemplateEntity): void {
    const result = characterSheetTemplateEntitySchema.safeParse(template)
    if (!result.success) {
      throw new BadRequestException(result.error.issues.map((issue) => issue.message))
    }
  }

  private prepareLayoutsOrReject(
    before: CharacterSheetTemplateEntity | null,
    candidate: CharacterSheetTemplateEntity
  ): { entity: CharacterSheetTemplateEntity; report: SheetLayoutSaveReport } {
    const prepared = prepareSheetLayoutsForSave(before, candidate)
    if (!prepared.ok) {
      throw new BadRequestException(prepared.issues)
    }
    return prepared
  }

  private hasStructuralUpdate(dto: UpdateCharacterSheetTemplateDto): boolean {
    // Why: layouts は表示だけに効き、値・publish 構造を変えない。専用の経路判定とは分離する。
    return (
      dto.version !== undefined ||
      dto.schemaVersion !== undefined ||
      dto.gameSystemId !== undefined ||
      dto.visibility !== undefined ||
      dto.forkedFrom !== undefined ||
      dto.license !== undefined ||
      dto.sections !== undefined ||
      dto.tables !== undefined ||
      dto.settings !== undefined
    )
  }

  private pickMetadataPatch(
    dto: UpdateCharacterSheetTemplateDto
  ): Pick<Partial<CharacterSheetTemplateEntity>, 'name' | 'tags'> {
    const patch: Pick<Partial<CharacterSheetTemplateEntity>, 'name' | 'tags'> = {}
    if (dto.name !== undefined) patch.name = dto.name
    if (dto.tags !== undefined) patch.tags = dto.tags
    return patch
  }

  private pickDraftUpdate(dto: UpdateCharacterSheetTemplateDto): Partial<CharacterSheetTemplateEntity> {
    const updateData: Partial<CharacterSheetTemplateEntity> = {}
    if (dto.name !== undefined) updateData.name = dto.name
    if (dto.version !== undefined) updateData.version = dto.version
    if (dto.schemaVersion !== undefined) updateData.schemaVersion = 3
    if (dto.gameSystemId !== undefined) updateData.gameSystemId = dto.gameSystemId
    if (dto.tags !== undefined) updateData.tags = dto.tags
    if (dto.visibility !== undefined) updateData.visibility = dto.visibility
    if (dto.forkedFrom !== undefined) updateData.forkedFrom = dto.forkedFrom
    if (dto.license !== undefined) updateData.license = dto.license
    if (dto.sections !== undefined) updateData.sections = dto.sections
    if (dto.layouts !== undefined) updateData.layouts = dto.layouts
    if (dto.defaultLayoutId !== undefined) updateData.defaultLayoutId = dto.defaultLayoutId
    if (dto.tables !== undefined) updateData.tables = dto.tables
    if (dto.settings !== undefined) updateData.settings = this.normalizeSettings(dto.settings)
    return updateData
  }
}
