import {
  readIssueTraffic,
  storeIssueTraffic,
  trafficSnapshot,
  type Crawl,
  type Database,
  type IssueTraffic,
} from '@seotools/db'

/** What a page can say about the Search Console traffic of a crawl's issues. */
export type IssueTrafficState =
  /** No complete Search Console snapshot of the linked property: nothing is shown, no column. */
  | { kind: 'none' }
  /** A snapshot exists, but its traffic was not worked out for this crawl yet (a shared link). */
  | { kind: 'pending'; start: string; end: string }
  | { kind: 'ready'; traffic: IssueTraffic }

/**
 * The traffic of the issues of a crawl (the domain's latest full crawl), from the newest complete
 * snapshot. Read from what the worker stored; worked out (and stored) here only when `live`: a
 * shared report, opened by anyone, never works it out.
 */
export async function issueTrafficFor(
  db: Database,
  crawl: Crawl,
  host: string,
  options: { live: boolean },
): Promise<IssueTrafficState> {
  const snapshot = await trafficSnapshot(db, crawl.domainId)
  if (!snapshot) return { kind: 'none' }
  const traffic = options.live
    ? await storeIssueTraffic(db, crawl, snapshot, host)
    : await readIssueTraffic(db, crawl, snapshot)
  return traffic
    ? { kind: 'ready', traffic }
    : { kind: 'pending', start: snapshot.currentStart, end: snapshot.finalDay }
}
