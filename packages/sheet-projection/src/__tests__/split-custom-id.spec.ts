import { SplitCustomId } from '..'

const input = {
  publicationKey: 'aB_-0123456789abcdefgh', generation: 36, kind: 'r' as const, actionKey: 'A1_3-56789bc', page: 1
}
const encoded = 'ds2:aB_-0123456789abcdefgh:00000010:r:A1_3-56789bc:0001'

describe('分離型のDiscord操作ID', () => {
  it('生成・ディスパッチ・復号が同じ固定幅の形式を使う', () => {
    expect(SplitCustomId.create(input)).toBe(encoded)
    expect(SplitCustomId.parse(encoded)).toEqual(input)
    expect(encoded.length).toBeLessThanOrEqual(100)
    for (const kind of ['r', 'd', 'g', 'p', 'b', 'u', 's'] as const) {
      const largest = { ...input, kind, generation: 36 ** 8 - 1, page: 36 ** 4 - 1 }
      const id = SplitCustomId.create(largest)!
      expect(SplitCustomId.pattern.test(id)).toBe(true)
      expect(SplitCustomId.parse(id)).toEqual(largest)
    }
  })
  it.each([
    'roll_123_abc', encoded.replace(':r:', ':x:'), encoded.replace('0001', '0001!'),
    encoded.slice(0, -4) + '0000', encoded.slice(0, -1), encoded + '0', encoded + '\n',
    encoded.replace('aB_', '日本語'), encoded.replace('A1_', 'A1:'), encoded.replace('00000010', '0000001A')
  ])('不正なIDをルーター・パーサーの両方で拒否する (%j)', id => {
    expect(SplitCustomId.pattern.test(id)).toBe(false)
    expect(SplitCustomId.parse(id)).toBeNull()
  })
  it.each([
    { page: 0 }, { page: 1.2 }, { page: 36 ** 4 }, { generation: -1 },
    { generation: NaN }, { generation: 36 ** 8 }, { publicationKey: '' }, { actionKey: 'a'.repeat(13) }
  ])('表現不能な値を発行しない (%j)', patch => {
    expect(SplitCustomId.create({ ...input, ...patch })).toBeNull()
  })
})
