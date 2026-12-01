import {
  JOB_TYPES,
  searchConsoleSyncJobId,
  type SearchConsoleFailure,
  type SearchInspection,
  type SearchMetrics,
} from '@seotools/core'

/**
 * `inspections-refused`: Google refused to inspect `REFUSALS_IN_A_ROW` URLs in a row (each a 4xx
 * about that URL, with the property still listed for the account), so inspections stop for the day.
 */
export type SearchConsoleOutcome =
  SearchConsoleFailure | 'success' | 'no-data' | 'inspection-quota' | 'inspections-refused'
/** Outcomes that say nothing about the property: the installation's Google connection failed. */
export const SEARCH_CONSOLE_CONNECTION_OUTCOMES = [
  'reconnect',
  'not-connected',
  'client-rejected',
] as const satisfies readonly SearchConsoleOutcome[]
export interface SearchConsoleProgress {
  /** `current`: the 28-day page rows. The previous 28 days are compared from the daily totals. */
  step: 'latest' | 'daily' | 'current' | 'inspection'
  snapshotId: string
  connectionId: string
  finalDay?: string
  startRow: number
  inspected: number
}
export interface SearchConsoleLink {
  domainId: string
  property: string
  budget: number
  lastAttempt: Date | null
  lastSuccess: Date | null
  updatedAt: Date
  outcome: SearchConsoleOutcome | null
  runKey: string | null
  progress: SearchConsoleProgress | null
  inspectionDay: string | null
  inspectionAttempts: number
  quotaDay: string | null
  /** Google's date on which inspections stopped after refusals in a row (`inspections-refused`). */
  refusedDay: string | null
  /** Inspections Google refused in a row, across syncs; reset by an inspection or by a stop. */
  refusalStreak: number
  lastInspected: number
}

export interface SearchConsoleSnapshot {
  id: string
  domainId: string
  property: string
  finalDay: string
  currentStart: string
  previousStart: string
  previousEnd: string
  startedAt: Date
  fetchedAt: Date | null
  currentRows: number
  outside: number
  truncated: boolean
}

export interface SearchConsolePage extends SearchMetrics {
  urlHash: string
  baseHash: string
  url: string
}
export interface SearchConsoleDaily extends SearchMetrics {
  day: string
}
export interface SearchConsoleInspection {
  urlHash: string
  baseHash: string
  url: string
  /** When Google inspected the URL, or refused to. */
  inspectedAt: Date
  result: SearchInspection
  /**
   * Google's HTTP status when it refused to inspect this URL (a 4xx for this URL alone); `result`
   * is then empty. It is skipped for 7 days like an inspection, and never counts as inspected.
   */
  refusedStatus?: number | null
}
/** The link an editor's form showed: its property and budget, or `property: null` for none. */
export interface SearchConsoleExpectedLink {
  property: string | null
  budget: number
}
/** Whether `link` is still what the form showed (with no link, its budget is not compared). */
export function isExpectedLink(
  link: { property: string; budget: number } | null | undefined,
  expected: SearchConsoleExpectedLink,
) {
  return link
    ? link.property === expected.property && link.budget === expected.budget
    : expected.property === null
}

export interface SearchConsoleLease {
  domainId: string
  workerId: string
  runKey: string
  property: string
}

export interface SearchConsoleWrite {
  link?: Partial<
    Pick<
      SearchConsoleLink,
      | 'lastAttempt'
      | 'lastSuccess'
      | 'outcome'
      | 'runKey'
      | 'progress'
      | 'quotaDay'
      | 'refusedDay'
      | 'refusalStreak'
      | 'lastInspected'
    >
  >
  daily?: SearchConsoleDaily[]
  snapshot?: SearchConsoleSnapshot
  page?: {
    id: string
    rows: SearchConsolePage[]
    outside: number
    truncated: boolean
  }
  publish?: string
  inspection?: SearchConsoleInspection
  reserveInspection?: { day: string }
  abandonIncomplete?: boolean
}

export interface SearchConsoleRepository {
  link(domainId: string): Promise<SearchConsoleLink | null>
  /**
   * Links `property` (or none) with this budget. With `expected` (what an editor's form showed: a
   * property and its budget, or `null` for no link), only while the link is still exactly that:
   * one changed meanwhile, its budget included, is `changed` and left untouched.
   */
  configure(
    domainId: string,
    property: string | null,
    budget: number,
    now?: Date,
    expected?: SearchConsoleExpectedLink,
  ): Promise<'saved' | 'changed' | 'missing'>
  /**
   * Changes only the daily inspection budget, and only while the domain is still linked to
   * `property` (with `expectedBudget`, when given, as its budget): a link removed, replaced or
   * given another budget meanwhile is `changed`, never brought back or overwritten.
   */
  setBudget(
    domainId: string,
    property: string,
    budget: number,
    now?: Date,
    expectedBudget?: number,
  ): Promise<'saved' | 'changed' | 'missing'>
  /**
   * Linked, non-archived domains whose last attempt is older than `before`, or, when given, whose
   * last attempt failed on the Google connection (`SEARCH_CONSOLE_CONNECTION_OUTCOMES`) and is
   * older than `connectionBefore`: once an administrator reconnects they need not wait a day.
   */
  due(before: Date, limit: number, after?: string, connectionBefore?: Date): Promise<string[]>
  queue(
    domainId: string,
    minimumAgeMs: number,
    now?: Date,
  ): Promise<'queued' | 'busy' | 'throttled' | 'missing'>
  active(lease: SearchConsoleLease): Promise<boolean>
  write(lease: SearchConsoleLease, change: SearchConsoleWrite, now?: Date): Promise<boolean>
  latestDaily(domainId: string): Promise<string | null>
  daily(domainId: string, start: string, end: string): Promise<SearchConsoleDaily[]>
  latestSnapshot(domainId: string): Promise<SearchConsoleSnapshot | null>
  snapshot(domainId: string, id: string): Promise<SearchConsoleSnapshot | null>
  /** A snapshot's page rows in URL hash order after `after` (keyset paging). */
  pages(id: string, limit: number, after?: string | null): Promise<SearchConsolePage[]>
  /** A snapshot's page rows by clicks, then impressions: the inspection order. Snapshots never change. */
  pagesByTraffic(id: string, limit: number, offset: number): Promise<SearchConsolePage[]>
  /** Inspections in URL hash order after `after`, like `pages`: the worker writes while pages read. */
  inspections(
    domainId: string,
    limit: number,
    after?: string | null,
  ): Promise<SearchConsoleInspection[]>
  /** Which of these URLs Google inspected (a refusal is not an inspection). */
  inspectedHashes(domainId: string, hashes: string[]): Promise<string[]>
  inspection(domainId: string, hash: string): Promise<SearchConsoleInspection | null>
  /** A snapshot's page rows at these paths (`baseHash`): every Google address of those URLs. */
  pagesAtBases(id: string, baseHashes: string[]): Promise<SearchConsolePage[]>
  /** A snapshot's page rows added up: the domain's own pages (no other host's rows are kept). */
  pageTotals(id: string): Promise<{ clicks: number; impressions: number }>
  /**
   * The property's daily totals of a snapshot's current window, read together with the check
   * that the domain is still linked to `property` and `snapshotId` is still its newest published
   * snapshot (one transaction): `null` when either changed, so a figure never carries the name
   * of another property.
   */
  currentDaily(
    domainId: string,
    snapshotId: string,
    property: string,
  ): Promise<SearchConsoleDaily[] | null>
  pagesAtPath(
    id: string,
    baseHash: string,
    limit: number,
    offset: number,
  ): Promise<SearchConsolePage[]>
  inspectionsAtPath(
    domainId: string,
    baseHash: string,
    limit: number,
    offset: number,
  ): Promise<SearchConsoleInspection[]>
  sitemapCandidates(
    crawlId: string,
    after: number,
    limit: number,
  ): Promise<{ seq: number; url: string; urlHash: string }[]>
}

export function searchConsoleJob(domainId: string, now: Date) {
  return {
    id: searchConsoleSyncJobId(domainId),
    type: JOB_TYPES.searchConsoleSync,
    payload: JSON.stringify({ domainId }),
    status: 'pending' as const,
    attempts: 0,
    maxAttempts: 3,
    runAt: now,
    lockedAt: null,
    lockedBy: null,
    lastError: null,
    result: null,
    createdAt: now,
    updatedAt: now,
  }
}

export function searchConsoleRunKey(job: { createdAt: Date }) {
  return job.createdAt.toISOString()
}

export const readSearchConsoleProgress = (raw: string | null) =>
  raw ? (JSON.parse(raw) as SearchConsoleProgress) : null
