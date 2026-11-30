import {
  crawlUrlHash,
  googleDayOffset,
  propertyContains,
  searchConsoleBaseHash,
  searchConsoleCrawlUrl,
  type SearchMetrics,
} from '@seotools/core'
import { compileAuditSnapshot } from '@seotools/core/crawl/audit'
import { crawlSkipReason } from '@seotools/core/crawl/settings'
import type {
  Crawl,
  CrawlUrl,
  CrawlUrlAudit,
  Database,
  SearchConsoleDaily,
  SearchConsoleInspection,
  SearchConsoleSnapshot,
} from '@seotools/db'

const BATCH = 250
export const SEARCH_CONSOLE_CHECKS = [
  'risk',
  'canonical',
  'not-indexed',
  'missing',
  'orphan',
] as const
export type SearchConsoleCheck = (typeof SEARCH_CONSOLE_CHECKS)[number]
export type CrawlBlocker =
  'http-error' | 'no-response' | 'redirect' | 'noindex' | 'canonical' | 'robots'
export type SearchConsoleCoverage =
  'incomplete' | 'scope' | 'depth' | 'excluded' | 'unknown' | 'not-found'
type CrawlEvidence = { url: CrawlUrl; audit?: CrawlUrlAudit; orphan: boolean }

export type CheckRow =
  | {
      kind: 'risk'
      url: string
      hash: string
      clicks: number
      blockers: CrawlBlocker[]
      status: number | null
    }
  | {
      kind: 'canonical'
      url: string
      hash?: string
      google: string
      declared: string
      inspectedAt: Date
    }
  | { kind: 'not-indexed'; url: string; hash: string; coverage?: string; inspectedAt: Date }
  | { kind: 'missing'; url: string; impressions: number; coverage: SearchConsoleCoverage }
  | { kind: 'orphan'; url: string; hash: string; clicks: number }

export function riskBlockers({ url, audit }: CrawlEvidence): CrawlBlocker[] {
  if (url.state !== 'done' || url.scope !== 'internal') return []
  const result = new Set<CrawlBlocker>()
  if (url.statusCode === null && url.error) result.add('no-response')
  if (url.statusCode !== null && url.statusCode >= 400 && url.statusCode < 600)
    result.add('http-error')
  if (
    url.kind === 'redirect' ||
    (url.statusCode !== null && url.statusCode >= 300 && url.statusCode < 400)
  ) {
    result.add('redirect')
  }
  for (const blocker of audit?.blockers ?? []) {
    if (
      blocker === 'noindex' ||
      blocker === 'canonical' ||
      blocker === 'robots' ||
      blocker === 'redirect'
    ) {
      result.add(blocker)
    }
  }
  return [...result]
}

export function indexingProven(crawl: Pick<Crawl, 'robots'>, { url, audit }: CrawlEvidence) {
  const robots = crawl.robots?.[new URL(url.url).origin]
  const robotStatus = robots?.status
  const robotsKnown =
    typeof robotStatus === 'number' &&
    ((robotStatus >= 200 && robotStatus < 300 && robots?.body !== null) ||
      (robotStatus >= 400 && robotStatus < 500 && robotStatus !== 429))
  return (
    robotsKnown &&
    url.state === 'done' &&
    url.statusCode === 200 &&
    audit?.indexability === 'indexable' &&
    audit.documentObservation !== 'unobserved' &&
    !audit.documentLoading &&
    !url.data?.truncated
  )
}

type Excluded = (url: string) => boolean
export function absenceCoverage(
  crawl: Crawl,
  url: string,
  excluded: Excluded,
): SearchConsoleCoverage {
  if (excluded(url)) return 'excluded'
  const { discoverySettings: discovery } = crawl
  if (discovery && crawlSkipReason(url, 0, discovery) === 'excluded') return 'scope'
  if (crawl.status !== 'completed') return 'incomplete'
  if (
    !discovery ||
    !crawl.auditSnapshot ||
    crawl.ignoredParameters === undefined ||
    crawl.renderObservation?.unobserved ||
    crawl.auditSnapshot.rendersUnobserved
  )
    return 'unknown'
  if (discovery.maxDepth !== null) return 'depth'
  return 'not-found'
}

async function crawlEvidence(
  db: Database,
  crawl: Crawl,
  host: string,
  addresses: readonly { url: string }[],
) {
  const identities = new Map<string, string>()
  for (const { url } of addresses) {
    const identity = searchConsoleCrawlUrl(url, host, crawl.ignoredParameters ?? [])
    if (identity) identities.set(identity, crawlUrlHash(identity))
  }
  const hashes = [...identities.values()]
  if (!hashes.length) return new Map<string, CrawlEvidence>()
  const orphanCheck =
    crawl.status === 'completed' &&
    crawl.pagesByWorstIssue !== null &&
    !crawl.auditSnapshot?.unobserved?.includes('orphan-in-sitemap')
  const [urls, audits, issues] = await Promise.all([
    db.crawls.urlsOf(crawl.id, hashes),
    db.crawls.auditOf(crawl.id, hashes),
    orphanCheck ? db.crawls.issuesOf(crawl.id, hashes) : [],
  ])
  const byHash = new Map(audits.map((row) => [row.urlHash, row]))
  const orphans = new Set(
    issues.filter((row) => row.issue === 'orphan-in-sitemap').map((row) => row.urlHash),
  )
  return new Map(
    urls
      .filter(({ url, urlHash }) => identities.get(url) === urlHash)
      .map((url) => {
        const audit = byHash.get(url.urlHash)
        const orphan =
          orphans.has(url.urlHash) &&
          url.state === 'done' &&
          audit?.participation === 'audited' &&
          !audit.documentUnobserved?.includes('orphan-in-sitemap')
        return [url.url, { url, audit, orphan }] as const
      }),
  )
}

export async function searchConsoleChecks({
  db,
  crawl,
  snapshot,
  domainId,
  host,
  check,
  page,
  pageSize,
}: {
  db: Database
  crawl: Crawl
  snapshot: SearchConsoleSnapshot | null
  domainId: string
  host: string
  check?: SearchConsoleCheck
  page: number
  pageSize: number
}) {
  const checks = {
    risk: { count: 0, samples: [] as CheckRow[] },
    canonical: { count: 0, samples: [] as CheckRow[] },
    'not-indexed': { count: 0, samples: [] as CheckRow[] },
    missing: { count: 0, samples: [] as CheckRow[] },
    orphan: { count: 0, samples: [] as CheckRow[] },
  }
  const resolver = crawl.auditSnapshot ? compileAuditSnapshot(crawl.auditSnapshot, host) : null
  const excluded = (url: string) => resolver?.resolve(url).audit.value === 'excluded'
  const find = (evidence: Map<string, CrawlEvidence>, url: string) => {
    const identity = searchConsoleCrawlUrl(url, host, crawl.ignoredParameters ?? [])
    return identity ? evidence.get(identity) : undefined
  }
  const add = (row: CheckRow) => {
    const result = checks[row.kind]
    const first = check === row.kind ? (page - 1) * pageSize : 0
    if (result.count >= first && result.samples.length < pageSize) result.samples.push(row)
    result.count++
  }

  let visitors = 0
  let inspectedVisitors = 0
  let inspections = 0
  let firstInspection: Date | null = null
  let lastInspection: Date | null = null
  if (snapshot) {
    // Keyset paging: a published snapshot never changes, but reading it by offset would cost the
    // whole prefix on every batch.
    for (let after: string | null = null; ;) {
      const rows = await db.searchConsole.pages(snapshot.id, 0, BATCH, after)
      after = rows.at(-1)?.urlHash ?? null
      const evidence = await crawlEvidence(db, crawl, host, rows)
      const covered = await db.searchConsole.inspectedHashes(
        domainId,
        rows.map((row) => row.urlHash),
      )
      const inspected = new Set(covered)
      for (const row of rows) {
        const { url, clicks, impressions } = row
        if (impressions > 0) {
          visitors++
          if (inspected.has(row.urlHash)) inspectedVisitors++
        }
        const observed = find(evidence, url)
        if (!observed) {
          if (impressions > 0) {
            const identity = searchConsoleCrawlUrl(url, host, crawl.ignoredParameters ?? [])
            const coverage = identity ? absenceCoverage(crawl, identity, excluded) : 'unknown'
            add({ kind: 'missing', url, impressions, coverage })
          }
          continue
        }
        if (clicks > 0) {
          const hash = observed.url.urlHash
          const blockers = riskBlockers(observed)
          if (blockers.length)
            add({ kind: 'risk', url, hash, clicks, blockers, status: observed.url.statusCode })
          if (observed.orphan) add({ kind: 'orphan', url, hash, clicks })
        }
      }
      if (rows.length < BATCH) break
    }
  }

  // Keyset paging: the worker saves inspections while this reads them. An inspection written
  // before the cursor is left for the next read; one after it is read once. None is read twice.
  for (let after: string | null = null; ;) {
    const rows = await db.searchConsole.inspections(domainId, BATCH, after)
    after = rows.at(-1)?.urlHash ?? null
    const evidence = await crawlEvidence(db, crawl, host, rows)
    for (const { url, inspectedAt, result, refusedStatus } of rows) {
      // Google refused to inspect it: it was not inspected, and says nothing either way.
      if (refusedStatus != null) continue
      const observed = find(evidence, url)
      inspections++
      if (!firstInspection || inspectedAt < firstInspection) firstInspection = inspectedAt
      if (!lastInspection || inspectedAt > lastInspection) lastInspection = inspectedAt
      if (
        result.googleCanonical &&
        result.userCanonical &&
        result.googleCanonical !== result.userCanonical
      ) {
        add({
          kind: 'canonical',
          url,
          hash: observed?.url.urlHash,
          google: result.googleCanonical,
          declared: result.userCanonical,
          inspectedAt,
        })
      }
      if (
        observed &&
        indexingProven(crawl, observed) &&
        (result.verdict === 'FAIL' || result.verdict === 'NEUTRAL')
      ) {
        add({
          kind: 'not-indexed',
          url,
          hash: observed.url.urlHash,
          coverage: result.coverageState,
          inspectedAt,
        })
      }
    }
    if (rows.length < BATCH) break
  }
  // Retention and rule reanalysis can happen while a large set of rows is being read.
  const [verified, retained] = await Promise.all([
    db.crawls.get(crawl.id),
    snapshot ? db.searchConsole.snapshot(domainId, snapshot.id) : null,
  ])
  if (
    !verified ||
    verified.pruned ||
    verified.analysisToken !== crawl.analysisToken ||
    (snapshot && !retained?.fetchedAt)
  )
    return null
  return { checks, visitors, inspectedVisitors, inspections, firstInspection, lastInspection }
}

export function summarizeSearchMetrics(rows: readonly SearchMetrics[]): SearchMetrics | null {
  if (rows.length === 0) return null
  let clicks = 0
  let impressions = 0
  let position = 0
  for (const row of rows) {
    clicks += row.clicks
    impressions += row.impressions
    position += row.position * row.impressions
  }
  return {
    clicks,
    impressions,
    ctr: impressions ? clicks / impressions : 0,
    position: impressions ? position / impressions : 0,
  }
}

export function dailyTrend(start: string, rows: SearchConsoleDaily[]) {
  const byDay = new Map(rows.map((row) => [row.day, row]))
  return Array.from({ length: 28 }, (_, offset) => {
    const day = googleDayOffset(start, offset)
    const row = byDay.get(day)
    return { day, clicks: row?.clicks ?? null, impressions: row?.impressions ?? null }
  })
}

export async function urlSearchConsole(db: Database, crawl: Crawl, host: string, url: string) {
  const [link, snapshot] = await Promise.all([
    db.searchConsole.link(crawl.domainId),
    db.searchConsole.latestSnapshot(crawl.domainId),
  ])
  if (!link) return null
  const baseHash = searchConsoleBaseHash(url)
  const inside = propertyContains(link.property, host, url)
  const identity = (address: string) =>
    searchConsoleCrawlUrl(address, host, crawl.ignoredParameters ?? [])
  let metrics: SearchMetrics | null = null
  let inspection: SearchConsoleInspection | null = null
  const sameProperty = snapshot?.property === link.property
  if (baseHash && inside) {
    if (sameProperty) {
      const matches: SearchMetrics[] = []
      for (let offset = 0; ; offset += BATCH) {
        const rows = await db.searchConsole.pagesAtPath(snapshot.id, baseHash, BATCH, offset)
        for (const row of rows) if (identity(row.url) === url) matches.push(row)
        if (rows.length < BATCH) break
      }
      metrics = summarizeSearchMetrics(matches)
    }
    for (let offset = 0; ; offset += BATCH) {
      const rows = await db.searchConsole.inspectionsAtPath(crawl.domainId, baseHash, BATCH, offset)
      for (const row of rows) {
        if (identity(row.url) === url && (!inspection || row.inspectedAt > inspection.inspectedAt))
          inspection = row
      }
      if (rows.length < BATCH) break
    }
  }
  return {
    inside,
    snapshot: sameProperty ? snapshot : null,
    metrics,
    inspection,
    unknown: !inside || !sameProperty || snapshot.truncated,
  }
}
