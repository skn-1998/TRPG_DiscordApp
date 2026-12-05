import { RebindTargetService } from '../../../../features/character-sheet/services/rebind-target.service'
import { Injectable } from '@nestjs/common'
import { CharacterRepository } from '../../../../domains/character/repositories/character.repository'
import { PreviewRenderService } from '../../../../features/character-sheet/services/preview-render.service'
import { deliveryAttempts, SplitMessageTransport } from '../adapters/split-message.transport'

@Injectable()
export class SplitCleanupWorker {
  constructor(private readonly characters: CharacterRepository, private readonly transport: SplitMessageTransport,
    private readonly images: PreviewRenderService, private readonly access: RebindTargetService) {}

  async run(characterId: string) {
    const repo = this.characters.cleanup
    for (const job of await repo.byCharacter(characterId)) {
      for (const side of ['view', 'control'] as const) {
        const intent = job[side]
        if (!job.binding || !intent.messageId) continue
        if (intent.state === 'uncertain') {
          const binding = job.binding
          const seen = await this.transport.inspectPendingStop(binding, intent, () => this.access.canReadHistory(binding))
          if (seen) await repo.record(job, side, { opId: intent.opId, messageId: intent.messageId,
            state: seen === 'predecessor-confirmed' ? 'reserved' : 'confirmed' }, 'uncertain')
          continue
        }
        if (intent.state !== 'reserved' || !await repo.claim(job, side)) continue
        const outcome = await this.transport.withdraw(job.binding.threadId, intent.messageId, intent.opId)
        const progress = { ...intent, attempts: deliveryAttempts(intent.attempts, outcome) }
        const next = outcome.state === 'missing' || outcome.state === 'delivered' ? { ...progress, state: 'confirmed' as const } :
          outcome.state === 'waiting' ? { ...progress, state: 'reserved' as const, retryAt: outcome.retryAt } :
          { ...progress, state: outcome.state, ...(outcome.state === 'blocked' && { reason: outcome.reason }) }
        await repo.record(job, side, next)
      }
      await this.images.collectDeleted(job.publicationId, job.assetIds)
      await repo.finish(job)
    }
  }
}
