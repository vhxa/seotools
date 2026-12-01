import { EMPTY_AUDIT_SNAPSHOT, crawlUrlHash } from '@seotools/core'
import { describe, expect, it } from 'vitest'
import {
  computeIssueTraffic,
  readIssueTraffic,
  refreshIssueTraffic,
  storeIssueTraffic,
  trafficSnapshot,
} from '../issue-traffic'
import { publishSearchConsoleSnapshot } from './search-console-snapshot'
import type { Database } from '../types'
import { createCompany } from '../workspace'

const HOST = 'traffic.example'
const SEO_ISSUE = 'title-too-long'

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
        // `/c` is not indexable: secondary there, so neither counted nor added up.
        [SEO_ISSUE]: { clicks: 18, impressions: 129, urls: 2, covered: 2 },
        // Not a search-result finding: counted on the not-indexable page too.
        'client-error': { clicks: 115, impressions: 1120, urls: 2, covered: 2 },
        // Covered by the property and absent from Google's rows: no impression, observed.
        'h1-missing': { clicks: 0, impressions: 0, urls: 1, covered: 1 },
      })
    })

    it('reads a bounded page at a time, however many Google addresses one path has', async () => {
      const { db, domainId, crawl } = await setup()
      // `utm_source` is ignored by the crawl: 40 addresses that are all `/b`. 12 more that keep a
      // parameter the crawl does not ignore: other URLs, none in the crawl.
      const variants = [
        ...Array.from({ length: 40 }, (_, i) => ({
          url: `https://${HOST}/b?utm_source=s${i}`,
          clicks: i + 1,
          impressions: 10,
        })),
        ...Array.from({ length: 12 }, (_, i) => ({
          url: `https://${HOST}/b?page=${i}`,
          clicks: 1000,
          impressions: 1000,
        })),
        { url: `https://${HOST}/a`, clicks: 2, impressions: 3 },
      ]
      const snapshot = await publishSearchConsoleSnapshot(db, domainId, variants)
      // Every read of the computation is watched: none may return more than a page.
      const PAGE = 7
      const largest: number[] = []
      const watch = <T extends object>(repository: T): T =>
        new Proxy(repository, {
          get(target, key, receiver) {
            const value = Reflect.get(target, key, receiver) as unknown
            if (typeof value !== 'function') return value
            return async (...args: unknown[]) => {
              const result = (await (value as (...a: unknown[]) => Promise<unknown>).apply(
                target,
                args,
              )) as unknown
              if (Array.isArray(result)) largest.push(result.length)
              return result
            }
          },
        })
      const watched = { searchConsole: watch(db.searchConsole), crawls: watch(db.crawls) }
      const paged = await computeIssueTraffic(watched, crawl, snapshot, HOST, { batch: PAGE })
      expect(Math.max(...largest)).toBeLessThanOrEqual(PAGE)
      // The same figures as in one page, and exact: `/b` adds up its 40 addresses (1 + … + 40).
      const whole = await computeIssueTraffic(db, crawl, snapshot, HOST)
      expect(Object.fromEntries(paged.byIssue)).toEqual(Object.fromEntries(whole.byIssue))
      expect(paged.byIssue.get(SEO_ISSUE)).toEqual({
        clicks: 820 + 2,
        impressions: 400 + 3,
        urls: 2,
        covered: 2,
      })
      expect(paged.pages).toEqual({ clicks: 820 + 12_000 + 2, impressions: 400 + 12_000 + 3 })
    })

    it('never turns a URL the property does not cover into a zero', async () => {
      const db = getDb()
      const created = await createCompany(db, { name: 'Prefix', domain: HOST })
      if (!created.ok) throw new Error('setup')
      const domainId = created.domain.id
      const crawl = await trafficCrawl(db, domainId, [
        { path: '/blog/x', issues: [SEO_ISSUE] },
        { path: '/blog/quiet', issues: [SEO_ISSUE] },
        { path: '/shop/y', issues: [SEO_ISSUE, 'h1-missing'] },
        { path: '/shop/z', issues: ['h1-missing'] },
      ])
      // A URL-prefix property: only `/blog/` is measured.
      const snapshot = await publishSearchConsoleSnapshot(
        db,
        domainId,
        [{ url: `https://${HOST}/blog/x`, clicks: 5, impressions: 50 }],
        { property: `https://${HOST}/blog/` },
      )
      const traffic = await computeIssueTraffic(db, crawl, snapshot, HOST)
      expect(Object.fromEntries(traffic.byIssue)).toEqual({
        // Two of three URLs covered: `/blog/quiet` had no impression, `/shop/y` is not measured.
        [SEO_ISSUE]: { clicks: 5, impressions: 50, urls: 3, covered: 2 },
        // None covered: not measured at all, whatever the zeros say.
        'h1-missing': { clicks: 0, impressions: 0, urls: 2, covered: 0 },
      })
    })

    it('never lets a delayed writer replace newer figures', async () => {
      const { db, domainId, crawl } = await setup()
      const row = (clicks: number) => [{ url: `https://${HOST}/b`, clicks, impressions: clicks }]
      const first = await publishSearchConsoleSnapshot(db, domainId, row(10), { id: 'first' })
      const second = await publishSearchConsoleSnapshot(db, domainId, row(20), { id: 'second' })
      // The worker stored the figures of the newest snapshot.
      expect(await refreshIssueTraffic(db, domainId)).toBe(true)
      expect((await readIssueTraffic(db, crawl, second))?.byIssue.get(SEO_ISSUE)?.clicks).toBe(20)
      // A page that started from the snapshot before (WP-G still keeps it) finishes later: it is
      // not stored, and the newest figures stay.
      expect(await db.searchConsole.snapshot(domainId, first.id)).not.toBeNull()
      expect(await storeIssueTraffic(db, crawl, first, HOST)).toBeNull()
      expect((await readIssueTraffic(db, crawl, second))?.byIssue.get(SEO_ISSUE)?.clicks).toBe(20)
      // Nor for a crawl that was analysed again meanwhile.
      await db.crawls.saveAnalysis({
        crawlId: crawl.id,
        issues: [{ urlHash: crawlUrlHash(`https://${HOST}/b`), issue: SEO_ISSUE }],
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
      // Worked out from the old analysis: refused as it writes.
      expect(
        await db.issueTraffic.save({
          crawlId: crawl.id,
          domainId,
          analysisToken: crawl.analysisToken ?? null,
          property: second.property,
          snapshotId: second.id,
          key: 'stale',
          summary: '{}',
        }),
      ).toBe(false)
      expect((await db.issueTraffic.get(crawl.id))?.key).not.toBe('stale')
      expect(await readIssueTraffic(db, reanalysed, second)).toBeNull()
      expect(await storeIssueTraffic(db, reanalysed, second, HOST)).not.toBeNull()
      // And not for a property the domain is no longer linked to.
      const third = await publishSearchConsoleSnapshot(db, domainId, row(30), {
        id: 'third',
        property: `sc-domain:${HOST}`,
      })
      expect(
        await storeIssueTraffic(db, reanalysed, { ...third, property: `https://${HOST}/` }, HOST),
      ).toBeNull()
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
      expect(read?.byIssue.get(SEO_ISSUE)).toEqual({
        clicks: 3,
        impressions: 9,
        urls: 2,
        covered: 2,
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

    it('is never read for another snapshot, and goes with its snapshot, property or link', async () => {
      const { db, domainId, crawl } = await setup()
      const row = (clicks: number) => [{ url: `https://${HOST}/b`, clicks, impressions: clicks }]
      const first = await publishSearchConsoleSnapshot(db, domainId, row(10), { id: 'first' })
      expect(
        (await storeIssueTraffic(db, crawl, first, HOST))?.byIssue.get(SEO_ISSUE),
      ).toMatchObject({
        clicks: 10,
        impressions: 10,
      })
      // A newer snapshot: until the traffic is worked out from it, nothing is read (never the
      // figures of the one before, never zeros).
      const second = await publishSearchConsoleSnapshot(db, domainId, row(99), { id: 'second' })
      expect(await trafficSnapshot(db, domainId)).toMatchObject({ id: 'second' })
      expect(await readIssueTraffic(db, crawl, second)).toBeNull()
      expect(await refreshIssueTraffic(db, domainId)).toBe(true)
      expect((await readIssueTraffic(db, crawl, second))?.byIssue.get(SEO_ISSUE)).toMatchObject({
        clicks: 99,
        impressions: 99,
      })
      // What was stored goes with the snapshot it was worked out from.
      await publishSearchConsoleSnapshot(db, domainId, row(1), { id: 'third' })
      await publishSearchConsoleSnapshot(db, domainId, row(2), { id: 'fourth' })
      expect(await db.searchConsole.snapshot(domainId, 'second')).toBeNull()
      expect(await db.issueTraffic.get(crawl.id)).toBeNull()
      // Another property deletes every snapshot of the old one, and the traffic with them.
      const fourth = (await db.searchConsole.latestSnapshot(domainId))!
      await storeIssueTraffic(db, crawl, fourth, HOST)
      expect(await db.issueTraffic.get(crawl.id)).not.toBeNull()
      await db.searchConsole.configure(domainId, `sc-domain:${HOST}`, 2)
      expect(await db.issueTraffic.get(crawl.id)).toBeNull()
      expect(await trafficSnapshot(db, domainId)).toBeNull()
      // And so does unlinking the domain.
      const linked = await publishSearchConsoleSnapshot(db, domainId, row(5), {
        id: 'linked',
        property: `sc-domain:${HOST}`,
      })
      await storeIssueTraffic(db, crawl, linked, HOST)
      expect(await db.issueTraffic.get(crawl.id)).not.toBeNull()
      await db.searchConsole.configure(domainId, null, 2)
      expect(await db.issueTraffic.get(crawl.id)).toBeNull()
      expect(await trafficSnapshot(db, domainId)).toBeNull()
      // A snapshot removed while its traffic was being worked out stores nothing.
      expect(
        await db.issueTraffic.save({
          crawlId: crawl.id,
          domainId,
          analysisToken: crawl.analysisToken ?? null,
          property: `sc-domain:${HOST}`,
          snapshotId: 'gone',
          key: 'k',
          summary: '{}',
        }),
      ).toBe(false)
    })

    it('reads a property’s daily totals only with the snapshot and link they belong to', async () => {
      const { db, domainId } = await setup()
      const day = (clicks: number) => [{ day: '2026-11-28', clicks, impressions: clicks * 10 }]
      const prefix = `https://${HOST}/`
      const first = await publishSearchConsoleSnapshot(db, domainId, [], {
        id: 'prefix',
        property: prefix,
        daily: day(7),
      })
      expect(await db.searchConsole.currentDaily(domainId, first.id, prefix)).toMatchObject([
        { day: '2026-11-28', clicks: 7 },
      ])
      // Relinked to another property, which a new sync publishes: the old snapshot's name never
      // labels the new property's days.
      const other = await publishSearchConsoleSnapshot(db, domainId, [], {
        id: 'domain',
        property: `sc-domain:${HOST}`,
        daily: day(900),
      })
      expect(await db.searchConsole.currentDaily(domainId, first.id, prefix)).toBeNull()
      expect(await db.searchConsole.currentDaily(domainId, other.id, prefix)).toBeNull()
      expect(
        await db.searchConsole.currentDaily(domainId, other.id, `sc-domain:${HOST}`),
      ).toMatchObject([{ clicks: 900 }])
      // A newer snapshot of the same property: the older one is no longer what is shown.
      const newer = await publishSearchConsoleSnapshot(db, domainId, [], {
        id: 'newer',
        property: `sc-domain:${HOST}`,
      })
      expect(
        await db.searchConsole.currentDaily(domainId, other.id, `sc-domain:${HOST}`),
      ).toBeNull()
      expect(
        await db.searchConsole.currentDaily(domainId, newer.id, `sc-domain:${HOST}`),
      ).not.toBeNull()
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
