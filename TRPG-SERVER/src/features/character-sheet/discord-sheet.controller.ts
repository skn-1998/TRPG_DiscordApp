import {
  Body,
  Controller,
  ConflictException,
  GoneException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  Res,
  UnauthorizedException,
  UnprocessableEntityException,
  UseGuards,
  UseInterceptors
} from '@nestjs/common'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { ApiError } from '../../core/http/api-error'
import { SplitMessageTransport } from '../../discord/features/characterSheet/adapters/split-message.transport'
import { TypedEventService } from '../../core/events/typed-event.service'
import { CharacterPublicationRepository } from '../../domains/character/repositories/character-publication.repository'
import { RebindTargetService } from './services/rebind-target.service'
import { ResponseInterceptor } from '../../core/http'
import { JwtAuthGuard } from '../../domains/auth/guards/jwt-auth.guard'
import type { JwtTokenPayload } from '../../domains/auth/models/auth.token.model'
import { CharacterIdParamDto } from '../../domains/character/dto/create-character.dto'
import { CharacterRepository } from '../../domains/character/repositories/character.repository'
import { CharacterPreviewRepository } from '../../domains/character/repositories/character-preview.repository'
import { DiscordSheetDraftService } from './services/discord-sheet-draft.service'
import { readPrivateSheetPage } from './services/private-sheet-image'
import { AppConfigService } from '../../config/config.service'
import { PreviewInputService } from './services/preview-input.service'
import { DiscordSheetApplyService } from './services/discord-sheet-apply.service'
import { PreviewRenderService } from './services/preview-render.service'

const previewBody = z.object({
  requestId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i).transform(value => value.toLowerCase()),
  settingsRevision: z.number().int().nonnegative()
}).strict()

const rebindGeneration = z.object({ expectedBindingGeneration: z.number().int().nonnegative() }).strict()
const rebindBody = rebindGeneration.extend({ candidateRef: z.string().uuid() })

const applyBody = previewBody.extend({
  snapshotId: z.string().uuid(), sourceToken: z.string().regex(/^[a-f0-9]{64}$/),
  restoreMissing: z.array(z.object({ target: z.enum(['view', 'control']), missingGeneration: z.number().int().nonnegative() }).strict())
    .max(2).refine(sides => new Set(sides.map(s => s.target)).size === sides.length).optional()
})

@Controller('characters/:id/discord-sheet')
@UseGuards(JwtAuthGuard)
@UseInterceptors(ResponseInterceptor)
export class DiscordSheetController {
  constructor(
    private readonly characters: CharacterRepository,
    private readonly drafts: DiscordSheetDraftService,
    private readonly previews: CharacterPreviewRepository,
    private readonly publications: DiscordSheetApplyService,
    private readonly previewInput: PreviewInputService,
    private readonly renderer: PreviewRenderService,
    private readonly config: AppConfigService,
    private readonly publicationRepo: CharacterPublicationRepository,
    private readonly rebindTargets: RebindTargetService,
    private readonly messageTransport: SplitMessageTransport,
    private readonly events: TypedEventService
  ) {}

  private owner(req: Request): string {
    const owner = (req.user as JwtTokenPayload | undefined)?.discordUserId
    if (!owner) throw new UnauthorizedException()
    return owner
  }

  @Put('draft')
  @Header('Cache-Control', 'private, no-store')
  saveDraft(@Param() params: CharacterIdParamDto, @Body() body: unknown, @Req() req: Request) {
    return this.drafts.save(params.id, this.owner(req), body)
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async getState(@Param() params: CharacterIdParamDto, @Req() req: Request) {
    const state = await this.characters.findDiscordSheetForOwner(params.id, this.owner(req))
    if (!state) throw new NotFoundException('character not found')
    return {
      publicationState: state.publicationState,
      ...(state.publicationState === 'awaitingRepair' && state.transition && { requiresPreviewApproval: true }),
      expectedPublicationVersion: state.publicationVersion,
      ...(state.activeSettingsRevision !== undefined && { activeSettingsRevision: state.activeSettingsRevision }),
      ...(state.publishedImage && { publishedImage: { snapshotNumber: state.publishedImage.snapshotNumber, createdAt: state.publishedImage.createdAt },
        controlMetadataRevision: state.controlMetadataRevision ?? 0, appliedControlMetadataRevision: state.appliedControlMetadataRevision ?? 0,
        ...(state.imageFreshnessReason && { imageFreshnessReason: state.imageFreshnessReason }) }),
      ...(state.repair && { repair: { requestId: state.repair.requestId, target: state.repair.target } }),
      bindingGeneration: state.bindingGeneration,
      settingsRevision: state.settingsRevision,
      ...(state.binding ? { threadId: state.binding.threadId, parentId: state.binding.parentId } : {}),
      viewMessage: this.deliveryStatus(state.viewMessage, state.publicationState === 'applying' ? state.transition?.view : undefined),
      controlDelivery: this.deliveryStatus(state.controlDelivery,
        state.panelSync ?? (state.publicationState === 'applying' ? state.transition?.control : undefined)),
      draftSettings: state.draftSettings ?? null,
      ...(state.withdrawal && { withdrawal: { requestId: state.withdrawal.requestId, view: state.withdrawal.view.state,
        control: state.withdrawal.control.state, viewReason: state.withdrawal.view.reason, controlReason: state.withdrawal.control.reason } }),
      ...(state.rebindCandidate && { rebindCandidate: state.rebindCandidate }),
      pendingRebind: state.pendingRebind ? { candidateRef: state.pendingRebind.candidateRef, generation: state.pendingRebind.generation,
        target: state.pendingRebind.target, view: state.pendingRebind.view.state, control: state.pendingRebind.control.state,
        reason: state.pendingRebind.reason, viewReason: state.pendingRebind.view.reason, controlReason: state.pendingRebind.control.reason } : null,
      lastRebindResult: state.lastRebindResult ?? null
    }
  }

  @Get('messages')
  @Header('Cache-Control', 'private, no-store')
  async checkMessages(@Param() params: CharacterIdParamDto, @Req() req: Request) {
    const owner = this.owner(req)
    const observations: Partial<Record<'view' | 'control', 'present' | 'unconfirmed'>> = {}
    const checked: Partial<Record<'view' | 'control', { id: string; generation: number }>> = {}
    for (const target of ['view', 'control'] as const) {
      const state = await this.characters.findDiscordSheetForOwner(params.id, owner)
      if (!state) throw new NotFoundException('character not found')
      const binding = state.binding, side = target === 'view' ? state.viewMessage : state.controlDelivery
      if (!binding || side.state !== 'delivered') continue
      const seen = await this.messageTransport.inspectKnownMessage(binding.threadId, side.messageId, () => this.rebindTargets.canReadHistory(binding))
      if (seen === 'missing') await this.publicationRepo.confirmKnownMissing(params.id, owner, state, target)
      else await this.publicationRepo.recordMessageRead(params.id, owner, state, target, seen)
      observations[target] = seen === 'present' ? 'present' : 'unconfirmed'
      checked[target] = { id: side.messageId, generation: state.bindingGeneration }
    }
    const current = await this.getState(params, req)
    for (const target of ['view', 'control'] as const) {
      const side = target === 'view' ? current.viewMessage : current.controlDelivery
      if (checked[target]?.generation !== current.bindingGeneration || checked[target]?.id !== side.messageId) delete observations[target]
    }
    return { ...current, observations }
  }

  private deliveryStatus(delivery: import('@trpg/api-contract').DiscordSheetPublication['viewMessage'],
    pending?: { state: string; opId: string; reason?: string; retryAt?: Date }) {
    if (pending && (pending.state === 'blocked' || pending.state === 'uncertain') && delivery.state !== 'missing') {
      return { state: pending.state, opId: pending.opId, reason: pending.reason, ...('messageId' in delivery && { messageId: delivery.messageId }) }
    }
    if (delivery.state === 'delivered' && delivery.linkBlockedReason && !pending) {
      return { state: 'blocked', reason: delivery.linkBlockedReason, messageId: delivery.messageId }
    }
    return {
      state: delivery.state,
      ...(delivery.state === 'none' && delivery.reason ? { reason: delivery.reason } : {}),
      ...(delivery.state === 'uncertain' ? { opId: delivery.opId } : {}),
      ...(delivery.state === 'missing' ? { missingGeneration: delivery.missingGeneration } : {}),
      ...(delivery.state === 'reserved' && delivery.retryAt ? { retryAt: delivery.retryAt } : {}),
      ...((delivery.state === 'delivered' || delivery.state === 'uncertain' && delivery.messageId) && { messageId: delivery.messageId })
    }
  }

  @Post('rebind')
  @Header('Cache-Control', 'private, no-store')
  async rebind(@Param('id') id: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const owner = this.owner(req), statusUrl = '/characters/' + id + '/discord-sheet'
    for (;;) {
      const source = await this.publicationRepo.source(id, owner), s = source?.discordSheet
      if (!source || !s) throw new NotFoundException('character not found')
      const parsed = rebindBody.safeParse(body)
      if (!parsed.success) throw new UnprocessableEntityException('invalid-rebind-request')
      const { expectedBindingGeneration: generation, candidateRef } = parsed.data
      if (s.pendingRebind) {
        if (s.pendingRebind.generation !== generation || s.pendingRebind.candidateRef !== candidateRef) throw new ConflictException('rebind-in-progress')
        res.status(202)
        return { statusUrl }
      }
      if (s.lastRebindResult?.generation === generation && s.lastRebindResult.candidateRef === candidateRef) {
        res.status(200)
        return { statusUrl, result: s.lastRebindResult }
      }
      if (s.bindingGeneration !== generation || s.publicationState === 'withdrawing') throw new ConflictException('rebind-conflict')
      const candidate = s.rebindCandidate
      if (!s.binding || !candidate || candidate.generation !== generation || candidate.candidateRef !== candidateRef ||
          candidate.target.threadId === s.binding.threadId || await this.publicationRepo.targetOccupied(id, candidate.target.threadId) ||
          await this.rebindTargets.check(candidate.target, owner, s.createdThreadId) !== 'eligible') {
        throw new UnprocessableEntityException('invalid-rebind-candidate')
      }
      if (await this.publicationRepo.startRebind(source)) {
        void this.events.emit('discord.sheet.publication.accepted', { characterId: id, owner }).catch(() => undefined)
        res.status(202)
        return { statusUrl }
      }
    }
  }

  @Post('rebind/resume')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  async resumeRebind(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const owner = this.owner(req)
    for (;;) {
      const source = await this.publicationRepo.source(id, owner)
      if (!source?.discordSheet) throw new NotFoundException('character not found')
      const parsed = rebindGeneration.safeParse(body)
      if (!parsed.success) throw new UnprocessableEntityException('invalid-rebind-resume')
      if (source.discordSheet.pendingRebind?.generation !== parsed.data.expectedBindingGeneration) throw new ConflictException('rebind-conflict')
      if (await this.publicationRepo.resumeRebind(source)) {
        void this.events.emit('discord.sheet.publication.accepted', { characterId: id, owner }).catch(() => undefined)
        return { statusUrl: '/characters/' + id + '/discord-sheet' }
      }
    }
  }

  @Post('previews')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  async createPreview(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const owner = this.owner(req)
    if (!(await this.characters.findDiscordSheetForOwner(id, owner))) throw new NotFoundException('character not found')
    const parsed = previewBody.safeParse(body)
    if (!parsed.success) throw new UnprocessableEntityException('invalid-preview-request')
    const { requestId, settingsRevision } = parsed.data
    const generatedAt = parseInt(requestId.replace(/-/g, '').slice(0, 12), 16)
    const outcome = await this.previews.accept(id, owner, requestId, settingsRevision, generatedAt,
      source => this.previewInput.prepare(source), () => this.renderer.available())
    switch (outcome) {
      case 'accepted':
        this.renderer.wake()
        return { requestId, statusUrl: `/characters/${id}/discord-sheet/requests/${requestId}` }
      case 'missing': throw new NotFoundException('character not found')
      case 'gone': throw new GoneException('preview-expired')
      case 'conflict': throw new ConflictException('preview-conflict')
      case 'outside-window': throw new UnprocessableEntityException()
      case 'worker-unavailable': throw new ApiError(503, '現在プレビューを作成できません', 'preview-worker-unavailable', 'preview-worker-unavailable')
      case 'unavailable': throw new ApiError(503, '現在プレビューを作成できません', 'preview-transaction-unavailable', 'preview-transaction-unavailable')
    }
  }

  @Post('repair')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  async repair(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const owner = this.owner(req)
    if (!(await this.characters.findDiscordSheetForOwner(id, owner))) throw new NotFoundException('character not found')
    const parsed = z.object({ requestId: previewBody.shape.requestId, target: z.enum(['view', 'control']),
      missingGeneration: z.number().int().nonnegative().optional(), candidateMessageId: z.string().regex(/^[1-9][0-9]{0,19}$/).optional() }).strict().safeParse(body)
    if (!parsed.success) throw new UnprocessableEntityException('invalid-repair-request')
    if (!await this.publications.submit(id, owner, parsed.data)) throw new ConflictException('repair-conflict')
    return { requestId: parsed.data.requestId, statusUrl: '/characters/' + id + '/discord-sheet/requests/' + parsed.data.requestId }
  }

  @Post('withdraw')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  async withdraw(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const owner = this.owner(req)
    if (!(await this.characters.findDiscordSheetForOwner(id, owner))) throw new NotFoundException('character not found')
    const parsed = z.object({ requestId: previewBody.shape.requestId, expectedPublicationVersion: z.number().int().nonnegative() }).strict().safeParse(body)
    if (!parsed.success) throw new UnprocessableEntityException('invalid-withdraw-request')
    if (!await this.publications.submit(id, owner, parsed.data)) throw new ConflictException('publication-conflict')
    return { requestId: parsed.data.requestId, statusUrl: '/characters/' + id + '/discord-sheet/requests/' + parsed.data.requestId }
  }

  @Post('apply')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  async apply(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    const owner = this.owner(req)
    if (!(await this.characters.findDiscordSheetForOwner(id, owner))) throw new NotFoundException('character not found')
    const parsed = applyBody.safeParse(body)
    if (!parsed.success) throw new UnprocessableEntityException('invalid-apply-request')
    if (!await this.publications.submit(id, owner, parsed.data)) throw new ConflictException('preview-conflict')
    const { requestId } = parsed.data
    return { requestId, statusUrl: '/characters/' + id + '/discord-sheet/requests/' + requestId }
  }

  @Get('requests/:requestId')
  @Header('Cache-Control', 'private, no-store')
  async getRequest(@Param('id') id: string, @Param('requestId') requestId: string, @Req() req: Request) {
    const owner = this.owner(req)
    const sheet = await this.characters.findDiscordSheetForOwner(id, owner)
    if (!sheet) throw new NotFoundException('character not found')
    const operation = await this.publications.status(id, owner, requestId.toLowerCase(), sheet)
    if (operation) return operation
    const result = await this.previews.status(id, owner, requestId.toLowerCase())
    if (result.result === 'missing') throw new NotFoundException('request not found')
    if (result.result === 'gone') throw new GoneException('preview-expired')
    const { state, snapshotId, failureCode } = result.snapshot
    return { state, ...(state === 'failed' ? { code: failureCode } : {}), ...(state === 'ready' ? {
      snapshotId, previewUrl: `/characters/${id}/discord-sheet/previews/${snapshotId}`
    } : {}) }
  }

  private async ownedSnapshot(id: string, owner: string, snapshotId: string) {
    if (!(await this.characters.findDiscordSheetForOwner(id, owner))) throw new NotFoundException('character not found')
    const result = await this.previews.findSnapshot(id, owner, snapshotId)
    if (result.result === 'missing') throw new NotFoundException('preview not found')
    if (result.result === 'gone') throw new GoneException('preview-expired')
    return result.snapshot
  }

  @Get('previews/:snapshotId')
  @Header('Cache-Control', 'private, no-store')
  async getPreview(@Param('id') id: string, @Param('snapshotId') snapshotId: string, @Req() req: Request) {
    const snapshot = await this.ownedSnapshot(id, this.owner(req), snapshotId)
    if (snapshot.state !== 'ready') return { state: snapshot.state, code: snapshot.failureCode }
    const base = `/characters/${id}/discord-sheet/previews/${snapshotId}/pages/`
    return {
      state: 'ready', snapshotId, snapshotNumber: snapshot.snapshotNumber, createdAt: snapshot.createdAt,
      sourceToken: snapshot.sourceToken, settingsRevision: snapshot.settingsRevision, bindingGeneration: snapshot.bindingGeneration,
      threadId: snapshot.threadId, parentId: snapshot.channelId, diagnostics: snapshot.diagnostics ?? [],
      panel: snapshot.panel, requiresPdfBackgroundConfirmation: snapshot.requiresPdfBackgroundConfirmation ?? false,
      pages: snapshot.pages?.map((_, index) => ({ page: index + 1, url: base + (index + 1) }))
    }
  }

  @Get('previews/:snapshotId/pages/:page')
  @Header('Cache-Control', 'private, no-store')
  async getPage(@Param('id') id: string, @Param('snapshotId') snapshotId: string, @Param('page') number: string,
    @Req() req: Request, @Res() res: Response) {
    const owner = this.owner(req)
    const snapshot = await this.ownedSnapshot(id, owner, snapshotId)
    const page = Number(number)
    const file = /^[1-6]$/.test(number) && snapshot.state === 'ready' ? snapshot.pages?.[page - 1] : undefined
    if (!file || !snapshot.attemptId) return res.status(404).end()
    const bytes = await readPrivateSheetPage(this.config.get('sheetImage.storageRoot'), snapshotId, snapshot.attemptId, page, file)
    if (!bytes) throw new ConflictException('preview-image-unavailable')
    await this.ownedSnapshot(id, owner, snapshotId)
    return res.type('image/png').send(bytes)
  }
}
