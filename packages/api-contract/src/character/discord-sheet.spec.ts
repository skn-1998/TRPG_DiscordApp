import { discordSheetDraftSchema } from './discord-sheet'

describe('Discord掲載の下書き', () => {
  const refs = Array.from({ length: 513 }, (_, i) => ({ key: String(i), fieldRef: { uid: 'moves', rowId: String(i) } }))
  const images = refs.map(ref => ({ ...ref.fieldRef, columnUid: 'name' }))
  const draft = { layoutId: 'card', imageOutputRefs: images.slice(0, 512), panelPaletteRefs: refs.slice(0, 512) }
  it('画像・パネル各512件と常設5件を許し、未指定・nullと明示的な空を区別する', () => {
    for (const selection of [{}, { pinnedRollRefs: null }, { pinnedRollRefs: [] }, { pinnedRollRefs: refs.slice(0, 5).reverse() }]) {
      expect(discordSheetDraftSchema.parse({ ...draft, ...selection })).toEqual({ ...draft, ...selection })
    }
  })
  it.each([
    { imageOutputRefs: images }, { panelPaletteRefs: refs }, { pinnedRollRefs: refs.slice(0, 6) },
    { imageOutputRefs: [images[0], images[0]] }, { panelPaletteRefs: [refs[0], refs[0]] },
    { pinnedRollRefs: [refs[0], refs[0]] }, { pinnedRollRefs: [refs[512]] },
    { pinnedRollRefs: [{ ...refs[0], fieldRef: refs[1].fieldRef }] }
  ])('上限超過・重複・対象外の常設参照を拒否する %#', (patch) => {
    expect(discordSheetDraftSchema.safeParse({ ...draft, ...patch }).success).toBe(false)
  })
})
