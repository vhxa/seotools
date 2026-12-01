import type { AuditResultsState } from '@seotools/core/crawl/audit'
import type { Crawl } from '@seotools/db'
import { orderIssueCounts, type IssueOrder } from './pages-issues'

/** Null means unavailable, never an empty set of findings. Older aggregates remain unknown. */
export function homePriorities(
  crawl: Pick<Crawl, 'pagesWithType' | 'pruned'> | null,
  state: AuditResultsState,
  counts: { issue: string; pages: number }[],
  limit = 5,
  /** The order (`importance` by default) and, for `clicks`, the clicks of each issue. */
  order: IssueOrder = 'importance',
  clicks?: ReadonlyMap<string, { clicks: number; covered: number }>,
) {
  if (!crawl || crawl.pruned || !crawl.pagesWithType || state.kind !== 'current') return null
  return orderIssueCounts(
    counts.filter(({ pages }) => pages > 0),
    order,
    clicks,
  ).slice(0, limit)
}
