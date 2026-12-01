import type { IssueTrafficFigures } from '@seotools/db'

/**
 * What a row says of an issue's Search Console figures (messages under `Issues.traffic`):
 * - `notMeasured`: none of its URLs is covered by the linked property: unknown, never 0.
 * - `rowPartial`: some are: at least what the covered ones got, and how many of how many.
 * - `rowAtLeast`: all are, from a truncated snapshot (Google's row cap): a minimum.
 * - `row`: all are, from a whole snapshot.
 * Pure, for the Issues page, the report and a shared link alike.
 */
export function trafficLabel(
  figures: IssueTrafficFigures | undefined,
  truncated: boolean,
):
  | { key: 'notMeasured' }
  | { key: 'row' | 'rowAtLeast'; values: { clicks: number; impressions: number } }
  | {
      key: 'rowPartial'
      values: { clicks: number; impressions: number; covered: number; urls: number }
    } {
  if (!figures || figures.covered === 0) return { key: 'notMeasured' }
  const { clicks, impressions, covered, urls } = figures
  if (covered < urls) return { key: 'rowPartial', values: { clicks, impressions, covered, urls } }
  return { key: truncated ? 'rowAtLeast' : 'row', values: { clicks, impressions } }
}

/** Whether Search Console measured any URL of the issue: only those are ordered by clicks. */
export const isMeasured = (figures: { covered?: number } | undefined) => (figures?.covered ?? 0) > 0
