import {
  crawlUrlHash,
  propertyContains,
  searchConsoleBaseHash,
  searchConsoleCrawlUrl,
} from '@seotools/core'
import { isPageIssueId, isSecondaryFinding } from '@seotools/core/crawl/issues'
import type { SearchConsoleSnapshot } from './search-console'
import type { Crawl, Database } from './types'

/** Bump when what `computeIssueTraffic` works out, or the shape it stores, changes. */
const TRAFFIC_FORMAT = 2
/** Crawl URLs read at a time (keyset on their hash), with their issues and Google rows. */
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
 * Works out the traffic of a crawl's issues from a snapshot. It reads the crawl's URLs a bounded
 * batch at a time (keyset on their hash), their issues and, for the ones the property covers,
 * only the Google rows at their paths; between batches it keeps only the totals per issue, so
 * memory does not grow with the crawl or the snapshot. Every Google row is matched with Search
 * Console's URL identity (`searchConsoleCrawlUrl`, the crawl's own ignored parameters, then the
 * crawl's URL hash: exact equality): all the Google addresses of one crawl URL share its path, so
 * they are read with it and add up to it, once per issue.
 */
export async function computeIssueTraffic(
  db: Pick<Database, 'searchConsole' | 'crawls'>,
  crawl: Crawl,
  snapshot: SearchConsoleSnapshot,
  host: string,
): Promise<IssueTraffic> {
  const ignored = crawl.ignoredParameters ?? []
  const byIssue = new Map<string, IssueTrafficFigures>()
  for (let after: string | null = null; ;) {
    const urls = await db.crawls.urlsByHash(crawl.id, after, BATCH)
    if (urls.length === 0) break
    after = urls.at(-1)!.urlHash
    const covered = new Set<string>()
    const bases = new Set<string>()
    for (const { url, urlHash } of urls) {
      if (!propertyContains(snapshot.property, host, url)) continue
      covered.add(urlHash)
      const base = searchConsoleBaseHash(url)
      if (base) bases.add(base)
    }
    const [issues, audits, rows] = await Promise.all([
      db.crawls.issuesOf(
        crawl.id,
        urls.map((row) => row.urlHash),
      ),
      db.crawls.auditOf(
        crawl.id,
        urls.map((row) => row.urlHash),
      ),
      bases.size > 0 ? db.searchConsole.pagesAtBases(snapshot.id, [...bases]) : [],
    ])
    // What Google reported for each covered URL of this batch.
    const byUrl = new Map<string, TrafficFigures>()
    for (const row of rows) {
      const identity = searchConsoleCrawlUrl(row.url, host, ignored)
      if (!identity) continue
      const hash = crawlUrlHash(identity)
      if (!covered.has(hash)) continue
      const figures = byUrl.get(hash) ?? { clicks: 0, impressions: 0 }
      figures.clicks += row.clicks
      figures.impressions += row.impressions
      byUrl.set(hash, figures)
    }
    const indexability = new Map(audits.map((row) => [row.urlHash, row.indexability]))
    for (const { urlHash, issue } of issues) {
      if (!isPageIssueId(issue)) continue
      // Pending only, as the Issues page counts: never on a URL where the finding is secondary.
      if (isSecondaryFinding(issue, indexability.get(urlHash) ?? null)) continue
      const figures = byIssue.get(issue) ?? { clicks: 0, impressions: 0, urls: 0, covered: 0 }
      figures.urls += 1
      if (covered.has(urlHash)) {
        figures.covered += 1
        // Covered with no row: Google reported no impression for it in the window.
        const url = byUrl.get(urlHash)
        figures.clicks += url?.clicks ?? 0
        figures.impressions += url?.impressions ?? 0
      }
      byIssue.set(issue, figures)
    }
    if (urls.length < BATCH) break
  }
  return {
    snapshotId: snapshot.id,
    start: snapshot.currentStart,
    end: snapshot.finalDay,
    truncated: snapshot.truncated,
    pages: await db.searchConsole.pageTotals(snapshot.id),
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
