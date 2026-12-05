import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common'
import { TypedEventService } from '../../../../core/events/typed-event.service'
import { CharacterPublicationRepository } from '../../../../domains/character/repositories/character-publication.repository'
import { PreviewInputService } from '../../../../features/character-sheet/services/preview-input.service'

@Injectable()
export class SplitMetadataWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SplitMetadataWorker.name)
  private timer?: NodeJS.Timeout
  private sweep?: Promise<void>
  private requested = new Set<string>()
  private all = false
  private stopping = false
  private readonly onChange = ({ templateId }: { templateId: string }) => { void this.check(templateId) }

  constructor(private readonly publications: CharacterPublicationRepository, private readonly input: PreviewInputService,
    private readonly events: TypedEventService) {}

  onApplicationBootstrap() {
    this.events.on('character.sheet.template.changed', this.onChange)
    this.timer = setInterval(() => { void this.check() }, 60_000)
    this.timer.unref()
    void this.check()
  }

  async onModuleDestroy() {
    this.stopping = true
    clearInterval(this.timer)
    this.events.off('character.sheet.template.changed', this.onChange)
    await this.sweep
  }

  check(templateId?: string) {
    if (this.stopping) return Promise.resolve()
    if (templateId) this.requested.add(templateId)
    else this.all = true
    if (!this.sweep) this.sweep = this.run().catch(() => this.log.error('画像の鮮度を再検査できませんでした'))
      .finally(() => { this.sweep = undefined })
    return this.sweep
  }

  private async run() {
    while (!this.stopping && (this.all || this.requested.size)) {
      const targets = this.all ? [undefined] : [...this.requested]
      this.all = false
      this.requested.clear()
      for (const templateId of targets) {
        const cache = this.input.createSourceCache()
        let count = 0
        for await (const character of this.publications.metadataCandidates(templateId)) {
          if (this.stopping) return
          if (++count % 64 === 0) cache.clear()
          try {
            const { token, reason } = await this.input.inspectPublished(character, cache)
            if (await this.publications.observeSource(character, token, reason)) {
              void this.events.emit('discord.sheet.publication.accepted', { characterId: character.characterId, owner: character.discordUserId })
                .catch(() => this.log.warn('操作パネルの更新を次回の走査へ引き継ぎます'))
            }
          } catch { this.log.warn('掲載画像の鮮度を次回再確認します') }
        }
      }
    }
  }
}
