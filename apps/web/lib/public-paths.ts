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
