import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Model } from 'mongoose'
import { SYSTEM_TEMPLATE_AUTHOR } from '../character-sheet-template.constants'
import { CharacterSheetTemplateEntity, CharacterSheetTemplateSummary } from '../models/character-sheet-template.entity'
import {
  CHARACTER_SHEET_TEMPLATE_MODEL,
  CharacterSheetTemplateDocument
} from '../models/character-sheet-template.model'

const FULL_TEMPLATE_SELECT =
  'templateId status version schemaVersion name gameSystemId tags visibility authorDiscordUserId forkedFrom license sections layouts defaultLayoutId tables settings draftRevision publishedAt createdAt updatedAt'

// Invariant: 一覧カードはレイアウトを使わないため、SUMMARY projection へは追加しない。
const SUMMARY_TEMPLATE_SELECT =
  'templateId status version schemaVersion name gameSystemId tags visibility authorDiscordUserId forkedFrom license draftRevision publishedAt createdAt updatedAt -_id'

@Injectable()
export class CharacterSheetTemplateRepository {
  constructor(
    @InjectModel(CHARACTER_SHEET_TEMPLATE_MODEL)
    private readonly templateModel: Model<CharacterSheetTemplateDocument>
  ) {}

  async create(entity: CharacterSheetTemplateEntity): Promise<CharacterSheetTemplateEntity> {
    const created = new this.templateModel(entity)
    const saved = await created.save()
    return saved.toObject()
  }

  async findById(templateId: string): Promise<CharacterSheetTemplateEntity | null> {
    const template = await this.templateModel.findOne({ templateId }).select(FULL_TEMPLATE_SELECT).lean().exec()
    return this.withLayoutDefaults(template)
  }

  async findListedSummariesForRequester(requesterDiscordUserId: string): Promise<CharacterSheetTemplateSummary[]> {
    // system 所有の published だけを一覧で配布する読み取り特例。mutation は所有者限定のまま変更しない。
    return this.templateModel
      .find({
        $or: [
          { authorDiscordUserId: requesterDiscordUserId },
          { authorDiscordUserId: SYSTEM_TEMPLATE_AUTHOR, status: 'published' }
        ]
      })
      .select(SUMMARY_TEMPLATE_SELECT)
      .sort({ updatedAt: -1 })
      .lean()
      .exec()
  }

  async updateDraft(
    templateId: string,
    authorDiscordUserId: string,
    draftRevision: number,
    updateData: Partial<CharacterSheetTemplateEntity>
  ): Promise<CharacterSheetTemplateEntity | null> {
    const template = await this.templateModel
      .findOneAndUpdate(
        { templateId, authorDiscordUserId, status: 'draft', draftRevision },
        { $set: updateData, $inc: { draftRevision: 1 } },
        { new: true }
      )
      .select(FULL_TEMPLATE_SELECT)
      .lean()
      .exec()
    return this.withLayoutDefaults(template)
  }

  async updateLayouts(
    templateId: string,
    authorDiscordUserId: string,
    draftRevision: number,
    patch: Pick<CharacterSheetTemplateEntity, 'layouts' | 'defaultLayoutId'>
  ): Promise<CharacterSheetTemplateEntity | null> {
    // Why: 書ける状態を filter で列挙し、publish／deprecated 化との競合でも凍結を破らない。
    // $set は表示用の 2 キーだけに限定し、版の鍵は一般 PUT と同じ draftRevision にする。
    const template = await this.templateModel
      .findOneAndUpdate(
        { templateId, authorDiscordUserId, status: { $in: ['draft', 'published'] }, draftRevision },
        { $set: patch, $inc: { draftRevision: 1 } },
        { new: true }
      )
      .select(FULL_TEMPLATE_SELECT)
      .lean()
      .exec()
    return this.withLayoutDefaults(template)
  }

  async patchMetadata(
    templateId: string,
    authorDiscordUserId: string,
    updateData: Pick<Partial<CharacterSheetTemplateEntity>, 'name' | 'tags'>
  ): Promise<CharacterSheetTemplateEntity | null> {
    const template = await this.templateModel
      .findOneAndUpdate(
        { templateId, authorDiscordUserId, status: { $in: ['published', 'deprecated'] } },
        { $set: updateData },
        { new: true }
      )
      .select(FULL_TEMPLATE_SELECT)
      .lean()
      .exec()
    return this.withLayoutDefaults(template)
  }

  async publish(
    templateId: string,
    authorDiscordUserId: string,
    draftRevision: number,
    publishedAt: Date
  ): Promise<CharacterSheetTemplateEntity | null> {
    const template = await this.templateModel
      .findOneAndUpdate(
        { templateId, authorDiscordUserId, status: 'draft', draftRevision },
        { $set: { status: 'published', publishedAt } },
        { new: true }
      )
      .select(FULL_TEMPLATE_SELECT)
      .lean()
      .exec()
    return this.withLayoutDefaults(template)
  }

  async deprecatePublished(
    templateId: string,
    authorDiscordUserId: string
  ): Promise<CharacterSheetTemplateEntity | null> {
    const template = await this.templateModel
      .findOneAndUpdate(
        { templateId, authorDiscordUserId, status: 'published' },
        { $set: { status: 'deprecated' } },
        { new: true }
      )
      .select(FULL_TEMPLATE_SELECT)
      .lean()
      .exec()
    return this.withLayoutDefaults(template)
  }

  async removeDraft(templateId: string, authorDiscordUserId: string): Promise<CharacterSheetTemplateEntity | null> {
    const template = await this.templateModel
      .findOneAndDelete({ templateId, authorDiscordUserId, status: 'draft' })
      .select(FULL_TEMPLATE_SELECT)
      .lean()
      .exec()
    return this.withLayoutDefaults(template)
  }

  private withLayoutDefaults(template: CharacterSheetTemplateEntity | null): CharacterSheetTemplateEntity | null {
    if (!template) return null

    // Why: Mongoose 8.24.1 の Query#lean の説明（lib/query.js）どおり schema default は適用されず、旧文書は 2 キーを持たない。
    // Boundary: service の Zod 検査・API 応答・front 型が同じ形を見るため、FULL 読取の repository 境界だけで補完する。
    // Invariant: repository が返す full entity は layouts と defaultLayoutId を必ず持つ。
    return {
      ...template,
      layouts: template.layouts ?? [],
      defaultLayoutId: template.defaultLayoutId ?? null
    }
  }
}
