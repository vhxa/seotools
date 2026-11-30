import {
  JOB_TYPES,
  searchConsoleSyncJobId,
  type SearchConsoleFailure,
  type SearchInspection,
  type SearchMetrics,
} from '@seotools/core'

export type SearchConsoleOutcome = SearchConsoleFailure | 'success' | 'no-data' | 'inspection-quota'
/** Outcomes that say nothing about the property: the installation's Google connection failed. */
export const SEARCH_CONSOLE_CONNECTION_OUTCOMES = [
  'reconnect',
  'not-connected',
  'client-rejected',
] as const satisfies readonly SearchConsoleOutcome[]
export interface SearchConsoleProgress {
  step: 'latest' | 'daily' | 'current' | 'previous' | 'inspection'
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
  previousRows: number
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
      | 'lastInspected'
    >
  >
  daily?: SearchConsoleDaily[]
  snapshot?: SearchConsoleSnapshot
  page?: {
    id: string
    window: 0 | 1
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
  configure(
    domainId: string,
    property: string | null,
    budget: number,
    now?: Date,
  ): Promise<'saved' | 'missing'>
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
  /** A window's rows in URL hash order after `after` (keyset paging: rows written meanwhile never shift a page). */
  pages(
    id: string,
    window: 0 | 1,
    limit: number,
    after?: string | null,
  ): Promise<SearchConsolePage[]>
  /** A window's rows by clicks, then impressions: the inspection order. Snapshots never change. */
  pagesByTraffic(
    id: string,
    window: 0 | 1,
    limit: number,
    offset: number,
  ): Promise<SearchConsolePage[]>
  /** Inspections in URL hash order after `after`, like `pages`: the worker writes while pages read. */
  inspections(
    domainId: string,
    limit: number,
    after?: string | null,
  ): Promise<SearchConsoleInspection[]>
  /** Which of these URLs Google inspected (a refusal is not an inspection). */
  inspectedHashes(domainId: string, hashes: string[]): Promise<string[]>
  inspection(domainId: string, hash: string): Promise<SearchConsoleInspection | null>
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
