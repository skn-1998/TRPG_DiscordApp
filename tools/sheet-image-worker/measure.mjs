// G1の合成原稿。各ケースを別コンテナで動かすとmemory.peakにChromiumの子プロセスも入る。
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderSheet } from './render.mjs'

const [scenario, directory] = process.argv.slice(2)
if (!['card', 'six-pages', 'pdf'].includes(scenario) || !directory) throw new Error('measure.mjs card|six-pages|pdf OUTPUT_DIR')
const header = { characterName: 'ルカ', layoutName: '基本の見せ方', snapshotNumber: 7,
  createdAt: '2026-12-05T03:00:00.000Z', snapshotId: 'g1-' + scenario }
const count = scenario === 'six-pages' ? 150 : 50
const values = ['先頭の必読箇所 −2', ...Array.from({ length: count }, (_, i) => '判定' + i), '末尾の必読箇所 12 / 10']
const pdfValues = ['ルカ −2', '末尾の確認値 29']
const doc = scenario === 'pdf'
  ? { kind: 'pdf', overlays: pdfValues.map((text, i) => ({ pageIndex: i === 0 ? 0 : 3, text,
      rect: { x: i === 0 ? 115000 : 300000, y: i === 0 ? 185000 : 700000, width: 580000, height: 43000 },
      appearance: { kind: 'text', fontSizeAtScale1: 14, minFontSizeAtScale1: 10, align: 'left', multiline: false, overflow: 'shrink' } })) }
  : { kind: 'card', columns: 2, valueSize: 'normal', sections: [{ label: '能力値', rows: values.map(value => ({ cells: [{ label: '判定値', value }] })) }] }
const pdf = scenario === 'pdf' ? await readFile(new URL('./fixtures/geometry.pdf', import.meta.url)) : undefined
const text = []
const result = await renderSheet(header, doc, async node => {
  text.push(...await node.locator(scenario === 'pdf' ? '.pdf-value' : '.value').allTextContents())
}, pdf)
assert.deepEqual(text, scenario === 'pdf' ? pdfValues : values)
if (scenario === 'six-pages') assert.equal(result.pages.length, 6)
await mkdir(directory, { recursive: true })
const pages = []
for (const [index, page] of result.pages.entries()) {
  const file = scenario + '-' + (index + 1) + '.png'
  await writeFile(join(directory, file), page.bytes)
  pages.push({ file, width: page.bytes.readUInt32BE(16), height: page.bytes.readUInt32BE(20), bytes: page.bytes.length, sha256: page.sha256 })
}
const peak = await readFile('/sys/fs/cgroup/memory.peak', 'utf8')
  .catch(() => readFile('/sys/fs/cgroup/memory/memory.max_usage_in_bytes', 'utf8'))
  .catch(() => null)
const report = { scenario, elapsedMs: result.elapsedMs, containerPeakBytes: peak ? Number(peak) : null, pages, diagnostics: result.diagnostics }
await writeFile(join(directory, scenario + '.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ scenario, elapsedMs: result.elapsedMs, pages: pages.length, containerPeakBytes: report.containerPeakBytes }))
