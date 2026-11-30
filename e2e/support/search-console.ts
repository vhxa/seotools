import {
  crawlUrlHash,
  createSearchConsoleClient,
  createSearchConsoleSettings,
  googleDayOffset,
  SEARCH_CONSOLE_SCOPE,
  searchConsoleBaseHash,
  settingsKeyFrom,
} from '@seotools/core'
import { searchConsoleRunKey, type Database, type SearchConsoleWrite } from '@seotools/db'
import { AUTH_SECRET, BASE_URL, HOST } from './env'

const ID = 'fixture-client'
const SECRET = 'fixture-secret'
const ORIGIN = `https://${HOST}`
const REFRESH = 'fixture-refresh'
const callback = `${BASE_URL}/api/integrations/google/callback`

/** The mock is injected only into this fixture process. The application uses its production code. */
export async function seedSearchConsoleConnection(
  db: Database,
  mode: 'configured' | 'connected' | 'reconnect',
) {
  const key = settingsKeyFrom({
    BETTER_AUTH_SECRET: AUTH_SECRET,
    SETTINGS_ENCRYPTION_KEY: undefined,
  })
  const fetcher: typeof fetch = async (_url, init) => {
    const flow = (init?.body as URLSearchParams).get('grant_type')
    if (flow === 'refresh_token') return Response.json({ error: 'invalid_grant' }, { status: 400 })
    const claims = {
      aud: ID,
      iss: 'https://accounts.google.com',
      email: 'google@acme.test',
      exp: Math.floor(Date.now() / 1000) + 60,
    }
    return Response.json({
      access_token: 'fixture-access',
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: REFRESH,
      scope: SEARCH_CONSOLE_SCOPE,
      id_token: `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`,
    })
  }
  const client = createSearchConsoleClient(fetcher)
  const settings = createSearchConsoleSettings(db.settings, key, client)
  await settings.save(ID, SECRET)
  if (mode === 'configured') return
  const url = await settings.begin(callback, 'fixture-session')
  if (!url) throw new Error('test OAuth authorization unavailable')
  const result = await settings.callback(
    new URLSearchParams({
      state: url.searchParams.get('state')!,
      code: 'fixture-code',
    }),
    callback,
    'fixture-session',
    'fixture-admin',
  )
  if (result !== 'connected') throw new Error(`fixture OAuth callback: ${result}`)
  if (mode === 'reconnect') {
    await createSearchConsoleSettings(db.settings, key, client)
      .token()
      .catch(() => undefined)
  }
}

export async function seedSearchConsoleData(db: Database, domainId: string) {
  const now = new Date()
  const day = '2026-03-19'
  const property = `sc-domain:${HOST}`
  const workerId = 'search-console-seed'
  const [job] = await db.searchConsole
    .configure(domainId, property, 200, now)
    .then(() => db.jobs.claim({ workerId, now, limit: 1, types: ['search-console.sync'] }))
  if (!job) throw new Error('fixture Search Console job is missing')
  const lease = { domainId, property, workerId, runKey: searchConsoleRunKey(job) }
  const store = async (change: SearchConsoleWrite) => {
    if (!(await db.searchConsole.write(lease, change)))
      throw new Error('could not write Search Console fixture')
  }
  const snapshot = {
    id: 'e2e-search-console',
    domainId,
    property,
    finalDay: day,
    currentStart: googleDayOffset(day, -27),
    previousStart: googleDayOffset(day, -55),
    previousEnd: googleDayOffset(day, -28),
    startedAt: now,
    fetchedAt: null,
    currentRows: 0,
    previousRows: 0,
    outside: 0,
    truncated: false,
  }
  const metrics = (clicks: number, impressions: number) => ({
    clicks,
    impressions,
    ctr: clicks / impressions,
    position: 11,
  })
  const page = (path: string, clicks: number, impressions: number) => {
    const url = ORIGIN + path
    return {
      url,
      urlHash: crawlUrlHash(url),
      baseHash: searchConsoleBaseHash(url)!,
      ...metrics(clicks, impressions),
    }
  }
  const days = Array.from({ length: 56 }, (_, n) => ({
    day: googleDayOffset(snapshot.previousStart, n),
    ...metrics(12 + (n % 10) + Math.floor(n / 8), 160 + ((n * 17) % 70) + n),
  }))
  const rows = [
    page('/about', 8, 193),
    page('/old', 6, 50),
    page('/orphan-search', 2, 28),
    page('/search-only', 0, 60),
    page('/products', 24, 234),
  ]
  await store({
    daily: days,
    snapshot,
    page: {
      id: snapshot.id,
      window: 0,
      rows,
      outside: 2,
      truncated: false,
    },
  })
  await store({
    page: {
      id: snapshot.id,
      window: 1,
      rows: [page('/about', 5, 151), page('/products', 9, 148)],
      outside: 0,
      truncated: false,
    },
    inspection: {
      ...page('/about', 8, 193),
      inspectedAt: now,
      result: {
        verdict: 'PASS',
        coverageState: 'Submitted and indexed',
        googleCanonical: ORIGIN + '/',
        userCanonical: ORIGIN + '/about',
      },
    },
    publish: snapshot.id,
  })
  await store({
    inspection: {
      ...page('/products', 24, 234),
      inspectedAt: now,
      result: {
        verdict: 'NEUTRAL',
        coverageState: 'Discovered - currently not indexed',
      },
    },
    link: { lastAttempt: now, lastSuccess: now, outcome: 'success', lastInspected: 2 },
  })
  await db.jobs.complete({ id: job.id, workerId })
}
