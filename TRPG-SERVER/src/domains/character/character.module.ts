import { Module } from '@nestjs/common'
import { MongooseModule } from '@nestjs/mongoose'
import { CharacterController } from './character.controller'
import { CharacterService } from './character.service'
import { CHARACTER_COLLECTION, CHARACTER_MODEL, CharacterSchema } from './models/character.model'
import { CharacterRepository } from './repositories/character.repository'
import { CharacterPublicationRepository } from './repositories/character-publication.repository'
import { SplitRollRepository } from './repositories/split-roll.repository'
import { DiscordDeliveryLimitRepository } from './repositories/discord-delivery-limit.repository'
import { CharacterPreviewRepository } from './repositories/character-preview.repository'
import { CharacterIdService } from './services/character-id.service'
import { CharacterCreationCoreService } from './services/character-creation-core.service'
import { AuthModule } from '../auth/auth.module'
import { UserModule } from '../user/user.module'
// import { DiscordIntegrationModule } from '../../discord/application/discord-integration.module' // 循環依存回避のため一時削除

@Module({
  imports: [
    MongooseModule.forFeature([{ name: CHARACTER_MODEL, schema: CharacterSchema, collection: CHARACTER_COLLECTION }]),
    AuthModule,
    UserModule
    // forwardRef(() => DiscordIntegrationModule) // 循環依存回避のため一時削除
  ],
  controllers: [CharacterController],
  providers: [CharacterService, CharacterRepository, CharacterPreviewRepository, CharacterPublicationRepository, SplitRollRepository, DiscordDeliveryLimitRepository, CharacterIdService, CharacterCreationCoreService],
  exports: [CharacterService, CharacterRepository, CharacterPreviewRepository, CharacterPublicationRepository, SplitRollRepository, DiscordDeliveryLimitRepository, CharacterIdService, CharacterCreationCoreService]
})
export class CharacterModule {}
