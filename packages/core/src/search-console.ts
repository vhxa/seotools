import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from './zod'

export const SEARCH_CONSOLE_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'
export const GOOGLE_CALLBACK = '/api/integrations/google/callback'
const TOKEN = 'https://oauth2.googleapis.com/token'
const API = 'https://searchconsole.googleapis.com'
const ROW_LIMIT = 25_000

export const searchConsoleFailures = [
  'not-connected',
  'reconnect',
  /** Google's token endpoint refused the OAuth client itself: the installation's, not a property's. */
  'client-rejected',
  /**
   * A 401 from an API request: Google refused the access token. `withAccess` gets a new token and
   * retries once, then marks the connection `reconnect`: it is never a property's state.
   */
  'unauthorized',
  /** A 403: Google refused this property (or URL) to the connected account. */
  'forbidden',
  'not-found',
  'quota',
  'network',
  'timeout',
  'http',
  'invalid-response',
] as const
export type SearchConsoleFailure = (typeof searchConsoleFailures)[number]
export class SearchConsoleError extends Error {
  /** `status`: Google's HTTP status when it answered with an error (never a token or a body). */
  constructor(
    readonly category: SearchConsoleFailure,
    readonly status?: number,
  ) {
    super(category)
    this.name = 'SearchConsoleError'
  }
}

export const googleClientSchema = z.object({
  clientId: z.string().min(1).max(512),
  clientSecret: z.string().min(1).max(512),
})
export type GoogleClient = z.infer<typeof googleClientSchema>

export const googleAttemptSchema = z.object({
  state: z.string().length(43),
  verifier: z.string().length(43),
  sessionId: z.string(),
  configId: z.string(),
  expiresAt: z.number(),
})

export function googleAuthorization(
  clientId: string,
  redirectUri: string,
  sessionId: string,
  configId: string,
  now = Date.now(),
) {
  const attempt = {
    state: randomBytes(32).toString('base64url'),
    verifier: randomBytes(32).toString('base64url'),
    sessionId,
    configId,
    expiresAt: now + 600_000,
  }
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `openid email ${SEARCH_CONSOLE_SCOPE}`,
    access_type: 'offline',
    prompt: 'consent',
    state: attempt.state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
  }).toString()
  return { attempt, url }
}

export function googleStateMatches(expected: string, received: string) {
  const candidate = Buffer.from(received)
  return candidate.byteLength === 43 && timingSafeEqual(Buffer.from(expected), candidate)
}

const siteSchema = z.object({ siteUrl: z.string().max(4096), permissionLevel: z.string() })
type Site = z.infer<typeof siteSchema>
const httpUrl = (value: string) => {
  const url = URL.parse(value)
  return url &&
    ['http:', 'https:'].includes(url.protocol) &&
    !url.port &&
    !url.username &&
    !url.password
    ? url
    : null
}

export function eligibleProperties(host: string, sites: Site[]) {
  return sites
    .filter(({ siteUrl, permissionLevel }) => {
      if (
        ![
          'siteOwner',
          'siteFullUser',
          'siteRestrictedUser',
          'SITE_OWNER',
          'SITE_FULL_USER',
          'SITE_RESTRICTED_USER',
        ].includes(permissionLevel)
      )
        return false
      if (siteUrl === `sc-domain:${host}`) return true
      const url = httpUrl(siteUrl)
      return (
        url && !url.search && !url.hash && (url.hostname === host || url.hostname === `www.${host}`)
      )
    })
    .map(({ siteUrl }) => siteUrl)
    .sort()
}

export function propertyContains(property: string, host: string, address: string) {
  const url = httpUrl(address)
  if (!url || (url.hostname !== host && url.hostname !== `www.${host}`)) return false
  if (property === `sc-domain:${host}`) return true
  const prefix = httpUrl(property)
  return Boolean(prefix && prefix.origin === url.origin && url.href.startsWith(prefix.href))
}

export const searchMetricsSchema = z.object({
  clicks: z.number().int().nonnegative(),
  impressions: z.number().int().nonnegative(),
  ctr: z.number().min(0).max(1),
  position: z.number().nonnegative(),
})
export type SearchMetrics = z.infer<typeof searchMetricsSchema>
const rowSchema = searchMetricsSchema.extend({ keys: z.tuple([z.string().min(1).max(8192)]) })
const analyticsSchema = z.object({ rows: z.array(rowSchema).max(ROW_LIMIT).default([]) })
export const inspectionSchema = z.object({
  verdict: z.string().max(100).optional(),
  coverageState: z.string().max(500).optional(),
  indexingState: z.string().max(100).optional(),
  robotsTxtState: z.string().max(100).optional(),
  pageFetchState: z.string().max(100).optional(),
  googleCanonical: z.string().max(8192).optional(),
  userCanonical: z.string().max(8192).optional(),
  lastCrawlTime: z.iso.datetime().optional(),
  crawledAs: z.string().max(100).optional(),
  sitemap: z
    .array(z.string().max(8192))
    .transform((urls) => urls.slice(0, 10))
    .optional(),
  referringUrls: z
    .array(z.string().max(8192))
    .transform((urls) => urls.slice(0, 10))
    .optional(),
})
export type SearchInspection = z.infer<typeof inspectionSchema>

const errorSchema = z.object({
  error: z.union([
    z.string(),
    z.object({
      status: z.string().optional(),
      errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    }),
  ]),
})
const QUOTA_REASONS = [
  'quotaExceeded',
  'rateLimitExceeded',
  'dailyLimitExceeded',
  'userRateLimitExceeded',
]

/**
 * What an error answer means, by the endpoint that gave it, never by the shape of its body alone:
 * the OAuth endpoints (token, revoke) speak RFC 6749, the API its own errors. A 401 is the client's
 * authentication at the token endpoint, a refused access token at the API.
 */
function failure(endpoint: Endpoint, status: number, body: unknown): SearchConsoleFailure {
  const error = errorSchema.safeParse(body).data?.error
  if (endpoint === 'oauth') {
    // RFC 6749 5.2: the grant expired or was revoked; or the client ID or secret is wrong, the
    // client was deleted or may not use the flow (a 401 is always that). Never `forbidden`.
    if (error === 'invalid_grant') return 'reconnect'
    if (status === 401 || error === 'invalid_client' || error === 'unauthorized_client')
      return 'client-rejected'
    if (status === 429) return 'quota'
    return 'http'
  }
  if (
    status === 429 ||
    (typeof error === 'object' &&
      (error.status === 'RESOURCE_EXHAUSTED' ||
        error.errors?.some(({ reason }) => reason && QUOTA_REASONS.includes(reason))))
  )
    return 'quota'
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  return 'http'
}

async function bodyOf(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 32 * 1024 * 1024) throw new SearchConsoleError('invalid-response')
      chunks.push(part.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return null
  }
}

function retryDelay(header: string | null, attempt: number) {
  if (header === null) return 1000 * 2 ** attempt
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(ms) ? Math.min(60_000, Math.max(0, ms)) : 1000 * 2 ** attempt
}

type RequestGuard = () => Promise<void>

type Endpoint = 'oauth' | 'api'

export function createSearchConsoleClient(fetcher: typeof fetch = fetch) {
  async function request<S extends z.ZodType>(
    endpoint: Endpoint,
    url: string,
    init: RequestInit,
    schema: S,
    signal?: AbortSignal,
    retries = 2,
    beforeRequest?: RequestGuard,
  ): Promise<z.infer<S>> {
    for (let attempt = 0; ; attempt++) {
      if (beforeRequest) await beforeRequest()
      if (signal?.aborted) throw new SearchConsoleError('network')
      const timeout = AbortSignal.timeout(30_000)
      let response: Response
      let body: unknown
      try {
        response = await fetcher(url, {
          ...init,
          cache: 'no-store',
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        body = await bodyOf(response)
      } catch (error) {
        if (error instanceof SearchConsoleError) throw error
        throw new SearchConsoleError(timeout.aborted ? 'timeout' : 'network')
      }
      if (response.ok) {
        const parsed = schema.safeParse(body)
        if (!parsed.success) throw new SearchConsoleError('invalid-response')
        return parsed.data
      }
      const category = failure(endpoint, response.status, body)
      if (
        category === 'reconnect' ||
        category === 'client-rejected' ||
        attempt >= retries ||
        (response.status < 500 && response.status !== 429)
      ) {
        throw new SearchConsoleError(category, response.status)
      }
      await delay(retryDelay(response.headers.get('retry-after'), attempt), undefined, {
        signal,
      }).catch(() => {
        throw new SearchConsoleError('network')
      })
    }
  }

  function postForm<S extends z.ZodType>(
    url: string,
    form: Record<string, string>,
    schema: S,
    signal?: AbortSignal,
    retries?: number,
    beforeRequest?: RequestGuard,
  ) {
    return request(
      'oauth',
      url,
      { method: 'POST', body: new URLSearchParams(form) },
      schema,
      signal,
      retries,
      beforeRequest,
    )
  }

  function google<T extends z.ZodType>(
    path: string,
    token: string,
    schema: T,
    signal?: AbortSignal,
    body?: unknown,
    retries?: number,
    beforeRequest?: RequestGuard,
  ) {
    return request(
      'api',
      `${API}/${path}`,
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      },
      schema,
      signal,
      retries,
      beforeRequest,
    )
  }

  const accessSchema = z.object({
    access_token: z.string().min(1),
    expires_in: z.number().int().positive(),
    token_type: z.string().regex(/^bearer$/i),
  })
  const clientFields = (client: GoogleClient) => ({
    client_id: client.clientId,
    client_secret: client.clientSecret,
  })
  return {
    exchange(client: GoogleClient, code: string, verifier: string, redirectUri: string) {
      return postForm(
        TOKEN,
        {
          ...clientFields(client),
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        },
        accessSchema.extend({
          refresh_token: z.string().min(1).optional(),
          scope: z.string().optional(),
          id_token: z.string().min(1),
        }),
        undefined,
        0,
      )
    },
    refresh(
      client: GoogleClient,
      refreshToken: string,
      signal?: AbortSignal,
      beforeRequest?: RequestGuard,
    ) {
      return postForm(
        TOKEN,
        {
          ...clientFields(client),
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        },
        accessSchema,
        signal,
        undefined,
        beforeRequest,
      )
    },
    async revoke(refreshToken: string) {
      await postForm(
        'https://oauth2.googleapis.com/revoke',
        { token: refreshToken },
        z.unknown(),
        undefined,
        0,
      )
    },
    async sites(token: string, signal?: AbortSignal, beforeRequest?: RequestGuard) {
      return (
        await google(
          'webmasters/v3/sites',
          token,
          z.object({ siteEntry: z.array(siteSchema).default([]) }),
          signal,
          undefined,
          undefined,
          beforeRequest,
        )
      ).siteEntry
    },
    async analytics(
      token: string,
      property: string,
      startDate: string,
      endDate: string,
      dimension: 'page' | 'date',
      startRow = 0,
      signal?: AbortSignal,
      beforeRequest?: RequestGuard,
    ) {
      const data = await google(
        `webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`,
        token,
        analyticsSchema,
        signal,
        {
          startDate,
          endDate,
          dimensions: [dimension],
          type: 'web',
          dataState: 'final',
          rowLimit: ROW_LIMIT,
          startRow,
        },
        undefined,
        beforeRequest,
      )
      if (
        dimension === 'date' &&
        data.rows.some(
          ({ keys: [date] }) =>
            !z.iso.date().safeParse(date).success || date < startDate || date > endDate,
        )
      ) {
        throw new SearchConsoleError('invalid-response')
      }
      return { rows: data.rows, next: data.rows.length === ROW_LIMIT ? startRow + ROW_LIMIT : null }
    },
    async inspect(
      token: string,
      property: string,
      url: string,
      signal?: AbortSignal,
      beforeRequest?: RequestGuard,
    ) {
      const data = await google(
        'v1/urlInspection/index:inspect',
        token,
        z.object({ inspectionResult: z.object({ indexStatusResult: inspectionSchema }) }),
        signal,
        { inspectionUrl: url, siteUrl: property, languageCode: 'en-US' },
        0,
        beforeRequest,
      )
      return data.inspectionResult.indexStatusResult
    },
  }
}
