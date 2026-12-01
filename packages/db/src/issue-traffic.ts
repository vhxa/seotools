import { crawlUrlHash, searchConsoleCrawlUrl } from '@seotools/core'
import { isPageIssueId, isSecondaryFinding } from '@seotools/core/crawl/issues'
import type { SearchConsoleSnapshot } from './search-console'
import type { Crawl, Database } from './types'

/** Bump when what `computeIssueTraffic` works out, or the shape it stores, changes. */
const TRAFFIC_FORMAT = 1
/** Rows read at a time: page rows by keyset, crawl URLs by hash. */
const BATCH = 1000

export interface TrafficFigures {
  clicks: number
  impressions: number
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
  /**
   * Per issue: the clicks and impressions of the distinct URLs that have it pending (the URLs
   * `issueCounts().pages` counts; a secondary finding is left out), as Google reported them for
   * the addresses that are those URLs in this crawl. An issue with none is left out (0).
   */
  byIssue: Map<string, TrafficFigures>
}

interface StoredTraffic {
  format: typeof TRAFFIC_FORMAT
  snapshotId: string
  start: string
  end: string
  truncated: boolean
  pages: TrafficFigures
  byIssue: [string, TrafficFigures][]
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
 * Works out the traffic of a crawl's issues from a snapshot, in bounded batches: every page row is
 * matched to the crawl with Search Console's URL identity (`searchConsoleCrawlUrl`, the crawl's own
 * ignored parameters, then the crawl's URL hash: exact equality), so two Google addresses that are
 * one URL in the crawl add up, and a URL counts once per issue.
 */
export async function computeIssueTraffic(
  db: Pick<Database, 'searchConsole' | 'crawls'>,
  crawl: Crawl,
  snapshot: SearchConsoleSnapshot,
  host: string,
): Promise<IssueTraffic> {
  const ignored = crawl.ignoredParameters ?? []
  const byUrl = new Map<string, TrafficFigures>()
  const pages: TrafficFigures = { clicks: 0, impressions: 0 }
  for (let after: string | null = null; ;) {
    const rows = await db.searchConsole.pages(snapshot.id, BATCH, after)
    after = rows.at(-1)?.urlHash ?? null
    for (const row of rows) {
      pages.clicks += row.clicks
      pages.impressions += row.impressions
      const identity = searchConsoleCrawlUrl(row.url, host, ignored)
      if (!identity) continue
      const hash = crawlUrlHash(identity)
      const figures = byUrl.get(hash) ?? { clicks: 0, impressions: 0 }
      figures.clicks += row.clicks
      figures.impressions += row.impressions
      byUrl.set(hash, figures)
    }
    if (rows.length < BATCH) break
  }

  const byIssue = new Map<string, TrafficFigures>()
  const hashes = [...byUrl.keys()]
  for (let offset = 0; offset < hashes.length; offset += BATCH) {
    const batch = hashes.slice(offset, offset + BATCH)
    const [issues, audits] = await Promise.all([
      db.crawls.issuesOf(crawl.id, batch),
      db.crawls.auditOf(crawl.id, batch),
    ])
    const indexability = new Map(audits.map((row) => [row.urlHash, row.indexability]))
    for (const { urlHash, issue } of issues) {
      if (!isPageIssueId(issue)) continue
      // Pending only, as the Issues page counts: never on a URL where the finding is secondary.
      if (isSecondaryFinding(issue, indexability.get(urlHash) ?? null)) continue
      const url = byUrl.get(urlHash)
      if (!url) continue
      const figures = byIssue.get(issue) ?? { clicks: 0, impressions: 0 }
      figures.clicks += url.clicks
      figures.impressions += url.impressions
      byIssue.set(issue, figures)
    }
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
 * What the worker stored for the crawl, when it was worked out for the crawl's current analysis
 * and the domain's current snapshot; `null` otherwise, and nothing is worked out. For a page that
 * must never compute it itself (a shared report opened by anyone).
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
 * already current. Returns what is current, or `null` when the crawl's results are gone.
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
  // An analysis saved meanwhile moves the key: what was worked out is then not stored.
  const current = await db.crawls.get(crawl.id)
  if (!current || current.pruned || current.analysisToken !== crawl.analysisToken) return null
  const saved = await db.issueTraffic.save({
    crawlId: crawl.id,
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
