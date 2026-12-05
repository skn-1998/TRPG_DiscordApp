import type { PdfAsset, PdfLayoutDraft, PdfLayoutRevision } from '@trpg/sheet-engine'
import type { SuccessEnvelope } from '../common/api-response'

// The engine owns the schema. HTTP adds only the request identity and success envelope.
export type PreparePdfLayoutRequest = { requestId: string; draft: PdfLayoutDraft }
export type PdfAssetResponse = SuccessEnvelope<PdfAsset>
export type PdfLayoutRevisionResponse = SuccessEnvelope<PdfLayoutRevision>
