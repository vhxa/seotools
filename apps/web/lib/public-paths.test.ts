import { describe, expect, it } from 'vitest'
import { UNAVAILABLE_REPORT_PATH, isSharedReportPath, sharedReportTarget } from './public-paths'

describe('sharedReportTarget', () => {
  it('serves a decodable address as it is', () => {
    for (const path of ['/r/AbC_-09', '/r/%41BC', '/r/abc%20def'])
      expect(sharedReportTarget(path)).toBe(path)
  })

  it('sends an address Next.js cannot decode to the unavailable page', () => {
    for (const path of ['/r/%', '/r/%zz', '/r/abc%', '/r/%E0%A4%A', '/r/%C3'])
      expect(sharedReportTarget(path)).toBe(UNAVAILABLE_REPORT_PATH)
  })

  it('rewrites to a shared report path whose token no link can have', () => {
    expect(isSharedReportPath(UNAVAILABLE_REPORT_PATH)).toBe(true)
    expect(UNAVAILABLE_REPORT_PATH.slice(3)).not.toMatch(/^[A-Za-z0-9_-]{43}$/)
  })
})
