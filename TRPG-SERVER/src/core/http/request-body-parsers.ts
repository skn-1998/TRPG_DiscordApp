import type { INestApplication } from '@nestjs/common'
import { json, urlencoded } from 'express'

export function configureRequestBodyParsers(app: INestApplication): void {
  app.use('/sheet-templates/:id/pdf-layout-revisions', json({ limit: '1100kb' }))
  // 512 image refs plus 512 panel refs can exceed 100 KiB. Match the Web action's 1 MiB budget.
  app.use('/characters/:id/discord-sheet/draft', json({ limit: '1mb' }))
  app.use(json({ limit: '100kb' }))
  app.use(urlencoded({ extended: true, limit: '100kb' }))
}
