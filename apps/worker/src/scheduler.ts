import { getWorkerBuildInfo } from './build-info'
import { nextScheduledRun, type Logger } from '@seotools/core'
import {
  DomainArchivedError,
  type CrawlSchedule,
  type CrawlScheduleOutcome,
  type Database,
} from '@seotools/db'

const DUE_BATCH = 100

/**
 * How often due schedules, favicon, crawl file and Search Console checks are looked for. Nothing is
 * to the second: each loop's `due` query decides, so a missed or failed tick costs 30 seconds.
 */
export const SCHEDULER_INTERVAL_MS = 30_000

/** `null` when the domain was archived after the schedule was picked: nothing ran, nothing to record. */
async function fire(db: Database, schedule: CrawlSchedule): Promise<CrawlScheduleOutcome | null> {
  if (schedule.type === 'priority') {
    const priorities = await db.priorityUrls.list(schedule.domainId)
    if (priorities.length === 0) return 'skipped-empty'
  }
  try {
    const crawl = await db.crawls.start({
      domainId: schedule.domainId,
      type: schedule.type,
      trigger: 'schedule',
      build: getWorkerBuildInfo(),
    })
    return crawl ? 'started' : 'skipped-active'
  } catch (error) {
    if (error instanceof DomainArchivedError) return null
    throw error
  }
}

/**
 * Starts the crawls that are due, and cleans up after crawls whose job gave up. A worker that was
 * down catches up with one run per schedule, not with every run it missed.
 */
export async function runDueSchedules(
  db: Database,
  log: Logger,
  now = new Date(),
  options: { paused?: boolean } = {},
) {
  const orphaned = await db.crawls.failOrphaned()
  if (orphaned > 0) log.warn({ orphaned }, 'failed crawls whose job gave up')
  const orphanedRechecks = await db.verifications.failOrphaned()
  if (orphanedRechecks > 0) {
    log.warn({ orphaned: orphanedRechecks }, 'failed rechecks whose job gave up')
  }

  // Paused on purpose (`SEOTOOLS_PAUSE_AUTOMATION`): nothing is claimed, so no run is lost or advanced.
  if (options.paused) return

  for (const schedule of await db.crawlSchedules.due({ now, limit: DUE_BATCH })) {
    const claimed = await db.crawlSchedules.advance({
      id: schedule.id,
      expectedNextRunAt: schedule.nextRunAt,
      nextRunAt: nextScheduledRun(schedule, now),
      now,
    })
    // Another worker got to this run first.
    if (!claimed) continue
    const outcome = await fire(db, schedule)
    if (outcome === null) {
      log.info({ scheduleId: schedule.id }, 'scheduled crawl skipped: the domain is archived')
      continue
    }
    await db.crawlSchedules.recordOutcome({ id: schedule.id, outcome })
    log.info({ scheduleId: schedule.id, type: schedule.type, outcome }, 'scheduled crawl fired')
  }
}
