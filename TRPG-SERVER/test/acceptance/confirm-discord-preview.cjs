// Optional browser step of the real-Mongo preview acceptance test. Build trpg-next-app first.
const assert = require('node:assert/strict')
const http = require('node:http')
const { createRequire } = require('node:module')
const { join, resolve } = require('node:path')
const { once } = require('node:events')

async function main() {
  const [api, characterId, requestId, output] = process.argv.slice(2)
  assert.equal(new URL(api).hostname, '127.0.0.1')
  const repo = resolve(__dirname, '../../..')
  const web = join(repo, 'trpg-next-app')
  const webRequire = createRequire(join(web, 'package.json'))
  const { chromium } = createRequire(join(repo, 'tools/sheet-image-worker/package.json'))('playwright-core')

  // Authentication is the fixture. Character data, snapshots, images and approval go to the running Nest test app.
  const previewEndpoint = '/characters/' + characterId + '/discord-sheet/previews'
  let dropNextPreviewResponse = false
  let lostResponses = 0
  const gateway = http.createServer((req, res) => {
    if (req.url === '/users') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: { username: 'Preview owner', discordUserId: 'character-integration-http-user-id' } }))
      return
    }
    const outgoing = http.request(api + req.url, { method: req.method, headers: req.headers }, upstream => {
      if (dropNextPreviewResponse && req.method === 'POST' && req.url === previewEndpoint && upstream.statusCode === 202) {
        dropNextPreviewResponse = false
        lostResponses += 1
        upstream.resume()
        res.destroy()
        return
      }
      res.writeHead(upstream.statusCode, upstream.headers)
      upstream.pipe(res)
    })
    outgoing.on('error', () => { res.writeHead(502); res.end() })
    req.pipe(outgoing)
  })
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  let handle
  const server = http.createServer((req, res) => handle(req, res))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  Object.assign(process.env, { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    SERVER_DOMAIN: 'http://127.0.0.1:' + gateway.address().port, HOST_DOMAIN: origin, DISCORD_APPLICATIONID: 'test' })
  const next = webRequire('next')({ dir: web, dev: false, hostname: '127.0.0.1', port: server.address().port })
  let browser
  try {
    await next.prepare()
    handle = next.getRequestHandler()
    browser = await chromium.launch()
    const context = await browser.newContext({ viewport: { width: 1240, height: 1050 }, locale: 'ja-JP' })
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await context.addCookies([{ name: 'jwt', value: 'local-acceptance-fixture', url: origin }])
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    await page.goto(origin + '/user/character/' + characterId + '/discord-sheet?requestId=' + requestId)
    const preview = page.getByRole('heading', { name: '操作パネル', exact: true, level: 3 }).locator('..')
    await preview.waitFor()
    assert.match(await preview.innerText(), /残り体力 8 \/ 20/)
    assert.doesNotMatch(await preview.innerText(), /能力0/)
    const image = preview.getByRole('img', { name: 'S1 1ページ目' })
    await image.evaluate(img => img.decode())
    assert.ok(await image.evaluate(img => img.naturalWidth === 1200))
    const approve = preview.getByRole('button', { name: 'この内容をDiscordに反映' })
    assert.equal(await approve.isEnabled(), true)
    await preview.screenshot({ path: join(output, 'owner-confirmation.png') })
    await approve.click()
    await page.waitForURL(url => Boolean(url.searchParams.get('applyId')))
    const delivered = 'Discordへの反映を確認しました。'
    await page.getByRole('region', { name: 'S1の反映状況' }).getByText(delivered).waitFor()
    await page.getByText(/公開中のシート画像 S1/).waitFor()
    await page.getByRole('button', { name: 'プレビューを作成' }).click()
    await page.getByRole('img', { name: 'S2 1ページ目' }).waitFor()
    await page.reload()
    await page.getByRole('img', { name: 'S2 1ページ目' }).evaluate(img => img.decode())
    const previous = page.getByRole('region', { name: '別のプレビューの反映状況' })
    await previous.getByText(delivered).waitFor()
    await previous.locator('..').screenshot({ path: join(output, 'next-preview-status.png') })

    const tabARequest = new URL(page.url()).searchParams.get('requestId')
    assert.ok(tabARequest)
    const other = await context.newPage()
    other.setDefaultTimeout(12000)
    await other.goto(origin + '/user/character/' + characterId + '/discord-sheet')
    dropNextPreviewResponse = true
    await other.getByRole('button', { name: 'プレビューを作成' }).click()
    const retry = other.getByRole('button', { name: '同じ要求で再試行' })
    await retry.waitFor()
    assert.equal(lostResponses, 1)
    await other.reload()
    await retry.click()
    await other.getByRole('img', { name: 'S3 1ページ目' }).evaluate(img => img.decode())
    const tabBRequest = new URL(other.url()).searchParams.get('requestId')
    assert.ok(tabBRequest)
    assert.notEqual(tabBRequest, tabARequest)

    await page.reload()
    await page.getByText('このプレビューは失効しました。').waitFor()
    assert.equal(new URL(page.url()).searchParams.get('requestId'), tabARequest)
    assert.equal(await page.getByRole('button', { name: 'この内容をDiscordに反映' }).count(), 0)
    await other.reload()
    await other.getByRole('img', { name: 'S3 1ページ目' }).evaluate(img => img.decode())
    assert.equal(new URL(other.url()).searchParams.get('requestId'), tabBRequest)
  } finally {
    if (browser) await browser.close()
    await next.close()
    server.closeAllConnections()
    gateway.closeAllConnections()
    server.close()
    gateway.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
