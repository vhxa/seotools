import { getSessionCookie } from 'better-auth/cookies'
import { NextResponse, type NextRequest } from 'next/server'
import { getEnv } from './lib/env'
import {
  SHARED_REPORT_HEADERS,
  SHARED_REPORT_REQUEST,
  STRICT_TRANSPORT_SECURITY,
  contentSecurityPolicy,
  createNonce,
  servedOverHttps,
} from './lib/security-headers'

/**
 * Reachable without a session: signing in, the first-run setup, the password links and shared
 * reports (`/r/<token>`: the token is the authorization, checked by the page).
 */
const PUBLIC_PATHS = /^\/(login|setup|forgot-password|set-password|r)(\/|$)/

/** A shared report: never indexed, archived or cached, and its address never sent on as referrer. */
const SHARED_REPORT = /^\/r(\/|$)/

/**
 * A domain's icon carries a stricter policy of its own (`favicon-response.ts`): it is bytes from a
 * third-party site, never a page of the app.
 */
const OWN_POLICY = /^\/domains\/[^/]+\/favicon$/

/**
 * Runs before every page:
 * - Optimistic gate: bounces visitors without a session cookie to /login (which in turn sends a
 *   fresh install on to /setup). It only checks the cookie exists; the real session validation
 *   happens in `requireSession()`.
 * - The Content-Security-Policy, with a nonce made for this response, and HSTS when the app is
 *   served over HTTPS. The headers that never change are in `next.config.ts`.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (!PUBLIC_PATHS.test(pathname) && !getSessionCookie(request)) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  const env = getEnv()
  const https = servedOverHttps(env.BETTER_AUTH_URL)
  const response = OWN_POLICY.test(pathname)
    ? NextResponse.next()
    : withPolicy(request, {
        https,
        dev: env.NODE_ENV === 'development',
        sharedReport: SHARED_REPORT.test(pathname),
      })
  if (https) response.headers.set('Strict-Transport-Security', STRICT_TRANSPORT_SECURITY)
  if (SHARED_REPORT.test(pathname)) {
    for (const { key, value } of SHARED_REPORT_HEADERS) response.headers.set(key, value)
  }
  return response
}

function withPolicy(
  request: NextRequest,
  { sharedReport, ...options }: { https: boolean; dev: boolean; sharedReport: boolean },
) {
  const nonce = createNonce()
  const policy = contentSecurityPolicy({ nonce, ...options })
  // Next.js reads the policy from the request to put the nonce on its own scripts; the root layout
  // reads `x-nonce` for the app's one inline script.
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-nonce', nonce)
  requestHeaders.set('Content-Security-Policy', policy)
  // Set here only, never taken from the browser: the root layout then sends no app copy.
  if (sharedReport) requestHeaders.set(SHARED_REPORT_REQUEST, '1')
  else requestHeaders.delete(SHARED_REPORT_REQUEST)
  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set('Content-Security-Policy', policy)
  return response
}

export const config = {
  matcher: [
    // Everything but the API, static files and what must be readable without a session.
    '/((?!api|_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)',
  ],
}
