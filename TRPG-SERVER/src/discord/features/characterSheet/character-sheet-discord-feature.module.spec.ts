import { MODULE_METADATA } from '@nestjs/common/constants'
import type { InteractionRegistryService } from '../../interactions/registry/interaction-registry.service'
import { CharacterSheetDiscordFeatureModule } from './character-sheet-discord-feature.module'
import { SplitPanelButtonHandler, SplitPanelSelectHandler } from './handlers/split-panel.handler'
import { HubRefreshWorker } from './services/hub-refresh.worker'
import { HubThreadEventListener } from './services/hub-thread-event.listener'

it('分離表示の操作だけを登録し、旧ハブの自動更新・作成時リスナーを起動しない', () => {
  const registry = { registerHandlers: jest.fn() }
  const button = {} as SplitPanelButtonHandler, select = {} as SplitPanelSelectHandler
  const feature = new CharacterSheetDiscordFeatureModule(registry as unknown as InteractionRegistryService, button, select)
  feature.onModuleInit()
  expect(registry.registerHandlers).toHaveBeenCalledWith([button, select])
  const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CharacterSheetDiscordFeatureModule)
  expect(providers).not.toContain(HubRefreshWorker)
  expect(providers).not.toContain(HubThreadEventListener)
})
