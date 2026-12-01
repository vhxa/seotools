import { randomUUID } from 'node:crypto'
import { decryptString, encryptString } from './crypto'
import {
  createSearchConsoleClient,
  googleAttemptSchema,
  googleAuthorization,
  googleClientSchema,
  googleStateMatches,
  SEARCH_CONSOLE_SCOPE,
  SearchConsoleError,
} from './search-console'
import type { AtomicSettingsStore, StoredSetting } from './settings'
import { z } from './zod'

export const SEARCH_CONSOLE_CONFIG = 'integrations.search-console'
const ATTEMPT = 'integrations.search-console-oauth-attempt'
const configSchema = googleClientSchema.extend({
  id: z.string(),
  /** Google's token endpoint refused this client ID and secret: nothing is requested until saved again. */
  clientRejected: z.boolean().optional(),
  connection: z
    .object({
      id: z.string(),
      refreshToken: z.string().min(1),
      email: z.email(),
      scopes: z.array(z.string()),
      connectedAt: z.iso.datetime(),
      connectedBy: z.string(),
      reconnect: z.boolean(),
    })
    .optional(),
})

type Config = z.infer<typeof configSchema>
type Client = ReturnType<typeof createSearchConsoleClient>
type CachedToken = { connectionId: string; token: string; expiresAt: number }
export type GoogleCallbackResult =
  | 'connected'
  | 'invalid-state'
  | 'access-denied'
  | 'exchange-failed'
  | 'missing-refresh-token'
  | 'missing-scope'
  | 'invalid-response'
  | 'client-rejected'

/** The payload of an ID token, or `null` when it is not a readable JWT. */
function idTokenPayload(token: string): unknown {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown
  } catch {
    return null
  }
}

export function createSearchConsoleSettings(
  store: AtomicSettingsStore,
  secret: string,
  client: Client = createSearchConsoleClient(),
) {
  let access: CachedToken | undefined
  let refreshing: { connectionId: string; promise: Promise<CachedToken> } | undefined

  function decode<S extends z.ZodType>(row: StoredSetting | null, schema: S): z.infer<S> | null {
    if (!row?.encrypted) return null
    try {
      return schema.parse(JSON.parse(decryptString(row.value, secret)))
    } catch {
      return null
    }
  }

  function encode(value: unknown): StoredSetting {
    return { value: encryptString(JSON.stringify(value), secret), encrypted: true }
  }

  async function read() {
    const row = await store.get(SEARCH_CONSOLE_CONFIG)
    return { row, config: decode(row, configSchema) }
  }

  function update(row: StoredSetting | null, config: Config) {
    return store.compareAndSet(SEARCH_CONSOLE_CONFIG, row, encode(config))
  }

  /** Best-effort revocation of a grant seotools no longer keeps: whether Google confirmed it. */
  async function revoked(token: string) {
    try {
      await client.revoke(token)
      return true
    } catch {
      return false
    }
  }

  /** Records that Google refused the client, for this exact saved configuration only. */
  async function rejectClient(row: StoredSetting | null, config: Config) {
    await update(row, { ...config, clientRejected: true })
  }

  /** An access token for the current connection: kept in memory, refreshed 60 s before expiry. */
  async function token(signal?: AbortSignal, beforeRequest?: () => Promise<void>) {
    const { row, config } = await read()
    const connection = config?.connection
    if (!config || !connection) throw new SearchConsoleError('not-connected')
    if (config.clientRejected) throw new SearchConsoleError('client-rejected')
    if (connection.reconnect) throw new SearchConsoleError('reconnect')
    if (access?.connectionId === connection.id && Date.now() < access.expiresAt - 60_000) {
      return access
    }
    if (refreshing?.connectionId === connection.id) return refreshing.promise
    const promise = (async () => {
      try {
        const response = await client.refresh(config, connection.refreshToken, signal, async () => {
          const current = (await read()).config
          if (current?.id !== config.id) throw new SearchConsoleError('not-connected')
          if (current.clientRejected) throw new SearchConsoleError('client-rejected')
          if (current.connection?.reconnect) throw new SearchConsoleError('reconnect')
          if (beforeRequest) await beforeRequest()
        })
        access = {
          connectionId: connection.id,
          token: response.access_token,
          expiresAt: Date.now() + response.expires_in * 1000,
        }
        return access
      } catch (error) {
        if (error instanceof SearchConsoleError && error.category === 'reconnect') {
          await update(row, { ...config, connection: { ...connection, reconnect: true } })
        }
        if (error instanceof SearchConsoleError && error.category === 'client-rejected') {
          await rejectClient(row, config)
        }
        throw error
      }
    })()
    refreshing = { connectionId: connection.id, promise }
    try {
      return await promise
    } finally {
      if (refreshing?.promise === promise) refreshing = undefined
    }
  }

  /**
   * Runs one Google API request with an access token. A 401 means Google refused that token
   * (revoked meanwhile, or expired early): the token is dropped, a new one is requested and the
   * request is sent once more. A second 401 means the grant no longer works: the connection is
   * marked to reconnect, never reported as a property's lack of access.
   */
  async function withAccess<T>(
    request: (access: CachedToken) => Promise<T>,
    signal?: AbortSignal,
    beforeRequest?: () => Promise<void>,
  ): Promise<T> {
    const unauthorized = (error: unknown) =>
      error instanceof SearchConsoleError && error.category === 'unauthorized'
    const first = await token(signal, beforeRequest)
    try {
      return await request(first)
    } catch (error) {
      if (!unauthorized(error)) throw error
    }
    if (access?.token === first.token) access = undefined
    const second = await token(signal, beforeRequest)
    try {
      return await request(second)
    } catch (error) {
      if (!unauthorized(error)) throw error
      if (access?.token === second.token) access = undefined
      const { row, config } = await read()
      const connection = config?.connection
      if (config && connection?.id === second.connectionId && !connection.reconnect)
        await update(row, { ...config, connection: { ...connection, reconnect: true } })
      throw new SearchConsoleError('reconnect', 401)
    }
  }

  return {
    async status() {
      const { row, config } = await read()
      return {
        clientId: config?.clientId ?? '',
        unreadable: Boolean(row && !config),
        email: config?.connection?.email ?? null,
        state: config?.clientRejected
          ? ('client-rejected' as const)
          : config?.connection?.reconnect
            ? ('reconnect' as const)
            : config?.connection
              ? ('connected' as const)
              : ('not-connected' as const),
      }
    },
    async save(clientId: string, replacement: string) {
      const { row, config } = await read()
      const credentials = googleClientSchema.safeParse({
        clientId,
        clientSecret: replacement || (config?.clientId === clientId ? config.clientSecret : ''),
      })
      if (!credentials.success) return 'invalid'
      // Saving the same values again clears a rejection: the client may have been fixed at Google.
      if (
        config?.clientId === clientId &&
        config.clientSecret === credentials.data.clientSecret &&
        !config.clientRejected
      )
        return 'saved'
      const kept = config?.clientId === clientId
      const next = {
        ...credentials.data,
        id: randomUUID(),
        connection: kept ? config.connection : undefined,
      }
      if (!(await update(row, next))) return 'conflict'
      // A refresh token belongs to its client: the old grant is useless now, so ask Google to end it.
      const dropped = kept ? undefined : config?.connection?.refreshToken
      if (dropped && !(await revoked(dropped))) return 'saved-revoke-failed'
      return 'saved'
    },
    async begin(redirectUri: string, sessionId: string, now?: number) {
      const { config } = await read()
      if (!config) return null
      const { attempt, url } = googleAuthorization(
        config.clientId,
        redirectUri,
        sessionId,
        config.id,
        now,
      )
      const row = encode(attempt)
      // One outstanding installation-wide attempt. A newer Connect invalidates the older one.
      await store.set(ATTEMPT, row.value, row.encrypted)
      return url
    },
    async callback(
      input: URLSearchParams,
      redirectUri: string,
      sessionId: string,
      userId: string,
      now = Date.now(),
    ): Promise<GoogleCallbackResult> {
      const pending = await store.get(ATTEMPT)
      const attempt = decode(pending, googleAttemptSchema)
      const state = input.get('state')
      if (
        !attempt ||
        attempt.sessionId !== sessionId ||
        !state ||
        !googleStateMatches(attempt.state, state)
      )
        return 'invalid-state'
      // The matching attempt is consumed before exchange, even on denial or an expired callback.
      if (!(await store.compareAndSet(ATTEMPT, pending, null)) || attempt.expiresAt <= now)
        return 'invalid-state'
      if (input.has('error'))
        return input.get('error') === 'access_denied' ? 'access-denied' : 'exchange-failed'
      const code = input.get('code')
      const { row, config } = await read()
      if (!code || code.length > 4096 || !config || config.id !== attempt.configId)
        return 'invalid-state'
      if (config.clientRejected) return 'client-rejected'
      let response: Awaited<ReturnType<Client['exchange']>>
      try {
        response = await client.exchange(config, code, attempt.verifier, redirectUri)
      } catch (error) {
        if (error instanceof SearchConsoleError && error.category === 'client-rejected') {
          await rejectClient(row, config)
          return 'client-rejected'
        }
        return error instanceof SearchConsoleError && error.category === 'invalid-response'
          ? 'invalid-response'
          : 'exchange-failed'
      }
      // Google granted access, but seotools will not keep it: end that grant (best effort).
      const refuse = async (result: GoogleCallbackResult) => {
        await revoked(response.refresh_token ?? response.access_token)
        return result
      }
      if (!response.refresh_token) return refuse('missing-refresh-token')
      const scopes = response.scope?.split(/\s+/).filter(Boolean) ?? []
      if (!scopes.includes(SEARCH_CONSOLE_SCOPE)) return refuse('missing-scope')
      // OIDC Core 3.1.3.7 allows TLS server validation in place of signature verification
      // for the ID token received directly from Google's token endpoint.
      const claims = z
        .object({
          email: z.email(),
          aud: z.literal(config.clientId),
          iss: z.enum(['https://accounts.google.com', 'accounts.google.com']),
          exp: z.number().gt(Math.floor(now / 1000)),
        })
        .safeParse(idTokenPayload(response.id_token))
      if (!claims.success) return refuse('invalid-response')
      const connection = {
        id: randomUUID(),
        refreshToken: response.refresh_token,
        email: claims.data.email,
        scopes,
        connectedAt: new Date(now).toISOString(),
        connectedBy: userId,
        reconnect: false,
      }
      // Lost to a concurrent change of the configuration (or the store failed): the grant would
      // be kept nowhere.
      const saved = await update(row, { ...config, id: randomUUID(), connection }).catch(
        async (error: unknown) => {
          await refuse('invalid-state')
          throw error
        },
      )
      if (!saved) return refuse('invalid-state')
      access = {
        connectionId: connection.id,
        token: response.access_token,
        expiresAt: now + response.expires_in * 1000,
      }
      return 'connected'
    },
    async disconnect() {
      const { row, config } = await read()
      if (!config?.connection) return 'disconnected'
      if (!(await update(row, { ...config, id: randomUUID(), connection: undefined })))
        return 'conflict'
      try {
        await client.revoke(config.connection.refreshToken)
        return 'disconnected'
      } catch {
        return 'revoke-failed'
      }
    },
    async assertCurrent(connectionId: string) {
      const { config } = await read()
      const connection = config?.connection
      if (connection?.id !== connectionId) throw new SearchConsoleError('not-connected')
      if (config?.clientRejected) throw new SearchConsoleError('client-rejected')
      if (connection.reconnect) throw new SearchConsoleError('reconnect')
    },
    token,
    withAccess,
  }
}
