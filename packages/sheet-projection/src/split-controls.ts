import {
  DISCORD_BUTTON_LABEL_MAX_LENGTH, DISCORD_SELECT_LABEL_MAX_LENGTH, GROUP_BROWSER_PAGE_SIZE,
  GROUP_SELECT_MORE_VALUE, PANEL_ACTIONS_PER_PAGE
} from './constants'
import { canonicalizeResourceDelta } from './custom-id'
import { SplitCustomId, splitControlKinds as kinds, type SplitControlId } from './split-custom-id'
import { selectSplitPanelActions } from './split-panel'
import type { DiscordSelectOptionModel, ProjectionPaletteEntry } from './types'

type PaletteRef = Pick<ProjectionPaletteEntry, 'key' | 'fieldRef'>
type Target = ({ kind: 'roll' } & PaletteRef) | ({ kind: 'delta'; delta: number } & PaletteRef) | { kind: 'group'; name: string }
type Button = { type: 'button'; label: string; customId: string }
type Select = { type: 'select'; label: string; customId: string; options: DiscordSelectOptionModel[] }
type Link = { type: 'link'; label: string; url: string }

interface SplitControlsInput {
  publicationKey: string
  generation: number
  palette: readonly ProjectionPaletteEntry[]
  panelRefs: readonly PaletteRef[]
  pinnedRefs?: readonly PaletteRef[] | null
  viewUrl?: string
}

async function shortKey(identity: string): Promise<string> {
  const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)))
  return btoa(String.fromCharCode(...bytes.slice(0, 9))).replace(/\+/g, '-').replace(/\//g, '_')
}

// ナビゲーション自体はパレット項目を参照しない。操作種別で識別する。
const navigationKey = '000000000000'

export async function buildSplitControls(input: SplitControlsInput, digest = shortKey) {
  const selected = selectSplitPanelActions(input.palette, input.panelRefs, input.pinnedRefs)
  const targets = new Map<string, Target>()
  const groups = new Map<string, { id: string; actions: { button: Button; ownerOnly: boolean }[] }>()
  const rollButtons = new Map<string, Button>()

  async function register(target: Target) {
    const identity = target.kind === 'group'
      ? ['group', target.name]
      : [target.kind, target.key, target.fieldRef.uid, target.fieldRef.rowId ?? null, target.kind === 'delta' ? target.delta : null]
    const key = await digest(JSON.stringify(identity))
    if (targets.has(key)) throw new Error('action-key-collision')
    targets.set(key, target)
    return key
  }
  function customId(kind: SplitControlId['kind'], actionKey = navigationKey, page = 1) {
    const id = SplitCustomId.create({ publicationKey: input.publicationKey, generation: input.generation, kind, actionKey, page })
    if (!id) throw new Error('invalid-split-control')
    return id
  }
  function button(label: string, kind: SplitControlId['kind'], key?: string, page?: number): Button {
    return { type: 'button', label: label.slice(0, DISCORD_BUTTON_LABEL_MAX_LENGTH), customId: customId(kind, key, page) }
  }
  for (const entry of selected.actions) {
    const name = entry.group.trim() || 'その他'
    let group = groups.get(name)
    if (!group) {
      group = { id: await register({ kind: 'group', name }), actions: [] }
      groups.set(name, group)
    }
    const ref = { key: entry.key, fieldRef: entry.fieldRef }
    const label = entry.label.trim() || entry.key
    if (entry.kind === 'roll') {
      const action = button(label, kinds.roll, await register({ kind: 'roll', ...ref }))
      group.actions.push({ button: action, ownerOnly: false })
      rollButtons.set(entry.key, action)
    } else {
      for (const delta of new Set(entry.deltas)) {
        if (canonicalizeResourceDelta(delta) === null) continue
        const suffix = ' ' + (delta >= 0 ? '+' : '') + delta
        const action = button(label.slice(0, DISCORD_BUTTON_LABEL_MAX_LENGTH - suffix.length) + suffix,
          kinds.resourceDelta, await register({ kind: 'delta', ...ref, delta }))
        group.actions.push({ button: action, ownerOnly: true })
      }
    }
  }
  const options = Array.from(groups, ([name, group]) => ({ label: name.slice(0, DISCORD_SELECT_LABEL_MAX_LENGTH), value: group.id }))
  function groupBrowser(page: number): Select {
    const start = (page - 1) * GROUP_BROWSER_PAGE_SIZE
    const visible = options.slice(start, start + GROUP_BROWSER_PAGE_SIZE)
    if (start + GROUP_BROWSER_PAGE_SIZE < options.length) visible.push({ label: 'その他…', value: GROUP_SELECT_MORE_VALUE })
    return { type: 'select', label: 'グループを選択', customId: customId(page === 1 ? kinds.groupSelect : kinds.groupBrowser, navigationKey, page), options: visible }
  }
  function groupPage(groupId: string, page: number, canMutate: boolean) {
    const target = targets.get(groupId)
    const available = target?.kind === 'group' ? groups.get(target.name)?.actions ?? [] : []
    const actions = available.filter(entry => canMutate || !entry.ownerOnly).map(entry => entry.button)
    const offset = (page - 1) * PANEL_ACTIONS_PER_PAGE
    return {
      actions: actions.slice(offset, offset + PANEL_ACTIONS_PER_PAGE),
      previous: page > 1 && offset < actions.length ? button('前へ', kinds.groupPage, groupId, page - 1) : undefined,
      next: offset + PANEL_ACTIONS_PER_PAGE < actions.length ? button('次へ', kinds.groupPage, groupId, page + 1) : undefined
    }
  }
  const rows: (Button | Select | Link)[][] = []
  if (selected.pinned.length) rows.push(selected.pinned.map(entry => rollButtons.get(entry.key)!))
  if (groups.size) rows.push([groupBrowser(1)])
  const navigation: (Link | Button)[] = []
  if (input.viewUrl) navigation.push({ type: 'link', label: 'シート画像へ', url: input.viewUrl })
  navigation.push(button('画像を更新', kinds.updateImage), button('表示設定', kinds.settings))
  rows.push(navigation)
  return { rows, targets, groupPage, groupBrowser }
}
