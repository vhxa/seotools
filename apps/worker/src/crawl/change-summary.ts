import type { BuildInfo, Logger } from '@seotools/core'
import { refreshIssueTraffic, storeChangeSummary, type Database } from '@seotools/db'
import { getWorkerBuildInfo } from '../build-info'

/**
 * Stores what changed since the crawl before for the latest full crawl of a domain (the one its
 * dashboard and Issues page show), and the Search Console traffic of its issues, after anything
 * that changes them: an analysis of any of its crawls,
 * the explanation of its pair, a prune or the end of a crawl's history. Pages read it only while its
 * key still matches, and work it out themselves otherwise, so a refresh that fails or never runs
 * only costs time: it never throws (a failure is logged).
 */
export async function refreshChangeSummary(
  db: Database,
  domainId: string,
  options: { build?: BuildInfo; log?: Logger; signal?: AbortSignal } = {},
): Promise<boolean> {
  // The Search Console traffic of its issues follows the same analyses and crawls; it does not
  // depend on the build. A failure is logged and left to the next refresh.
  await refreshIssueTraffic(db, domainId, (err) =>
    options.log?.warn({ err, domainId }, 'could not store the Search Console traffic of issues'),
  )
  const build = options.build ?? getWorkerBuildInfo()
  if (!build.commit) return false
  try {
    const latest = await db.crawls.latestWithResults(domainId, 'full')
    if (!latest || latest.pruned) return false
    return await storeChangeSummary({
      db,
      target: latest,
      build,
      ...(options.signal ? { signal: options.signal } : {}),
    })
  } catch (err) {
    options.log?.warn({ err, domainId }, 'could not store what changed since the crawl before')
    return false
  }
}

/**
 * `refreshChangeSummary` for every domain that is not archived: at startup (a new build stores its
 * own) and periodically (crawls deleted or whose history ended since). A domain whose stored result
 * is current costs a few small reads.
 */
export async function refreshChangeSummaries(options: {
  db: Database
  log: Logger
  stopped?: () => boolean
  build?: BuildInfo
}): Promise<number> {
  const { db, log } = options
  let current = 0
  for (const company of await db.companies.list()) {
    for (const domain of company.domains) {
      if (options.stopped?.()) return current
      if (domain.archivedAt) continue
      const refreshed = await refreshChangeSummary(db, domain.id, {
        log,
        ...(options.build ? { build: options.build } : {}),
      })
      if (refreshed) current++
    }
  }
  return current
}
