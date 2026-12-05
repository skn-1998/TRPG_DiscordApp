import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common'
import {
  clearInvalidPdfBindings, pdfLayoutDraftSchema, pdfLayoutDraftFromRevision,
  validatePdfBindings, validatePdfLayoutDraft, type PdfAsset, type PdfLayoutDraft,
  type PdfLayoutRevision, type SheetLayout, type SheetLayoutWarning
} from '@trpg/sheet-engine'
import { SYSTEM_TEMPLATE_AUTHOR } from '../character-sheet-template.constants'
import type { CharacterSheetTemplateEntity } from '../models/character-sheet-template.entity'
import { CharacterSheetTemplateRepository } from '../repositories/character-sheet-template.repository'
import { toEngineTemplate } from '../validation/sheet-engine-template.mapper'
import { PdfParserService } from './pdf-parser.service'
import { PdfStorageError, PdfStorageRepository } from './pdf-storage.repository'
import { PdfQuotaExceededException } from './pdf-quota-exception'

@Injectable()
export class PdfLayoutService {
  constructor(
    private readonly templates: CharacterSheetTemplateRepository,
    private readonly storage: PdfStorageRepository,
    private readonly parser: PdfParserService
  ) {}

  async upload(templateId: string, ownerId: string, requestId: string, bytes: Buffer): Promise<PdfAsset> {
    await this.ownedTemplate(templateId, ownerId, true)
    this.assertRequestId(requestId)
    if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024) throw new BadRequestException('PDFは20MiB以下にしてください。')
    const metadata = await this.parser.parse(bytes)
    return this.storageCall(() => this.storage.putAsset(ownerId, templateId, requestId, bytes, metadata))
  }

  async prepare(templateId: string, ownerId: string, requestId: string, input: unknown): Promise<PdfLayoutRevision> {
    await this.ownedTemplate(templateId, ownerId, true)
    this.assertRequestId(requestId)
    const parsed = pdfLayoutDraftSchema.safeParse(input)
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(issue => issue.message))
    const draft = parsed.data
    const asset = await this.assetForTemplate(templateId, ownerId, draft.assetId)
    const base = draft.basePdfRevisionId === null ? undefined : await this.revision(templateId, ownerId, draft.basePdfRevisionId)
    const issues = validatePdfLayoutDraft(draft, asset, base)
    if (issues.length) throw new BadRequestException(issues.map(issue => `${issue.path}: ${issue.message}`))
    // New unsaved fields can be mapped here. Their meaning is validated with the merged template at CAS attachment.
    return this.storageCall(() => this.storage.putRevision(ownerId, templateId, requestId, draft))
  }

  async revision(templateId: string, ownerId: string, revisionId: string): Promise<PdfLayoutRevision> {
    await this.ownedTemplate(templateId, ownerId)
    const revision = await this.storageCall(() => this.storage.getRevision(ownerId, templateId, revisionId))
    if (!revision) throw new NotFoundException('PDF配置版が見つかりません。')
    return revision
  }

  async asset(templateId: string, ownerId: string, assetId: string): Promise<PdfAsset> {
    await this.ownedTemplate(templateId, ownerId)
    return this.assetForTemplate(templateId, ownerId, assetId)
  }

  async bytes(templateId: string, ownerId: string, assetId: string): Promise<Buffer> {
    await this.asset(templateId, ownerId, assetId)
    const bytes = await this.storageCall(() => this.storage.readAssetBytes(ownerId, templateId, assetId))
    if (!bytes) throw new NotFoundException('PDFファイルが見つかりません。')
    return bytes
  }

  async validateReferences(before: CharacterSheetTemplateEntity | null, candidate: CharacterSheetTemplateEntity): Promise<void> {
    for (const layout of candidate.layouts) {
      if (layout.base.pattern !== 'pdf') continue
      if (candidate.authorDiscordUserId === SYSTEM_TEMPLATE_AUTHOR) throw new ForbiddenException('systemテンプレートにはPDFを接続できません。')
      const id = layout.base.pdfRevisionId
      if (typeof id !== 'string' || !id) throw new BadRequestException('pdfRevisionIdが必要です。')
      const old = before?.layouts.find(item => item.id === layout.id && item.base.pattern === 'pdf')
      // Immutable retained references may outlive a deleted field. The reader warns and hides invalid values.
      if (old?.base.pdfRevisionId === id) continue
      const revision = await this.storageCall(() => this.storage.getRevision(candidate.authorDiscordUserId, candidate.templateId, id))
      if (!revision) throw new BadRequestException('このテンプレートに属するPDF配置版がありません。')
      const asset = await this.storageCall(() => this.storage.getAsset(candidate.authorDiscordUserId, candidate.templateId, revision.assetId))
      if (!asset) throw new BadRequestException('PDF資産が見つかりません。')
      let oldRevision: PdfLayoutRevision | null = null
      if (typeof old?.base.pdfRevisionId === 'string') {
        oldRevision = await this.storageCall(() => this.storage.getRevision(candidate.authorDiscordUserId, candidate.templateId, old.base.pdfRevisionId as string))
      }
      const expectedBase = oldRevision?.assetId === revision.assetId ? oldRevision.pdfRevisionId : null
      if (revision.basePdfRevisionId !== expectedBase) throw new ConflictException('PDF配置の基準版が変わりました。再読み込みして編集を確認してください。')
      const issues = [
        ...validatePdfLayoutDraft({
          assetId: revision.assetId, basePdfRevisionId: revision.basePdfRevisionId,
          schemaVersion: revision.schemaVersion, coordinateSpace: revision.coordinateSpace,
          nextPlacementNumber: revision.nextPlacementNumber, placements: revision.placements,
          ignoredWidgetIds: revision.ignoredWidgetIds
        }, asset, expectedBase ? oldRevision ?? undefined : undefined),
        ...validatePdfBindings(toEngineTemplate(candidate), revision)
      ]
      if (issues.length) throw new BadRequestException(issues.map(issue => `${issue.path}: ${issue.message}`))
    }
  }

  async forkLayouts(source: CharacterSheetTemplateEntity, targetTemplateId: string, ownerId: string): Promise<{ layouts: SheetLayout[]; warnings: SheetLayoutWarning[] }> {
    const result: SheetLayout[] = []
    const warnings: SheetLayoutWarning[] = []
    for (const layout of source.layouts) {
      if (layout.base.pattern !== 'pdf') { result.push(layout); continue }
      if (source.authorDiscordUserId !== ownerId || ownerId === SYSTEM_TEMPLATE_AUTHOR) throw new ForbiddenException('PDF付きテンプレートは所有者を跨いで複製できません。')
      const old = await this.revision(source.templateId, ownerId, String(layout.base.pdfRevisionId))
      const cleaned = clearInvalidPdfBindings(toEngineTemplate(source), pdfLayoutDraftFromRevision(old))
      for (const warning of cleaned.warnings) {
        const number = old.placements.find(item => item.placementId === warning.placementId)?.number
        warnings.push({ code: 'sheet-layout-ref-removed', path: `layouts.${result.length}.base.pdfRevisionId`,
          message: `PDFの枠${number ?? ''}の対応先が変更されていたため、コピーでは未対応にしました。` })
      }
      const draft: PdfLayoutDraft = { ...cleaned.draft, basePdfRevisionId: null }
      const revision = await this.storageCall(() => this.storage.putRevision(ownerId, targetTemplateId, `fork:${targetTemplateId}:${layout.id}`, draft))
      result.push({ ...layout, base: { ...layout.base, pdfRevisionId: revision.pdfRevisionId } })
    }
    return { layouts: result, warnings }
  }

  private async assetForTemplate(templateId: string, ownerId: string, assetId: string): Promise<PdfAsset> {
    const asset = await this.storageCall(() => this.storage.getAsset(ownerId, templateId, assetId))
    if (!asset) throw new NotFoundException('PDF資産が見つかりません。')
    if (asset.templateId === templateId) return asset
    // Same-owner forks share immutable bytes, but a random owned template is not an asset access route.
    const template = await this.ownedTemplate(templateId, ownerId)
    for (const layout of template.layouts) {
      if (layout.base.pattern !== 'pdf' || typeof layout.base.pdfRevisionId !== 'string') continue
      const revision = await this.storageCall(() => this.storage.getRevision(ownerId, templateId, layout.base.pdfRevisionId as string))
      if (revision?.assetId === assetId) return asset
    }
    throw new NotFoundException('このテンプレートに属するPDF資産がありません。')
  }

  private async ownedTemplate(templateId: string, ownerId: string, writable = false): Promise<CharacterSheetTemplateEntity> {
    const template = await this.templates.findById(templateId)
    if (!template) throw new NotFoundException('sheet template not found')
    if (template.authorDiscordUserId !== ownerId || ownerId === SYSTEM_TEMPLATE_AUTHOR) throw new ForbiddenException('PDFは自分のテンプレートでのみ利用できます。')
    if (writable && template.status === 'deprecated') throw new ConflictException('deprecated template layouts are immutable')
    return template
  }

  private assertRequestId(id: string): void {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9:_-]{1,200}$/.test(id)) throw new BadRequestException('有効なrequestIdが必要です。')
  }

  private async storageCall<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation() }
    catch (error) {
      if (!(error instanceof PdfStorageError)) throw error
      if (error.code === 'pdf-storage-quota-exceeded') throw new PdfQuotaExceededException(error.details)
      if (error.code === 'pdf-request-conflict') throw new ConflictException('同じrequestIdで異なるPDF・配置を保存できません。')
      if (error.code === 'pdf-layout-invalid') throw new BadRequestException('PDF配置が不正です。')
      if (error.code === 'pdf-layout-too-large') throw new PayloadTooLargeException('PDF配置は1MiB以下にしてください。')
      throw new ServiceUnavailableException('PDF保存領域を利用できません。MongoDBのtransaction対応と保存先を確認してください。')
    }
  }
}
