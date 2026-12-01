import { crawlUrlHash, searchConsoleBaseHash } from '@seotools/core'
import { searchConsoleRunKey } from '../search-console'
import type { Database } from '../types'

/**
 * Publishes a complete Search Console snapshot of these page rows, as the worker's sync does: the
 * domain is linked to `property` (the first row's origin by default), the sync job claimed, the
 * snapshot written, its rows saved and published. For tests and the E2E seed; no request is made.
 */
export async function publishSearchConsoleSnapshot(
  db: Database,
  domainId: string,
  rows: { url: string; clicks: number; impressions: number }[],
  options: {
    id?: string
    truncated?: boolean
    property?: string
    finalDay?: string
    /** Google's daily totals for the whole property (other subdomains included). */
    daily?: { day: string; clicks: number; impressions: number }[]
  } = {},
) {
  const now = new Date()
  const property = options.property ?? new URL(rows[0]?.url ?? 'https://example.com/').origin + '/'
  const link = await db.searchConsole.link(domainId)
  // A new property (or none before) queues a sync; the same one keeps its link and is queued here.
  if (link?.property !== property) await db.searchConsole.configure(domainId, property, 2, now)
  else await db.searchConsole.queue(domainId, 0, now)
  const workerId = `traffic-${options.id ?? 'snapshot'}`
  const [job] = await db.jobs.claim({ workerId, now, limit: 1, types: ['search-console.sync'] })
  if (!job) throw new Error('no Search Console sync to claim')
  const lease = { domainId, property, workerId, runKey: searchConsoleRunKey(job) }
  const snapshot = {
    id: options.id ?? 'traffic-snapshot',
    domainId,
    property,
    finalDay: options.finalDay ?? '2026-11-28',
    currentStart: '2026-11-01',
    previousStart: '2026-10-04',
    previousEnd: '2026-10-31',
    startedAt: now,
    fetchedAt: null,
    currentRows: 0,
    outside: 0,
    truncated: false,
  }
  const daily = (options.daily ?? []).map((row) => ({
    ...row,
    ctr: row.impressions ? row.clicks / row.impressions : 0,
    position: 3,
  }))
  if (!(await db.searchConsole.write(lease, { snapshot, daily }))) {
    throw new Error('snapshot not saved')
  }
  await db.searchConsole.write(lease, {
    page: {
      id: snapshot.id,
      rows: rows.map(({ url, clicks, impressions }) => ({
        url,
        urlHash: crawlUrlHash(url),
        baseHash: searchConsoleBaseHash(url)!,
        clicks,
        impressions,
        ctr: impressions ? clicks / impressions : 0,
        position: 3,
      })),
      outside: 0,
      truncated: options.truncated ?? false,
    },
  })
  await db.searchConsole.write(lease, { publish: snapshot.id })
  await db.jobs.complete({ id: job.id, workerId })
  const published = await db.searchConsole.latestSnapshot(domainId)
  if (published?.id !== snapshot.id) throw new Error('snapshot not published')
  return published
}
