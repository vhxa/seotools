import { snapshotCrawlDiscovery } from '@seotools/core/crawl/discovery'
import {
  crawlUrlHash,
  DEFAULT_CRAWL_SETTINGS,
  EMPTY_AUDIT_SNAPSHOT,
  ISSUE_CATALOG_VERSION,
  searchConsoleBaseHash,
  searchConsoleSyncJobId,
} from '@seotools/core'
import {
  createCompany,
  searchConsoleRunKey,
  type Crawl,
  type CrawlUrlAudit,
  type Database,
} from '@seotools/db'
import { createTestDatabase } from '@seotools/db/test'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  absenceCoverage,
  dailyTrend,
  searchConsoleChecks,
  urlSearchConsole,
} from './search-console-checks'

const host = 'example.test'
const origin = `https://${host}`
const metrics = { clicks: 4, impressions: 12, ctr: 1 / 3, position: 2 }
const metricsPage = (path: string) => {
  const url = origin + path
  return { ...metrics, url, urlHash: crawlUrlHash(url), baseHash: searchConsoleBaseHash(url)! }
}
const auditRow = (path: string, fields: Partial<CrawlUrlAudit> = {}): CrawlUrlAudit => ({
  urlHash: crawlUrlHash(origin + path),
  participation: 'audited',
  participationRule: null,
  intent: 'indexable',
  intentRule: null,
  conditions: {},
  indexability: 'indexable',
  blockers: [],
  ...fields,
})

let db: Database
let crawl: Crawl
let domainId: string
const time = new Date('2026-03-20T13:00:00Z')
const property = 'sc-domain:example.test'
const workerId = 'worker'
const id = 'snapshot'
beforeEach(async () => {
  db = await createTestDatabase()
  const company = await createCompany(db, { name: 'Search', domain: host })
  if (!company.ok) throw new Error('test domain')
  domainId = company.domain.id
  await db.crawls.saveSettings(domainId, {
    ...DEFAULT_CRAWL_SETTINGS,
    ignoredParameters: ['track'],
  })
  const started = (await db.crawls.start({ domainId, type: 'full', trigger: 'manual' }))!
  const pages = [
    '/risk',
    '/not-indexed',
    '/orphan',
    '/unknown',
    '/no-response',
    '/ignored',
    '/no-data',
  ]
  await db.crawls.addUrls(
    started.id,
    pages.map((path, seq) => ({
      url: origin + path,
      urlHash: crawlUrlHash(origin + path),
      scope: 'internal',
      source: 'seed',
      depth: 0,
      seq,
    })),
  )
  for (const path of pages) {
    await db.crawls.recordResult({
      crawlId: started.id,
      urlHash: crawlUrlHash(origin + path),
      result: {
        kind: 'page',
        statusCode: path === '/risk' ? 404 : path === '/no-response' ? null : 200,
        contentType: 'text/html',
        redirectTo: null,
        title: null,
        metaRobots: null,
        xRobotsTag: null,
        canonical: null,
        responseTimeMs: null,
        bytes: null,
        error: path === '/no-response' ? 'timeout' : null,
        data: null,
      },
    })
  }
  await db.crawls.saveRobots(started.id, { [origin]: { status: 404, body: null } })
  await db.crawls.finish(started.id, { status: 'completed' })
  await db.crawls.saveAnalysis({
    crawlId: started.id,
    catalog: ISSUE_CATALOG_VERSION,
    issues: [{ urlHash: crawlUrlHash(origin + '/orphan'), issue: 'orphan-in-sitemap' }],
    pages: { issue: 0, warning: 0, opportunity: 1 },
    withType: { issue: 0, warning: 0, opportunity: 1 },
    audit: {
      snapshot: EMPTY_AUDIT_SNAPSHOT,
      pages: {
        audited: pages.length,
        excluded: 0,
        indexable: 5,
        notIndexable: 2,
        unknownIndexability: 0,
      },
      urls: pages.map((path) =>
        path === '/unknown'
          ? auditRow(path, { documentObservation: 'unobserved' })
          : auditRow(path),
      ),
    },
  })
  crawl = (await db.crawls.get(started.id))!
  await db.searchConsole.configure(domainId, property, 0, time)
  await db.jobs.claim({ workerId, now: time, limit: 1, types: ['search-console.sync'] })
})
afterEach(async () => {
  await db.close()
})

async function publish(truncated = false) {
  const lease = { domainId, property, workerId, runKey: searchConsoleRunKey({ createdAt: time }) }
  const pages = ['/risk', '/nowhere', '/orphan', '/no-response', '/ignored?track=one#heading'].map(
    metricsPage,
  )
  const metadata = { currentRows: 0, previousRows: 0, outside: 0, truncated: false }
  await db.searchConsole.write(lease, {
    snapshot: {
      id,
      domainId,
      property,
      finalDay: '2026-03-17',
      currentStart: '2026-02-18',
      previousStart: '2026-01-21',
      previousEnd: '2026-02-17',
      startedAt: time,
      fetchedAt: null,
      ...metadata,
    },
    page: { id, window: 0, rows: pages, outside: 0, truncated },
    publish: id,
  })
  await db.searchConsole.write(lease, {
    inspection: {
      ...metricsPage('/not-indexed'),
      inspectedAt: time,
      result: {
        verdict: 'NEUTRAL',
        coverageState: 'Discovered - currently not indexed',
        googleCanonical: origin + '/orphan',
        userCanonical: origin + '/not-indexed',
      },
    },
  })
  await db.searchConsole.write(lease, {
    inspection: { ...metricsPage('/unknown'), inspectedAt: time, result: { verdict: 'NEUTRAL' } },
  })
  const snapshot = await db.searchConsole.latestSnapshot(domainId)
  return snapshot!
}

it('reports each check only from stored evidence, with incomplete crawl and omitted findings called out', async () => {
  const snapshot = await publish()
  const input = { db, crawl, snapshot, domainId, host, page: 1, pageSize: 10 }
  const { checks, visitors, inspectedVisitors } = (await searchConsoleChecks(input))!
  expect(checks.risk.samples).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ url: origin + '/risk', blockers: ['http-error'], status: 404 }),
      expect.objectContaining({ url: origin + '/no-response', blockers: ['no-response'] }),
    ]),
  )
  expect(checks.risk.count).toBe(2)
  expect(checks.canonical.samples).toMatchObject([
    { google: origin + '/orphan', declared: origin + '/not-indexed' },
  ])
  expect(checks['not-indexed'].samples).toMatchObject([
    { url: origin + '/not-indexed', coverage: 'Discovered - currently not indexed' },
  ])
  expect(checks.missing.samples).toMatchObject([
    { url: origin + '/nowhere', coverage: 'not-found' },
  ])
  expect(checks.orphan.samples).toMatchObject([{ url: origin + '/orphan' }])
  expect(visitors).toBe(5)
  expect(inspectedVisitors).toBe(0)

  const withoutProof = await searchConsoleChecks({
    ...input,
    crawl: {
      ...crawl,
      robots: null,
      auditSnapshot: { ...EMPTY_AUDIT_SNAPSHOT, unobserved: ['orphan-in-sitemap'] },
    },
  })
  expect(withoutProof?.checks['not-indexed'].count).toBe(0)
  expect(withoutProof?.checks.orphan.count).toBe(0)
  const incomplete = await searchConsoleChecks({
    ...input,
    crawl: { ...crawl, status: 'incomplete' },
  })
  expect(incomplete?.checks.missing.samples).toMatchObject([{ coverage: 'incomplete' }])
  expect(incomplete?.checks.orphan.count).toBe(0)
})

it('only claims absence for a complete crawl with in-scope URLs and recorded settings', () => {
  const address = origin + '/skipped'
  const test = (patch: Partial<Crawl>) =>
    absenceCoverage({ ...crawl, ...patch }, address, () => false)
  expect(test({})).toBe('not-found')
  expect(test({ ignoredParameters: undefined })).toBe('unknown')
  expect(test({ discoverySettings: null })).toBe('unknown')
  expect(
    test({
      discoverySettings: snapshotCrawlDiscovery(
        { ...DEFAULT_CRAWL_SETTINGS, includePrefixes: ['/other'] },
        false,
      ),
    }),
  ).toBe('scope')
  expect(
    test({
      discoverySettings: snapshotCrawlDiscovery({ ...DEFAULT_CRAWL_SETTINGS, maxDepth: 2 }, false),
    }),
  ).toBe('depth')
  expect(absenceCoverage(crawl, address, () => true)).toBe('excluded')
})

it.each([false, true])(
  'shows drawer matches and distinguishes an empty metric from unknown (truncated=%s)',
  async (truncated) => {
    await publish(truncated)
    const matched = await urlSearchConsole(db, crawl, host, origin + '/ignored')
    expect(matched?.metrics).toEqual(metrics)
    expect(matched?.inspection).toBeNull()
    const missing = await urlSearchConsole(db, crawl, host, origin + '/no-data')
    expect(missing).toMatchObject({ metrics: null, unknown: truncated, inspection: null })
    expect(await urlSearchConsole(db, crawl, host, 'https://other.example.test/')).toMatchObject({
      inside: false,
      unknown: true,
    })
    expect(await urlSearchConsole(db, crawl, host, origin + '/not-indexed')).toMatchObject({
      inspection: { result: { verdict: 'NEUTRAL' } },
    })
  },
)

it('keeps chart gaps for unreported dates', () => {
  const series = dailyTrend('2026-03-01', [{ day: '2026-03-02', ...metrics }])
  expect(series[0]).toEqual({ day: '2026-03-01', clicks: null, impressions: null })
  expect(series[1]).toEqual({ day: '2026-03-02', clicks: 4, impressions: 12 })
})

it('returns no drawer block when its domain has no linked property', async () => {
  await db.jobs.complete({ id: searchConsoleSyncJobId(domainId), workerId })
  await db.searchConsole.configure(domainId, null, 0)
  expect(await urlSearchConsole(db, crawl, host, origin + '/orphan')).toBeNull()
})

it('reads every inspection once while the worker saves new ones between batches', async () => {
  const snapshot = await publish()
  const lease = { domainId, property, workerId, runKey: searchConsoleRunKey({ createdAt: time }) }
  const inspect = (path: string) =>
    db.searchConsole.write(lease, {
      inspection: {
        ...metricsPage(path),
        inspectedAt: time,
        result: { googleCanonical: `${origin}/chosen`, userCanonical: origin + path },
      },
    })
  // More than one batch of inspections, each a canonical disagreement.
  for (let index = 0; index < 300; index++) await inspect(`/batch-${index}`)
  const before = await searchConsoleChecks({
    db,
    crawl,
    snapshot,
    domainId,
    host,
    page: 1,
    pageSize: 10,
  })
  const reads: (string | null | undefined)[] = []
  const racing: Database = {
    ...db,
    searchConsole: {
      ...db.searchConsole,
      async inspections(id, limit, after) {
        const rows = await db.searchConsole.inspections(id, limit, after)
        reads.push(after)
        if (reads.length === 1) {
          // A sync saves an inspection that sorts before the end of the batch just read.
          const cursor = rows.at(-1)!.urlHash
          let index = 0
          while (crawlUrlHash(`${origin}/late-${index}`) >= cursor) index++
          await inspect(`/late-${index}`)
        }
        return rows
      },
    },
  }
  const during = await searchConsoleChecks({
    db: racing,
    crawl,
    snapshot,
    domainId,
    host,
    page: 1,
    pageSize: 10,
  })
  expect(reads.length).toBeGreaterThan(1)
  expect(during?.inspections).toBe(before?.inspections)
  expect(during?.checks.canonical.count).toBe(before?.checks.canonical.count)
})

it('never counts a URL Google refused to inspect as inspected, and shows the refusal', async () => {
  const snapshot = await publish()
  const lease = { domainId, property, workerId, runKey: searchConsoleRunKey({ createdAt: time }) }
  const input = { db, crawl, snapshot, domainId, host, page: 1, pageSize: 10 }
  const before = (await searchConsoleChecks(input))!
  await db.searchConsole.write(lease, {
    inspection: { ...metricsPage('/orphan'), inspectedAt: time, result: {}, refusedStatus: 400 },
  })
  const after = (await searchConsoleChecks(input))!
  expect(after.inspections).toBe(before.inspections)
  expect(after.inspectedVisitors).toBe(before.inspectedVisitors)
  expect(after.checks.canonical.count).toBe(before.checks.canonical.count)
  expect(after.checks['not-indexed'].count).toBe(before.checks['not-indexed'].count)
  expect(await urlSearchConsole(db, crawl, host, origin + '/orphan')).toMatchObject({
    inspection: { refusedStatus: 400, result: {} },
  })
  // A later inspection replaces the refusal.
  await db.searchConsole.write(lease, {
    inspection: { ...metricsPage('/orphan'), inspectedAt: time, result: { verdict: 'PASS' } },
  })
  expect((await searchConsoleChecks(input))!.inspectedVisitors).toBe(before.inspectedVisitors + 1)
  expect((await urlSearchConsole(db, crawl, host, origin + '/orphan'))?.inspection).toMatchObject({
    refusedStatus: null,
    result: { verdict: 'PASS' },
  })
})
