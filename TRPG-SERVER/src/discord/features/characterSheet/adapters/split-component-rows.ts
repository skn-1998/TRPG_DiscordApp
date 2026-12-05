import type { buildSplitControls } from '@trpg/sheet-projection'
import type { APIActionRowComponent, APIComponentInMessageActionRow } from 'discord.js'

type Rows = Awaited<ReturnType<typeof buildSplitControls>>['rows']

export function splitComponentRows(rows: Rows): APIActionRowComponent<APIComponentInMessageActionRow>[] {
  return rows.map(row => ({ type: 1, components: row.map((item): APIComponentInMessageActionRow => {
    if (item.type === 'link') return { type: 2, style: 5, label: item.label, url: item.url }
    if (item.type === 'button') return { type: 2, style: 2, custom_id: item.customId, label: item.label }
    return { type: 3, custom_id: item.customId, placeholder: item.label, options: item.options }
  }) }))
}
