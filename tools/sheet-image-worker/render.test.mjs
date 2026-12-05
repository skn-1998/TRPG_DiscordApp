import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { renderSheet, checkImageBudget } from './render.mjs'

const header = {
  characterName: 'ルカ', layoutName: '基本の見せ方', snapshotNumber: 7,
  createdAt: '2026-12-05T03:00:00.000Z', snapshotId: '5c4936af-fba6-4798-9593-81d0cb8834c3'
}
const row = value => ({ cells: [{ label: '判定値', value }] })
const card = rows => ({ kind: 'card', columns: 2, valueSize: 'normal', sections: [{ label: '能力値', rows }] })

test('日本語のカードを行単位で複数ページに分割し、全PNGに版・日時・ページを含める', async () => {
  const values = ['先頭の必読箇所 −2', ...Array.from({ length: 50 }, (_, i) => '判定' + i), '末尾の必読箇所 12 / 10']
  const rendered = [], captions = []
  const result = await renderSheet(header, card(values.map(row)), async node => {
    rendered.push(...await node.locator('.value').allTextContents())
    captions.push(await node.locator('.caption').innerText())
  })
  assert.ok(result.pages.length > 1 && result.pages.length <= 6)
  assert.deepEqual(rendered, values)
  for (const [index, page] of result.pages.entries()) {
    assert.equal(page.bytes.readUInt32BE(16), 1200)
    assert.ok(page.bytes.readUInt32BE(20) <= 1600)
    assert.equal(page.sha256, createHash('sha256').update(page.bytes).digest('hex'))
    assert.ok(captions[index].includes('S7') && captions[index].includes('2026/12/05 12:00 JST') && captions[index].includes((index + 1) + ' / '))
  }
})

test('巨大な単一行や7ページ目を切り捨てず部分成功0で終了する', async () => {
  await assert.rejects(renderSheet(header, card([row('高い行\n'.repeat(200))])), /image-budget-exceeded/)
  await assert.rejects(renderSheet(header, card(Array.from({ length: 400 }, () => row('行')))), /image-budget-exceeded/)
})

test('枚数・各PNG・合計byteの上限ちょうどは有効', () => {
  const mib = 1024 * 1024
  checkImageBudget([4, 4, 4, 4, 3, 1].map(size => size * mib))
  for (const sizes of [[1, 1, 1, 1, 1, 1, 1], [4 * mib + 1], [4*mib,4*mib,4*mib,4*mib,4*mib,1]]) {
    assert.throws(() => checkImageBudget(sizes), /image-budget-exceeded/)
  }
})

test('既存の回転・CropBox付きPDFに、選択済みの文字だけを載せて原ページ順にPNG化する', async () => {
  const pdf = await readFile(new URL('./fixtures/geometry.pdf', import.meta.url))
  const first = { pageIndex: 0, text: 'ルカ −2',
    rect: { x: 115000, y: 185000, width: 580000, height: 43000 },
    appearance: { kind: 'text', fontSizeAtScale1: 14, minFontSizeAtScale1: 10, align: 'left', multiline: false, overflow: 'shrink' } }
  const second = { ...first, text: '後から置いた枠', rect: { ...first.rect, y: 190000 } }
  const document = { kind: 'pdf', overlays: [first, second] }
  const sources = [], values = []
  const result = await renderSheet(header, document, async node => {
    sources.push(Number(await node.locator('canvas').getAttribute('data-source-page')))
    values.push(...await node.locator('.pdf-value').allTextContents())
  }, pdf)
  assert.deepEqual([...new Set(sources)], [1, 2, 3, 4])
  assert.deepEqual([...sources].sort((a,b) => a-b), sources)
  // WebのPdfSheetViewと同じく、重なる枠は後から配置したものを手前に描く。
  assert.deepEqual(values, ['ルカ −2', '後から置いた枠'])
  for (const page of result.pages) {
    assert.equal(page.bytes.subarray(1, 4).toString(), 'PNG')
    assert.equal(page.bytes.readUInt32BE(16), 1200)
    assert.ok(page.bytes.readUInt32BE(20) <= 1600)
  }
})

test('フォント・PDF canvas・末尾の重ね文字を個別に保留しても、確認済みの全ページがそろって初めて撮影する', async t => {
  const pdf = await readFile(new URL('./fixtures/geometry.pdf', import.meta.url))
  const overlays = ['先頭 17', '末尾 29'].map((text, i) => ({
    text, pageIndex: i * 3, rect: { x: 115000, y: 185000, width: 580000, height: 43000 },
    appearance: { kind: 'text', fontSizeAtScale1: 14, minFontSizeAtScale1: 10, align: 'left', multiline: false, overflow: 'shrink' }
  }))
  const doc = { kind: 'pdf', overlays }
  const expected = await renderSheet(header, doc, undefined, pdf)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1200, height: 1600 }, deviceScaleFactor: 1, serviceWorkers: 'block' })
  const page = await context.newPage()
  t.mock.method(chromium, 'launch', async () => browser)
  t.mock.method(browser, 'newContext', async () => context)
  t.mock.method(context, 'newPage', async () => page)
  const checkpoints = [], captured = []
  await page.route('**/__hold/*', async route => {
    const stage = new URL(route.request().url()).pathname.split('/').pop()
    // append は同期処理なので、その中の同期XHRでは呼出し元のDOM観測値を使う。
    const observation = stage === 'overlay' ? route.request().postDataJSON() : await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return window.readCheckpoint()
    })
    checkpoints.push({ stage, ...observation, captured: captured.length })
    await route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
  })
  await page.addInitScript(() => {
    window.readCheckpoint = () => ({
      ready: document.body.dataset.renderComplete ?? null, canvases: document.querySelectorAll('article canvas').length,
      values: Array.from(document.querySelectorAll('.pdf-value'), node => node.textContent)
    })
    const load = document.fonts.load.bind(document.fonts)
    document.fonts.load = async (...args) => {
      const fonts = await load(...args)
      await fetch('/__hold/font')
      return fonts
    }
    const frame = window.requestAnimationFrame.bind(window)
    let held = false
    window.requestAnimationFrame = callback => frame(async timestamp => {
      if (!held && document.querySelector('article canvas')) {
        held = true
        await fetch('/__hold/canvas')
      }
      callback(timestamp)
    })
    const append = Element.prototype.append
    Element.prototype.append = function (...nodes) {
      if (nodes.some(node => node.className === 'pdf-value' && node.textContent === '末尾 29')) {
        const request = new XMLHttpRequest()
        request.open('POST', '/__hold/overlay', false)
        request.send(JSON.stringify(window.readCheckpoint()))
      }
      return append.apply(this, nodes)
    }
  })
  const result = await renderSheet(header, doc, async article => {
    assert.equal(await article.evaluate(node => node.ownerDocument.body.dataset.renderComplete), header.snapshotId)
    captured.push(await article.locator('.pdf-value').allTextContents())
  }, pdf)
  assert.deepEqual(checkpoints.map(point => [point.stage, point.ready, point.values, point.captured]), [
    ['font', null, [], 0], ['canvas', null, [], 0], ['overlay', null, ['先頭 17'], 0]
  ])
  assert.equal(checkpoints[0].canvases, 0)
  assert.equal(checkpoints[1].canvases, 1)
  assert.deepEqual(captured.flat(), ['先頭 17', '末尾 29'])
  assert.deepEqual(result.pages.map(page => page.sha256), expected.pages.map(page => page.sha256))
})
