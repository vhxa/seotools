import { EMPTY_AUDIT_SNAPSHOT, crawlUrlHash, searchConsoleBaseHash } from '@seotools/core'
import { describe, expect, it } from 'vitest'
import {
  computeIssueTraffic,
  readIssueTraffic,
  refreshIssueTraffic,
  storeIssueTraffic,
  trafficSnapshot,
} from '../issue-traffic'
import { searchConsoleRunKey } from '../search-console'
import type { Database } from '../types'
import { createCompany } from '../workspace'

const HOST = 'traffic.example'
const SEO_ISSUE = 'title-too-long'

/** Publishes a complete Search Console snapshot of these page rows, as the worker's sync does. */
export async function publishSearchConsoleSnapshot(
  db: Database,
  domainId: string,
  rows: { url: string; clicks: number; impressions: number }[],
  options: { id?: string; truncated?: boolean; property?: string } = {},
) {
  const now = new Date()
  const property = options.property ?? `https://${HOST}/`
  await db.searchConsole.configure(domainId, property, 2, now)
  const workerId = `traffic-${options.id ?? 'snapshot'}`
  await db.jobs.claim({ workerId, now, limit: 1, types: ['search-console.sync'] })
  const lease = { domainId, property, workerId, runKey: searchConsoleRunKey({ createdAt: now }) }
  const snapshot = {
    id: options.id ?? 'traffic-snapshot',
    domainId,
    property,
    finalDay: '2026-11-28',
    currentStart: '2026-11-01',
    previousStart: '2026-10-04',
    previousEnd: '2026-10-31',
    startedAt: now,
    fetchedAt: null,
    currentRows: 0,
    outside: 0,
    truncated: false,
  }
  expect(await db.searchConsole.write(lease, { snapshot })).toBe(true)
  await db.searchConsole.write(lease, {
    page: {
      id: snapshot.id,
      rows: rows.map(({ url, clicks, impressions }) => ({
        url,
        urlHash: crawlUrlHash(url),
        baseHash: searchConsoleBaseHash(url)!,
        clicks,
        impressions,
        ctr: impressions ? clicks / impressions : 0,
        position: 3,
      })),
      outside: 0,
      truncated: options.truncated ?? false,
    },
  })
  await db.searchConsole.write(lease, { publish: snapshot.id })
  const published = await db.searchConsole.latestSnapshot(domainId)
  expect(published?.id).toBe(snapshot.id)
  return published!
}

type Page = {
  path: string
  issues: string[]
  indexability?: 'indexable' | 'not-indexable' | 'unknown'
}

/** A finished, analysed full crawl of these pages. */
export async function trafficCrawl(db: Database, domainId: string, pages: Page[]) {
  const crawl = await db.crawls.start({ domainId, type: 'full', trigger: 'manual' })
  if (!crawl) throw new Error('crawl did not start')
  const url = (path: string) => `https://${HOST}${path}`
  await db.crawls.addUrls(
    crawl.id,
    pages.map((page, index) => ({
      seq: index + 1,
      url: url(page.path),
      urlHash: crawlUrlHash(url(page.path)),
      scope: 'internal' as const,
      source: 'link' as const,
      depth: 1,
    })),
  )
  await db.crawls.finish(crawl.id, { status: 'completed' })
  await db.crawls.saveAnalysis({
    crawlId: crawl.id,
    issues: pages.flatMap((page) =>
      page.issues.map((issue) => ({ urlHash: crawlUrlHash(url(page.path)), issue })),
    ),
    pages: { issue: 0, warning: 0, opportunity: 0 },
    withType: { issue: 0, warning: 0, opportunity: 0 },
    catalog: 'v1',
    audit: {
      snapshot: EMPTY_AUDIT_SNAPSHOT,
      pages: {
        audited: pages.length,
        excluded: 0,
        indexable: 0,
        notIndexable: 0,
        unknownIndexability: 0,
      },
      urls: pages.map((page) => ({
        urlHash: crawlUrlHash(url(page.path)),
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
  return (await db.crawls.get(crawl.id))!
}

/** Search Console traffic of a crawl's issues, on every dialect. */
export function describeIssueTraffic(getDb: () => Database) {
  describe('Search Console traffic of issues', () => {
    async function setup() {
      const db = getDb()
      const created = await createCompany(db, { name: 'Traffic', domain: HOST })
      if (!created.ok) throw new Error('setup')
      const domainId = created.domain.id
      await db.crawls.saveIgnoredParameters(domainId, ['utm_source'])
      const crawl = await trafficCrawl(db, domainId, [
        { path: '/a', issues: [SEO_ISSUE, 'client-error'] },
        { path: '/b', issues: [SEO_ISSUE] },
        // Secondary there: not indexable, so its clicks never count for the search-result issue.
        { path: '/c', issues: [SEO_ISSUE, 'client-error'], indexability: 'not-indexable' },
        { path: '/quiet', issues: ['h1-missing'] },
      ])
      return { db, domainId, crawl }
    }

    it('adds up the distinct pending URLs, matched with the crawl’s identity', async () => {
      const { db, domainId, crawl } = await setup()
      expect(crawl.ignoredParameters).toEqual(['utm_source'])
      const snapshot = await publishSearchConsoleSnapshot(db, domainId, [
        { url: `https://${HOST}/a`, clicks: 10, impressions: 100 },
        // The same URL in the crawl: the parameter is ignored there, so both rows add up to it.
        { url: `https://${HOST}/a?utm_source=news`, clicks: 5, impressions: 20 },
        { url: `https://${HOST}/b`, clicks: 3, impressions: 9 },
        { url: `https://${HOST}/c`, clicks: 100, impressions: 1000 },
        // Not a URL of this crawl.
        { url: `https://${HOST}/elsewhere`, clicks: 7, impressions: 70 },
      ])
      expect(await trafficSnapshot(db, domainId)).toMatchObject({ id: snapshot.id })
      const traffic = await computeIssueTraffic(db, crawl, snapshot, HOST)
      expect(traffic).toMatchObject({
        start: '2026-11-01',
        end: '2026-11-28',
        truncated: false,
        pages: { clicks: 125, impressions: 1199 },
      })
      expect(Object.fromEntries(traffic.byIssue)).toEqual({
        [SEO_ISSUE]: { clicks: 18, impressions: 129 },
        // Not a search-result finding: counted on the not-indexable page too.
        'client-error': { clicks: 115, impressions: 1120 },
      })
      // An issue no URL with traffic has is absent, never a stored zero.
      expect(traffic.byIssue.has('h1-missing')).toBe(false)
    })

    it('is stored for the crawl’s analysis and snapshot, and read only while both are current', async () => {
      const { db, domainId, crawl } = await setup()
      const snapshot = await publishSearchConsoleSnapshot(
        db,
        domainId,
        [{ url: `https://${HOST}/b`, clicks: 3, impressions: 9 }],
        { truncated: true },
      )
      expect(await readIssueTraffic(db, crawl, snapshot)).toBeNull()
      const stored = await storeIssueTraffic(db, crawl, snapshot, HOST)
      expect(stored?.truncated).toBe(true)
      const read = await readIssueTraffic(db, crawl, snapshot)
      expect(read && Object.fromEntries(read.byIssue)).toEqual({
        [SEO_ISSUE]: { clicks: 3, impressions: 9 },
      })
      expect(read?.truncated).toBe(true)
      // A new analysis of the crawl moves the key: nothing stored is read for it.
      await db.crawls.saveAnalysis({
        crawlId: crawl.id,
        issues: [],
        pages: { issue: 0, warning: 0, opportunity: 0 },
        withType: { issue: 0, warning: 0, opportunity: 0 },
        catalog: 'v1',
        audit: {
          snapshot: EMPTY_AUDIT_SNAPSHOT,
          pages: { audited: 0, excluded: 0, indexable: 0, notIndexable: 0, unknownIndexability: 0 },
          urls: [],
        },
      })
      const reanalysed = (await db.crawls.get(crawl.id))!
      expect(reanalysed.analysisToken).not.toBe(crawl.analysisToken)
      expect(await readIssueTraffic(db, reanalysed, snapshot)).toBeNull()
      expect(await refreshIssueTraffic(db, domainId)).toBe(true)
      const fresh = await readIssueTraffic(db, reanalysed, snapshot)
      expect(fresh?.byIssue.size).toBe(0)
      // Another property: the snapshot was of the old one, and there is nothing to show.
      await db.searchConsole.configure(domainId, `sc-domain:${HOST}`, 2)
      expect(await trafficSnapshot(db, domainId)).toBeNull()
      expect(await refreshIssueTraffic(db, domainId)).toBe(false)
    })

    it('has nothing to show without a complete snapshot, and goes with its crawl', async () => {
      const { db, domainId, crawl } = await setup()
      expect(await trafficSnapshot(db, domainId)).toBeNull()
      expect(await refreshIssueTraffic(db, domainId)).toBe(false)
      const snapshot = await publishSearchConsoleSnapshot(db, domainId, [
        { url: `https://${HOST}/a`, clicks: 1, impressions: 1 },
      ])
      await storeIssueTraffic(db, crawl, snapshot, HOST)
      expect(await db.issueTraffic.get(crawl.id)).not.toBeNull()
      await db.domains.delete(domainId)
      expect(await db.issueTraffic.get(crawl.id)).toBeNull()
    })
  })
}
