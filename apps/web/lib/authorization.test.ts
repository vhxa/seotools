import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isPublicPath, isSharedReportPath } from './public-paths'

/**
 * That no way in misses its check. There is no end-to-end suite, and an action or a route that forgets
 * to authorise itself looks fine in every other test, so this reads the code that does the checking.
 */
const APP = join(__dirname, '..', 'app')
const PROTECTED = join(APP, '(protected)')

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

/** The exported functions of a server action file, with their bodies. */
function exportedFunctions(source: string) {
  return source
    .split(/^export async function /m)
    .slice(1)
    .map((chunk) => ({
      name: chunk.slice(0, chunk.indexOf('(')),
      body: chunk.split(/^}$/m)[0] ?? '',
    }))
}

const actionFiles = filesUnder(APP).filter(
  (path) =>
    /\.tsx?$/.test(path) &&
    !path.endsWith('.test.ts') &&
    readFileSync(path, 'utf8').startsWith("'use server'"),
)
const name = (path: string) => relative(APP, path)

/** Public on purpose: no session exists yet, and each authorises itself some other way. */
const PUBLIC_ACTIONS = new Set(['createAdmin', 'requestPasswordEmailAction', 'setPasswordAction'])
/** Inside a domain and only reading, so anyone who can see the domain may call them. */
const READ_ONLY_DOMAIN_ACTIONS = new Set([
  'loadLinksAction',
  'loadRedirectLinksAction',
  'loadPairedExamplesAction',
  'searchUrlsAction',
  'crawlActivityAction',
  'dataStampAction',
])
/** About the person's own account. */
const OWN_ACCOUNT_ACTIONS = new Set([
  'changePasswordAction',
  'saveAlertsAction',
  'saveLanguageAction',
  'updateNameAction',
  'setFavouriteAction',
])

describe('server actions', () => {
  const inDomain = (path: string) => path.includes(join('domains', '[host]'))

  it('are found', () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(8)
  })

  it.each(actionFiles.map((path) => [name(path), path] as const))('%s authorise', (_, path) => {
    for (const { name: action, body } of exportedFunctions(readFileSync(path, 'utf8'))) {
      if (PUBLIC_ACTIONS.has(action)) continue
      if (OWN_ACCOUNT_ACTIONS.has(action)) {
        // Whoever asks is who it is about; `requireViewer` is `requireSession` with the access.
        expect(body, action).toMatch(/requireSession\(\)|requireViewer\(\)/)
      } else if (READ_ONLY_DOMAIN_ACTIONS.has(action)) {
        expect(body, action).toContain('requireDomain(host)')
      } else if (inDomain(path)) {
        expect(body, `${action} changes a domain`).toContain('requireDomainEditor(host)')
      } else {
        expect(body, `${action} is instance-wide`).toContain('requireAdmin()')
      }
    }
  })
})

describe('pages and routes', () => {
  it('requires an administrator in the Google OAuth callback', () => {
    const path = join(APP, 'api', 'integrations', 'google', 'callback', 'route.ts')
    expect(readFileSync(path, 'utf8')).toContain("requireAdmin('no-access')")
  })

  const all = filesUnder(PROTECTED).filter((path) => /(page\.tsx|route\.ts)$/.test(path))

  it('of a domain start from the domain', () => {
    const inDomain = all.filter((path) => path.includes(join('domains', '[host]')))
    expect(inDomain.length).toBeGreaterThan(10)
    for (const path of inDomain) {
      expect(readFileSync(path, 'utf8'), name(path)).toMatch(/requireDomain(Editor)?\(/)
    }
  })

  it('of the instance are for administrators', () => {
    const instance = all.filter(
      (path) =>
        path.includes(join('(protected)', 'system')) || path.includes(join('domains', 'new')),
    )
    expect(instance.length).toBeGreaterThanOrEqual(5)
    // The route that sends the whole database is among them: a route has no layout above it.
    expect(instance.map(name)).toContain(
      join('(protected)', 'system', 'backups', '[id]', 'download', 'route.ts'),
    )
    for (const path of instance) {
      expect(readFileSync(path, 'utf8'), name(path)).toContain('requireAdmin()')
    }
  })
})

describe('pages and routes outside the signed-in area', () => {
  /**
   * Reachable without a session on purpose, each authorised some other way. Anything else outside
   * `(protected)` must check the session itself. A new public page is a decision: add it here with
   * what authorises it, and to `isPublicPath` (`lib/public-paths.ts`).
   */
  const PUBLIC = new Map([
    ['login/page.tsx', 'signing in'],
    ['setup/page.tsx', 'only while no account exists (`createFirstAdmin`)'],
    ['forgot-password/page.tsx', 'asks for an email; answers the same for any address'],
    ['set-password/page.tsx', 'the single-use token of the link'],
    // Shared report: the token of the link is the authorization (`openReportLink`: unknown,
    // expired, revoked and archived all answer the same 404).
    ['r/[token]/page.tsx', 'the token of a report link'],
    ['api/health/route.ts', 'reports only status, version and reachability'],
    ['api/auth/[...all]/route.ts', 'better-auth itself'],
  ])
  const outside = filesUnder(APP)
    .filter((path) => /(page\.tsx|route\.ts)$/.test(path) && !path.startsWith(PROTECTED))
    .map(name)

  it('are public on purpose or check the session', () => {
    expect(outside.length).toBeGreaterThanOrEqual(PUBLIC.size)
    for (const file of outside) {
      if (PUBLIC.has(file)) continue
      expect(readFileSync(join(APP, file), 'utf8'), file).toMatch(
        /require(Session|Viewer|Admin|Domain|DomainEditor)\(/,
      )
    }
  })

  it('lists only public pages that exist', () => {
    for (const file of PUBLIC.keys()) expect(outside, file).toContain(file)
  })

  it('are the paths the proxy lets through without a session, and nothing more', () => {
    for (const path of [
      '/login',
      '/setup',
      '/forgot-password',
      '/set-password',
      '/set-password/abc',
      '/r/AbC_-0123456789abcdefghijklmnopqrstuvwxyzABCD',
      '/r/x',
    ])
      expect(isPublicPath(path), path).toBe(true)
    for (const path of [
      '/',
      '/r',
      '/r/',
      '/r//',
      '/r/a/b',
      '/r/a/',
      '/rx',
      '/report',
      '/domains/example.com/report',
      '/system',
      '/loginx',
    ])
      expect(isPublicPath(path), path).toBe(false)
    expect(isSharedReportPath('/r/token')).toBe(true)
    expect(isSharedReportPath('/r/token/more')).toBe(false)
    // The proxy decides with these functions, not a copy of them.
    const proxy = readFileSync(join(APP, '..', 'proxy.ts'), 'utf8')
    expect(proxy).toContain('!isPublicPath(pathname) && !getSessionCookie(request)')
  })
})

describe('what a viewer is offered', () => {
  const sources = [...filesUnder(APP), ...filesUnder(join(APP, '..', 'components'))].filter(
    (path) => /\.tsx$/.test(path),
  )
  /** Imports a value (not only a type) from the actions of a domain. */
  const usesDomainActions = (source: string) =>
    /import\s+(?!type\b)[^';]*?from\s+'@\/app\/\(protected\)\/domains\/\[host\]\/(actions|audit-actions|verify-actions|link-actions|bot-actions|report-actions|search-console-actions)'/s.test(
      source,
    )
  /** Reads nothing but values: it does not change the domain, so a viewer may use it. */
  const READ_ONLY = new Set([
    'components/pages/url-links-panel.tsx',
    'components/pages/redirect-links-panel.tsx',
  ])
  /** Only rendered by what already checks, which is why it does not ask again. */
  const INSIDE_GATED = new Set([
    // Dialogs opened by `UrlAuditActions`, `CreateRuleButton`, `RuleRowActions` and the table's
    // selection menu, none of which exist for a viewer.
    'components/audit/audit-dialog.tsx',
    'components/audit/rule-form.tsx',
  ])
  const candidates = sources.filter((path) => usesDomainActions(readFileSync(path, 'utf8')))
  const relativeToWeb = (path: string) => relative(join(APP, '..'), path)

  it('are found', () => {
    expect(candidates.length).toBeGreaterThanOrEqual(15)
  })

  it.each(candidates.map((path) => [relativeToWeb(path), path] as const))(
    '%s hides or disables what writes',
    (file, path) => {
      if (READ_ONLY.has(file) || INSIDE_GATED.has(file)) return
      // A page knows from `requireDomain`; a component from the context of the domain.
      expect(readFileSync(path, 'utf8'), file).toMatch(/useCanEdit\(|<EditorsOnly>|\bcanEdit\b/)
    },
  )

  it('lists only components that exist', () => {
    for (const file of [...READ_ONLY, ...INSIDE_GATED]) {
      expect(candidates.map(relativeToWeb), file).toContain(file)
    }
  })
})
