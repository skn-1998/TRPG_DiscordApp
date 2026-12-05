import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { cardImageDocumentSchema } from '@trpg/api-contract'
import { pdfImageDocumentSchema, PDF_LAYOUT_LIMITS } from '@trpg/sheet-engine'
import { paginatePdf } from './pdf-page.mjs'

const origin = 'https://sheet-render.invalid'
const fontRoot = new URL('.', import.meta.resolve('@fontsource-variable/noto-sans-jp/package.json'))
const pdfRoot = new URL('.', import.meta.resolve('pdfjs-dist/package.json'))
const maxPageBytes = 4 * 1024 * 1024
const maxTotalBytes = 20 * 1024 * 1024
let previous = Promise.resolve()

export function checkImageBudget(sizes) {
  if (sizes.length < 1 || sizes.length > 6 || sizes.some(size => !Number.isSafeInteger(size) || size < 1 || size > maxPageBytes) ||
      sizes.reduce((total, size) => total + size, 0) > maxTotalBytes) {
    throw new Error('image-budget-exceeded')
  }
}

// ブラウザ内で動く。行高を実フォントで測り、分割した行を元のページに残さない。
async function paginateCard({ header, doc }) {
  const { cardFrameStyle, cardGridStyle } = await import('/presentation.js')
  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }
  const title = header.characterName + '｜シート'
  const caption = header.caption
  const glyphs = new Set(title + caption + '123456 /' + doc.sections.map(section =>
    section.label + section.rows.map(row => (row.label ?? '') + row.cells.map(cell => cell.label + cell.value).join('')).join('')
  ).join(''))
  await document.fonts.load('600 18px "Noto Sans JP Variable"', Array.from(glyphs).join(''))
  await document.fonts.ready
  const pages = []
  function newPage() {
    if (pages.length >= 6) throw new Error('image-budget-exceeded')
    const page = element('article')
    const top = element('header')
    top.append(element('h1', '', title), element('div', 'caption', caption + '6 / 6'))
    const grid = element('main', doc.valueSize)
    Object.assign(grid.style, cardGridStyle)
    grid.style.gridTemplateColumns = 'repeat(' + doc.columns + ', minmax(0, 1fr))'
    page.append(top, grid)
    document.body.append(page)
    pages.push(page)
    return { page, grid }
  }
  function addCard(grid, label) {
    const card = element('section')
    Object.assign(card.style, cardFrameStyle)
    card.append(element('h2', '', label))
    grid.append(card)
    return card
  }
  let { page, grid } = newPage()
  for (const section of doc.sections) {
    let card = addCard(grid, section.label)
    for (const row of section.rows) {
      const block = element('div', 'row')
      if (row.label) block.append(element('strong', '', row.label))
      const cells = element('div', 'cells')
      for (const cell of row.cells) {
        const group = element('div', 'cell')
        group.append(element('span', 'label', cell.label), element('span', 'value', cell.value))
        cells.append(group)
      }
      block.append(cells)
      card.append(block)
      if (page.offsetHeight <= 1600) continue
      block.remove()
      if (!card.querySelector('.row')) card.remove()
      if (!grid.childElementCount) throw new Error('image-budget-exceeded')
      const next = newPage()
      page = next.page
      grid = next.grid
      card = addCard(grid, section.label)
      card.append(block)
      if (page.offsetHeight > 1600) throw new Error('image-budget-exceeded')
    }
  }
  pages.forEach((page, index) => {
    page.querySelector('.caption').textContent = caption + (index + 1) + ' / ' + pages.length
    if (page.offsetHeight > 1600 || page.scrollWidth > 1200) throw new Error('image-budget-exceeded')
  })
  await Promise.all(Array.from(document.images, img => img.decode()))
  await document.fonts.ready
  document.body.dataset.renderComplete = header.snapshotId
}

async function renderOne(header, input, observe, pdfBytes) {
  const started = performance.now()
  const doc = input.kind === 'pdf' ? pdfImageDocumentSchema.parse(input) : cardImageDocumentSchema.parse(input)
  if (doc.kind === 'pdf' && (!pdfBytes?.length || pdfBytes.length > PDF_LAYOUT_LIMITS.fileBytes)) throw new Error('pdf-asset-unavailable')
  const created = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(header.createdAt))
  header = { ...header, caption: header.layoutName + ' · ' + created + ' JST 作成 · S' + header.snapshotNumber + ' · ' }
  const deadline = started + 30_000
  function remaining() {
    const ms = Math.ceil(deadline - performance.now())
    if (ms <= 0) throw new Error('image-render-timeout')
    return ms
  }
  const browser = await chromium.launch({ timeout: remaining() })
  const timer = setTimeout(() => void browser.close().catch(() => {}), Math.max(0, deadline - performance.now()))
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 1600 }, deviceScaleFactor: 1, serviceWorkers: 'block' })
    await context.route('**/*', async route => {
      const { origin: requested, pathname } = new URL(route.request().url())
      if (requested !== origin) return route.abort()
      if (doc.kind === 'pdf') {
        if (pathname === '/source.pdf') return route.fulfill({ contentType: 'application/pdf', body: pdfBytes })
        if (/^\/pdfjs\/(build\/pdf(?:\.worker)?\.mjs|(?:cmaps|standard_fonts|wasm)\/[\w.-]+)$/.test(pathname)) {
          const url = new URL(pathname.slice('/pdfjs/'.length), pdfRoot)
          const contentType = pathname.endsWith('.mjs') ? 'text/javascript' : pathname.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
          return route.fulfill({ contentType, body: await readFile(url) })
        }
      }
      if (pathname === '/presentation.js') return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('./browser/presentation.js', import.meta.resolve('@trpg/sheet-engine'))) })
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: await readFile(new URL('card-page.html', import.meta.url)) })
      if (pathname === '/font.css') return route.fulfill({ contentType: 'text/css', body: await readFile(new URL('index.css', fontRoot)) })
      if (/^\/files\/noto-sans-jp-[a-z0-9-]+\.woff2$/.test(pathname)) {
        return route.fulfill({ contentType: 'font/woff2', body: await readFile(new URL(pathname.slice(1), fontRoot)) })
      }
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(origin, { timeout: remaining() })
    const diagnostics = await page.evaluate(doc.kind === 'pdf' ? paginatePdf : paginateCard, { header, doc }) ?? []
    await page.waitForFunction(id => document.body.dataset.renderComplete === id, header.snapshotId, { timeout: remaining() })
    const pages = []
    for (const node of await page.locator('article').all()) {
      const bytes = await node.screenshot({ animations: 'disabled', timeout: remaining() })
      if (bytes.readUInt32BE(16) !== 1200 || bytes.readUInt32BE(20) > 1600) throw new Error('image-budget-exceeded')
      pages.push({ bytes, sha256: createHash('sha256').update(bytes).digest('hex') })
      checkImageBudget(pages.map(item => item.bytes.length))
      if (observe) await observe(node)
    }
    remaining()
    return { pages, diagnostics, elapsedMs: Math.round(performance.now() - started) }
  } catch (error) {
    if (performance.now() >= deadline) throw new Error('image-render-timeout')
    throw error
  } finally {
    clearTimeout(timer)
    await browser.close()
  }
}

export function renderSheet(header, doc, observe, pdfBytes) {
  const work = previous.then(() => renderOne(header, doc, observe, pdfBytes))
  previous = work.catch(() => {})
  return work
}
