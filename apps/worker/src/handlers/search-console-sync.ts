import { refreshIssueTraffic } from '@seotools/db'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  crawlUrlHash,
  createSearchConsoleClient,
  eligibleProperties,
  googleDay,
  googleDayOffset,
  googleMonthOffset,
  propertyContains,
  searchConsoleBaseHash,
  searchConsoleSyncPayload,
  SearchConsoleError,
  type Job,
  type createSearchConsoleSettings,
} from '@seotools/core'
import {
  DomainArchivedError,
  searchConsoleRunKey,
  type Database,
  type SearchConsoleLease,
  type SearchConsoleLink,
  type SearchConsoleOutcome,
  type SearchConsoleProgress,
  type SearchConsoleSnapshot,
  type SearchConsoleWrite,
} from '@seotools/db'
import { JobInterruptedError, type JobHandler } from '../types'

const HOUR = 3600_000
const BATCH = 250
const MIN_INSPECTION_INTERVAL = 200
/**
 * Refusals in a row that end the step for the whole domain: Google refusing one URL is about that
 * URL, refusing every one says something is wrong with the requests or the property.
 */
const REFUSALS_IN_A_ROW = 10
const API_ROW_WARNING = 50_000
// Google caps each day of a search type at 50,000 rows. A 28-day request can never exceed this.
const WINDOW_ROW_LIMIT = API_ROW_WARNING * 28
const NO_WORK = Symbol('Search Console sync is no longer active')

type Integration = ReturnType<typeof createSearchConsoleSettings>
type Client = ReturnType<typeof createSearchConsoleClient>
interface Options {
  db: Database
  settings: Integration
  paused: boolean
  client?: Client
  now?: () => Date
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
}

export async function queueDueSearchConsole(
  { db, settings, paused }: Pick<Options, 'db' | 'settings' | 'paused'>,
  now = new Date(),
) {
  if (paused || (await settings.status()).state !== 'connected') return
  const before = new Date(now.getTime() - 20 * HOUR)
  // A sync that failed on the connection is due again an hour after it ran, once reconnected.
  const connectionBefore = new Date(now.getTime() - HOUR)
  let after: string | undefined
  for (;;) {
    const domains = await db.searchConsole.due(before, BATCH, after, connectionBefore)
    for (const id of domains) {
      // `due` applied the age; this only refuses a sync that started since (like Sync now's hour).
      await db.searchConsole.queue(id, HOUR, now).catch((error: unknown) => {
        if (!(error instanceof DomainArchivedError)) throw error
      })
    }
    if (domains.length < BATCH) return
    after = domains.at(-1)
  }
}

function snapshotOf(
  lease: SearchConsoleLease,
  progress: SearchConsoleProgress,
  finalDay: string,
  now: Date,
): SearchConsoleSnapshot {
  return {
    id: progress.snapshotId,
    domainId: lease.domainId,
    property: lease.property,
    finalDay,
    currentStart: googleDayOffset(finalDay, -27),
    previousStart: googleDayOffset(finalDay, -55),
    previousEnd: googleDayOffset(finalDay, -28),
    startedAt: now,
    fetchedAt: null,
    currentRows: 0,
    outside: 0,
    truncated: false,
  }
}

async function* inspectionCandidates(db: Database, domainId: string, snapshotId: string) {
  for (const row of await db.priorityUrls.list(domainId)) yield row.url
  for (let offset = 0; ; offset += BATCH) {
    const rows = await db.searchConsole.pagesByTraffic(snapshotId, BATCH, offset)
    for (const row of rows) yield row.url
    if (rows.length < BATCH) break
  }
  const crawl = await db.crawls.latestWithResults(domainId, 'full')
  if (!crawl) return
  let after = -1
  for (;;) {
    const rows = await db.searchConsole.sitemapCandidates(crawl.id, after, BATCH)
    for (const row of rows) {
      after = row.seq
      yield row.url
    }
    if (rows.length < BATCH) break
  }
}

function newProgress(connectionId: string): SearchConsoleProgress {
  return { connectionId, step: 'latest', snapshotId: randomUUID(), startRow: 0, inspected: 0 }
}

function activeJob(job: Job, domainId: string, link: SearchConsoleLink): SearchConsoleLease | null {
  return job.lockedBy
    ? {
        domainId,
        property: link.property,
        workerId: job.lockedBy,
        runKey: searchConsoleRunKey(job),
      }
    : null
}

export function createSearchConsoleSyncHandler({
  db,
  settings,
  paused,
  client = createSearchConsoleClient(),
  now = () => new Date(),
  wait = (ms, signal) => delay(ms, undefined, { signal }),
}: Options): JobHandler {
  const repo = db.searchConsole
  return async (job, { signal }) => {
    if (paused) return
    const { domainId } = searchConsoleSyncPayload.parse(job.payload)
    const domain = await db.domains.get(domainId)
    const link = await repo.link(domainId)
    if (!domain || domain.archivedAt || !link) return
    const lease = activeJob(job, domainId, link)
    if (!lease) return

    let progress = link.runKey === lease.runKey ? link.progress : newProgress('')
    // The job can be reclaimed after persisting its outcome and before the queue marks it finished.
    if (!progress) return

    const save = async (change: SearchConsoleWrite) => {
      if (!(await repo.write(lease, change, now()))) throw NO_WORK
    }
    const finish = (outcome: SearchConsoleOutcome, successful = false) =>
      save({
        link: {
          outcome,
          progress: null,
          lastInspected: progress?.inspected ?? 0,
          ...(successful ? { lastSuccess: now() } : {}),
        },
      })
    const active = async () => {
      if (signal.aborted) throw new JobInterruptedError()
      if (!(await repo.active(lease))) throw NO_WORK
    }
    /**
     * One request to Google with this run's connection. A 401 gets a new access token and one
     * more try, then the connection is marked to reconnect (`withAccess`): never `forbidden`.
     */
    const google = async <T>(request: (token: string) => Promise<T>) => {
      await active()
      return settings.withAccess(
        async (access) => {
          if (access.connectionId !== progress?.connectionId)
            throw new SearchConsoleError('not-connected')
          await active()
          return request(access.token)
        },
        signal,
        active,
      )
    }

    const beforeRequest = async () => {
      if (!progress?.connectionId) throw new SearchConsoleError('not-connected')
      await settings.assertCurrent(progress.connectionId)
      await active()
    }

    /** The property is still one of this domain's for the connected account, as Google says now. */
    const propertyGranted = async () =>
      eligibleProperties(
        domain.host,
        await google((token) => client.sites(token, signal, beforeRequest)),
      ).includes(lease.property)

    /**
     * Google's status when it refused to inspect one URL: a 4xx about that URL. Not quota, token or
     * connection errors, which concern every URL; a 403 only once Google still lists the property.
     */
    const refusalOf = async (error: unknown) => {
      if (!(error instanceof SearchConsoleError) || error.status === undefined) return null
      const { category, status } = error
      if (category !== 'http' && category !== 'forbidden' && category !== 'not-found') return null
      if (status < 400 || status >= 500 || status === 401 || status === 429) return null
      if (status === 403 && !(await propertyGranted())) throw new SearchConsoleError('forbidden')
      return status
    }

    try {
      if (link.runKey !== lease.runKey) {
        await save({
          abandonIncomplete: true,
          link: {
            runKey: lease.runKey,
            progress,
            lastAttempt: now(),
            outcome: null,
            lastInspected: 0,
          },
        })
      }
      await active()
      const access = await settings.token(signal, active)
      if (progress.connectionId !== access.connectionId) {
        progress = newProgress(access.connectionId)
        await save({ abandonIncomplete: true, link: { progress, outcome: null } })
      }
      if (!(await propertyGranted())) throw new SearchConsoleError('forbidden')

      if (progress.step === 'latest') {
        const today = googleDay(now())
        const { rows } = await google((token) =>
          client.analytics(
            token,
            lease.property,
            googleDayOffset(today, -19),
            today,
            'date',
            0,
            signal,
            beforeRequest,
          ),
        )
        const finalDay = rows
          .map(({ keys: [day] }) => day)
          .sort()
          .at(-1)
        if (!finalDay) return finish('no-data')
        progress = { ...progress, finalDay, step: 'daily' }
        await save({ snapshot: snapshotOf(lease, progress, finalDay, now()), link: { progress } })
      }
      const draft = await repo.snapshot(domainId, progress.snapshotId)
      if (!draft) throw new SearchConsoleError('invalid-response')
      const snapshot = draft

      if (progress.step === 'daily') {
        const latest = await repo.latestDaily(domainId)
        const earliest = googleMonthOffset(snapshot.finalDay, -16)
        const start = latest ? googleDayOffset(latest, 1) : earliest
        const { rows } =
          start <= snapshot.finalDay
            ? await google((token) =>
                client.analytics(
                  token,
                  lease.property,
                  start < earliest ? earliest : start,
                  snapshot.finalDay,
                  'date',
                  0,
                  signal,
                  beforeRequest,
                ),
              )
            : { rows: [] }
        progress = { ...progress, step: 'current' }
        await save({
          daily: rows.map(({ keys: [day], ...metrics }) => ({ day, ...metrics })),
          link: { progress },
        })
      }

      // Page rows of the current 28 days only: nothing reads the previous window's page rows (the
      // comparison with the previous 28 days uses the daily totals).
      while (progress.step === 'current') {
        const startRow: number = progress.startRow
        const { rows, next } = await google((token) =>
          client.analytics(
            token,
            lease.property,
            snapshot.currentStart,
            snapshot.finalDay,
            'page',
            startRow,
            signal,
            beforeRequest,
          ),
        )
        const total = progress.startRow + rows.length
        const remaining = next !== null && next < WINDOW_ROW_LIMIT
        let outside = 0
        const pages = rows.flatMap(({ keys: [url], ...metrics }) => {
          const baseHash = searchConsoleBaseHash(url)
          if (!baseHash || !propertyContains(lease.property, domain.host, url)) {
            outside++
            return []
          }
          return [{ url, urlHash: crawlUrlHash(url), baseHash, ...metrics }]
        })
        progress = {
          ...progress,
          startRow: remaining ? next : 0,
          step: remaining ? progress.step : 'inspection',
        }
        await save({
          page: {
            id: snapshot.id,
            rows: pages,
            outside,
            truncated: total >= API_ROW_WARNING,
          },
          ...(progress.step === 'inspection' ? { publish: snapshot.id } : {}),
          link: { progress },
        })
        // Published: the traffic of the latest crawl's issues follows the new snapshot, before the
        // inspections (which can take the rest of the day). A failure leaves it to the next refresh.
        if (progress.step === 'inspection') await refreshIssueTraffic(db, domainId)
      }

      // Stops recorded for this Google day hold for every later sync that day, Sync now included.
      const day = googleDay(now())
      const stopped = await repo.link(domainId)
      if (stopped?.quotaDay === day) return finish('inspection-quota', true)
      if (stopped?.refusedDay === day) return finish('inspections-refused', true)
      if (!link.budget) return finish('success', true)
      let lastSent = -Infinity
      for await (const url of inspectionCandidates(db, domainId, snapshot.id)) {
        await active()
        if (!propertyContains(lease.property, domain.host, url)) continue
        const baseHash = searchConsoleBaseHash(url)
        if (!baseHash) continue
        const urlHash = crawlUrlHash(url)
        const prior = await repo.inspection(domainId, urlHash)
        if (prior && now().getTime() - prior.inspectedAt.getTime() < 7 * 24 * HOUR) continue
        const pause = MIN_INSPECTION_INTERVAL - (now().getTime() - lastSent)
        if (pause > 0) await wait(pause, signal)
        // A token before the reservation, so a failed refresh spends none of the budget.
        await google(async () => undefined)
        const inspectionDay = googleDay(now())
        if (!(await repo.write(lease, { reserveInspection: { day: inspectionDay } }, now()))) break
        await active()
        lastSent = now().getTime()
        let result
        // What Google answered to the inspection itself. A failure to refresh the access token
        // (during the retry after a 401) or a connection error is not about this URL or the
        // inspection quota: it keeps its own category and ends the step like any other request.
        let answered: unknown = undefined
        try {
          result = await google(async (token) => {
            try {
              return await client.inspect(token, lease.property, url, signal, beforeRequest)
            } catch (error) {
              answered = error
              throw error
            }
          })
        } catch (error) {
          if (error !== answered) throw error
          if (error instanceof SearchConsoleError && error.category === 'quota') {
            await save({ link: { quotaDay: inspectionDay } })
            return finish('inspection-quota', true)
          }
          const refusedStatus = await refusalOf(error)
          if (refusedStatus === null || !(error instanceof SearchConsoleError)) throw error
          // The streak is stored with each refusal, so an interrupted or later sync continues it.
          const streak = ((await repo.link(domainId))?.refusalStreak ?? 0) + 1
          const stop = streak >= REFUSALS_IN_A_ROW
          // Kept like an inspection, so the URL waits 7 days instead of blocking every later one;
          // the refusal that ends the streak and the stop for the day are written together.
          await save({
            inspection: { urlHash, baseHash, url, inspectedAt: now(), result: {}, refusedStatus },
            link: stop
              ? { refusalStreak: 0, refusedDay: inspectionDay }
              : { refusalStreak: streak },
          })
          // Not `forbidden`: Google still lists the property for the account (a lost property
          // ended the sync above). The performance data of this sync is complete.
          if (stop) return finish('inspections-refused', true)
          continue
        }
        progress = { ...progress, inspected: progress.inspected + 1 }
        await save({
          inspection: { urlHash, baseHash, url, inspectedAt: now(), result },
          link: { progress, refusalStreak: 0 },
        })
      }
      return finish('success', true)
    } catch (error) {
      if (signal.aborted || error instanceof JobInterruptedError) throw new JobInterruptedError()
      if (error === NO_WORK) return
      const category = error instanceof SearchConsoleError ? error.category : null
      if (!category) throw error
      const retry =
        ['network', 'timeout', 'http', 'quota'].includes(category) && job.attempts < job.maxAttempts
      if (retry) {
        await save({ link: { outcome: category } }).catch((failure: unknown) => {
          if (failure !== NO_WORK) throw failure
        })
        throw error
      }
      await finish(category).catch((failure: unknown) => {
        if (failure !== NO_WORK) throw failure
      })
    }
  }
}
