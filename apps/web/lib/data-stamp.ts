import { createHash } from 'node:crypto'
import { SEARCH_CONSOLE_CONFIG, searchConsoleSyncJobId } from '@seotools/core'
import { CAPACITY_HARDWARE_KEY, CAPACITY_KEY } from '@seotools/core/capacity'
import type { Database } from '@seotools/db'

/**
 * A short text that changes whenever what a domain's pages show changes without the user doing
 * anything: a crawl or a recheck starts or ends, an analysis is saved, the rules move to a new
 * version. The browser keeps the pages it has visited for a while (`staleTimes` in `next.config.ts`)
 * and asks for this now and then: when it differs, the cached pages are dropped and the current one
 * is drawn again. What the user does themselves reaches the pages through the actions'
 * `revalidatePath`. Not the progress of a running crawl: the pages that show it refresh themselves.
 */
export async function dataStamp(db: Database, domainId: string): Promise<string> {
  const [
    crawls,
    rechecks,
    config,
    explanations,
    capacity,
    hardware,
    searchConsole,
    searchSnapshot,
    google,
    searchJob,
  ] = await Promise.all([
    db.crawls.list(domainId, { limit: 3 }),
    db.verifications.list(domainId, { limit: 1 }),
    db.audit.config(domainId),
    // Why URLs differ between two crawls is worked out by the worker after the crawl, or on demand.
    db.crawls.explanationStamp(domainId),
    db.settings.get(CAPACITY_KEY),
    db.settings.get(CAPACITY_HARDWARE_KEY),
    db.searchConsole.link(domainId),
    db.searchConsole.latestSnapshot(domainId),
    db.settings.get(SEARCH_CONSOLE_CONFIG),
    db.jobs.get(searchConsoleSyncJobId(domainId)),
  ])
  return JSON.stringify([
    crawls.map((crawl) => [
      crawl.id,
      crawl.status,
      crawl.finishedAt?.getTime() ?? null,
      crawl.auditVersion,
      crawl.analysisToken ?? null,
      crawl.issueCatalog,
      crawl.runBuilds,
      crawl.analysisBuild,
    ]),
    rechecks.map((recheck) => [recheck.id, recheck.status, recheck.finishedAt?.getTime() ?? null]),
    config.version,
    config.recomputeError?.version ?? null,
    explanations,
    capacity?.value,
    hardware?.value,
    // What a sync changes on the pages, as each step ends: never `updatedAt`, which every saved
    // inspection moves, so open pages would be drawn again every poll while a sync runs.
    searchConsole && [
      searchConsole.property,
      searchConsole.budget,
      searchConsole.outcome,
      searchConsole.lastSuccess?.getTime() ?? null,
    ],
    searchSnapshot?.id ?? null,
    searchJob?.status,
    google ? createHash('sha256').update(google.value).digest('hex') : null,
  ])
}
