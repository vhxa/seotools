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
  type IssueTrafficFigures,
  type TrafficFigures,
} from '@seotools/db'
import {
  dashboardTiles,
  type trendBasisOf,
  type BasisChange,
  type DashboardTile,
} from './dashboard'
import { homePriorities } from './domain-home'
import { issueTrafficFor, type IssueTrafficState } from './issue-traffic'
import { summarizeSearchMetrics } from './search-console-checks'
import {
  issueChangeBlock,
  orderIssueCounts,
  pairBasisChanges,
  parseIssueOrder,
  type IssueOrder,
} from './pages-issues'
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
  /** Search Console figures of those URLs (`IssueTrafficFigures`); `null` without the data. */
  traffic: IssueTrafficFigures | null
}

/** What the report says of Search Console. */
export type ReportSearchConsole =
  /** A snapshot exists, but its figures for this crawl are not worked out yet (a shared link). */
  | { kind: 'pending'; start: string; end: string }
  | {
      kind: 'ready'
      /** The snapshot's current window: Google's final data, dates in Google's time zone. */
      start: string
      end: string
      /** Google's row cap was reached: every figure of the domain's pages is a minimum. */
      truncated: boolean
      /** The domain's own pages (the sync keeps no other host's rows), added up. */
      pages: TrafficFigures
      /**
       * Google's totals for the whole property, which for a domain property include other
       * subdomains: only in the app, never on a shared link.
       */
      property: {
        name: string
        domainProperty: boolean
        totals: TrafficFigures | null
        /** Days of the window Google reported totals for (28 when complete). */
        days: number
      } | null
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
  /** The order of `fixFirst`: the one asked for, or importance without traffic to order by. */
  order: IssueOrder
  /** `clicks` was asked for, but there were no Search Console figures to order by. */
  orderFallback: boolean
  /** `null` unless `state` is `current`. */
  fixFirst: ReportFixItem[] | null
  /** `null`: no complete Search Console snapshot of the linked property. */
  searchConsole: ReportSearchConsole | null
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
    /** The order of "Fix first" (`importance` by default). */
    order?: IssueOrder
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
    order: 'importance',
    orderFallback: false,
    fixFirst: null,
    searchConsole: null,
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

  const live = options.live !== false
  const trafficState = await issueTrafficFor(db, latest, domain.host, { live })
  const traffic = trafficState.kind === 'ready' ? trafficState.traffic : null
  report.order = parseIssueOrder(options.order ?? 'importance', { clicks: traffic !== null })
  report.orderFallback = options.order === 'clicks' && report.order !== 'clicks'
  if (trafficState.kind !== 'none') {
    report.searchConsole = await searchConsoleSummary(db, trafficState, live)
  }

  const priorities = homePriorities(
    latest,
    audit,
    counts,
    REPORT_FIX_FIRST,
    report.order,
    traffic?.byIssue,
  )
  if (priorities) {
    report.fixFirst = await Promise.all(
      priorities.map(async ({ issue, pages }) => ({
        issue,
        pages,
        examples: await pendingExamples(db, latest.id, issue),
        // An issue missing from the traffic has no pending URL Search Console measured.
        traffic: traffic
          ? (traffic.byIssue.get(issue) ?? { clicks: 0, impressions: 0, urls: pages, covered: 0 })
          : null,
      })),
    )
  }
  return report
}

/**
 * What the report says of Search Console: the window and the domain's own pages and, only in the
 * app (`live`), Google's totals for the whole property, which a domain property shares with other
 * subdomains. A shared link shows nothing of the property or of other subdomains.
 */
async function searchConsoleSummary(
  db: Database,
  state: Exclude<IssueTrafficState, { kind: 'none' }>,
  live: boolean,
): Promise<ReportSearchConsole> {
  const { snapshot } = state
  if (state.kind === 'pending') {
    return { kind: 'pending', start: snapshot.currentStart, end: snapshot.finalDay }
  }
  let property: Extract<ReportSearchConsole, { kind: 'ready' }>['property'] = null
  if (live) {
    // Read with the check that this snapshot is still the linked property's newest: a relink and
    // a new sync in between give `null`, and the property's figures are left out rather than
    // shown under another property's name.
    const daily = await db.searchConsole.currentDaily(
      snapshot.domainId,
      snapshot.id,
      snapshot.property,
    )
    if (!daily) {
      return {
        kind: 'ready',
        start: state.traffic.start,
        end: state.traffic.end,
        truncated: state.traffic.truncated,
        pages: state.traffic.pages,
        property: null,
      }
    }
    const totals = summarizeSearchMetrics(daily)
    property = {
      name: snapshot.property,
      domainProperty: snapshot.property.startsWith('sc-domain:'),
      totals: totals ? { clicks: totals.clicks, impressions: totals.impressions } : null,
      days: daily.length,
    }
  }
  return {
    kind: 'ready',
    start: state.traffic.start,
    end: state.traffic.end,
    truncated: state.traffic.truncated,
    pages: state.traffic.pages,
    property,
  }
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
