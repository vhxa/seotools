import { describe, expect, it } from 'vitest'
import { captureCrawlFile } from './files'

const robots = (body: Buffer) =>
  captureCrawlFile({
    request: { url: 'https://example.com/robots.txt', kind: 'robots' },
    outcome: {
      statusCode: 200,
      headers: { 'content-type': 'text/plain; charset=windows-1252' },
      body,
      truncated: false,
      bytes: body.length,
      responseTimeMs: 1,
    },
    via: 'crawl',
    fetchedAt: new Date('2026-11-30T12:00:00Z'),
  })

describe('captureCrawlFile', () => {
  it('reads a byte order mark before the header charset and says so', () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('User-agent: *\nDisallow: /café', 'utf8'),
    ])
    const file = robots(bytes)
    expect(file.body).toBe('User-agent: *\nDisallow: /café')
    expect(file.data).toEqual({ bom: true })
  })

  it('marks nothing when the bytes have no byte order mark', () => {
    const file = robots(Buffer.from('User-agent: *\nDisallow: /caf\xe9', 'latin1'))
    expect(file.body).toBe('User-agent: *\nDisallow: /café')
    expect(file.data).toBeNull()
  })
})
