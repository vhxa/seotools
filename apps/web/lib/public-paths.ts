/**
 * The paths `proxy.ts` lets through without a session cookie. Pure, so the matching is tested on
 * paths, not on source text.
 */

/** Signing in, the first-run setup and the password links. */
const SIGN_IN = /^\/(login|setup|forgot-password|set-password)(\/|$)/

/**
 * A shared report: exactly `/r/<token>`, one nonempty segment. The token is the authorization,
 * checked by the page (`openReportLink`); `/r` alone or deeper paths are not public.
 */
const SHARED_REPORT = /^\/r\/[^/]+$/

/** Whether a path is a shared report (`/r/<token>`). */
export const isSharedReportPath = (pathname: string) => SHARED_REPORT.test(pathname)

/** Whether a path may be reached without a session. */
export const isPublicPath = (pathname: string) =>
  SIGN_IN.test(pathname) || isSharedReportPath(pathname)

/** A token no link can have (`openReportLink` accepts only 43 base64url characters). */
export const UNAVAILABLE_REPORT_PATH = '/r/unavailable'

/**
 * Where a shared report's address is served from: itself, or `UNAVAILABLE_REPORT_PATH` when its
 * token cannot be percent-decoded (`/r/%`, `/r/%zz`), which Next.js would answer with a bare 500
 * and none of the headers. Then it gets the same "no longer available" page as any other bad link.
 */
export function sharedReportTarget(pathname: string): string {
  try {
    decodeURIComponent(pathname)
    return pathname
  } catch {
    return UNAVAILABLE_REPORT_PATH
  }
}
