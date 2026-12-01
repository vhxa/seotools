import {
  crawlUrlHash,
  createLogger,
  createSearchConsoleClient,
  createSearchConsoleSettings,
  JOB_TYPES,
  SEARCH_CONSOLE_SCOPE,
  searchConsoleSyncJobId,
  type Job,
} from '@seotools/core'
import { createCompany, readIssueTraffic } from '@seotools/db'
import { createTestDatabase, type Database } from '@seotools/db/test'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { runCrawl } from '../crawl/engine'
import { fakeSite } from '../crawl/fake-site'
import { page, SITE, sitemapOf, UNPACED } from '../crawl/test-site'
import { SCHEDULER_INTERVAL_MS } from '../scheduler'
import { JobInterruptedError } from '../types'
import { createSearchConsoleSyncHandler, queueDueSearchConsole } from './search-console-sync'

const host = 'example.com'
const property = 'sc-domain:example.com'
const callback = 'https://tools.example.test/api/integrations/google/callback'
const finalDay = '2026-03-10'
const log = createLogger('test', 'silent')
const metrics = { clicks: 4, impressions: 12, ctr: 1 / 3, position: 2 }

let db: Database
let domainId: string
let clock: number
const now = () => new Date(clock)
const controller = () => new AbortController()
const ctx = (stop = controller()) => ({ signal: stop.signal, log, getMailer: async () => null })
const tokenResponse = () =>
  Response.json({
    access_token: 'fixture-access',
    token_type: 'Bearer',
    expires_in: 3600,
    refresh_token: 'fixture-refresh',
    scope: SEARCH_CONSOLE_SCOPE,
    id_token: `header.${Buffer.from(
      JSON.stringify({
        aud: 'fixture',
        iss: 'https://accounts.google.com',
        email: 'google@example.test',
        exp: Math.floor(clock / 1000) + 60,
      }),
    ).toString('base64url')}.signature`,
  })

beforeEach(async () => {
  db = await createTestDatabase()
  clock = Date.parse('2026-03-12T12:00:00Z')
  const company = await createCompany(db, { name: 'Search', domain: host })
  if (!company.ok) throw new Error('test domain')
  domainId = company.domain.id
})
afterEach(async () => {
  await db.close()
})

type AnalyticsRequest = {
  startDate: string
  endDate: string
  dimensions: ['date' | 'page']
  startRow: number
}
type Hook = (stage: string) => Response | undefined

function fixture(
  options: {
    hook?: Hook
    pages?: string[]
    budget?: number
    empty?: boolean
    /** Answers token refreshes instead of a new access token when it returns a response. */
    refresh?: () => Response | undefined
  } = {},
) {
  const calls: string[] = []
  const inspected: string[] = []
  const times: number[] = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') {
      const refreshing = String(init?.body).includes('grant_type=refresh_token')
      return (refreshing && options.refresh?.()) || tokenResponse()
    }
    let stage: string
    let response: () => Response
    if (url.pathname === '/webmasters/v3/sites') {
      stage = 'sites'
      response = () =>
        Response.json({ siteEntry: [{ siteUrl: property, permissionLevel: 'siteOwner' }] })
    } else if (url.pathname.endsWith('/searchAnalytics/query')) {
      const request = JSON.parse(String(init?.body)) as AnalyticsRequest
      if (request.dimensions[0] === 'date') {
        stage = request.startDate > '2025-01-01' ? 'latest' : 'daily'
        response = () =>
          Response.json({ rows: options.empty ? [] : [{ ...metrics, keys: [finalDay] }] })
      } else {
        const window = request.endDate === finalDay ? 'current' : 'previous'
        stage = `${window}:${request.startRow}`
        response = () =>
          Response.json({
            rows:
              window === 'current'
                ? (options.pages ?? [`${SITE}/traffic`])
                    .slice(request.startRow, request.startRow + 25_000)
                    .map((address, i) => ({
                      ...metrics,
                      clicks: i === 0 ? 8 : i === 1 ? 1 : 0,
                      impressions: i === 2 ? 80 : 12,
                      keys: [address],
                    }))
                : [],
          })
      }
    } else if (url.pathname === '/v1/urlInspection/index:inspect') {
      stage = 'inspection'
      const request = JSON.parse(String(init?.body)) as {
        inspectionUrl: string
        siteUrl: string
        languageCode: string
      }
      expect(request).toMatchObject({ siteUrl: property, languageCode: 'en-US' })
      inspected.push(request.inspectionUrl)
      times.push(clock)
      response = () =>
        Response.json({ inspectionResult: { indexStatusResult: { verdict: 'PASS' } } })
    } else {
      throw new Error('unexpected network request')
    }
    calls.push(stage)
    return options.hook?.(stage) ?? response()
  })
  const client = createSearchConsoleClient(fetcher)
  const settings = createSearchConsoleSettings(db.settings, 'fixture-secret', client)
  return {
    calls,
    inspected,
    times,
    fetcher,
    settings,
    async connect() {
      await settings.save('fixture', 'client-secret')
      const url = await settings.begin(callback, 'session', clock)
      expect(
        await settings.callback(
          new URLSearchParams({ state: url!.searchParams.get('state')!, code: 'code' }),
          callback,
          'session',
          'admin',
          clock,
        ),
      ).toBe('connected')
      await db.searchConsole.configure(domainId, property, options.budget ?? 5, now())
    },
    handler(paused = false) {
      return createSearchConsoleSyncHandler({
        db,
        settings,
        client,
        paused,
        now,
        wait: async (ms) => {
          clock += ms
        },
      })
    },
  }
}

async function claim(workerId = 'search-worker'): Promise<Job> {
  const [job] = await db.jobs.claim({
    workerId,
    now: now(),
    limit: 1,
    types: [JOB_TYPES.searchConsoleSync],
  })
  if (!job) throw new Error('no queued Search Console sync')
  return job
}

it.each(['latest', 'daily', 'current:0', 'current:25000', 'inspection'])(
  'resumes from the last persisted checkpoint after shutdown at %s',
  async (interruptedStage) => {
    let stop = controller()
    let interrupted = false
    const f = fixture({
      budget: 4,
      pages:
        interruptedStage === 'current:25000'
          ? Array.from({ length: 50_000 }, (_, i) =>
              i === 49_999 ? 'https://sub.example.com/outside' : `${SITE}/page-${i}`,
            )
          : undefined,
      hook(stage) {
        if (stage === interruptedStage && !interrupted) {
          interrupted = true
          stop.abort()
          throw new DOMException('interrupted', 'AbortError')
        }
        return undefined
      },
    })
    await f.connect()
    const first = await claim()
    await expect(f.handler()(first, ctx(stop))).rejects.toBeInstanceOf(JobInterruptedError)
    if (interruptedStage === 'inspection')
      expect(await db.searchConsole.latestSnapshot(domainId)).not.toBeNull()
    else expect(await db.searchConsole.latestSnapshot(domainId)).toBeNull()
    await db.jobs.release({ id: first.id, workerId: first.lockedBy! })
    stop = controller()
    const second = await claim('replacement')
    await f.handler()(second, ctx(stop))
    const snapshot = await db.searchConsole.latestSnapshot(domainId)
    expect(snapshot?.finalDay).toBe(finalDay)
    expect((await db.searchConsole.link(domainId))?.outcome).toBe('success')
    const expected = interruptedStage === 'latest' ? 2 : 1
    expect(f.calls.filter((stage) => stage === 'latest')).toHaveLength(expected)
    // The previous 28 days are compared from daily totals: their page rows are never requested.
    expect(f.calls.filter((stage) => stage.startsWith('previous'))).toEqual([])
    if (interruptedStage === 'current:25000') {
      expect(f.calls.filter((stage) => stage === 'current:0')).toHaveLength(1)
      expect(f.calls).toContain('current:50000')
      expect(snapshot).toMatchObject({ truncated: true, currentRows: 49_999, outside: 1 })
    }
  },
)

it('reports empty final data without producing an empty snapshot', async () => {
  const f = fixture({ empty: true })
  await f.connect()
  await f.handler()(await claim(), ctx())
  expect(await db.searchConsole.latestSnapshot(domainId)).toBeNull()
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('no-data')
  expect(f.calls).toEqual(['sites', 'latest'])
})

it('inspects priority, traffic and sitemap pages in order, honors the budget and remembers recent inspections', async () => {
  const f = fixture({
    budget: 5,
    pages: [`${SITE}/clicks`, `${SITE}/weak-clicks`, `${SITE}/impressions`],
  })
  await f.connect()
  await db.priorityUrls.add({ domainId, url: `${SITE}/priority` })
  await db.crawls.saveSettings(domainId, {
    ...(await db.crawls.settings(domainId)),
    requestsPerSecond: UNPACED,
  })
  const crawl = await db.crawls.start({ domainId, type: 'full', trigger: 'manual' })
  await runCrawl(crawl!.id, {
    db,
    log,
    signal: controller().signal,
    retryBaseMs: 1,
    createFetcher: fakeSite(
      {
        [`${SITE}/`]: page('/'),
        [`${SITE}/sitemap.xml`]: {
          statusCode: 200,
          headers: { 'content-type': 'application/xml' },
          body: Buffer.from(sitemapOf(['/second', '/first'])),
        },
        [`${SITE}/first`]: page('/first'),
        [`${SITE}/second`]: page('/second'),
      },
      0,
    ).createFetcher,
  })
  // Nothing to add up before a snapshot exists.
  expect(await db.issueTraffic.get(crawl!.id)).toBeNull()
  const job = await claim()
  await f.handler()(job, ctx())
  // Publishing the snapshot stored the traffic of the latest crawl's issues for the pages to read.
  const latest = (await db.crawls.get(crawl!.id))!
  const snapshot = (await db.searchConsole.latestSnapshot(domainId))!
  expect(await readIssueTraffic(db, latest, snapshot)).toMatchObject({ snapshotId: snapshot.id })
  expect(f.inspected).toEqual(
    ['priority', 'clicks', 'weak-clicks', 'impressions', 'second'].map((path) => `${SITE}/${path}`),
  )
  expect(f.times.slice(1).every((time, index) => time - f.times[index]! >= 200)).toBe(true)
  expect((await db.searchConsole.link(domainId))?.lastInspected).toBe(5)
  await db.jobs.complete({ id: job.id, workerId: job.lockedBy! })
  clock += 24 * 3600_000
  expect(await db.searchConsole.queue(domainId, 20 * 3600_000, now())).toBe('queued')
  await f.handler()(await claim(), ctx())
  expect(f.inspected.slice(5)).toEqual([`${SITE}/first`])
})

it('stops at Google’s inspection quota and preserves the published snapshot', async () => {
  const f = fixture({
    pages: [`${SITE}/one`, `${SITE}/two`],
    hook: (stage) => (stage === 'inspection' ? Response.json({}, { status: 429 }) : undefined),
  })
  await f.connect()
  await f.handler()(await claim(), ctx())
  expect(f.inspected).toHaveLength(1)
  expect(await db.searchConsole.latestSnapshot(domainId)).not.toBeNull()
  expect(await db.searchConsole.link(domainId)).toMatchObject({
    outcome: 'inspection-quota',
    quotaDay: '2026-03-12',
  })
})

it('records a rejected OAuth client once for the installation and stops syncing', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => void vi.useRealTimers())
  vi.setSystemTime(clock)
  let rejected = false
  const f = fixture({
    refresh: () =>
      rejected ? Response.json({ error: 'invalid_client' }, { status: 401 }) : undefined,
  })
  await f.connect()
  await runQueued(f)
  clock += 21 * 3600_000
  vi.setSystemTime(clock)
  rejected = true
  expect(await tickUntilQueued(f, 0)).toBe(clock)
  const refreshes = () =>
    f.fetcher.mock.calls.filter(([, init]) =>
      String(init?.body).includes('grant_type=refresh_token'),
    ).length
  const before = refreshes()
  await runQueued(f)
  expect(refreshes() - before).toBe(1)
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('client-rejected')
  expect((await f.settings.status()).state).toBe('client-rejected')
  clock += 21 * 3600_000
  expect(await tickUntilQueued(f, 10 * 60_000)).toBeNull()
})

it('keeps a URL Google refuses to inspect, goes on with the next and waits 7 days to retry it', async () => {
  const refused = `${SITE}/refused`
  const f = fixture({
    budget: 5,
    pages: [refused, `${SITE}/fine`],
    hook: (stage) =>
      stage === 'inspection' && f.inspected.at(-1) === refused
        ? Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT' } }, { status: 400 })
        : undefined,
  })
  await f.connect()
  const job = await claim()
  await f.handler()(job, ctx())
  expect(f.inspected).toEqual([refused, `${SITE}/fine`])
  expect(await db.searchConsole.link(domainId)).toMatchObject({
    outcome: 'success',
    lastInspected: 1,
  })
  expect(await db.searchConsole.inspection(domainId, crawlUrlHash(refused))).toMatchObject({
    refusedStatus: 400,
    result: {},
  })
  await db.jobs.complete({ id: job.id, workerId: job.lockedBy! })
  expect((await db.jobs.get(job.id))?.attempts).toBe(1)

  clock += 24 * 3600_000
  expect(await db.searchConsole.queue(domainId, 3600_000, now())).toBe('queued')
  await runQueued(f)
  expect(f.inspected).toHaveLength(2)

  clock += 7 * 24 * 3600_000
  expect(await db.searchConsole.queue(domainId, 3600_000, now())).toBe('queued')
  await runQueued(f)
  expect(f.inspected.slice(2)).toEqual([refused, `${SITE}/fine`])
})

it('keeps a 403 for one URL only while Google still lists the property', async () => {
  const [first, second] = [`${SITE}/first-403`, `${SITE}/second`]
  let revoked = false
  const forbidden = () =>
    Response.json({ error: { code: 403, status: 'PERMISSION_DENIED' } }, { status: 403 })
  const f = fixture({
    budget: 5,
    pages: [first, second],
    hook: (stage) => {
      if (stage === 'sites' && revoked) return Response.json({ siteEntry: [] })
      if (stage !== 'inspection') return undefined
      if (f.inspected.at(-1) === first) return forbidden()
      revoked = f.inspected.length > 2
      return revoked ? forbidden() : undefined
    },
  })
  await f.connect()
  await runQueued(f)
  expect(f.inspected).toEqual([first, second])
  expect(await db.searchConsole.inspection(domainId, crawlUrlHash(first))).toMatchObject({
    refusedStatus: 403,
  })
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('success')

  // The account lost the property during the next sync: that is the domain's, not one URL's.
  clock += 8 * 24 * 3600_000
  expect(await db.searchConsole.queue(domainId, 3600_000, now())).toBe('queued')
  await runQueued(f)
  expect(f.inspected).toHaveLength(4)
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('forbidden')
  expect(
    (await db.searchConsole.inspection(domainId, crawlUrlHash(second)))?.refusedStatus,
  ).toBeNull()
})

it.each([400, 403])(
  'stops the day’s inspections, not as forbidden, when Google refuses ten URLs in a row (%i)',
  async (status) => {
    const f = fixture({
      budget: 20,
      pages: Array.from({ length: 12 }, (_, i) => `${SITE}/refused-${i}`),
      hook: (stage) => (stage === 'inspection' ? Response.json({}, { status }) : undefined),
    })
    await f.connect()
    await runQueued(f)
    expect(f.inspected).toHaveLength(10)
    // Each 403 re-listed the properties: Google still grants this one, so access is not the issue.
    expect(f.calls.filter((stage) => stage === 'sites')).toHaveLength(status === 403 ? 11 : 1)
    const link = await db.searchConsole.link(domainId)
    expect(link?.outcome).toBe('inspections-refused')
    expect(link?.lastSuccess).not.toBeNull()
    expect(await db.searchConsole.latestSnapshot(domainId)).not.toBeNull()
  },
)

it('keeps the ten-refusal stop for the rest of Google’s day, Sync now included', async () => {
  let refusing = true
  const pages = Array.from({ length: 12 }, (_, i) => `${SITE}/refused-${i}`)
  const f = fixture({
    budget: 20,
    pages,
    hook: (stage) =>
      stage === 'inspection' && refusing ? Response.json({}, { status: 400 }) : undefined,
  })
  await f.connect()
  await runQueued(f)
  expect(f.inspected).toHaveLength(10)
  expect(await db.searchConsole.link(domainId)).toMatchObject({
    outcome: 'inspections-refused',
    refusedDay: '2026-03-12',
  })

  // Two hours later, the same Google day: a Sync now refreshes the data but inspects nothing.
  clock += 2 * 3600_000
  expect(await db.searchConsole.queue(domainId, 3600_000, now())).toBe('queued')
  await runQueued(f)
  expect(f.inspected).toHaveLength(10)
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('inspections-refused')

  // The next Google day inspections resume, after the refused URLs' 7-day wait.
  refusing = false
  clock += 24 * 3600_000
  expect(await db.searchConsole.queue(domainId, 3600_000, now())).toBe('queued')
  await runQueued(f)
  const refused = f.inspected.slice(0, 10)
  expect(f.inspected.slice(10).sort()).toEqual(pages.filter((url) => !refused.includes(url)).sort())
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('success')
})

it('gets a new access token once when Google answers an inspection with 401', async () => {
  let refused = false
  const f = fixture({
    budget: 1,
    hook: (stage) => {
      if (stage !== 'inspection' || refused) return undefined
      refused = true
      return Response.json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 })
    },
  })
  await f.connect()
  const refreshes = () =>
    f.fetcher.mock.calls.filter(([, init]) =>
      String(init?.body).includes('grant_type=refresh_token'),
    ).length
  const before = refreshes()
  await runQueued(f)
  expect(f.inspected).toEqual([`${SITE}/traffic`, `${SITE}/traffic`])
  expect(refreshes() - before).toBeGreaterThanOrEqual(1)
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('success')
  expect(
    (await db.searchConsole.inspection(domainId, crawlUrlHash(`${SITE}/traffic`)))?.result,
  ).toEqual({ verdict: 'PASS' })
})

it.each([
  ['429', () => Response.json({}, { status: 429, headers: { 'retry-after': '0' } }), 'quota'],
  ['400', () => Response.json({ error: 'invalid_request' }, { status: 400 }), 'http'],
] as const)(
  'never takes a token refresh answered %s for the inspection’s quota or a URL refusal',
  async (_status, refreshed, category) => {
    let failing = false
    const f = fixture({
      budget: 5,
      // The inspection answers 401; the token refresh that follows fails.
      hook: (stage) => {
        if (stage !== 'inspection') return undefined
        failing = true
        return Response.json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 })
      },
      refresh: () => (failing ? refreshed() : undefined),
    })
    await f.connect()
    const job = await claim()
    await expect(f.handler()(job, ctx())).rejects.toMatchObject({ category })
    const link = await db.searchConsole.link(domainId)
    expect(link).toMatchObject({ outcome: category, quotaDay: null, refusalStreak: 0 })
    expect(await db.searchConsole.inspection(domainId, crawlUrlHash(`${SITE}/traffic`))).toBeNull()
  },
)

it('asks to reconnect, never reports forbidden, when Google keeps answering 401', async () => {
  const f = fixture({
    hook: (stage) =>
      stage === 'sites'
        ? Response.json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 })
        : undefined,
  })
  await f.connect()
  await runQueued(f)
  expect(f.calls.filter((stage) => stage === 'sites')).toHaveLength(2)
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('reconnect')
  expect((await f.settings.status()).state).toBe('reconnect')
})

it('continues the refusal streak after an interruption and stops at the tenth refusal', async () => {
  const pages = Array.from({ length: 14 }, (_, i) => `${SITE}/refused-${i}`)
  let stop = controller()
  let sent = 0
  const f = fixture({
    budget: 30,
    pages,
    hook: (stage) => {
      if (stage !== 'inspection') return undefined
      // Shut down while the tenth inspection is being sent, after nine stored refusals.
      if (++sent === 10) {
        stop.abort()
        throw new DOMException('interrupted', 'AbortError')
      }
      return Response.json({}, { status: 400 })
    },
  })
  await f.connect()
  const first = await claim()
  await expect(f.handler()(first, ctx(stop))).rejects.toBeInstanceOf(JobInterruptedError)
  expect((await db.searchConsole.link(domainId))?.refusalStreak).toBe(9)
  await db.jobs.release({ id: first.id, workerId: first.lockedBy! })
  stop = controller()
  const second = await claim('replacement')
  await f.handler()(second, ctx(stop))
  // One more refusal after the restart is the tenth: the stop and its date are stored with it.
  expect(f.inspected).toHaveLength(11)
  expect(await db.searchConsole.link(domainId)).toMatchObject({
    outcome: 'inspections-refused',
    refusedDay: '2026-03-12',
    refusalStreak: 0,
  })
  const refused = await db.searchConsole.inspections(domainId, 100)
  expect(refused.filter((row) => row.refusedStatus === 400)).toHaveLength(10)
})

it('neither schedules nor requests Google when paused or the domain is archived', async () => {
  const f = fixture()
  await f.connect()
  const job = await claim()
  f.fetcher.mockClear()
  await f.handler(true)(job, ctx())
  await db.jobs.complete({ id: searchConsoleSyncJobId(domainId), workerId: job.lockedBy! })
  await queueDueSearchConsole({ db, settings: f.settings, paused: true }, now())
  expect((await db.jobs.get(job.id))?.status).toBe('completed')
  await db.domains.archive(domainId)
  expect(await db.searchConsole.due(now(), 10)).not.toContain(domainId)
  await queueDueSearchConsole({ db, settings: f.settings, paused: false }, now())
  await f.handler()(job, ctx())
  expect(f.fetcher).not.toHaveBeenCalled()
})

const HOUR = 3600_000

/** Runs the domain's queued sync to its end, as the Search Console lane would. */
async function runQueued(f: ReturnType<typeof fixture>) {
  const job = await claim()
  await f.handler()(job, ctx())
  await db.jobs.complete({ id: job.id, workerId: job.lockedBy! })
}

/** Ticks as the worker does, every `SCHEDULER_INTERVAL_MS`, until a sync is queued. */
async function tickUntilQueued(f: ReturnType<typeof fixture>, limitMs: number) {
  for (const start = clock; clock - start <= limitMs; clock += SCHEDULER_INTERVAL_MS) {
    await queueDueSearchConsole({ db, settings: f.settings, paused: false }, now())
    if ((await db.jobs.get(searchConsoleSyncJobId(domainId)))?.status === 'pending') return clock
  }
  return null
}

it('queues the next sync within one tick of it being due after a Sync now', async () => {
  const f = fixture()
  await f.connect()
  const daily = clock
  await runQueued(f)
  clock = daily + 5 * HOUR
  expect(await db.searchConsole.queue(domainId, HOUR, now())).toBe('queued')
  const manual = clock
  await runQueued(f)
  // A loop that ran once a day found the sync 19 hours old at daily + 24 h and waited a day more.
  clock = daily + 24 * HOUR
  const queued = await tickUntilQueued(f, 2 * HOUR)
  expect(queued).not.toBeNull()
  expect(queued! - manual).toBeGreaterThan(20 * HOUR)
  expect(queued! - manual).toBeLessThanOrEqual(20 * HOUR + SCHEDULER_INTERVAL_MS)
})

it('syncs again within an hour of a connection failure once an administrator reconnects', async () => {
  // Access tokens expire by the system clock: follow the test's clock so the cached one runs out.
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => void vi.useRealTimers())
  vi.setSystemTime(clock)
  let rejected = false
  const f = fixture({
    refresh: () =>
      rejected ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : undefined,
  })
  await f.connect()
  await runQueued(f)
  clock += 21 * HOUR
  vi.setSystemTime(clock)
  rejected = true
  expect(await tickUntilQueued(f, 0)).toBe(clock)
  const failed = clock
  await runQueued(f)
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('reconnect')
  expect((await f.settings.status()).state).toBe('reconnect')
  // Nothing is queued while the connection is broken.
  clock = failed + 10 * 60_000
  expect(await tickUntilQueued(f, 5 * 60_000)).toBeNull()
  rejected = false
  clock = failed + 20 * 60_000
  await f.connect()
  const queued = await tickUntilQueued(f, 2 * HOUR)
  expect(queued).not.toBeNull()
  expect(queued! - failed).toBeGreaterThan(HOUR)
  expect(queued! - failed).toBeLessThanOrEqual(HOUR + SCHEDULER_INTERVAL_MS)
  await runQueued(f)
  expect((await db.searchConsole.link(domainId))?.outcome).toBe('success')
})
