import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { Response } from 'express'
import { ErrorResponse } from '../../../core/dto/api-response.dto'

export class PdfQuotaExceededException extends HttpException {
  constructor(readonly usage: Record<string, unknown> = {}) {
    super('PDF保存容量が上限に達しました。運用者による容量確認・上限の変更が必要です。', 409)
  }
}

@Catch(PdfQuotaExceededException)
export class PdfQuotaExceptionFilter implements ExceptionFilter<PdfQuotaExceededException> {
  catch(error: PdfQuotaExceededException, host: ArgumentsHost): void {
    // Keep the shared error envelope; expose only the quota counters, never storage paths.
    const details = ['usedBytes', 'limitBytes', 'requestedBytes', 'assetBytes', 'revisionBytes']
      .filter(field => typeof error.usage[field] === 'number')
      .map(field => ({ field, message: String(error.usage[field]) }))
    host.switchToHttp().getResponse<Response>().status(409).json(new ErrorResponse(
      error.message, 'PDF保存容量の上限', 'pdf-storage-quota-exceeded', details, undefined, randomUUID()
    ))
  }
}
