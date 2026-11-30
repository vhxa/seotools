import type { NewAuditRule } from '@seotools/core'
import type { StoredTable } from '@seotools/db/test'
import { beforeAll, describe, expect, it } from 'vitest'
import { MAX_BODY_BYTES } from '../fetcher'
import { truthOf } from './declaration'
import { crawlLab } from './run'
import { labSite, overLimitSite } from './site'
import { canonicalDump, storedCrawl } from './stored'
import {
  answerMismatches,
  anchorMismatches,
  canonicalMismatches,
  noindexObserved,
  titleMismatches,
} from './expectations'

/**
 * The reliability lab: a declared site, crawled over real sockets, must be stored exactly as
 * declared, and the same however many requests run at once and whichever database keeps it.
 * A change to the parser or to a check keeps this green, or changes the declaration on purpose.
 */

const site = labSite()
const truth = truthOf(site)
const SITE = 'https://example.com'

/** So that accepted findings are compared too. */
const ACCEPTS: NewAuditRule[] = [
  {
    dimension: 'noindex',
    value: 'allowed',
    selector: { kind: 'prefix', path: '/s4', query: { mode: 'any' }, scope: 'literal' },
    reason: null,
    enabled: true,
  },
]
const accepted = (url: string) => url.startsWith(`${SITE}/s4/`)

describe('the lab site crawled over HTTP', () => {
  let oneAtATime: StoredTable[]
  let fourAtATime: StoredTable[]
  let stored: ReturnType<typeof storedCrawl>
  beforeAll(async () => {
    oneAtATime = await crawlLab({ site, concurrency: 1, rules: ACCEPTS })
    fourAtATime = await crawlLab({ site, concurrency: 4, rules: ACCEPTS })
    stored = storedCrawl(fourAtATime)
  }, 60_000)

  it('is the size the assertions think it is', () => {
    // An empty truth would make every comparison below pass.
    expect(truth.internal.size).toBeGreaterThan(300)
    expect(truth.external.size).toBeGreaterThan(10)
    expect(truth.orphans).toHaveLength(12)
    expect([...truth.anchors.values()].flat().length).toBeGreaterThan(1000)
    expect(truth.noindex).toHaveLength(12)
    expect([...truth.internal.keys()].filter(truth.blocked).length).toBeGreaterThan(30)
  })

  it('stores every URL the site has and no other', () => {
    expect([...stored.urls.keys()].sort()).toEqual(
      [...truth.internal.keys(), ...truth.external.keys()].sort(),
    )
    for (const [scope, expected] of [
      ['internal', truth.internal],
      ['external', truth.external],
    ] as const) {
      const kept = [...stored.urls].filter(([, row]) => row.scope === scope).map(([url]) => url)
      expect(kept.sort(), scope).toEqual([...expected.keys()].sort())
    }
  })

  it('finds no link in comments, scripts, templates, error pages or non-page addresses', () => {
    expect(site.mustNotFind.filter((url) => stored.urls.has(url))).toEqual([])
    expect([...stored.urls.keys()].filter((url) => !/^https?:/.test(url))).toEqual([])
  })

  it('stores what each URL answered, and where it redirects', () => {
    expect(answerMismatches(stored, truth)).toEqual([])
  })

  it('reads every title, whatever the charset, compression and spelling', () => {
    expect(titleMismatches(stored, truth)).toEqual([])
  })

  it('reads canonicals from the markup and the Link header', () => {
    expect(canonicalMismatches(stored, truth)).toEqual([])
  })

  it('observes noindex in the markup and the header exactly where it is', () => {
    expect(noindexObserved(stored)).toEqual(truth.noindex)
    expect(stored.withIssue('noindex')).toEqual(truth.noindex.filter((url) => !accepted(url)))
    expect(
      stored.accepted
        .filter((finding) => finding.issue === 'noindex')
        .map((finding) => finding.url)
        .sort(),
    ).toEqual(truth.noindex.filter(accepted))
  })

  it('stores exactly the anchors each page has', () => {
    expect(anchorMismatches(stored, truth)).toEqual([])
  })

  it('reports as orphans exactly the pages only the sitemap leads to', () => {
    expect(stored.withIssue('orphan-in-sitemap')).toEqual(truth.orphans)
  })

  it('reports robots-blocked on exactly what the rules block, accents included', () => {
    expect(stored.withIssue('robots-blocked')).toEqual(
      [...truth.internal.keys()].filter(truth.blocked).sort(),
    )
  })

  it('recovers what failed for a moment, on a retry or on the second pass', () => {
    expect(stored.data(`${SITE}/flaky`)?.firstRequestFailure).toMatchObject({
      code: 503,
      recoveredOn: 'retry',
    })
    expect(stored.data(`${SITE}/hub`)?.firstRequestFailure).toMatchObject({
      code: 502,
      recoveredOn: 'second-pass',
    })
    // The second pass asked again for the hub, which answered, and the page that always fails.
    expect(JSON.parse(String(stored.crawl.second_pass))).toEqual({
      state: 'done',
      answered: 1,
      failed: 1,
      unconfirmed: 0,
    })
  })

  it('counts what it stored', () => {
    const pages = [...truth.internal].flatMap(([url, { page }]) => (page ? [{ url, page }] : []))
    const notIndexable = pages.filter(
      ({ url, page }) =>
        page.noindex || (page.canonical && page.canonical.to !== url) || truth.blocked(url),
    )
    expect(stored.crawl).toMatchObject({
      status: 'completed',
      error: null,
      pages_count: pages.length,
      urls_count: truth.internal.size,
      urls_done_count: truth.internal.size,
      external_count: truth.external.size,
      pages_audited_count: pages.length,
      pages_excluded_count: 0,
      pages_indexable_count: pages.length - notIndexable.length,
      pages_not_indexable_count: notIndexable.length,
      pages_unknown_indexability_count: 0,
    })
    expect(stored.crawl.admission_dropped ?? false).toBe(false)
    expect([...stored.urls.values()].filter((row) => row.state !== 'done')).toEqual([])
  })

  it('stores the same crawl with 1 request at a time as with 4', () => {
    const dump = canonicalDump(fourAtATime)
    for (const table of ['crawl_urls', 'crawl_url_links', 'crawl_url_issues', 'crawl_url_audit']) {
      expect(dump[table]?.length, table).toBeGreaterThan(300)
    }
    expect(dump.crawl_url_accepted_issues?.length).toBeGreaterThan(0)
    expect(dump).toEqual(canonicalDump(oneAtATime))
  })

  // CI's `check` job has the server; locally, set TEST_POSTGRES_URL. It crawls into a new database.
  it.skipIf(!process.env.TEST_POSTGRES_URL)(
    'stores on PostgreSQL what it stores on SQLite',
    async () => {
      const postgres = await crawlLab({
        site,
        concurrency: 4,
        rules: ACCEPTS,
        postgresUrl: process.env.TEST_POSTGRES_URL,
      })
      expect(canonicalDump(postgres)).toEqual(canonicalDump(fourAtATime))
    },
    60_000,
  )
})

describe('a page past the body limit', () => {
  const cut = overLimitSite(MAX_BODY_BYTES)
  let stored: ReturnType<typeof storedCrawl>
  beforeAll(async () => {
    stored = storedCrawl(await crawlLab({ site: cut, concurrency: 4 }))
  }, 60_000)

  it('is stored as cut, with the links before the limit only', () => {
    expect(stored.data(`${SITE}/big`)?.truncated).toBe(true)
    expect(anchorMismatches(stored, truthOf(cut))).toEqual([])
  })

  it('claims no orphan for a page the unread part may link', () => {
    // The page links it after the limit: calling it an orphan would be false.
    expect(stored.urls.get(`${SITE}/only-from-big`)?.status_code).toBe(200)
    expect(stored.withIssue('orphan-in-sitemap')).toEqual([])
    // Recorded as unknown, so that no comparison reads the silence as fixed.
    expect(stored.snapshot().unobserved).toContain('orphan-in-sitemap')
  })
})
