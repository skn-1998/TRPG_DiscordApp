import { chromium } from 'playwright-core'
import { renderSheet } from './render.mjs'

process.once('message', async ({ probe, header, document, pdfBytes }) => {
  if (probe) {
    let available = false
    try {
      const browser = await chromium.launch({ timeout: 3000 })
      await browser.close()
      available = true
    } catch { /* プレビューの新規受付だけを保留する。 */ }
    process.send({ available }, () => process.disconnect())
    return
  }
  let response
  try {
    const { pages, diagnostics } = await renderSheet(header, document, undefined, pdfBytes)
    response = { pages, diagnostics }
  } catch (error) {
    const code = ['image-budget-exceeded', 'image-render-timeout'].find(code => String(error.message).includes(code))
    response = { error: code ?? 'image-render-failed' }
  }
  process.send(response, () => process.disconnect())
})
