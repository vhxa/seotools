import { describe, expect, it } from 'vitest'
import { ISSUES_PANEL_COOKIE, issuesPanelCookie, issuesPanelFoldedIn } from './issues-panel'

describe('the issues panel preference', () => {
  it('is open unless its cookie says it is folded', () => {
    expect(issuesPanelFoldedIn('')).toBe(false)
    expect(issuesPanelFoldedIn('sidebar_state=false')).toBe(false)
    expect(issuesPanelFoldedIn(`${ISSUES_PANEL_COOKIE}=yes`)).toBe(false)
    expect(issuesPanelFoldedIn(`other-${ISSUES_PANEL_COOKIE}=folded`)).toBe(false)
    expect(issuesPanelFoldedIn(`sidebar_state=true; ${ISSUES_PANEL_COOKIE}=folded`)).toBe(true)
  })

  it('is remembered for every page, and forgotten once open again', () => {
    expect(issuesPanelCookie(true)).toBe(
      `${ISSUES_PANEL_COOKIE}=folded; path=/; max-age=31536000; samesite=lax`,
    )
    expect(issuesPanelCookie(false)).toContain('; path=/; max-age=0;')
  })
})
