import type { BuildInfo, VitalMetrics } from '@seotools/core'
import { auditResultsState } from '@seotools/core/crawl/audit'
import type { UnknownReason } from '@seotools/core/crawl/compare'
import { PAGE_ISSUE_IDS, isPageIssueId, type PageIssueId } from '@seotools/core/crawl/issues'
import {
  comparisonHistory,
  compareWithPreviousStored,
  readStoredComparison,
  type Crawl,
  type CrawlComparison,
  type Database,
  type Domain,
} from '@seotools/db'
import {
  dashboardTiles,
  type trendBasisOf,
  type BasisChange,
  type DashboardTile,
} from './dashboard'
import { homePriorities } from './domain-home'
import { issueChangeBlock, orderIssueCounts, pairBasisChanges } from './pages-issues'
import { detailHref, parseDetailQuery } from './pages-query'
import { isRenderedCrawl } from './rendering'

/**
 * Where an issue of the report leads inside the app: its URLs in the crawl the report summarises,
 * even once a newer crawl has finished.
 */
export function reportIssueHref(host: string, crawlId: string, issue: PageIssueId): string {
  return detailHref(host, parseDetailQuery({}), { issue, crawl: crawlId })
}

/** Issue types in the "Fix first" list of a report. */
export const REPORT_FIX_FIRST = 15
/** Example URLs per issue type in a report. */
export const REPORT_EXAMPLES = 5

export interface ReportFixItem {
  issue: PageIssueId
  /** Distinct URLs with it, as the Issues page counts them (`issueCounts().pages`). */
  pages: number
  /** Up to `REPORT_EXAMPLES` full URLs that have it pending, shallowest first. */
  examples: string[]
}

export interface ReportChangeRow {
  issue: PageIssueId
  fresh: number
  back: number
  resolved: number
}

/**
 * What differs between the two crawls, without a single configured value: a shared report says
 * that the ignored parameters changed, never which ones. Every other kind of `BasisChange` carries
 * only names of settings, modes or a fact, never what was configured.
 */
export type ReportBasisChange =
  Exclude<BasisChange, { kind: 'ignoredAdded' | 'ignoredRemoved' }> | { kind: 'ignoredParameters' }

/** `changes` without configured values (`ReportBasisChange`), each kind once. */
export function reportBasisChanges(changes: BasisChange[]): ReportBasisChange[] {
  const result: ReportBasisChange[] = []
  for (const change of changes) {
    if (change.kind === 'ignoredAdded' || change.kind === 'ignoredRemoved') {
      if (!result.some((entry) => entry.kind === 'ignoredParameters')) {
        result.push({ kind: 'ignoredParameters' })
      }
    } else result.push(change)
  }
  return result
}

/** What changed since the previous full crawl, as far as it can be told. */
export type ReportChanges =
  /** No earlier full crawl with results: this is the first. */
  | { kind: 'first' }
  /** Earlier full crawls exist, but none that completed and kept its results to compare with. */
  | { kind: 'noBase' }
  /** A shared link and nothing stored yet for the pair: not worked out on the request. */
  | { kind: 'pending'; baseAt: Date }
  /** The two crawls did not measure the same thing (`basisChanges`): no difference is shown. */
  | { kind: 'notComparable'; baseAt: Date; changes: ReportBasisChange[] }
  /** Findings could not be compared at all, for these reasons (in `CrawlCompare.reasons`). */
  | { kind: 'findingsUnknown'; baseAt: Date; reasons: UnknownReason[] }
  | {
      kind: 'compared'
      baseAt: Date
      /** Issues whose changes are known and not zero, in importance order. */
      rows: ReportChangeRow[]
      /** Issue types whose changes cannot be told, and why; never counted as new or resolved. */
      unknown: { issues: number; cut: boolean; reasons: UnknownReason[] }
    }

export type ReportState =
  /** No full crawl with results. */
  | 'noCrawl'
  /** Its detailed results were pruned: only the figures remain. */
  | 'pruned'
  /** It was not checked for issues. */
  | 'notChecked'
  /** Its analysis is behind the current audit configuration (pending or failed). */
  | 'stale'
  | 'current'

export interface ReportData {
  host: string
  generatedAt: Date
  crawl: {
    /** For links inside the app only: the body never shows it, and a shared link has none. */
    id: string
    finishedAt: Date
    rendered: boolean
    /** It stopped at its URL limit: the figures do not cover the whole site. */
    incomplete: boolean
    urlsCount: number
  } | null
  state: ReportState
  tiles: DashboardTile[]
  unknownIndexability: number
  changes: ReportChanges | null
  /** `null` unless `state` is `current`. */
  fixFirst: ReportFixItem[] | null
  /** Findings the audit rules accept, which are not listed as something to fix. */
  accepted: number
  /** The origin's Core Web Vitals collected with this crawl; `null` when none were. */
  vitals: { phone: VitalMetrics | null; desktop: VitalMetrics | null } | null
}

/**
 * Everything a report shows of a domain's latest full crawl, read with the same definitions as the
 * dashboard (figures), the Issues page (counts, comparison) and the domain's vitals. Reads only.
 */
export async function loadReport(
  db: Database,
  domain: Pick<Domain, 'id' | 'host'>,
  options: {
    build: BuildInfo
    now?: Date
    /**
     * `false` (a shared link, opened by anyone): the comparison with the previous crawl is only
     * read from what the worker stored, never worked out on the request; without a current one the
     * changes are `pending`. The page in the app may work it out.
     */
    live?: boolean
  },
): Promise<ReportData> {
  const generatedAt = options.now ?? new Date()
  const [latest, config] = await Promise.all([
    db.crawls.latestWithResults(domain.id, 'full'),
    db.audit.config(domain.id),
  ])
  const base: ReportData = {
    host: domain.host,
    generatedAt,
    crawl: null,
    state: 'noCrawl',
    tiles: dashboardTiles(null),
    unknownIndexability: 0,
    changes: null,
    fixFirst: null,
    accepted: 0,
    vitals: null,
  }
  if (!latest) return base

  const audit = auditResultsState(latest, config)
  const checked = latest.pagesWithType !== null
  const state: ReportState = latest.pruned
    ? 'pruned'
    : !checked
      ? 'notChecked'
      : audit.kind === 'current'
        ? 'current'
        : 'stale'
  const report: ReportData = {
    ...base,
    crawl: {
      id: latest.id,
      finishedAt: latest.finishedAt ?? latest.createdAt,
      rendered: isRenderedCrawl(latest),
      incomplete: latest.status === 'incomplete',
      urlsCount: latest.urlsCount,
    },
    state,
    tiles: dashboardTiles(latest),
    unknownIndexability: latest.pagesAudit?.unknownIndexability ?? 0,
  }

  const vitals = await db.vitals.origins(latest.id)
  const factor = (name: string) =>
    vitals.find((row) => row.formFactor === name && row.status === 'collected') ?? null
  const phone = factor('PHONE')
  const desktop = factor('DESKTOP')
  if (phone || desktop) report.vitals = { phone, desktop }

  if (latest.pruned || !checked) return report

  const [counts, acceptedCounts, history] = await Promise.all([
    db.crawls.issueCounts(latest.id),
    db.crawls.acceptedCounts(latest.id),
    comparisonHistory(db, latest),
  ])
  report.accepted = acceptedCounts
    .filter((row) => isPageIssueId(row.issue))
    .reduce((sum, row) => sum + row.pages, 0)
  report.changes = await changesOf(db, latest, history, counts, options)

  const priorities = homePriorities(latest, audit, counts, REPORT_FIX_FIRST)
  if (priorities) {
    report.fixFirst = await Promise.all(
      priorities.map(async ({ issue, pages }) => ({
        issue,
        pages,
        examples: await pendingExamples(db, latest.id, issue),
      })),
    )
  }
  return report
}

/** Up to `REPORT_EXAMPLES` URLs that have the issue pending, in the pages table's default order. */
async function pendingExamples(db: Database, crawlId: string, issue: PageIssueId) {
  // Pending only, in SQL before the limit: a search-result finding on a page the crawl saw as not
  // indexable is secondary (`isSecondaryFinding`), never something to fix first.
  const urls = await db.crawls.listUrls({
    crawlId,
    view: 'all',
    issue,
    pendingIssue: true,
    limit: REPORT_EXAMPLES,
    offset: 0,
  })
  return urls.map((url) => url.url)
}

/**
 * What changed since the previous full crawl, with no comparison work when it would show nothing:
 * without a base, or when the pair did not measure the same thing (`basisChanges`). Otherwise the
 * comparison is exact, read from what the worker stored, and worked out only when `live`.
 */
async function changesOf(
  db: Database,
  latest: Crawl,
  history: Awaited<ReturnType<typeof comparisonHistory>>,
  counts: { issue: string; pages: number }[],
  options: { build: BuildInfo; live?: boolean },
): Promise<ReportChanges> {
  const { base, earlier } = history
  if (!base) return { kind: earlier.length === 0 ? 'first' : 'noBase' }
  const changes = pairBasisChanges({ base }, latest)
  if (changes.length > 0) {
    return {
      kind: 'notComparable',
      baseAt: base.finishedAt ?? base.createdAt,
      changes: reportBasisChanges(changes),
    }
  }
  const input = { db, target: latest, build: options.build, exact: true }
  const comparison =
    options.live === false
      ? await readStoredComparison(input)
      : await compareWithPreviousStored(input)
  return comparison
    ? reportChanges(latest, comparison, counts)
    : { kind: 'pending', baseAt: base.finishedAt ?? base.createdAt }
}

/**
 * What changed since the previous full crawl, saying only what is known: nothing when the crawls
 * did not measure the same thing, and only the issues whose changes can be told otherwise (the
 * same rule as the Issues page, `issueChangeBlock`). Pure.
 */
export function reportChanges(
  latest: Parameters<typeof trendBasisOf>[0],
  comparison: CrawlComparison,
  counts: { issue: string; pages: number }[],
): ReportChanges {
  const previous = comparison.base
  if (!previous) return { kind: comparison.state === 'first' ? 'first' : 'noBase' }
  const baseAt = previous.finishedAt ?? previous.createdAt
  const changes = pairBasisChanges(comparison, latest)
  if (changes.length > 0) {
    return { kind: 'notComparable', baseAt, changes: reportBasisChanges(changes) }
  }
  if (!comparison.findings) {
    const reasons = new Set<UnknownReason>()
    for (const issue of PAGE_ISSUE_IDS) {
      const block = issueChangeBlock(comparison, latest, issue)
      if (block?.kind === 'reasons') for (const reason of block.reasons) reasons.add(reason)
    }
    return { kind: 'findingsUnknown', baseAt, reasons: [...reasons] }
  }
  // Every issue the crawl has or whose findings changed: each is either known or unknown.
  const issues = new Set<PageIssueId>(
    [
      ...counts.filter((row) => row.pages > 0).map((row) => row.issue),
      ...comparison.byIssue.keys(),
    ].filter(isPageIssueId),
  )
  const rows: ReportChangeRow[] = []
  const unknown = { issues: 0, cut: false, reasons: new Set<UnknownReason>() }
  for (const issue of issues) {
    const block = issueChangeBlock(comparison, latest, issue)
    if (block) {
      unknown.issues += 1
      if (block.kind === 'cut') unknown.cut = true
      if (block.kind === 'reasons') for (const reason of block.reasons) unknown.reasons.add(reason)
      continue
    }
    const tally = comparison.byIssue.get(issue)
    if (tally && tally.fresh + tally.back + tally.resolved > 0) {
      rows.push({ issue, fresh: tally.fresh, back: tally.back, resolved: tally.resolved })
    }
  }
  return {
    kind: 'compared',
    baseAt,
    // Importance first, as everywhere; then the most changes, then the id.
    rows: orderIssueCounts(
      rows.map((row) => ({ ...row, pages: row.fresh + row.back + row.resolved })),
      'importance',
    ).map(({ issue, fresh, back, resolved }) => ({ issue, fresh, back, resolved })),
    unknown: { issues: unknown.issues, cut: unknown.cut, reasons: [...unknown.reasons] },
  }
}
