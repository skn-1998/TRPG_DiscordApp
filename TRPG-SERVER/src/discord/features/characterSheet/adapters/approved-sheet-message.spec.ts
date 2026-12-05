import { SplitMessageTransport } from './split-message.transport'

it('承認済みPNGの順序とbyte列を保ち、既知の投稿IDへのPATCHで添付を置換する', async () => {
  const limits = { waitUntil: jest.fn().mockResolvedValue(null), observe: jest.fn() }
  const adapter = new SplitMessageTransport({ get: () => 'test' } as never, limits as never)
  const raw = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: '17', channel_id: '10',
    attachments: [{ id: '101', filename: 'S3-1.png', size: 5 }, { id: '102', filename: 'S3-2.png', size: 5 }] })))
  try {
    const pages = [Buffer.from([137, 80, 78, 71, 7]), Buffer.from([137, 80, 78, 71, 8])]
    const files = pages.map((bytes, i) => ({ filename: 'S3-' + (i + 1) + '.png', bytes }))
    const result = await adapter.publish('10', '17', 'attempt1', { content: 'S3', allowed_mentions: { parse: [] } }, files)
    expect(result).toMatchObject({ state: 'delivered', messageId: '17' })
    const [url, options] = raw.mock.calls[0]
    expect([url, options?.method]).toEqual(['https://discord.com/api/v10/channels/10/messages/17', 'PATCH'])
    const multipart = options!.body as FormData
    expect(JSON.parse(String(multipart.get('payload_json'))).attachments).toEqual([{ id: 0, filename: 'S3-1.png' }, { id: 1, filename: 'S3-2.png' }])
    for (const [i, expected] of pages.entries()) {
      const file = multipart.get('files[' + i + ']') as Blob
      expect(Buffer.from(await file.arrayBuffer())).toEqual(expected)
    }
  } finally { raw.mockRestore() }
})
