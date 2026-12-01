import { EMPTY_AUDIT_SNAPSHOT, crawlUrlHash, type BuildInfo } from '@seotools/core'
import { ISSUE_CATALOG_VERSION, SEO_CONTENT_ISSUES } from '@seotools/core/crawl/issues'
import {
  createCompany,
  storeChangeSummary,
  type Crawl,
  type CrawlComparison,
  type Database,
  readIssueTraffic,
  refreshIssueTraffic,
  storeIssueTraffic,
} from '@seotools/db'
import { createTestDatabase, publishSearchConsoleSnapshot } from '@seotools/db/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dashboardTiles } from './dashboard'
import { issueChangeBlock } from './pages-issues'
import { parseDetailQuery } from './pages-query'
import { REPORT_EXAMPLES, loadReport, reportChanges, reportIssueHref } from './report'

const build: BuildInfo = { version: '1.0.0', channel: 'development', commit: null }

interface Page {
  path: string
  issues?: string[]
  accepted?: string[]
  indexability?: 'indexable' | 'not-indexable'
}

/** A full crawl of the domain, finished and analysed with these findings. */
async function analysedCrawl(db: Database, domainId: string, pages: Page[]) {
  const crawl = await db.crawls.start({ domainId, type: 'full', trigger: 'manual' })
  if (!crawl) throw new Error('crawl did not start')
  const url = (page: Page) => `https://report.test${page.path}`
  await db.crawls.addUrls(
    crawl.id,
    pages.map((page, index) => ({
      seq: index + 1,
      url: url(page),
      urlHash: crawlUrlHash(url(page)),
      scope: 'internal' as const,
      source: index === 0 ? ('seed' as const) : ('link' as const),
      depth: index === 0 ? 0 : 1,
    })),
  )
  for (const page of pages) {
    await db.crawls.recordResult({
      crawlId: crawl.id,
      urlHash: crawlUrlHash(url(page)),
      result: {
        kind: 'page',
        statusCode: 200,
        contentType: 'text/html',
        redirectTo: null,
        title: 'Title',
        metaRobots: null,
        xRobotsTag: null,
        canonical: null,
        responseTimeMs: 1,
        bytes: 1,
        error: null,
        data: null,
      },
    })
  }
  await db.crawls.finish(crawl.id, { status: 'completed' })
  const indexable = pages.filter((page) => page.indexability !== 'not-indexable').length
  await db.crawls.saveAnalysis({
    crawlId: crawl.id,
    issues: pages.flatMap((page) =>
      (page.issues ?? []).map((issue) => ({ urlHash: crawlUrlHash(url(page)), issue })),
    ),
    accepted: pages.flatMap((page) =>
      (page.accepted ?? []).map((issue) => ({
        urlHash: crawlUrlHash(url(page)),
        issue,
        acceptedBy: crawlUrlHash(url(page)),
        acceptance: { kind: 'expectation' as const, rule: null },
      })),
    ),
    pages: { issue: 2, warning: 1, opportunity: 0 },
    withType: { issue: 3, warning: 1, opportunity: 1 },
    catalog: ISSUE_CATALOG_VERSION,
    audit: {
      snapshot: EMPTY_AUDIT_SNAPSHOT,
      pages: {
        audited: pages.length,
        excluded: 0,
        indexable,
        notIndexable: pages.length - indexable,
        unknownIndexability: 0,
      },
      urls: pages.map((page) => ({
        urlHash: crawlUrlHash(url(page)),
        participation: 'audited' as const,
        participationRule: null,
        intent: 'indexable' as const,
        intentRule: null,
        conditions: {},
        indexability: page.indexability ?? 'indexable',
        blockers: page.indexability === 'not-indexable' ? (['noindex'] as const) : [],
      })),
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  return crawl.id
}

let db: Database
let domainId: string
beforeEach(async () => {
  db = await createTestDatabase()
  const created = await createCompany(db, { name: 'Report Client', domain: 'report.test' })
  if (!created.ok) throw new Error('setup failed')
  domainId = created.domain.id
})
afterEach(async () => db.close())

const domain = () => ({ id: domainId, host: 'report.test' })
// An SEO content issue: secondary (never pending) on a page that is not indexable.
const SEO_ISSUE = 'title-too-long'

describe('loadReport', () => {
  it('says there is no crawl, with no figures', async () => {
    const report = await loadReport(db, domain(), { build })
    expect(report).toMatchObject({ state: 'noCrawl', crawl: null, fixFirst: null, changes: null })
    expect(report.tiles.every((tile) => tile.value === null)).toBe(true)
  })

  it('shows exactly the dashboard’s figures for the same crawl', async () => {
    await analysedCrawl(db, domainId, [
      { path: '/', issues: ['noindex'], indexability: 'not-indexable' },
      { path: '/a', issues: [SEO_ISSUE] },
    ])
    const latest = (await db.crawls.latestWithResults(domainId, 'full'))!
    const report = await loadReport(db, domain(), { build })
    expect(report.tiles).toEqual(dashboardTiles(latest))
    expect(report.tiles.map((tile) => [tile.key, tile.value])).toEqual([
      ['crawled', latest.pagesCount],
      ['indexable', 1],
      ['issues', 3],
      ['warnings', 1],
      ['opportunities', 1],
    ])
    expect(report.crawl).toMatchObject({ rendered: false, incomplete: false })
  })

  it('lists what to fix first by importance, with the Issues page’s counts and pending examples', async () => {
    expect(SEO_CONTENT_ISSUES.has(SEO_ISSUE)).toBe(true)
    const pages: Page[] = [
      // Secondary here: not indexable, so never an example of something to fix.
      { path: '/', issues: [SEO_ISSUE, 'noindex'], indexability: 'not-indexable' },
      ...Array.from({ length: 7 }, (_, index) => ({
        path: `/p${index}`,
        issues: [SEO_ISSUE],
        accepted: index < 2 ? ['nofollow'] : [],
      })),
    ]
    const crawlId = await analysedCrawl(db, domainId, pages)
    const report = await loadReport(db, domain(), { build })
    expect(report.state).toBe('current')
    const counts = await db.crawls.issueCounts(crawlId)
    expect(report.fixFirst?.map((item) => [item.issue, item.pages])).toEqual([
      ['noindex', counts.find((row) => row.issue === 'noindex')!.pages],
      [SEO_ISSUE, counts.find((row) => row.issue === SEO_ISSUE)!.pages],
    ])
    expect(report.fixFirst?.[1]?.pages).toBe(7)
    const examples = report.fixFirst?.[1]?.examples ?? []
    expect(examples).toHaveLength(REPORT_EXAMPLES)
    expect(examples).not.toContain('https://report.test/')
    expect(report.fixFirst?.[0]?.examples).toEqual(['https://report.test/'])
    // Accepted findings are only counted, once.
    expect(report.accepted).toBe(2)
    expect(report.fixFirst?.some((item) => item.issue === 'nofollow')).toBe(false)
  })

  it('finds pending examples even behind many secondary findings', async () => {
    // 60 not-indexable pages come first in the default order (by URL at the same depth).
    await analysedCrawl(db, domainId, [
      { path: '/', issues: [] },
      ...Array.from({ length: 60 }, (_, i) => ({
        path: `/a${String(i).padStart(2, '0')}`,
        issues: [SEO_ISSUE],
        indexability: 'not-indexable' as const,
      })),
      { path: '/z1', issues: [SEO_ISSUE] },
      { path: '/z2', issues: [SEO_ISSUE] },
    ])
    const report = await loadReport(db, domain(), { build })
    const item = report.fixFirst?.find((row) => row.issue === SEO_ISSUE)
    expect(item?.pages).toBe(2)
    expect(item?.examples).toEqual(['https://report.test/z1', 'https://report.test/z2'])
  })

  it('on a shared link, reads only the stored comparison and never works one out', async () => {
    await analysedCrawl(db, domainId, [{ path: '/', issues: [] }])
    const targetId = await analysedCrawl(db, domainId, [{ path: '/', issues: [SEO_ISSUE] }])
    const released: BuildInfo = { version: '1.0.0', channel: 'release', commit: 'abc1234' }
    const compareCounts = vi.spyOn(db.crawls, 'compareCounts')
    // Nothing stored yet: the changes wait, and nothing was compared.
    const before = await loadReport(db, domain(), { build: released, live: false })
    expect(before.changes).toMatchObject({ kind: 'pending' })
    expect(compareCounts).not.toHaveBeenCalled()
    // The page in the app works it out (the spy sees it, so its silence above means something).
    const inApp = await loadReport(db, domain(), { build: released })
    expect(inApp.changes).toMatchObject({ kind: 'compared' })
    expect(compareCounts).toHaveBeenCalled()
    // Once the worker stored it, the shared link shows it, still without comparing.
    const target = (await db.crawls.get(targetId))!
    expect(await storeChangeSummary({ db, target, build: released })).toBe(true)
    compareCounts.mockClear()
    const after = await loadReport(db, domain(), { build: released, live: false })
    expect(after.changes).toMatchObject({
      kind: 'compared',
      rows: [{ issue: SEO_ISSUE, fresh: 1 }],
    })
    expect(compareCounts).not.toHaveBeenCalled()
  })

  it('does no comparison work for a pair that did not measure the same thing', async () => {
    await analysedCrawl(db, domainId, [{ path: '/', issues: [] }])
    await db.crawls.saveSettings(domainId, { ...(await db.crawls.settings(domainId)), maxDepth: 3 })
    await analysedCrawl(db, domainId, [{ path: '/', issues: [SEO_ISSUE] }])
    const compareCounts = vi.spyOn(db.crawls, 'compareCounts')
    const changeSummary = vi.spyOn(db.crawls, 'changeSummary')
    for (const live of [true, false]) {
      const report = await loadReport(db, domain(), { build, live })
      expect(report.changes).toMatchObject({
        kind: 'notComparable',
        changes: [{ kind: 'settings', settings: ['maxDepth'] }],
      })
    }
    expect(compareCounts).not.toHaveBeenCalled()
    expect(changeSummary).not.toHaveBeenCalled()
  })

  it('compares with the previous full crawl the way the Issues page does', async () => {
    await analysedCrawl(db, domainId, [{ path: '/', issues: [] }])
    await analysedCrawl(db, domainId, [{ path: '/', issues: [SEO_ISSUE] }])
    const report = await loadReport(db, domain(), { build })
    expect(report.changes).toMatchObject({
      kind: 'compared',
      rows: [{ issue: SEO_ISSUE, fresh: 1, back: 0, resolved: 0 }],
      unknown: { issues: 0 },
    })
  })

  it('shows no list of findings while the analysis is behind the rules', async () => {
    await analysedCrawl(db, domainId, [{ path: '/', issues: ['noindex'] }])
    await db.audit.setThresholds({ domainId, thresholds: { titleMax: 80 } })
    const report = await loadReport(db, domain(), { build })
    expect(report.state).toBe('stale')
    expect(report.fixFirst).toBeNull()
    // The figures stay: they are the crawl's, as on the dashboard.
    expect(report.tiles.find((tile) => tile.key === 'issues')?.value).toBe(3)
  })
})

/** A crawl as `reportChanges` reads it. */
function crawl(id: string, overrides: Partial<Crawl> = {}): Crawl {
  return {
    id,
    finishedAt: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    discoverySettings: null,
    rendering: null,
    ignoredParameters: null,
    issueCatalog: ISSUE_CATALOG_VERSION,
    auditSnapshot: null,
    auditVersion: null,
    pagesByWorstIssue: null,
    ...overrides,
  } as Crawl
}

function comparison(overrides: Partial<CrawlComparison>): CrawlComparison {
  return {
    base: crawl('base'),
    state: 'compared',
    urls: {
      added: 0,
      missing: 0,
      configuration: 0,
      status: 0,
      title: 0,
      canonical: 0,
      gained: 0,
      lost: 0,
      robots: 0,
    },
    findings: {
      fresh: 0,
      back: 0,
      resolved: 0,
      unverified: 0,
      accepted: 0,
      excluded: 0,
      audited: 0,
    },
    important: [],
    byIssue: new Map(),
    notes: [],
    cut: false,
    explained: true,
    ...overrides,
  }
}

const tally = (fresh: number, resolved: number, unverified = 0, reasons: string[] = []) =>
  ({ fresh, back: 0, resolved, unverified, reasons }) as never

describe('reportChanges', () => {
  it('tells a first crawl from one whose earlier crawls cannot be compared', () => {
    expect(reportChanges(crawl('t'), comparison({ base: null, state: 'first' }), [])).toEqual({
      kind: 'first',
    })
    expect(reportChanges(crawl('t'), comparison({ base: null, state: 'no-base' }), [])).toEqual({
      kind: 'noBase',
    })
  })

  it('never carries a configured ignored parameter, only that they changed', () => {
    const secret = 'zz_secret_tracking_param'
    const result = reportChanges(
      crawl('t', { ignoredParameters: [secret, 'utm_x'] }),
      comparison({ base: crawl('base', { ignoredParameters: ['other_secret_q'] }) }),
      [],
    )
    expect(result).toEqual({
      kind: 'notComparable',
      baseAt: new Date('2026-11-01T00:00:00Z'),
      changes: [{ kind: 'ignoredParameters' }],
    })
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(JSON.stringify(result)).not.toContain('other_secret_q')
  })

  it('names changed settings, never their values', () => {
    const settings = (userAgent: string, includePrefixes: string[]) =>
      ({ userAgent, includePrefixes }) as unknown as Crawl['discoverySettings']
    const result = reportChanges(
      crawl('t', { discoverySettings: settings('SecretBot/9 (agency)', ['/private-area/']) }),
      comparison({
        base: crawl('base', { discoverySettings: settings('OtherBot/1', ['/elsewhere/']) }),
      }),
      [],
    )
    expect(result).toMatchObject({
      kind: 'notComparable',
      changes: [{ kind: 'settings', settings: ['includePrefixes', 'userAgent'] }],
    })
    for (const value of ['SecretBot', '/private-area/', 'OtherBot', '/elsewhere/'])
      expect(JSON.stringify(result)).not.toContain(value)
  })

  it('shows no counts in either view for a pair whose maximum depth changed', () => {
    const depth = (maxDepth: number) => ({ maxDepth }) as unknown as Crawl['discoverySettings']
    const target = crawl('t', { discoverySettings: depth(5) })
    const pair = comparison({
      base: crawl('base', { discoverySettings: depth(3) }),
      // The comparison itself has no note for a depth change and counted changes.
      byIssue: new Map([['noindex', tally(4, 2)]]),
    })
    // The Issues page decides each row with this.
    expect(issueChangeBlock(pair, target, 'noindex')).toEqual({
      kind: 'basis',
      changes: [{ kind: 'settings', settings: ['maxDepth'] }],
    })
    // The report says the same of the whole pair.
    expect(reportChanges(target, pair, [{ issue: 'noindex', pages: 4 }])).toMatchObject({
      kind: 'notComparable',
      changes: [{ kind: 'settings', settings: ['maxDepth'] }],
    })
    // The same pair with the same depth compares.
    const same = comparison({ ...pair, base: crawl('base', { discoverySettings: depth(5) }) })
    expect(issueChangeBlock(same, target, 'noindex')).toBeNull()
  })

  it('shows no difference between crawls that did not measure the same thing', () => {
    const html = { mode: 'html' as const, waitMs: 0, omittedHosts: [] }
    const rendered = { ...html, mode: 'rendered' as const }
    const result = reportChanges(
      crawl('t', { rendering: rendered as Crawl['rendering'] }),
      comparison({
        base: crawl('base', { rendering: html as Crawl['rendering'] }),
        byIssue: new Map([['noindex', tally(5, 3)]]),
      }),
      [{ issue: 'noindex', pages: 5 }],
    )
    expect(result).toMatchObject({ kind: 'notComparable' })
    expect(result).not.toHaveProperty('rows')
    expect(JSON.stringify(result)).not.toContain('"fresh"')
  })

  it('says findings cannot be compared, with the reasons, when the pair cannot', () => {
    expect(
      reportChanges(crawl('t'), comparison({ findings: null, notes: ['unanalysed'] }), []),
    ).toMatchObject({ kind: 'findingsUnknown', reasons: ['unanalysed'] })
  })

  it('counts only issues whose changes are known; unverified ones are never new or resolved', () => {
    const result = reportChanges(
      crawl('t'),
      comparison({
        byIssue: new Map([
          ['title-too-long', tally(2, 1)],
          ['noindex', tally(4, 0, 1, ['audit'])],
          ['h1-missing', tally(0, 0)],
        ]),
      }),
      [
        { issue: 'title-too-long', pages: 3 },
        { issue: 'noindex', pages: 4 },
        { issue: 'retired-check', pages: 1 },
      ],
    )
    expect(result).toEqual({
      kind: 'compared',
      baseAt: new Date('2026-11-01T00:00:00Z'),
      rows: [{ issue: 'title-too-long', fresh: 2, back: 0, resolved: 1 }],
      unknown: { issues: 1, cut: false, reasons: ['audit'] },
    })
  })

  it('counts nothing of a comparison cut at its limit', () => {
    const result = reportChanges(
      crawl('t'),
      comparison({ cut: true, byIssue: new Map([['noindex', tally(3, 0)]]) }),
      [{ issue: 'noindex', pages: 3 }],
    )
    expect(result).toMatchObject({ kind: 'compared', rows: [], unknown: { issues: 1, cut: true } })
  })
})

describe('reportIssueHref', () => {
  it('opens the URLs of the crawl the report summarises', () => {
    const id = '3f0c9a52-8a1e-4c3e-9f5b-0d3f1e7a9b21'
    const href = reportIssueHref('example.com', id, 'noindex')
    expect(href.startsWith('/domains/example.com/urls?')).toBe(true)
    const query = parseDetailQuery(Object.fromEntries(new URL(href, 'http://x').searchParams))
    expect(query).toMatchObject({ crawl: id, issue: 'noindex' })
  })
})

describe('loadReport with Search Console', () => {
  const site = (path: string) => `https://report.test${path}`
  const pages: Page[] = [
    // `noindex` is the more important issue, `SEO_ISSUE` the one whose URLs get the clicks.
    { path: '/', issues: ['noindex'] },
    { path: '/a', issues: [SEO_ISSUE] },
    { path: '/b', issues: [SEO_ISSUE] },
  ]

  it('shows no Search Console figure and orders by importance without a snapshot', async () => {
    await analysedCrawl(db, domainId, pages)
    const report = await loadReport(db, domain(), { build, order: 'clicks' })
    expect(report.searchConsole).toBeNull()
    expect(report).toMatchObject({ order: 'importance', orderFallback: true })
    expect(report.fixFirst?.map((item) => item.issue)).toEqual(['noindex', SEO_ISSUE])
    expect(report.fixFirst?.every((item) => item.traffic === null)).toBe(true)
  })

  it('orders by the clicks of the affected URLs, with the window and the totals in the app', async () => {
    await analysedCrawl(db, domainId, pages)
    await publishSearchConsoleSnapshot(
      db,
      domainId,
      [
        { url: site('/a'), clicks: 30, impressions: 300 },
        { url: site('/b'), clicks: 12, impressions: 40 },
        { url: site('/'), clicks: 2, impressions: 10 },
      ],
      { truncated: true },
    )
    const report = await loadReport(db, domain(), { build, order: 'clicks' })
    expect(report).toMatchObject({ order: 'clicks', orderFallback: false })
    expect(report.fixFirst?.map((item) => [item.issue, item.traffic])).toEqual([
      [SEO_ISSUE, { clicks: 42, impressions: 340, urls: 2, covered: 2 }],
      ['noindex', { clicks: 2, impressions: 10, urls: 1, covered: 1 }],
    ])
    expect(report.searchConsole).toMatchObject({
      kind: 'ready',
      start: '2026-11-01',
      end: '2026-11-28',
      // Google's row cap was reached: the figures are minimums, and the report says so.
      truncated: true,
      pages: { clicks: 44, impressions: 350 },
      property: { name: 'https://report.test/', domainProperty: false },
    })
  })

  it('on a shared link, shows only what was stored and nothing of the property', async () => {
    const crawlId = await analysedCrawl(db, domainId, pages)
    // A domain property: its totals include other subdomains, which a shared link never shows.
    const snapshot = await publishSearchConsoleSnapshot(
      db,
      domainId,
      [{ url: site('/a'), clicks: 30, impressions: 300 }],
      {
        property: 'sc-domain:report.test',
        daily: [{ day: '2026-11-28', clicks: 9999, impressions: 99999 }],
      },
    )
    const store = vi.spyOn(db.issueTraffic, 'save')
    const before = await loadReport(db, domain(), { build, live: false, order: 'clicks' })
    // Not worked out for an anonymous view: it waits, in the importance order.
    expect(before.searchConsole).toEqual({
      kind: 'pending',
      start: '2026-11-01',
      end: '2026-11-28',
    })
    expect(before).toMatchObject({ order: 'importance', orderFallback: true })
    expect(store).not.toHaveBeenCalled()
    const crawl = (await db.crawls.get(crawlId))!
    await storeIssueTraffic(db, crawl, snapshot, 'report.test')
    expect(await readIssueTraffic(db, crawl, snapshot)).not.toBeNull()
    const after = await loadReport(db, domain(), { build, live: false, order: 'clicks' })
    expect(after).toMatchObject({ order: 'clicks', orderFallback: false })
    expect(after.searchConsole).toMatchObject({ kind: 'ready', property: null })
    // Neither the property nor its totals (other subdomains included) reach a shared link.
    expect(JSON.stringify(after)).not.toContain('sc-domain')
    expect(JSON.stringify(after)).not.toContain('9999')
    // The page in the app shows them, labelled as the whole property.
    const inApp = await loadReport(db, domain(), { build, order: 'clicks' })
    expect(inApp.searchConsole).toMatchObject({
      kind: 'ready',
      property: {
        name: 'sc-domain:report.test',
        domainProperty: true,
        totals: { clicks: 9999, impressions: 99999 },
        days: 1,
      },
    })
  })
})

describe('a shared report while its Search Console figures are being worked out again', () => {
  it('says they are not available yet after a newer snapshot, never the old figures or zeros', async () => {
    const crawlId = await analysedCrawl(db, domainId, [{ path: '/a', issues: [SEO_ISSUE] }])
    const crawl = () => db.crawls.get(crawlId).then((row) => row!)
    const row = (clicks: number) => [{ url: 'https://report.test/a', clicks, impressions: clicks }]
    const first = await publishSearchConsoleSnapshot(db, domainId, row(40), { id: 'first' })
    await storeIssueTraffic(db, await crawl(), first, 'report.test')
    const before = await loadReport(db, domain(), { build, live: false, order: 'clicks' })
    expect(before.fixFirst?.[0]?.traffic).toMatchObject({ clicks: 40, impressions: 40 })

    // The sync publishes a newer snapshot; the worker has not worked the traffic out yet.
    await publishSearchConsoleSnapshot(db, domainId, row(7), { id: 'second' })
    const during = await loadReport(db, domain(), { build, live: false, order: 'clicks' })
    expect(during.searchConsole).toMatchObject({ kind: 'pending' })
    expect(during.fixFirst?.[0]?.traffic).toBeNull()
    expect(during).toMatchObject({ order: 'importance', orderFallback: true })
    expect(JSON.stringify(during)).not.toContain('"clicks":40')

    // Worked out again (as the worker does after a sync): the new figures.
    expect(await refreshIssueTraffic(db, domainId)).toBe(true)
    const after = await loadReport(db, domain(), { build, live: false, order: 'clicks' })
    expect(after.fixFirst?.[0]?.traffic).toMatchObject({ clicks: 7, impressions: 7 })
  })
})

describe('a URL-prefix property in the report', () => {
  it('never shows an issue outside the prefix as 0, in the app or on a shared link', async () => {
    const crawlId = await analysedCrawl(db, domainId, [
      { path: '/', issues: [] },
      { path: '/blog/a', issues: [SEO_ISSUE] },
      { path: '/shop/b', issues: [SEO_ISSUE, 'noindex'] },
    ])
    const snapshot = await publishSearchConsoleSnapshot(
      db,
      domainId,
      [{ url: 'https://report.test/blog/a', clicks: 9, impressions: 90 }],
      { property: 'https://report.test/blog/' },
    )
    const inApp = await loadReport(db, domain(), { build, order: 'clicks' })
    // Measured first (in part: one of two URLs covered); `noindex` (only /shop/) not measured.
    expect(inApp.fixFirst?.map((item) => [item.issue, item.traffic])).toEqual([
      [SEO_ISSUE, { clicks: 9, impressions: 90, urls: 2, covered: 1 }],
      ['noindex', { clicks: 0, impressions: 0, urls: 1, covered: 0 }],
    ])
    const crawl = (await db.crawls.get(crawlId))!
    await storeIssueTraffic(db, crawl, snapshot, 'report.test')
    const shared = await loadReport(db, domain(), { build, live: false, order: 'clicks' })
    expect(shared.fixFirst?.map((item) => item.traffic)).toEqual(
      inApp.fixFirst?.map((item) => item.traffic),
    )
    expect(JSON.stringify(shared)).not.toContain('/blog/"')
  })

  it('leaves the property totals out when the link changed while the report was read', async () => {
    await analysedCrawl(db, domainId, [{ path: '/blog/a', issues: [SEO_ISSUE] }])
    await publishSearchConsoleSnapshot(
      db,
      domainId,
      [{ url: 'https://report.test/blog/a', clicks: 9, impressions: 90 }],
      {
        property: 'https://report.test/',
        daily: [{ day: '2026-11-28', clicks: 1, impressions: 2 }],
      },
    )
    const read = db.searchConsole.currentDaily.bind(db.searchConsole)
    // Between the snapshot and the days: relinked to a domain property, and a new sync published.
    vi.spyOn(db.searchConsole, 'currentDaily').mockImplementationOnce(async (...args) => {
      await publishSearchConsoleSnapshot(db, domainId, [], {
        id: 'relinked',
        property: 'sc-domain:report.test',
        daily: [{ day: '2026-11-28', clicks: 5555, impressions: 6666 }],
      })
      return read(...args)
    })
    const report = await loadReport(db, domain(), { build })
    expect(report.searchConsole).toMatchObject({ kind: 'ready', property: null })
    expect(JSON.stringify(report)).not.toContain('5555')
  })
})
