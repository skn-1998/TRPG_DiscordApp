import type { INestApplication } from '@nestjs/common'
import { json, urlencoded } from 'express'

export function configureRequestBodyParsers(app: INestApplication): void {
  app.use('/sheet-templates/:id/pdf-layout-revisions', json({ limit: '1100kb' }))
  app.use(json({ limit: '100kb' }))
  app.use(urlencoded({ extended: true, limit: '100kb' }))
}
