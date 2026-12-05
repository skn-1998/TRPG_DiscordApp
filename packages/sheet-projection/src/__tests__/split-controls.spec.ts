import { buildSplitControls, SplitCustomId, type ProjectionPaletteEntry } from '..'

const palette: ProjectionPaletteEntry[] = Array.from({ length: 21 }, (_, i) => ({
  key: String(i), fieldRef: { uid: '技', rowId: String(i) }, kind: 'roll', group: '戦闘', label: '判定' + i, notation: '1d6'
}))
palette.push({ key: 'hp', fieldRef: { uid: 'hp' }, kind: 'resource', group: '戦闘', label: 'HP', deltas: [-1, 1] })
const input = {
  publicationKey: 'aB_-0123456789abcdefgh', generation: 7, palette,
  panelRefs: palette.slice(1), viewUrl: 'https://discord.com/channels/1/2/3'
}

it('常設・グループ・導線の3行で、承認済みの操作だけを表示する', async () => {
  const controls = await buildSplitControls(input)
  expect(controls.rows.map(row => row.map(item => item.label))).toEqual([
    ['判定1', '判定2', '判定3', '判定4', '判定5'], ['グループを選択'], ['シート画像へ', '画像を更新', '表示設定']
  ])
  const first = controls.rows[0][0]
  if (first.type !== 'button') throw new Error('missing roll')
  const id = SplitCustomId.parse(first.customId)!
  expect(id).toMatchObject({ publicationKey: input.publicationKey, generation: 7, kind: 'r', page: 1 })
  expect(controls.targets.get(id.actionKey)).toMatchObject({ key: '1', fieldRef: { uid: '技', rowId: '1' } })
  expect([...controls.targets.values()].some(t => 'key' in t && t.key === '0')).toBe(false)
  const group = controls.rows[1][0]
  if (group.type !== 'select') throw new Error('missing group')
  const groupKey = group.options[0].value
  expect(controls.groupPage(groupKey, 1, false).actions).toHaveLength(20)
  expect(controls.groupPage(groupKey, 2, false).actions).toHaveLength(0)
  expect(controls.groupPage(groupKey, 2, true).actions.map(x => x.label)).toEqual(['HP -1', 'HP +1'])
  expect(controls.groupPage(groupKey, 1, true).next).toBeDefined()
  expect(controls.groupPage(groupKey, 2, true).previous).toBeDefined()
})

it('画像未投稿・明示的な常設0・空のグループでは存在する導線だけを出す', async () => {
  const controls = await buildSplitControls({ ...input, panelRefs: [], pinnedRefs: [], viewUrl: undefined })
  expect(controls.rows.map(row => row.map(item => item.label))).toEqual([['画像を更新', '表示設定']])
})

it('異なる操作に同じ短縮キーが割り当てられたらパネルの生成を拒否する', async () => {
  await expect(buildSplitControls(input, async () => '0123456789ab')).rejects.toThrow('action-key-collision')
})
