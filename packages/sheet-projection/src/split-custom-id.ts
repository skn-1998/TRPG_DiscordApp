export const splitControlKinds = {
  roll: 'r',
  resourceDelta: 'd',
  groupSelect: 'g',
  groupPage: 'p',
  groupBrowser: 'b',
  updateImage: 'u',
  settings: 's'
} as const

type SplitControlKind = typeof splitControlKinds[keyof typeof splitControlKinds]
export interface SplitControlId {
  publicationKey: string
  generation: number
  kind: SplitControlKind
  actionKey: string
  page: number
}

const allowedKinds = Object.values(splitControlKinds).join('')
const pattern = new RegExp(
  '^ds2:([A-Za-z0-9_-]{22}):([0-9a-z]{8}):([' + allowedKinds + ']):([A-Za-z0-9_-]{12}):((?!0000)[0-9a-z]{4})$'
)

export const SplitCustomId = {
  pattern,
  create({ publicationKey, generation, kind, actionKey, page }: SplitControlId): string | null {
    if (!Number.isSafeInteger(generation) || generation < 0 || !Number.isSafeInteger(page) || page < 1) return null
    const encoded = ['ds2', publicationKey, generation.toString(36).padStart(8, '0'), kind, actionKey, page.toString(36).padStart(4, '0')].join(':')
    return pattern.test(encoded) ? encoded : null
  },
  parse(id: string): SplitControlId | null {
    const match = pattern.exec(id)
    if (!match) return null
    return {
      publicationKey: match[1],
      generation: parseInt(match[2], 36),
      kind: match[3] as SplitControlKind,
      actionKey: match[4],
      page: parseInt(match[5], 36)
    }
  }
}
