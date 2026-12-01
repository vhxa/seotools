import type { SearchConsoleLink } from '@seotools/db'
import { createFormatter, createTranslator } from 'next-intl'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import en from '@/messages/en.json'
import es from '@/messages/es.json'
import { SearchConsoleStatus } from './search-console-status'

const locale = vi.hoisted(() => ({ current: 'en' as 'en' | 'es' }))
// The server functions of next-intl, with the real catalogs.
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: locale.current,
      messages: locale.current === 'es' ? es : en,
      namespace: namespace as never,
    }),
  getFormatter: async () => createFormatter({ locale: locale.current, timeZone: 'UTC' }),
}))
vi.mock('@/lib/db', () => ({ getDb: vi.fn() }))
vi.mock('@/lib/env', () => ({ getEnv: vi.fn() }))
vi.mock('@/lib/search-console', () => ({ searchConsoleSettings: vi.fn() }))

const link: SearchConsoleLink = {
  domainId: 'domain',
  property: 'sc-domain:example.test',
  budget: 200,
  lastAttempt: new Date('2026-03-13T09:00:00Z'),
  lastSuccess: new Date('2026-03-13T09:00:00Z'),
  updatedAt: new Date('2026-03-13T09:00:00Z'),
  outcome: 'inspections-refused',
  runKey: null,
  progress: null,
  inspectionDay: '2026-03-12',
  inspectionAttempts: 10,
  quotaDay: null,
  refusedDay: '2026-03-12',
  refusalStreak: 0,
  lastInspected: 0,
}
const status = {
  connected: true,
  canSync: true,
  state: 'inspections-refused',
  paused: false,
} as const

it.each([
  [
    'en',
    'Google refused to inspect 10 URLs in a row on 2026-03-12 (Google’s time zone); inspections resume the following day.',
    /today|tomorrow/i,
  ],
  [
    'es',
    'Google rechazó inspeccionar 10 URL seguidas el 2026-03-12 (zona horaria de Google); las inspecciones se reanudan al día siguiente.',
    /\bhoy\b|mañana/i,
  ],
] as const)(
  'names Google’s date of a refusal stop, never today or tomorrow (%s)',
  async (language, text, relative) => {
    locale.current = language
    const html = renderToStaticMarkup(await SearchConsoleStatus({ link, status }))
    expect(html).toContain(text)
    expect(html).not.toMatch(relative)
    // Without a stored date, the generic text still says nothing relative to now.
    const undated = renderToStaticMarkup(
      await SearchConsoleStatus({ link: { ...link, refusedDay: null }, status }),
    )
    expect(undated).not.toMatch(relative)
  },
)
