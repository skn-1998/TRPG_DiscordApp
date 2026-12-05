import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common'
import { pdfAssetSchema, type PdfAsset } from '@trpg/sheet-engine'
import { AppConfigService } from '../../../config/config.service'

export type PdfParsedMetadata = Pick<PdfAsset, 'detectorVersion' | 'pages' | 'widgets' | 'warnings'>

@Injectable()
export class PdfParserService {
  constructor(private readonly config: AppConfigService) {}

  async parse(bytes: Buffer): Promise<PdfParsedMetadata> {
    const endpoint = this.config.getRaw('PDF_WORKER_URL')
    const secret = this.config.getRaw('PDF_WORKER_SECRET')
    if (!endpoint || !secret || secret.length < 24) {
      throw new ServiceUnavailableException('PDF解析サービスが未設定です。PDF_WORKER_URL と PDF_WORKER_SECRET を設定してください。')
    }
    let response: globalThis.Response
    try {
      // Boundary: untrusted parsing runs in a separate memory-limited service, never the API heap.
      response = await fetch(new URL('parse', `${endpoint.replace(/\/$/, '')}/`), {
        method: 'POST', body: new Uint8Array(bytes), signal: AbortSignal.timeout(11000),
        headers: { 'Content-Type': 'application/pdf', 'x-pdf-worker-secret': secret }
      })
    } catch {
      throw new ServiceUnavailableException('PDF解析サービスに接続できません。保存済みの表示は維持されています。')
    }
    const body: unknown = await response.json()
    if (!response.ok) {
      if (response.status >= 500) throw new ServiceUnavailableException('PDF解析サービスが処理中です。少し待って再試行してください。')
      const code = typeof body === 'object' && body !== null && 'error' in body ? String(body.error) : 'pdf-invalid'
      throw new BadRequestException(`PDFを読み込めません（${code}）。暗号化・署名・XFAのPDFは初版では使えません。`)
    }
    const parsed = pdfAssetSchema.safeParse({
      ...(typeof body === 'object' && body !== null ? body : {}), assetId: 'validated', templateId: 'validated',
      ownerId: 'validated', byteSize: bytes.length, sha256: '0'.repeat(64), createdAt: new Date().toISOString()
    })
    if (!parsed.success) throw new ServiceUnavailableException('PDF解析サービスから不正な結果を受信しました。')
    const { detectorVersion, pages, widgets, warnings } = parsed.data
    return { detectorVersion, pages, widgets, warnings }
  }
}
