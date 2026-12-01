import { issuePairReasons, type UnknownReason } from '@seotools/core/crawl/compare'
import type { CrawlComparison } from '@seotools/db'
import { basisChanges, trendBasisOf, type BasisChange } from './dashboard'
import { isMeasured } from './traffic-label'
import {
  ISSUE_GROUPS,
  compareIssueSeverity,
  isPageIssueId,
  issuesOfCategory,
  worstIssueType,
  type IssueCategoryId,
  type IssueGroupId,
  type IssueType,
  type PageIssueId,
} from '@seotools/core/crawl/issues'

export interface IssueCount {
  issue: PageIssueId
  pages: number
  /** Search-result findings on URLs that cannot be indexed: listed, never pending. */
  secondary?: number
}

/**
 * The orders the Issues page and the report offer. Each is a fixed sequence of keys, never a score:
 * - `importance` (the default): importance, then type (`compareIssueSeverity`), then the pages
 *   affected, then the issue id.
 * - `pages`: the pages affected, then importance and type, then the issue id.
 * - `clicks`: the issues Search Console measured (`isMeasured`: some of their URLs covered by the
 *   property) first, by their clicks; then the ones it did not measure, never as if they had 0;
 *   each group then by importance and type, the pages affected and the issue id. Only with
 *   traffic to order by.
 */
export const ISSUE_ORDERS = ['importance', 'pages', 'clicks'] as const
export type IssueOrder = (typeof ISSUE_ORDERS)[number]

/**
 * The order an address asks for; anything else is the default, and so is `clicks` without
 * Search Console traffic to order by (`clicks: false`).
 */
export function parseIssueOrder(
  value: unknown,
  available: { clicks: boolean } = { clicks: false },
): IssueOrder {
  if (value === 'clicks') return available.clicks ? 'clicks' : 'importance'
  return (ISSUE_ORDERS as readonly unknown[]).includes(value) ? (value as IssueOrder) : 'importance'
}

/**
 * What a crawl found, in `order` (see `ISSUE_ORDERS`). The counts are taken as given (the distinct
 * URLs `issueCounts` returns) and so is the traffic: this only sorts them. The issue id breaks every
 * tie, so the same counts always give the same order. Ids the code no longer defines are left out:
 * they are old data without a name to show. An issue missing from `clicks` is not measured.
 */
export function orderIssueCounts<T extends { issue: string; pages: number }>(
  counts: T[],
  order: IssueOrder,
  clicks?: ReadonlyMap<string, { clicks: number; covered: number }>,
): (T & { issue: PageIssueId })[] {
  const severity = (a: PageIssueId, b: PageIssueId) => compareIssueSeverity(a, b)
  const measured = (issue: string) => (isMeasured(clicks?.get(issue)) ? 1 : 0)
  const clicksOf = (issue: string) => (measured(issue) ? (clicks?.get(issue)?.clicks ?? 0) : 0)
  return counts
    .filter((row): row is T & { issue: PageIssueId } => isPageIssueId(row.issue))
    .sort((a, b) =>
      order === 'pages'
        ? b.pages - a.pages || severity(a.issue, b.issue) || a.issue.localeCompare(b.issue)
        : order === 'clicks'
          ? measured(b.issue) - measured(a.issue) ||
            clicksOf(b.issue) - clicksOf(a.issue) ||
            severity(a.issue, b.issue) ||
            b.pages - a.pages ||
            a.issue.localeCompare(b.issue)
          : severity(a.issue, b.issue) || b.pages - a.pages || a.issue.localeCompare(b.issue),
    )
}

/** What a crawl found, worst first and then the most widespread (the `importance` order). */
export function rankIssueCounts(
  counts: { issue: string; pages: number; secondary?: number }[],
): IssueCount[] {
  return orderIssueCounts(counts, 'importance')
}

export interface IssueCategorySummary {
  id: IssueCategoryId
  /** Every issue of the category in its order, the ones nothing has with 0. */
  issues: IssueCount[]
  /** The distinct URLs with at least one issue of the category (never the sum of its rows). */
  total: number
  /** The worst type that was actually found. `null` if nothing was. */
  worst: IssueType | null
}

export interface IssueGroupSummary {
  id: IssueGroupId
  categories: IssueCategorySummary[]
}

/** Every issue there is, in its group and category, with what a crawl found of it. */
export function summariseIssues(
  counts: { issue: string; pages: number }[],
  /** URLs with an issue of each category (`issueCategoryCounts`); a category left out has none. */
  urlsByCategory: { category: string; pages: number }[],
): IssueGroupSummary[] {
  const found = new Map(counts.map(({ issue, pages }) => [issue, pages]))
  const urls = new Map(urlsByCategory.map(({ category, pages }) => [category, pages]))
  return ISSUE_GROUPS.map((group) => ({
    id: group.id,
    categories: group.categories.map((id) => {
      const issues = issuesOfCategory(id).map((issue) => ({
        issue,
        pages: found.get(issue) ?? 0,
      }))
      return {
        id,
        issues,
        total: urls.get(id) ?? 0,
        worst: worstIssueType(issues.filter((row) => row.pages > 0).map((row) => row.issue)),
      }
    }),
  }))
}

/** Counts alone cannot establish applicability or successful checks for every URL. */
export function zeroFindingState(issue: PageIssueId): 'unavailable' | 'noFindings' {
  // No indexing source is collected yet; keep this distinct from crawl indexability.
  return issue === 'indexed-not-in-sitemap' ? 'unavailable' : 'noFindings'
}

/**
 * The reasons shared by every row when none of them can be compared with the previous crawl and
 * all say the same (one notice then replaces a label on each row); `null` otherwise, and then only
 * the rows that cannot be compared keep their label. A row's entry is `null` when it can be
 * compared. Reasons are never dropped: rows that differ keep theirs.
 */
export function sharedIncomparable(rows: (string[] | null)[]): string[] | null {
  const first = rows[0]
  if (!first) return null
  const key = JSON.stringify(first)
  return rows.every((reasons) => reasons !== null && JSON.stringify(reasons) === key) ? first : null
}

/**
 * What differs in how the crawl and the one it is compared with were measured (`basisChanges`):
 * when anything does, no difference between them is a figure. Empty without a base.
 */
export function pairBasisChanges(
  comparison: Pick<CrawlComparison, 'base'>,
  target: Parameters<typeof trendBasisOf>[0],
): BasisChange[] {
  return comparison.base ? basisChanges(trendBasisOf(comparison.base), trendBasisOf(target)) : []
}

/** Why the changes of one issue against the previous crawl cannot be told. */
export type IssueChangeBlock =
  /** The two crawls did not measure the same thing (`basisChanges`): no issue compares. */
  | { kind: 'basis'; changes: BasisChange[] }
  /** The comparison was cut at its limit. */
  | { kind: 'cut' }
  /** In the comparison's words (`CrawlCompare.reasons`). */
  | { kind: 'reasons'; reasons: UnknownReason[] }

/**
 * Why the changes of an issue cannot be told against the previous crawl, or `null` when they can.
 * The pair comes first: crawls that did not measure the same thing compare on nothing, whatever
 * the comparison counted. Then the per-issue reasons win over the pair's notes; none is dropped.
 * Only for a comparison with a base: without one there is nothing to tell. The Issues page and the
 * report both decide with this.
 */
export function issueChangeBlock(
  comparison: Pick<CrawlComparison, 'base' | 'cut' | 'byIssue' | 'notes' | 'findings'>,
  target: Parameters<typeof trendBasisOf>[0],
  issue: string,
): IssueChangeBlock | null {
  const changes = pairBasisChanges(comparison, target)
  if (changes.length > 0) return { kind: 'basis', changes }
  if (comparison.cut) return { kind: 'cut' }
  const own = comparison.byIssue.get(issue)
  const pair = issuePairReasons(comparison.notes, issue)
  if (comparison.findings && pair.length === 0 && !own?.unverified) return null
  return { kind: 'reasons', reasons: own?.reasons.length ? own.reasons : pair }
}
