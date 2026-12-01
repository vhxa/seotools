import { crawlUrlHash, propertyContains, searchConsoleCrawlUrl } from '@seotools/core'
import { isPageIssueId, isSecondaryFinding } from '@seotools/core/crawl/issues'
import type { SearchConsoleSnapshot } from './search-console'
import type { Crawl, Database } from './types'

/** Bump when what `computeIssueTraffic` works out, or the shape it stores, changes. */
const TRAFFIC_FORMAT = 2
/** Rows read at a time: crawl URLs and Google rows, each by keyset on its hash. */
const BATCH = 1000

export interface TrafficFigures {
  clicks: number
  impressions: number
}

/**
 * The Search Console figures of one issue. `urls` are the distinct URLs where it is pending (the
 * URLs `issueCounts().pages` counts); `covered` the ones the linked property covers
 * (`propertyContains`: its origin and path prefix, or the domain and `www.` for a domain property).
 * `clicks` and `impressions` add up what Google reported for the covered ones only: a URL outside
 * the property is not measured, never 0. So with `covered` 0 the issue is not measured at all, and
 * with `covered` below `urls` the figures are a minimum.
 */
export interface IssueTrafficFigures extends TrafficFigures {
  urls: number
  covered: number
}

/**
 * Search Console traffic of the issues of a crawl, from one complete snapshot. Figures are the
 * snapshot's current window (`start` to `end`, Google's final data) and only of the domain's own
 * pages: the sync never stores page rows of other hosts. A `truncated` snapshot (Google's row cap
 * was reached) holds only part of the pages, so every figure is a minimum.
 */
export interface IssueTraffic {
  snapshotId: string
  start: string
  end: string
  truncated: boolean
  /** Every page row of the snapshot, added up: the domain's own pages, not the whole property. */
  pages: TrafficFigures
  /** Per issue with at least one pending URL (`IssueTrafficFigures`). */
  byIssue: Map<string, IssueTrafficFigures>
}

interface StoredTraffic {
  format: typeof TRAFFIC_FORMAT
  snapshotId: string
  start: string
  end: string
  truncated: boolean
  pages: TrafficFigures
  byIssue: [string, IssueTrafficFigures][]
}

/**
 * The snapshot a crawl's traffic is worked out from: the newest complete one, while the domain is
 * still linked to the property it was taken of. `null`: no Search Console data to show.
 */
export async function trafficSnapshot(
  db: Pick<Database, 'searchConsole'>,
  domainId: string,
): Promise<SearchConsoleSnapshot | null> {
  const [link, snapshot] = await Promise.all([
    db.searchConsole.link(domainId),
    db.searchConsole.latestSnapshot(domainId),
  ])
  return link && snapshot?.fetchedAt && snapshot.property === link.property ? snapshot : null
}

/** What a stored result must match: the crawl's analysis, the snapshot and this code. */
function trafficKey(crawl: Crawl, snapshot: SearchConsoleSnapshot) {
  return JSON.stringify([
    TRAFFIC_FORMAT,
    crawl.id,
    crawl.analysisToken ?? null,
    crawl.ignoredParameters ?? [],
    snapshot.id,
    snapshot.property,
  ])
}

/**
 * Works out the traffic of a crawl's issues from a snapshot in two passes, each a bounded page at a
 * time (`batch` rows, keyset on a hash), keeping only the totals per issue between pages: memory
 * never grows with the crawl, the snapshot or how many Google addresses one path has, and no row is
 * read twice.
 *
 * 1. The crawl's URLs and their issues: per issue, the URLs where it is pending (`urls`) and the
 *    ones the linked property covers (`covered`, `propertyContains`).
 * 2. The snapshot's Google rows, each once: matched to the crawl with Search Console's URL identity
 *    (`searchConsoleCrawlUrl`, the crawl's own ignored parameters, then the crawl's URL hash: exact
 *    equality), and its clicks and impressions added to every issue pending on that covered URL.
 *    Clicks add up, so the Google addresses of one crawl URL add up to it whatever page each is
 *    read in; the URL counts come from the first pass only.
 */
export async function computeIssueTraffic(
  db: Pick<Database, 'searchConsole' | 'crawls'>,
  crawl: Crawl,
  snapshot: SearchConsoleSnapshot,
  host: string,
  options: { batch?: number } = {},
): Promise<IssueTraffic> {
  const batch = options.batch ?? BATCH
  const ignored = crawl.ignoredParameters ?? []
  const byIssue = new Map<string, IssueTrafficFigures>()
  const figuresOf = (issue: string) => {
    const found = byIssue.get(issue)
    if (found) return found
    const created = { clicks: 0, impressions: 0, urls: 0, covered: 0 }
    byIssue.set(issue, created)
    return created
  }
  /** The issues pending on these URLs of the crawl, as `issueCounts().pages` counts them. */
  const pendingIssues = async (hashes: string[]) => {
    const [issues, audits] = await Promise.all([
      db.crawls.issuesOf(crawl.id, hashes),
      db.crawls.auditOf(crawl.id, hashes),
    ])
    const indexability = new Map(audits.map((row) => [row.urlHash, row.indexability]))
    // Never on a URL where the finding is secondary (a search-result finding, not indexable).
    return issues.filter(
      ({ urlHash, issue }) =>
        isPageIssueId(issue) && !isSecondaryFinding(issue, indexability.get(urlHash) ?? null),
    )
  }

  // 1. Which URLs each issue is pending on, and which of them the property covers.
  for (let after: string | null = null; ;) {
    const urls = await db.crawls.urlsByHash(crawl.id, after, batch)
    if (urls.length === 0) break
    after = urls.at(-1)!.urlHash
    const covered = new Set(
      urls
        .filter(({ url }) => propertyContains(snapshot.property, host, url))
        .map(({ urlHash }) => urlHash),
    )
    for (const { urlHash, issue } of await pendingIssues(urls.map((row) => row.urlHash))) {
      const figures = figuresOf(issue)
      figures.urls += 1
      if (covered.has(urlHash)) figures.covered += 1
    }
    if (urls.length < batch) break
  }

  // 2. What Google reported, each row once, added to the issues pending on the URL it is.
  const pages: TrafficFigures = { clicks: 0, impressions: 0 }
  for (let after: string | null = null; ;) {
    const rows = await db.searchConsole.pages(snapshot.id, batch, after)
    if (rows.length === 0) break
    after = rows.at(-1)!.urlHash
    const byUrl = new Map<string, TrafficFigures>()
    for (const row of rows) {
      pages.clicks += row.clicks
      pages.impressions += row.impressions
      const identity = searchConsoleCrawlUrl(row.url, host, ignored)
      // Only a URL the property covers is measured (Google's rows are of it: this is a guard).
      if (!identity || !propertyContains(snapshot.property, host, identity)) continue
      const hash = crawlUrlHash(identity)
      const figures = byUrl.get(hash) ?? { clicks: 0, impressions: 0 }
      figures.clicks += row.clicks
      figures.impressions += row.impressions
      byUrl.set(hash, figures)
    }
    if (byUrl.size > 0) {
      for (const { urlHash, issue } of await pendingIssues([...byUrl.keys()])) {
        const url = byUrl.get(urlHash)!
        const figures = figuresOf(issue)
        figures.clicks += url.clicks
        figures.impressions += url.impressions
      }
    }
    if (rows.length < batch) break
  }
  return {
    snapshotId: snapshot.id,
    start: snapshot.currentStart,
    end: snapshot.finalDay,
    truncated: snapshot.truncated,
    pages,
    byIssue,
  }
}

function parse(text: string): IssueTraffic | null {
  try {
    const stored = JSON.parse(text) as Partial<StoredTraffic> | null
    if (stored?.format !== TRAFFIC_FORMAT) return null
    const { snapshotId, start, end, truncated, pages, byIssue } = stored as StoredTraffic
    return { snapshotId, start, end, truncated, pages, byIssue: new Map(byIssue) }
  } catch {
    return null
  }
}

/**
 * What was stored for the crawl, when it was worked out for the crawl's current analysis and the
 * domain's current snapshot; `null` otherwise, and nothing is worked out. For a page that must
 * never compute it itself (a shared report opened by anyone).
 */
export async function readIssueTraffic(
  db: Pick<Database, 'searchConsole' | 'issueTraffic'>,
  crawl: Crawl,
  snapshot: SearchConsoleSnapshot,
): Promise<IssueTraffic | null> {
  const row = await db.issueTraffic.get(crawl.id)
  return row && row.key === trafficKey(crawl, snapshot) ? parse(row.summary) : null
}

/**
 * Works out the traffic of a crawl's issues and stores it under its key, unless what is stored is
 * already current. Returns what was worked out, or `null` when it was not stored because one of
 * its inputs changed meanwhile (`issueTraffic.save` checks them as it writes): a new analysis, a
 * newer snapshot, another property, a prune.
 */
export async function storeIssueTraffic(
  db: Pick<Database, 'searchConsole' | 'crawls' | 'issueTraffic'>,
  crawl: Crawl,
  snapshot: SearchConsoleSnapshot,
  host: string,
  now: Date = new Date(),
): Promise<IssueTraffic | null> {
  const stored = await readIssueTraffic(db, crawl, snapshot)
  if (stored) return stored
  if (crawl.pruned) return null
  const traffic = await computeIssueTraffic(db, crawl, snapshot, host)
  const summary: StoredTraffic = {
    format: TRAFFIC_FORMAT,
    snapshotId: traffic.snapshotId,
    start: traffic.start,
    end: traffic.end,
    truncated: traffic.truncated,
    pages: traffic.pages,
    byIssue: [...traffic.byIssue],
  }
  const saved = await db.issueTraffic.save({
    crawlId: crawl.id,
    domainId: crawl.domainId,
    analysisToken: crawl.analysisToken ?? null,
    property: snapshot.property,
    snapshotId: snapshot.id,
    key: trafficKey(crawl, snapshot),
    summary: JSON.stringify(summary),
    now,
  })
  return saved ? traffic : null
}

/**
 * Stores the traffic of the latest full crawl of a domain, as its Issues page and report read it,
 * when the domain has Search Console data. Never throws: what is not stored is worked out by the
 * page in the app, and a shared report says it is not available yet.
 */
export async function refreshIssueTraffic(
  db: Pick<Database, 'searchConsole' | 'crawls' | 'issueTraffic' | 'domains'>,
  domainId: string,
  onError?: (err: unknown) => void,
): Promise<boolean> {
  try {
    const [domain, snapshot, latest] = await Promise.all([
      db.domains.get(domainId),
      trafficSnapshot(db, domainId),
      db.crawls.latestWithResults(domainId, 'full'),
    ])
    if (!domain || domain.archivedAt || !snapshot || !latest || latest.pruned) return false
    if (latest.pagesWithType === null) return false
    return (await storeIssueTraffic(db, latest, snapshot, domain.host)) !== null
  } catch (err) {
    onError?.(err)
    return false
  }
}
