import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
  UseFilters
} from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { Request } from 'express'
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard'
import { JwtTokenPayload } from '../auth/models/auth.token.model'
import {
  CharacterSheetTemplateIdParamDto,
  CharacterSheetTemplateRevisionParamDto,
  CreateCharacterSheetTemplateDto
} from './dto/create-character-sheet-template.dto'
import { UpdateCharacterSheetTemplateDto } from './dto/update-character-sheet-template.dto'
import { CharacterSheetTemplateService } from './character-sheet-template.service'
import { PdfQuotaExceptionFilter } from './pdf/pdf-quota-exception'
import type { CharacterSheetTemplateSaveResponse } from './layout/prepare-sheet-layouts'
import { CharacterSheetTemplateEntity, CharacterSheetTemplateSummary } from './models/character-sheet-template.entity'

@ApiTags('シートテンプレート')
@ApiBearerAuth()
@Controller('sheet-templates')
@UseGuards(JwtAuthGuard)
@UseFilters(PdfQuotaExceptionFilter)
export class CharacterSheetTemplateController {
  constructor(private readonly service: CharacterSheetTemplateService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateCharacterSheetTemplateDto,
    @Req() req: Request
  ): Promise<CharacterSheetTemplateSaveResponse> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.create(dto, user.discordUserId)
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  async findSummaries(@Req() req: Request): Promise<CharacterSheetTemplateSummary[]> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.findSummaries(user.discordUserId)
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  async findOne(
    @Param() params: CharacterSheetTemplateIdParamDto,
    @Req() req: Request
  ): Promise<CharacterSheetTemplateEntity> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.findOne(params.id, user.discordUserId)
  }

  /**
   * pin された版を素引きする読み取り面。`findOne` は常に最新版を返すため、
   * character.sheet の pin（templateId + templateVersion）を尊重する経路をここに分ける。
   * 保存経路（CharacterSheetOperationService）と同じ resolvePinnedRevision を通し、
   * 読み書きで解決規則がずれないようにする。
   */
  @Get(':id/revisions/:version')
  @HttpCode(HttpStatus.OK)
  async findPinnedRevision(
    @Param() params: CharacterSheetTemplateRevisionParamDto,
    @Req() req: Request
  ): Promise<CharacterSheetTemplateEntity> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.resolvePinnedRevision(params.id, params.version, user.discordUserId)
  }

  @Put(':id')
  @HttpCode(HttpStatus.OK)
  async update(
    @Param() params: CharacterSheetTemplateIdParamDto,
    @Body() dto: UpdateCharacterSheetTemplateDto,
    @Req() req: Request
  ): Promise<CharacterSheetTemplateSaveResponse> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.update(params.id, dto, user.discordUserId)
  }

  // Why: 同じ資源の保存経路をこの controller に置き、認証ヘルパを複製しない。
  // DTO は PUT と共用し、whitelist が落とす前に DTO に宣言された 3 キー以外の同梱を service で 400 にできるようにする。
  @Patch(':id/layouts')
  @HttpCode(HttpStatus.OK)
  async updateLayouts(
    @Param() params: CharacterSheetTemplateIdParamDto,
    @Body() dto: UpdateCharacterSheetTemplateDto,
    @Req() req: Request
  ): Promise<CharacterSheetTemplateSaveResponse> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.updateLayouts(params.id, dto, user.discordUserId)
  }

  @Post(':id/fork')
  @HttpCode(HttpStatus.CREATED)
  async fork(
    @Param() params: CharacterSheetTemplateIdParamDto,
    @Req() req: Request
  ): Promise<CharacterSheetTemplateSaveResponse> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.fork(params.id, user.discordUserId)
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  async publish(
    @Param() params: CharacterSheetTemplateIdParamDto,
    @Req() req: Request
  ): Promise<CharacterSheetTemplateEntity> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.publish(params.id, user.discordUserId)
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async remove(@Param() params: CharacterSheetTemplateIdParamDto, @Req() req: Request): Promise<unknown> {
    const user = this.extractAuthenticatedUser(req)
    return this.service.remove(params.id, user.discordUserId)
  }

  private extractAuthenticatedUser(req: Request): JwtTokenPayload {
    const user = req.user as JwtTokenPayload | undefined
    if (!user?.discordUserId) {
      throw new UnauthorizedException('認証トークンがありません')
    }
    return user
  }
}
