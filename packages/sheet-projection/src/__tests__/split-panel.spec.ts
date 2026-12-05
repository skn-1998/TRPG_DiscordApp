import { selectSplitPanelActions, type ProjectionPaletteEntry } from '..'

const roll = (key: string, uid = key): ProjectionPaletteEntry => ({
  key, fieldRef: { uid }, kind: 'roll', group: 'battle', label: '同じ表示名', notation: '1d6'
})
const entries: ProjectionPaletteEntry[] = [
  roll('image-only'), ...Array.from({ length: 6 }, (_, i) => roll(String(i))),
  { key: 'hp', fieldRef: { uid: 'hp' }, kind: 'resource', group: 'battle', label: 'HP', deltas: [1] }
]
const ref = ({ key, fieldRef }: ProjectionPaletteEntry) => ({ key, fieldRef })
const allowed = [entries[7], ...entries.slice(1, 7).reverse()].map(ref)

describe('splitのパネルに許可した操作', () => {
  it.each([undefined, null])('既定の常設はパネル設定順の先頭5判定で、6件目も詳細操作に残す', pins => {
    const panel = selectSplitPanelActions(entries, allowed, pins)
    expect(panel.actions.map(x => x.key)).toEqual(['hp', '5', '4', '3', '2', '1', '0'])
    expect(panel.pinned.map(x => x.key)).toEqual(['5', '4', '3', '2', '1'])
  })
  it('明示した空は常設0。並替指定後に行やUIDが変わっても別の同名判定で補充しない', () => {
    expect(selectSplitPanelActions(entries, allowed, []).pinned).toEqual([])
    const changed = entries.map(x => x.key === '4' ? roll('4', 'different-uid') : x)
    const pins = ['2', '0', '4', '1', '5'].map(key => ref(entries.find(x => x.key === key)!))
    const panel = selectSplitPanelActions(changed, allowed, pins)
    expect(panel.pinned.map(x => x.key)).toEqual(['2', '0', '1', '5'])
    expect(panel.actions.some(x => x.key === '4')).toBe(false)
    expect(selectSplitPanelActions(entries, [{ key: '5', fieldRef: { uid: '5', rowId: 'other' } }], null).actions).toEqual([])
  })
  it('対象外判定とresourceは明示指定しても常設に出ない', () => {
    expect(selectSplitPanelActions(entries, allowed, [ref(entries[0]), ref(entries[7])]).pinned).toEqual([])
  })
})
