import {
  createLogger,
  createSearchConsoleClient,
  createSearchConsoleSettings,
  JOB_TYPES,
  SEARCH_CONSOLE_SCOPE,
  searchConsoleSyncJobId,
  type Job,
} from '@seotools/core'
import { createCompany } from '@seotools/db'
import { createTestDatabase, type Database } from '@seotools/db/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCrawl } from '../crawl/engine'
import { fakeSite } from '../crawl/fake-site'
import { page, SITE, sitemapOf, UNPACED } from '../crawl/test-site'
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
  options: { hook?: Hook; pages?: string[]; budget?: number; empty?: boolean } = {},
) {
  const calls: string[] = []
  const inspected: string[] = []
  const times: number[] = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') return tokenResponse()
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

it.each(['latest', 'daily', 'current:25000', 'previous:0', 'inspection'])(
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
  const job = await claim()
  await f.handler()(job, ctx())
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
