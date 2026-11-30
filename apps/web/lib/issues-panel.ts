/**
 * Whether the issues panel beside the URLs table is folded away. It is a cookie, not
 * `localStorage`, so the server renders the table at the width it keeps.
 */
export const ISSUES_PANEL_COOKIE = 'seotools-issues-panel'

const FOLDED = 'folded'

export const isIssuesPanelFolded = (value: string | null | undefined) => value === FOLDED

/** Reads the preference from a `document.cookie` string. */
export function issuesPanelFoldedIn(cookies: string) {
  const prefix = `${ISSUES_PANEL_COOKIE}=`
  const found = cookies.split('; ').find((cookie) => cookie.startsWith(prefix))
  return isIssuesPanelFolded(found?.slice(prefix.length))
}

/** The `document.cookie` assignment that remembers it for a year, or forgets it once open. */
export function issuesPanelCookie(folded: boolean) {
  const age = folded ? 60 * 60 * 24 * 365 : 0
  return `${ISSUES_PANEL_COOKIE}=${folded ? FOLDED : ''}; path=/; max-age=${age}; samesite=lax`
}
