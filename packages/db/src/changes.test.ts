import { EMPTY_AUDIT_SNAPSHOT, crawlUrlHash, type BuildInfo } from '@seotools/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from './test'
import type { Database } from './types'
import { createCompany } from './workspace'

const build: BuildInfo = { version: '1.0.0', channel: 'release', commit: 'abc1234' }

/** Two analysed full crawls of one domain, the later with a new finding. */
async function pairOf(db: Database) {
  const created = await createCompany(db, { name: 'Acme', domain: 'acme.com' })
  if (!created.ok) throw new Error('setup failed')
  const ids: string[] = []
  for (const issues of [[], ['title-too-long']]) {
    const crawl = await db.crawls.start({
      domainId: created.domain.id,
      type: 'full',
      trigger: 'manual',
    })
    if (!crawl) throw new Error('crawl did not start')
    const url = 'https://acme.com/'
    await db.crawls.addUrls(crawl.id, [
      { seq: 1, url, urlHash: crawlUrlHash(url), scope: 'internal', source: 'seed', depth: 0 },
    ])
    await db.crawls.recordResult({
      crawlId: crawl.id,
      urlHash: crawlUrlHash(url),
      result: {
        kind: 'page',
        statusCode: 200,
        contentType: 'text/html',
        redirectTo: null,
        title: issues.length ? 'A title far too long' : 'Home',
        metaRobots: null,
        xRobotsTag: null,
        canonical: null,
        responseTimeMs: 1,
        bytes: 1,
        error: null,
        data: null,
      },
    })
    await db.crawls.finish(crawl.id, { status: 'completed' })
    await db.crawls.saveAnalysis({
      crawlId: crawl.id,
      issues: issues.map((issue) => ({ urlHash: crawlUrlHash(url), issue })),
      pages: { issue: 0, warning: 0, opportunity: 0 },
      withType: { issue: 0, warning: 0, opportunity: 0 },
      catalog: 'v1',
      audit: {
        snapshot: EMPTY_AUDIT_SNAPSHOT,
        pages: { audited: 1, excluded: 0, indexable: 1, notIndexable: 0, unknownIndexability: 0 },
        urls: [],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    ids.push(crawl.id)
  }
  return ids[1]!
}

/** A stored figure nobody worked out, to tell whether a page read the stored result. */
async function forge(db: Database, targetId: string) {
  const row = (await db.crawls.changeSummary(targetId))!
  const summary = JSON.parse(row.summary) as { urls: { title: number } }
  summary.urls.title = 999
  await db.crawls.saveChangeSummary({ targetId, key: row.key, summary: JSON.stringify(summary) })
}

afterEach(() => {
  vi.doUnmock('@seotools/core/crawl/issues')
  vi.doUnmock('@seotools/core/crawl/comparison-reasons')
  vi.resetModules()
})

describe('the stored comparison under another version of the code', () => {
  for (const [name, module, constant] of [
    ['issue catalog', '@seotools/core/crawl/issues', 'ISSUE_CATALOG_VERSION'],
    ['explanation', '@seotools/core/crawl/comparison-reasons', 'EXPLANATION_VERSION'],
  ] as const) {
    it(`is not read once the ${name} version changes, even within one build`, async () => {
      const db = await createTestDatabase()
      const targetId = await pairOf(db)
      const changes = await import('./changes')
      const target = (await db.crawls.get(targetId))!
      expect(await changes.storeChangeSummary({ db, target, build })).toBe(true)
      await forge(db, targetId)
      const read = () =>
        changes.compareWithPreviousStored({ db, target, build, exact: true }).then((r) => r.urls)
      expect((await read()).title).toBe(999)

      vi.resetModules()
      vi.doMock(module, async (original) => ({
        ...(await original<Record<string, unknown>>()),
        [constant]: 'another',
      }))
      const bumped = await import('./changes')
      const live = await bumped.compareWithPrevious({ db, target, exact: true })
      expect(live.urls.title).toBe(1)
      expect(await bumped.compareWithPreviousStored({ db, target, build, exact: true })).toEqual(
        live,
      )
      // The code before the change still reads what it stored.
      expect((await read()).title).toBe(999)
      await db.close()
    })
  }
})
