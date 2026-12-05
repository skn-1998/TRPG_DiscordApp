import { Body, Controller, Get, Header, Headers, Param, Post, Req, Res, StreamableFile, UnauthorizedException, UploadedFile, UseGuards, UseInterceptors, UseFilters, BadRequestException } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Request, Response } from 'express'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { SuccessResponse } from '../../../core/dto/api-response.dto'
import { PdfLayoutService } from './pdf-layout.service'
import { PdfQuotaExceptionFilter } from './pdf-quota-exception'

@Controller('sheet-templates/:id')
@UseGuards(JwtAuthGuard)
@UseFilters(PdfQuotaExceptionFilter)
export class PdfLayoutController {
  constructor(private readonly pdf: PdfLayoutService) {}

  @Post('pdf-assets')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 1, fieldSize: 256 } }))
  async upload(@Param('id') id: string, @Headers('x-pdf-request-id') requestId: string,
    @UploadedFile() file: { buffer: Buffer } | undefined, @Req() req: Request) {
    if (!file?.buffer) throw new BadRequestException('PDFファイルを選択してください。')
    return new SuccessResponse(await this.pdf.upload(id, this.owner(req), requestId, file.buffer))
  }

  @Get('pdf-assets/:assetId/metadata')
  @Header('Cache-Control', 'private, no-store')
  async metadata(@Param('id') id: string, @Param('assetId') assetId: string, @Req() req: Request) {
    return new SuccessResponse(await this.pdf.asset(id, this.owner(req), assetId))
  }

  @Get('pdf-assets/:assetId')
  async file(@Param('id') id: string, @Param('assetId') assetId: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const bytes = await this.pdf.bytes(id, this.owner(req), assetId)
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    return new StreamableFile(bytes, { type: 'application/pdf', disposition: 'inline; filename="character-sheet.pdf"', length: bytes.length })
  }

  @Post('pdf-layout-revisions')
  async prepare(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    if (typeof body !== 'object' || body === null || !('requestId' in body) || typeof body.requestId !== 'string' || !('draft' in body)) throw new BadRequestException('文字列のrequestIdとdraftが必要です。')
    if (Object.keys(body).some(key => key !== 'requestId' && key !== 'draft')) throw new BadRequestException('未対応のキーがあります。')
    return new SuccessResponse(await this.pdf.prepare(id, this.owner(req), body.requestId, body.draft))
  }

  @Get('pdf-layout-revisions/:revisionId')
  @Header('Cache-Control', 'private, no-store')
  async revision(@Param('id') id: string, @Param('revisionId') revisionId: string, @Req() req: Request) {
    return new SuccessResponse(await this.pdf.revision(id, this.owner(req), revisionId))
  }

  private owner(req: Request): string {
    const owner = req.user?.discordUserId
    if (!owner) throw new UnauthorizedException('認証トークンがありません')
    return owner
  }
}
