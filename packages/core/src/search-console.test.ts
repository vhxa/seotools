import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  createSearchConsoleClient,
  eligibleProperties,
  googleAuthorization,
  propertyContains,
  SEARCH_CONSOLE_SCOPE,
} from './search-console'
import { createSearchConsoleSettings } from './search-console-settings'
import {
  googleDay,
  googleDayOffset,
  googleMonthOffset,
  searchConsoleCrawlUrl,
} from './search-console-data'
import type { AtomicSettingsStore, StoredSetting } from './settings'

const redirectUri = 'https://tools.example.test/api/integrations/google/callback'
const clientId = 'client.example.test'
const secret = 'fixture-oauth-secret'
const settingsSecret = 'a'.repeat(32)
const now = Date.parse('2026-09-10T09:30:00Z')

function memorySettings(): AtomicSettingsStore {
  const values = new Map<string, StoredSetting>()
  return {
    async get(key) {
      return values.get(key) ?? null
    },
    async set(key, value, encrypted) {
      values.set(key, { value, encrypted })
    },
    async delete(key) {
      values.delete(key)
    },
    async compareAndSet(key, previous, next) {
      if ((values.get(key) ?? null) !== previous) return false
      if (next) values.set(key, next)
      else values.delete(key)
      return true
    },
  }
}

function tokens() {
  const id = Buffer.from(
    JSON.stringify({
      aud: clientId,
      iss: 'https://accounts.google.com',
      email: 'account@example.test',
      exp: now / 1000 + 300,
    }),
  ).toString('base64url')
  return {
    access_token: 'fixture-access',
    token_type: 'Bearer',
    expires_in: 3600,
    refresh_token: 'fixture-refresh',
    scope: `openid ${SEARCH_CONSOLE_SCOPE}`,
    id_token: `header.${id}.signature`,
  }
}

async function setup(fetcher: typeof fetch = async () => Response.json(tokens())) {
  const store = memorySettings()
  const client = createSearchConsoleClient(fetcher)
  const settings = createSearchConsoleSettings(store, settingsSecret, client)
  expect(await settings.save(clientId, secret)).toBe('saved')
  const url = await settings.begin(redirectUri, 'session', now)
  if (!url) throw new Error('test OAuth authorization was not configured')
  return { store, client, settings, state: url.searchParams.get('state')! }
}

function params(state: string, extra: Record<string, string> = { code: 'fixture-code' }) {
  return new URLSearchParams({ state, ...extra })
}

describe('Search Console OAuth', () => {
  it('uses S256 PKCE, a random state and offline consent with the required scopes', () => {
    const { url, attempt } = googleAuthorization(clientId, redirectUri, 'session', 'config', now)
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: `openid email ${SEARCH_CONSOLE_SCOPE}`,
      access_type: 'offline',
      prompt: 'consent',
      state: attempt.state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    })
    expect(attempt.expiresAt).toBe(now + 600_000)
    expect(
      googleAuthorization(clientId, redirectUri, 'session', 'config', now).attempt.state,
    ).not.toBe(attempt.state)
  })

  it('rejects wrong, expired, different-session and reused states without an exchange', async () => {
    const fetcher = vi.fn(async () => Response.json(tokens()))
    const { settings, state } = await setup(fetcher)
    const callback = (actual: string, session: string, time: number) =>
      settings.callback(params(actual), redirectUri, session, 'admin', time)
    expect(await callback('x'.repeat(43), 'session', now)).toBe('invalid-state')
    expect(await callback(state, 'other session', now)).toBe('invalid-state')
    expect(await callback(state, 'session', now + 600_000)).toBe('invalid-state')
    expect(await callback(state, 'session', now)).toBe('invalid-state')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('consumes matching denied requests without spending a code', async () => {
    const fetcher = vi.fn()
    const { settings, state } = await setup(fetcher)
    expect(
      await settings.callback(
        params(state, { error: 'access_denied' }),
        redirectUri,
        'session',
        'admin',
        now,
      ),
    ).toBe('access-denied')
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      'invalid-state',
    )
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    [{ refresh_token: undefined }, 'missing-refresh-token'],
    [{ scope: 'openid email' }, 'missing-scope'],
    [{ id_token: 'invalid' }, 'invalid-response'],
    [{ expires_in: '3600' }, 'invalid-response'],
  ] as const)('rejects an incomplete token response %o', async (override, result) => {
    const { settings, state } = await setup(async () => Response.json({ ...tokens(), ...override }))
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      result,
    )
    expect((await settings.status()).state).toBe('not-connected')
  })

  it('only exchanges concurrent callbacks once and encrypts the connection', async () => {
    const fetcher = vi.fn(async (url, init) => {
      expect(init?.redirect).toBe('error')
      expect(init?.body).toMatchObject(expect.any(URLSearchParams))
      if (String(url).endsWith('/revoke')) return Response.json({})
      expect((init?.body as URLSearchParams).get('code_verifier')).toHaveLength(43)
      return Response.json(tokens())
    }) satisfies typeof fetch
    const { settings, state, store } = await setup(fetcher)
    const connect = () => settings.callback(params(state), redirectUri, 'session', 'admin', now)
    expect((await Promise.all([connect(), connect()])).sort()).toEqual([
      'connected',
      'invalid-state',
    ])
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(await settings.status()).toMatchObject({
      state: 'connected',
      email: 'account@example.test',
    })
    const saved = await store.get('integrations.search-console')
    expect(saved?.encrypted).toBe(true)
    expect(saved?.value).not.toContain('fixture-refresh')
    expect(saved?.value).not.toContain(secret)
    expect(await settings.save('new-client', 'replacement')).toBe('saved')
    expect((await settings.status()).state).toBe('not-connected')
    // The old client's grant was revoked.
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(String(fetcher.mock.calls[1]?.[0])).toBe('https://oauth2.googleapis.com/revoke')
  })

  it('refreshes once per token and stops after invalid_grant until a reconnect', async () => {
    let revoked = false
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const flow = (init?.body as URLSearchParams).get('grant_type')
      if (flow === 'authorization_code') return Response.json(tokens())
      expect(flow).toBe('refresh_token')
      return revoked
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : Response.json(tokens())
    })
    const { settings, store, client, state } = await setup(fetcher)
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      'connected',
    )
    const restarted = createSearchConsoleSettings(store, settingsSecret, client)
    expect((await restarted.token()).token).toBe('fixture-access')
    expect((await restarted.token()).token).toBe('fixture-access')
    expect(fetcher).toHaveBeenCalledTimes(2)
    revoked = true
    const afterRevocation = createSearchConsoleSettings(store, settingsSecret, client)
    await expect(afterRevocation.token()).rejects.toMatchObject({ category: 'reconnect' })
    expect((await afterRevocation.status()).state).toBe('reconnect')
    await expect(afterRevocation.token()).rejects.toMatchObject({ category: 'reconnect' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('disconnects locally even when revocation fails', async () => {
    const { settings, state } = await setup(async (url) =>
      String(url).endsWith('/revoke')
        ? Response.json({}, { status: 503 })
        : Response.json(tokens()),
    )
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      'connected',
    )
    expect(await settings.disconnect()).toBe('revoke-failed')
    expect((await settings.status()).state).toBe('not-connected')
  })
})

describe('Grants seotools does not keep', () => {
  /** A fake Google that answers the code exchange with `exchange` and records revocations. */
  function google(exchange: () => Record<string, unknown>, revokeStatus = 200) {
    const revoked: string[] = []
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const body = init?.body as URLSearchParams
      if (String(url).endsWith('/revoke')) {
        revoked.push(body.get('token')!)
        return Response.json({}, { status: revokeStatus })
      }
      return Response.json(body.get('grant_type') === 'authorization_code' ? exchange() : tokens())
    })
    return { fetcher, revoked }
  }

  it.each([
    ['missing-scope', () => ({ ...tokens(), scope: 'openid email' }), 'fixture-refresh'],
    ['missing-refresh-token', () => ({ ...tokens(), refresh_token: undefined }), 'fixture-access'],
    [
      'invalid-response',
      () => ({ ...tokens(), id_token: 'header.not-json.signature' }),
      'fixture-refresh',
    ],
  ])('are revoked after a %s callback', async (result, exchange, token) => {
    const { fetcher, revoked } = google(exchange)
    const { settings, state } = await setup(fetcher)
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      result,
    )
    expect(revoked).toEqual([token])
    expect((await settings.status()).state).toBe('not-connected')
  })

  it('are revoked when the configuration changed during the exchange', async () => {
    let racing: (() => Promise<unknown>) | undefined
    const { fetcher, revoked } = google(() => tokens())
    const exchange = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (url, init) => {
      await racing?.()
      return exchange(url, init)
    })
    const { settings, state } = await setup(fetcher)
    racing = () => settings.save(clientId, 'another-secret')
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      'invalid-state',
    )
    racing = undefined
    expect(revoked).toEqual(['fixture-refresh'])
    expect((await settings.status()).state).toBe('not-connected')
  })

  it.each([
    [200, 'saved'],
    [503, 'saved-revoke-failed'],
  ])('are revoked when the client ID changes (revocation %i)', async (status, result) => {
    const { fetcher, revoked } = google(() => tokens(), status)
    const { settings, state } = await setup(fetcher)
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      'connected',
    )
    // A new secret for the same client keeps the connection and its grant.
    expect(await settings.save(clientId, 'rotated-secret')).toBe('saved')
    expect(revoked).toEqual([])
    expect(await settings.save('other-client.example.test', 'other-secret')).toBe(result)
    expect(revoked).toEqual(['fixture-refresh'])
    expect((await settings.status()).state).toBe('not-connected')
  })
})

describe('How a Google error answer is read', () => {
  const bodies = {
    empty: () => null,
    html: () => '<!doctype html><title>Error</title>',
    'empty object': () => ({}),
    'API-style': (status: number) => ({
      error: { code: status, status: 'UNAUTHENTICATED', errors: [{ reason: 'authError' }] },
    }),
    'OAuth invalid_token': () => ({ error: 'invalid_token' }),
    'OAuth invalid_grant': () => ({ error: 'invalid_grant' }),
    'OAuth invalid_client': () => ({ error: 'invalid_client' }),
    'OAuth unauthorized_client': () => ({ error: 'unauthorized_client' }),
  } as const
  type Body = keyof typeof bodies
  /** What the token endpoint means (RFC 6749): never `forbidden` or `unauthorized`. */
  const oauth = (status: number, body: Body) =>
    body === 'OAuth invalid_grant'
      ? 'reconnect'
      : status === 401 || body === 'OAuth invalid_client' || body === 'OAuth unauthorized_client'
        ? 'client-rejected'
        : status === 429
          ? 'quota'
          : 'http'
  /** What the API means, whatever its body says. */
  const api = (status: number) =>
    ({ 401: 'unauthorized', 403: 'forbidden', 404: 'not-found', 429: 'quota' })[status] ?? 'http'
  const cases = [400, 401, 403, 404, 429, 500].flatMap((status) =>
    (Object.keys(bodies) as Body[]).flatMap((body) => [
      ['token endpoint', status, body, oauth(status, body)] as const,
      ['API', status, body, api(status)] as const,
    ]),
  )

  it.each(cases)('%s, %i, %s body → %s', async (endpoint, status, body, category) => {
    const content = bodies[body](status)
    const client = createSearchConsoleClient(async () =>
      typeof content === 'string' || content === null
        ? new Response(content, {
            status,
            headers: { 'content-type': 'text/html', 'retry-after': '0' },
          })
        : Response.json(content, { status, headers: { 'retry-after': '0' } }),
    )
    const answer =
      endpoint === 'API'
        ? client.sites('access')
        : client.refresh({ clientId, clientSecret: secret }, 'fixture-refresh')
    await expect(answer).rejects.toMatchObject({ category, status })
  })
})

describe('A 401 from Google', () => {
  it('is a refused token on an API request and the client’s at the token endpoint', async () => {
    const client = createSearchConsoleClient(async (url) =>
      String(url).startsWith('https://oauth2.googleapis.com/')
        ? Response.json({ error: 'invalid_request' }, { status: 401 })
        : Response.json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 }),
    )
    await expect(client.sites('expired')).rejects.toMatchObject({
      category: 'unauthorized',
      status: 401,
    })
    await expect(
      client.refresh({ clientId, clientSecret: secret }, 'fixture-refresh'),
    ).rejects.toMatchObject({ category: 'client-rejected' })
  })

  it.each([
    [1, 'recovers with a new access token'],
    [2, 'asks to reconnect, never as a property’s lack of access, when it persists'],
  ])('on %i request(s) %s', async (refusals, _title) => {
    let refused = 0
    let refreshes = 0
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/')) {
        if ((init?.body as URLSearchParams).get('grant_type') === 'refresh_token') refreshes++
        return Response.json(tokens())
      }
      return refused++ < refusals
        ? Response.json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, { status: 401 })
        : Response.json({ siteEntry: [] })
    })
    const { settings, store, client, state } = await setup(fetcher)
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      'connected',
    )
    const worker = createSearchConsoleSettings(store, settingsSecret, client)
    const request = worker.withAccess(({ token }) => client.sites(token))
    if (refusals === 1) {
      await expect(request).resolves.toEqual([])
      expect(refreshes).toBe(2)
      expect((await worker.status()).state).toBe('connected')
    } else {
      await expect(request).rejects.toMatchObject({ category: 'reconnect' })
      expect(refreshes).toBe(2)
      expect((await worker.status()).state).toBe('reconnect')
    }
  })
})

describe('A rejected OAuth client', () => {
  it.each([
    [401, 'invalid_client'],
    [400, 'unauthorized_client'],
  ])(
    'becomes the installation’s state on refresh (%i %s), until the client is saved again',
    async (status, error) => {
      let rejected = false
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        const flow = (init?.body as URLSearchParams).get('grant_type')
        return flow === 'refresh_token' && rejected
          ? Response.json(
              { error, error_description: 'The OAuth client was not found.' },
              { status },
            )
          : Response.json(tokens())
      })
      const { settings, store, client, state } = await setup(fetcher)
      expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
        'connected',
      )
      rejected = true
      const worker = createSearchConsoleSettings(store, settingsSecret, client)
      await expect(worker.token()).rejects.toMatchObject({ category: 'client-rejected' })
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(await worker.status()).toMatchObject({
        state: 'client-rejected',
        email: 'account@example.test',
      })
      // No request is made again with a client Google refused.
      await expect(worker.token()).rejects.toMatchObject({ category: 'client-rejected' })
      expect(fetcher).toHaveBeenCalledTimes(2)
      // Saving the same values again (fixed at Google) keeps the account and clears the state.
      rejected = false
      expect(await settings.save(clientId, '')).toBe('saved')
      expect((await settings.status()).state).toBe('connected')
      expect((await worker.token()).token).toBe('fixture-access')
    },
  )

  it('is reported by the callback when Google refuses the code exchange', async () => {
    const { settings, state } = await setup(async () =>
      Response.json({ error: 'invalid_client' }, { status: 401 }),
    )
    expect(await settings.callback(params(state), redirectUri, 'session', 'admin', now)).toBe(
      'client-rejected',
    )
    expect((await settings.status()).state).toBe('client-rejected')
  })
})

describe('Search Console request and identity rules', () => {
  it('filters unverified, cross-domain, other subdomain and unsupported prefix properties', () => {
    const host = 'example.test'
    const allowed = [
      'sc-domain:example.test',
      'http://example.test/a/',
      'https://www.example.test/',
    ]
    const denied = [
      'https://outside.test/',
      'sc-domain:sub.example.test',
      'https://sub.example.test/',
      'https://example.test:8040/',
      'https://example.test@outside.test/',
    ]
    const sites = [...allowed, ...denied].map((siteUrl) => ({
      siteUrl,
      permissionLevel: 'siteOwner',
    }))
    sites.push({
      siteUrl: 'https://example.test/unverified/',
      permissionLevel: 'siteUnverifiedUser',
    })
    expect(eligibleProperties(host, sites)).toEqual([...allowed].sort())
    expect(propertyContains('sc-domain:example.test', host, 'https://sub.example.test/a')).toBe(
      false,
    )
    expect(propertyContains(allowed[1]!, host, 'https://example.test/a/page')).toBe(false)
    expect(propertyContains(allowed[1]!, host, 'http://example.test/a/page')).toBe(true)
    expect(propertyContains(allowed[1]!, host, 'http://example.test/other')).toBe(false)
  })

  it.each([
    ['https://example.test/path/', false],
    ['https://www.example.test/path', false],
    ['http://example.test/path', false],
    ['https://example.test/Path', false],
    ['https://example.test/p%61th', false],
    ['https://example.test/path#section', true],
    ['https://EXAMPLE.test/path?keep=no', false],
    ['https://example.test/path?utm_source=a#here', true],
    ['https://example.test/path?utm_source=a&gclid=b', false],
  ])('matches %s by the crawl’s own identity', (address, same) => {
    expect(
      searchConsoleCrawlUrl(address, 'example.test', ['utm_*']) === 'https://example.test/path',
    ).toBe(same)
  })

  it('preserves Pacific dates and clamps month arithmetic', () => {
    expect(googleDay(new Date('2026-11-30T06:00:00Z'))).toBe('2026-11-29')
    expect(googleDayOffset('2026-03-01', -1)).toBe('2026-02-28')
    expect(googleMonthOffset('2026-03-31', -1)).toBe('2026-02-28')
  })

  it('handles retries, omission of empty rows and documented analytics parameters', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'Retry-After': '0' } }))
      .mockResolvedValueOnce(Response.json({ responseAggregationType: 'byProperty' }))
    const client = createSearchConsoleClient(fetcher)
    await expect(
      client.analytics('token', 'sc-domain:example.test', '2026-09-01', '2026-09-05', 'date'),
    ).resolves.toEqual({ rows: [], next: null })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.test/searchAnalytics/query',
    )
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      startDate: '2026-09-01',
      endDate: '2026-09-05',
      rowLimit: 25000,
      dimensions: ['date'],
      dataState: 'final',
      startRow: 0,
      type: 'web',
    })
  })

  it('limits inspection arrays, classifies 403 quotas and does not retry inspection writes', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          inspectionResult: {
            indexStatusResult: {
              verdict: 'PASS',
              sitemap: Array(12).fill('https://example.test/sitemap.xml'),
              referringUrls: Array(12).fill('https://example.test/page'),
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 }),
      )
    const client = createSearchConsoleClient(fetcher)
    const answer = await client.inspect(
      'token',
      'sc-domain:example.test',
      'https://example.test/page',
    )
    expect(answer.sitemap).toHaveLength(10)
    expect(answer.referringUrls).toHaveLength(10)
    await expect(
      client.inspect('token', 'sc-domain:example.test', 'https://example.test/page'),
    ).rejects.toMatchObject({ category: 'quota' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
