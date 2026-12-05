import { Module, OnModuleInit } from '@nestjs/common'
import { DiceRollModule } from '../../../domains/dice-roll/dice-roll.module'
import { SplitRollService } from './services/split-roll.service'
import { CharacterModule } from '../../../domains/character/character.module'
import { CharacterSheetModule } from '../../../features/character-sheet/character-sheet.module'
import { InteractionRegistryModule } from '../../interactions/registry/interaction-registry.module'
import { InteractionRegistryService } from '../../interactions/registry/interaction-registry.service'
import { DiceServicesModule } from '../../services/dice/dice-services.module'
import { DiscordIntegrationModule } from '../../application/discord-integration.module'
import { SplitPanelInteractions, SplitPanelButtonHandler, SplitPanelSelectHandler } from './handlers/split-panel.handler'
import { SplitGuideWorker } from './services/split-guide.worker'
import { SplitThreadEvents } from './services/split-thread-events.service'
import { SplitMetadataWorker } from './services/split-metadata.worker'
import { SplitPublicationDelivery } from './services/split-publication-delivery'
import { SplitCleanupWorker } from './services/split-cleanup.worker'

@Module({
  imports: [
    CharacterModule,
    CharacterSheetModule,
    DiceServicesModule,
    DiceRollModule,
    DiscordIntegrationModule,
    InteractionRegistryModule
  ],
  providers: [
    SplitPanelInteractions,
    SplitRollService,
    SplitPanelButtonHandler,
    SplitPanelSelectHandler,
    SplitGuideWorker,
    SplitThreadEvents,
    SplitMetadataWorker,
    SplitPublicationDelivery,
    SplitCleanupWorker
  ],
  exports: [SplitGuideWorker]
})
export class CharacterSheetDiscordFeatureModule implements OnModuleInit {
  constructor(
    private readonly interactionRegistry: InteractionRegistryService,
    private readonly splitButton: SplitPanelButtonHandler,
    private readonly splitSelect: SplitPanelSelectHandler
  ) {}

  onModuleInit(): void {
    this.interactionRegistry.registerHandlers([
      this.splitButton,
      this.splitSelect
    ])
  }
}
