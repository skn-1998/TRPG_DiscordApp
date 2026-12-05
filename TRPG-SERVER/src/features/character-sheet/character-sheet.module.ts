import { Module } from '@nestjs/common'
import { SplitMessageTransport } from '../../discord/features/characterSheet/adapters/split-message.transport'
import { DiscordIntegrationModule } from '../../discord/application/discord-integration.module'
import { RebindTargetService } from './services/rebind-target.service'
import { AuthTokenModule } from '../../domains/auth/token/auth-token.module'
import { CharacterModule } from '../../domains/character/character.module'
import { CharacterSheetTemplateModule } from '../../domains/character-sheet-template/character-sheet-template.module'
import { DiceRollModule } from '../../domains/dice-roll/dice-roll.module'
import { CharacterInstantiationService } from './services/character-instantiation.service'
import { CharacterSheetOperationService } from './services/character-sheet-operation.service'
import { SheetMaterializerService } from './services/sheet-materializer.service'
import { DiscordSheetController } from './discord-sheet.controller'
import { DiscordSheetDraftService } from './services/discord-sheet-draft.service'
import { PreviewInputService } from './services/preview-input.service'
import { DiscordSheetApplyService } from './services/discord-sheet-apply.service'
import { PreviewRenderService } from './services/preview-render.service'
import {
  CHARACTER_INSTANTIATION_USE_CASE,
  CHARACTER_SHEET_OPERATION_USE_CASE,
  CharacterSheetController
} from './character-sheet.controller'

@Module({
  imports: [AuthTokenModule, CharacterModule, CharacterSheetTemplateModule, DiceRollModule, DiscordIntegrationModule],
  controllers: [CharacterSheetController, DiscordSheetController],
  providers: [
    DiscordSheetDraftService,
    SplitMessageTransport,
    RebindTargetService,
    PreviewInputService,
    DiscordSheetApplyService,
    PreviewRenderService,
    CharacterInstantiationService,
    SheetMaterializerService,
    CharacterSheetOperationService,
    { provide: CHARACTER_INSTANTIATION_USE_CASE, useExisting: CharacterInstantiationService },
    { provide: CHARACTER_SHEET_OPERATION_USE_CASE, useExisting: CharacterSheetOperationService }
  ],
  exports: [SplitMessageTransport, CharacterInstantiationService, SheetMaterializerService, CharacterSheetOperationService, PreviewInputService, PreviewRenderService, RebindTargetService]
})
export class CharacterSheetModule {}
