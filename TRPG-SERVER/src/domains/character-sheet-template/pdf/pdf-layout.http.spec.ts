import { Body, Controller, ExecutionContext, type INestApplication, Post, UnauthorizedException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { Request } from 'express'
import request from 'supertest'
import { AppConfigService } from '../../../config/config.service'
import { SuccessResponse } from '../../../core/dto/api-response.dto'
import { APP_GLOBAL_EXCEPTION_FILTER_PROVIDER } from '../../../core/http/global-exception.filter'
import { configureRequestBodyParsers } from '../../../core/http/request-body-parsers'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { PdfLayoutController } from './pdf-layout.controller'
import { PdfLayoutService } from './pdf-layout.service'
import { PdfQuotaExceededException } from './pdf-quota-exception'

@Controller('sheet-templates')
class ExistingTemplateBudgetProbeController {
  @Post(':id/layouts')
  save(@Body() body: { padding: string }) {
    return new SuccessResponse({ length: body.padding.length })
  }
}

describe('PdfLayoutController HTTP and scoped body-parser contracts', () => {
  let app: INestApplication
  const service = { upload: jest.fn(), asset: jest.fn(), bytes: jest.fn(), prepare: jest.fn(), revision: jest.fn() }
  const metadata = { assetId: 'asset', ownerId: 'authenticated-owner', templateId: 'template' }
  const revision = { pdfRevisionId: 'revision', assetId: 'asset' }

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PdfLayoutController, ExistingTemplateBudgetProbeController],
      providers: [
        { provide: PdfLayoutService, useValue: service },
        { provide: AppConfigService, useValue: { get: () => 'test' } },
        APP_GLOBAL_EXCEPTION_FILTER_PROVIDER
      ]
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest<Request>()
          const owner = req.headers['x-test-owner']
          if (req.headers['x-test-guard-without-user']) return true
          if (typeof owner !== 'string') throw new UnauthorizedException('Authentication required')
          req.user = { discordUserId: owner, username: 'http-test' }
          return true
        }
      })
      .compile()
    app = module.createNestApplication({ bodyParser: false })
    configureRequestBodyParsers(app)
    await app.init()
  })

  beforeEach(() => {
    service.upload.mockResolvedValue(metadata)
    service.asset.mockResolvedValue(metadata)
    service.bytes.mockResolvedValue(Buffer.from('%PDF-http-fixture'))
    service.prepare.mockResolvedValue(revision)
    service.revision.mockResolvedValue(revision)
  })

  afterAll(async () => {
    await app.close()
  })

  it('uploads multipart bytes using the authenticated identity and explicit request ID', async () => {
    const bytes = Buffer.from('%PDF-http-fixture')
    const response = await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-assets')
      .set('x-test-owner', 'authenticated-owner')
      .set('x-pdf-request-id', 'upload-request')
      .attach('file', bytes, { filename: 'sheet.pdf', contentType: 'application/pdf' })
      .expect(201)
    expect(response.body).toEqual({ success: true, message: '成功', timestamp: expect.any(Number), data: metadata })
    expect(service.upload).toHaveBeenCalledWith('template', 'authenticated-owner', 'upload-request', bytes)
  })

  it('rejects an upload with no PDF file before calling the service', async () => {
    const response = await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-assets')
      .set('x-test-owner', 'authenticated-owner')
      .field('file-name', 'sheet.pdf')
      .expect(400)
    expect(response.body.success).toBe(false)
    expect(service.upload).not.toHaveBeenCalled()
  })

  it('rejects multipart files larger than 20MiB before invoking the parser/service', async () => {
    const response = await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-assets')
      .set('x-test-owner', 'authenticated-owner')
      .set('x-pdf-request-id', 'large-upload')
      .attach('file', Buffer.alloc(20 * 1024 * 1024 + 1), { filename: 'large.pdf', contentType: 'application/pdf' })
      .expect(413)
    expect(response.body.success).toBe(false)
    expect(service.upload).not.toHaveBeenCalled()
  }, 30_000)

  it('rejects multiple PDF files rather than partially accepting an upload', async () => {
    await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-assets')
      .set('x-test-owner', 'authenticated-owner')
      .set('x-pdf-request-id', 'two-files')
      .attach('file', Buffer.from('one'), 'one.pdf')
      .attach('file', Buffer.from('two'), 'two.pdf')
      .expect(400)
    expect(service.upload).not.toHaveBeenCalled()
  })

  it.each([
    '/sheet-templates/template/pdf-assets/asset/metadata',
    '/sheet-templates/template/pdf-assets/asset',
    '/sheet-templates/template/pdf-layout-revisions/revision'
  ])('returns a 401 envelope for unauthenticated GET %s', async (path) => {
    const response = await request(app.getHttpServer()).get(path).expect(401)
    expect(response.body).toMatchObject({
      success: false,
      error: 'Authentication required',
      requestId: expect.any(String)
    })
    expect(service.asset).not.toHaveBeenCalled()
    expect(service.bytes).not.toHaveBeenCalled()
    expect(service.revision).not.toHaveBeenCalled()
  })

  it('requires the token identity even if a guard accidentally permits a request without user data', async () => {
    await request(app.getHttpServer())
      .get('/sheet-templates/template/pdf-assets/asset/metadata')
      .set('x-test-guard-without-user', 'yes')
      .expect(401)
    expect(service.asset).not.toHaveBeenCalled()
  })

  it('returns metadata and revisions in the API success envelope with authenticated owner scope', async () => {
    const first = await request(app.getHttpServer())
      .get('/sheet-templates/template/pdf-assets/asset/metadata')
      .set('x-test-owner', 'authenticated-owner')
      .expect(200)
    const second = await request(app.getHttpServer())
      .get('/sheet-templates/template/pdf-layout-revisions/revision')
      .set('x-test-owner', 'authenticated-owner')
      .expect(200)
    expect(first.body).toMatchObject({ success: true, data: metadata, timestamp: expect.any(Number) })
    expect(second.body).toMatchObject({ success: true, data: revision, timestamp: expect.any(Number) })
    expect(service.asset).toHaveBeenCalledWith('template', 'authenticated-owner', 'asset')
    expect(service.revision).toHaveBeenCalledWith('template', 'authenticated-owner', 'revision')
  })

  it('streams original PDF bytes with no-store and nosniff, without a JSON envelope', async () => {
    const response = await request(app.getHttpServer())
      .get('/sheet-templates/template/pdf-assets/asset')
      .set('x-test-owner', 'authenticated-owner')
      .expect(200)
    expect(response.headers['content-type']).toBe('application/pdf')
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['content-disposition']).toBe('inline; filename="character-sheet.pdf"')
    expect(response.headers['content-length']).toBe(String(Buffer.byteLength('%PDF-http-fixture')))
    expect(response.body).toEqual(Buffer.from('%PDF-http-fixture'))
    expect(service.bytes).toHaveBeenCalledWith('template', 'authenticated-owner', 'asset')
  })

  it('accepts PDF candidate JSON beyond 100KiB while retaining its explicit owner and request ID', async () => {
    const draft = { padding: 'x'.repeat(150 * 1024) }
    const response = await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-layout-revisions')
      .set('x-test-owner', 'authenticated-owner')
      .send({ requestId: 'candidate', draft })
      .expect(201)
    expect(response.body).toMatchObject({ success: true, data: revision })
    expect(service.prepare).toHaveBeenCalledWith('template', 'authenticated-owner', 'candidate', draft)
  })

  it('rejects candidate JSON above the 1100KiB transport budget before service invocation', async () => {
    await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-layout-revisions')
      .set('x-test-owner', 'authenticated-owner')
      .send({ requestId: 'candidate', draft: { padding: 'x'.repeat(1100 * 1024) } })
      .expect(413)
    expect(service.prepare).not.toHaveBeenCalled()
  })

  it('retains the existing 100KiB JSON budget for ordinary template routes', async () => {
    const response = await request(app.getHttpServer())
      .post('/sheet-templates/template/layouts')
      .send({ padding: 'x'.repeat(90 * 1024) })
      .expect(201)
    expect(response.body.data).toHaveProperty('length', 90 * 1024)
    await request(app.getHttpServer())
      .post('/sheet-templates/template/layouts')
      .send({ padding: 'x'.repeat(110 * 1024) })
      .expect(413)
  })

  it.each([
    ['missing draft', { requestId: 'candidate' }],
    ['unknown owner override', { requestId: 'candidate', draft: {}, ownerId: 'victim' }],
    ['null request ID', { requestId: null, draft: {} }],
    ['numeric request ID', { requestId: 123, draft: {} }]
  ])('rejects malformed candidate envelope: %s', async (_name, body) => {
    const response = await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-layout-revisions')
      .set('x-test-owner', 'authenticated-owner')
      .send(body)
      .expect(400)
    expect(response.body.success).toBe(false)
    expect(service.prepare).not.toHaveBeenCalled()
  })

  it('rejects unauthenticated candidate writes before passing client-supplied owner data', async () => {
    await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-layout-revisions')
      .send({ requestId: 'candidate', draft: {}, ownerId: 'victim' })
      .expect(401)
    expect(service.prepare).not.toHaveBeenCalled()
  })

  it('preserves actionable quota counters in a 409 API envelope while excluding storage paths', async () => {
    service.prepare.mockRejectedValueOnce(
      new PdfQuotaExceededException({
        usedBytes: 100,
        limitBytes: 100,
        requestedBytes: 1,
        assetBytes: 90,
        revisionBytes: 10,
        storageRoot: 'private-host-path'
      })
    )
    const response = await request(app.getHttpServer())
      .post('/sheet-templates/template/pdf-layout-revisions')
      .set('x-test-owner', 'authenticated-owner')
      .send({ requestId: 'quota', draft: {} })
      .expect(409)
    expect(response.body).toMatchObject({
      success: false,
      errorCode: 'pdf-storage-quota-exceeded',
      requestId: expect.any(String),
      details: [
        { field: 'usedBytes', message: '100' },
        { field: 'limitBytes', message: '100' },
        { field: 'requestedBytes', message: '1' },
        { field: 'assetBytes', message: '90' },
        { field: 'revisionBytes', message: '10' }
      ]
    })
    expect(JSON.stringify(response.body)).not.toContain('private-host-path')
  })
})
