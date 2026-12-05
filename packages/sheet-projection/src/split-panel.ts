import { BUTTONS_PER_ROW } from './constants'
import type { ProjectionPaletteEntry } from './types'

type PaletteRef = Pick<ProjectionPaletteEntry, 'key' | 'fieldRef'>
type Roll = Extract<ProjectionPaletteEntry, { kind: 'roll' }>

function resolveRefs(refs: readonly PaletteRef[], palette: ReadonlyMap<string, ProjectionPaletteEntry>) {
  return refs.flatMap(ref => {
    const entry = palette.get(ref.key)
    return entry && entry.fieldRef.uid === ref.fieldRef.uid && entry.fieldRef.rowId === ref.fieldRef.rowId ? [entry] : []
  })
}

export function selectSplitPanelActions(
  palette: readonly ProjectionPaletteEntry[],
  panelRefs: readonly PaletteRef[],
  pinnedRefs?: readonly PaletteRef[] | null
) {
  const actions = resolveRefs(panelRefs, new Map(palette.map(entry => [entry.key, entry])))
  const candidates = pinnedRefs == null ? actions : resolveRefs(pinnedRefs, new Map(actions.map(entry => [entry.key, entry])))
  const pinned = candidates.filter((entry): entry is Roll => entry.kind === 'roll').slice(0, BUTTONS_PER_ROW)
  return { actions, pinned }
}
