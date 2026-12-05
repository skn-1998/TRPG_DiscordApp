import { SplitMessageTransport } from './split-message.transport'
import type { GuideBody } from './split-message.transport'

const originalFetch = global.fetch
const http = jest.fn()
beforeEach(() => { http.mockReset(); global.fetch = http })
afterEach(() => { global.fetch = originalFetch })
const body: GuideBody = { embeds: [], components: [], allowed_mentions: { parse: [] } }
const config = { get: () => 'synthetic-test-token' }
const limits = { waitUntil: jest.fn(), observe: jest.fn() }
beforeEach(() => { limits.waitUntil.mockReset().mockResolvedValue(null); limits.observe.mockReset().mockResolvedValue(undefined) })
it('応答喪失時に同じHTTPを再送せずnonceを固定して送信先だけを呼ぶ', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  http.mockRejectedValueOnce(new Error('connection reset'))
  await expect(sender.create('100', 'abc', body)).resolves.toEqual({ state: 'uncertain', attempts: 1, opId: 'abc' })
  expect(http).toHaveBeenCalledTimes(1)
  expect(http.mock.calls[0][0]).toBe('https://discord.com/api/v10/channels/100/messages')
  expect(JSON.parse(http.mock.calls[0][1].body)).toMatchObject({ nonce: 'abc', enforce_nonce: true, allowed_mentions: { parse: [] } })
})
it('2xxでも添付が欠落・逆順・余分・異なるサイズなら画像の反映を確定しない', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  const files = ['S1-1.png', 'S1-2.png'].map(filename => ({ filename, bytes: Buffer.from('png') }))
  const attachments = files.map(({ filename, bytes }, index) => ({ id: String(100 + index), filename, size: bytes.length }))
  for (const actual of [undefined, [], [...attachments].reverse(), [...attachments, attachments[0]], [{ ...attachments[0], size: 2 }, attachments[1]]]) {
    http.mockResolvedValueOnce(new Response(JSON.stringify({ id: '10', channel_id: '1', attachments: actual })))
    expect((await sender.publish('1', '10', 'op', { attachments: [] }, files)).state).toBe('uncertain')
  }
  http.mockResolvedValueOnce(new Response(JSON.stringify({ id: '10', channel_id: '1', attachments })))
  expect((await sender.publish('1', '10', 'op', { attachments: [] }, files)).state).toBe('delivered')
  http.mockResolvedValueOnce(new Response(JSON.stringify({ id: '10', channel_id: '1', attachments })))
  expect((await sender.publish('1', '10', 'shrink', { attachments: [] })).state).toBe('uncertain')
})
it('Discordが添付を埋め込みに移した場合は同じスレッドのCDNで全ページのバイト列を照合する', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  const files = ['S1-1.png', 'S1-2.png'].map(filename => ({ filename, bytes: Buffer.from(filename) }))
  const images = files.map(({ filename }, i) => ({ image: { url: 'https://cdn.discordapp.com/attachments/1/' + (900 + i) + '/' + filename + '?hm=test' } }))
  const publish = () => sender.publish('1', '10', 'op', { attachments: [], embeds: images }, files)
  const reply = (embeds: unknown) => Response.json({ id: '10', channel_id: '1', attachments: [], embeds })
  for (const wrong of [[...images].reverse(), [{ image: { url: images[0].image.url.replace('/1/', '/2/') } }, images[1]],
    [{ image: { url: images[0].image.url.replace('cdn.discordapp.com', 'other.invalid') } }, images[1]]]) {
    http.mockClear().mockResolvedValueOnce(reply(wrong))
    await expect(publish()).resolves.toEqual({ state: 'uncertain' })
    expect(http).toHaveBeenCalledTimes(1)
  }
  http.mockClear().mockResolvedValueOnce(reply(images)).mockResolvedValueOnce(new Response(files[0].bytes))
    .mockResolvedValueOnce(new Response(Buffer.alloc(files[1].bytes.length)))
  await expect(publish()).resolves.toEqual({ state: 'uncertain' })
  http.mockClear().mockResolvedValueOnce(reply(images)).mockResolvedValueOnce(new Response(files[0].bytes))
    .mockResolvedValueOnce(new Response(files[1].bytes))
  await expect(publish()).resolves.toEqual({ state: 'delivered', messageId: '10' })
  expect(http.mock.calls.slice(1).map(([url, options]) => [url, options.headers, options.redirect]))
    .toEqual(images.map(({ image }) => [image.url, undefined, 'error']))
})

it('添付一覧から消えても縮小後の応答に埋め込み画像が残れば除去を確定しない', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  const notice = { description: '画像の公開範囲を変更しています。', footer: { text: 'shrink' } }
  const shrink = () => sender.publish('1', '10', 'shrink', { attachments: [], embeds: [notice] })
  const reply = (embeds: unknown) => Response.json({ id: '10', channel_id: '1', attachments: [], embeds })
  http.mockResolvedValueOnce(reply([{ ...notice, image: { url: 'https://cdn.discordapp.com/attachments/1/900/S1-1.png' } }]))
  await expect(shrink()).resolves.toEqual({ state: 'uncertain' })
  http.mockResolvedValueOnce(reply([notice]))
  await expect(shrink()).resolves.toEqual({ state: 'delivered', messageId: '10' })
})

it('送信が終端に達した新規POSTだけを履歴による欠落確定の候補にする', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  http.mockResolvedValueOnce(new Response('{}', { status: 201 }))
  expect(await sender.create('200', 'op', body)).toEqual({ state: 'uncertain', attempts: 1, opId: 'op', closedPost: true })
  http.mockResolvedValueOnce(new Response('{}', { status: 502 }))
  expect(await sender.create('200', 'op', body)).toEqual({ state: 'uncertain', attempts: 1, opId: 'op' })
  http.mockRejectedValueOnce(new Error('connection lost'))
  expect(await sender.create('200', 'op', body)).toEqual({ state: 'uncertain', attempts: 1, opId: 'op' })
})

it('既知のglobal待機中は別のキャラの初回案内でもHTTP呼び出し0', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  const until = new Date(Date.now() + 5000)
  limits.waitUntil.mockResolvedValue(until)
  expect(await sender.create('200', 'def', body)).toEqual({ state: 'reserved', attempts: 0, opId: 'def', retryAt: until })
  expect(http).not.toHaveBeenCalled()
})

it('共有制限中は既知IDの再照会もDiscordの権限照会も呼ばない', async () => {
  const transport = new SplitMessageTransport(config as never, limits as never)
  limits.waitUntil.mockResolvedValue(new Date(Date.now() + 5000))
  const canEdit = jest.fn().mockResolvedValue(true)
  expect(await transport.inspectKnownMessage('1', '10', canEdit)).toBe('unconfirmed')
  expect(canEdit).not.toHaveBeenCalled()
  expect(http).not.toHaveBeenCalled()
})

it('親の429は共有制限の保存後に引き継ぎ、保存にかかった時間を待機期限に足さない', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  const base = Date.now(), clock = jest.spyOn(Date, 'now').mockReturnValue(base)
  let release!: () => void
  const writing = new Promise<void>(resolve => { release = resolve })
  const order: string[] = []
  limits.observe.mockImplementation(async () => { await writing; order.push('saved') })
  http.mockResolvedValueOnce(Response.json({ global: true, retry_after: 10 }, { status: 429 }))
  try {
    const parent = await sender.prepareParentPost('100')
    const pending = parent.send('roll', '出目 8').then(outcome => { order.push('waiting'); return outcome })
    await new Promise(resolve => setImmediate(resolve))
    expect(limits.observe).toHaveBeenCalledTimes(1)
    expect(order).toEqual([])
    clock.mockReturnValue(base + 3000)
    release()
    expect(await pending).toEqual({ state: 'waiting', retryAt: new Date(base + 10000) })
    expect(order).toEqual(['saved', 'waiting'])
    expect(http).toHaveBeenCalledTimes(1)
  } finally { release(); clock.mockRestore() }
})

it('親への送達成功はbucketの記録を待たずに返す', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  let release!: () => void
  limits.observe.mockReturnValue(new Promise<void>(resolve => { release = resolve }))
  http.mockResolvedValueOnce(Response.json({ channel_id: '100', id: '98' }))
  try {
    const parent = await sender.prepareParentPost('100')
    expect(await parent.send('roll', '出目 8')).toEqual({ state: 'delivered', messageId: '98' })
  } finally { release() }
})

it('共有制限の記録が失敗しても親から明確に拒否された429は同じ出目の待機として返す', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  http.mockResolvedValueOnce(Response.json({ retry_after: 10 }, { status: 429 }))
  limits.observe.mockRejectedValueOnce(new Error('rate-limit storage temporarily unavailable'))
  const parent = await sender.prepareParentPost('100')
  expect(await parent.send('roll', '出目 8')).toEqual({ state: 'waiting', retryAt: expect.any(Date) })
  expect(http).toHaveBeenCalledTimes(1)
})

it('停止PATCHの応答が消えたら同じBot・ID・停止本文・空の公開内容をGETで検証する', async () => {
  const sender = new SplitMessageTransport(config as never, limits as never)
  const clean = { id: '10', channel_id: '1', author: { id: config.get(), bot: true },
    content: 'このキャラクターのDiscord掲載は停止しました。', attachments: [], embeds: [], components: [] }
  for (const change of [{ id: '20' }, { channel_id: '2' }, { author: { id: 'other', bot: true } },
    { content: '' }, { attachments: [{}] }, { components: [{}] }, { embeds: [{}] }]) {
    http.mockResolvedValueOnce(new Response(JSON.stringify({ ...clean, ...change })))
    expect(await sender.inspectStop('1', '10')).toBeUndefined()
  }
  http.mockResolvedValueOnce(new Response(JSON.stringify(clean)))
  expect(await sender.inspectStop('1', '10')).toBe('confirmed')
  http.mockResolvedValueOnce(new Response(JSON.stringify({ code: 10008 }), { status: 404 }))
  expect(await sender.inspectStop('1', '10')).toBe('missing')
  http.mockResolvedValueOnce(new Response(JSON.stringify({ code: 50001 }), { status: 403 }))
  expect(await sender.inspectStop('1', '10')).toBeUndefined()
  expect(http.mock.calls.every(([, options]) => (options.method ?? 'GET') === 'GET')).toBe(true)
})
