import { createFormatter, createTranslator } from 'next-intl'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import en from '@/messages/en.json'
import es from '@/messages/es.json'
import type { BasisChange } from '@/lib/dashboard'
import { dashboardTiles } from '@/lib/dashboard'
import { reportBasisChanges, type ReportData } from '@/lib/report'
import { ReportBody } from './report-body'

// The server functions of next-intl, with the real catalogs: the body reads every word in the
// locale it is given (a shared link has its own).
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: locale === 'es' ? es : en,
      namespace: namespace as never,
    }),
  getFormatter: async ({ locale }: { locale: 'en' | 'es' }) => createFormatter({ locale }),
}))

const SECRET = 'zz_secret_tracking_param'
const CRAWL_ID = '3f0c9a52-8a1e-4c3e-9f5b-0d3f1e7a9b21'

function data(changes: BasisChange[]): ReportData {
  return {
    host: 'client.example',
    generatedAt: new Date('2026-11-30T10:00:00Z'),
    crawl: {
      id: CRAWL_ID,
      finishedAt: new Date('2026-11-30T09:00:00Z'),
      rendered: false,
      incomplete: false,
      urlsCount: 10,
    },
    state: 'current',
    tiles: dashboardTiles(null),
    unknownIndexability: 0,
    changes: {
      kind: 'notComparable',
      baseAt: new Date('2026-11-23T09:00:00Z'),
      changes: reportBasisChanges(changes),
    },
    order: 'importance',
    orderFallback: false,
    fixFirst: [
      { issue: 'noindex', pages: 2, examples: ['https://client.example/a?x=1'], traffic: null },
    ],
    searchConsole: null,
    accepted: 0,
    vitals: null,
  }
}

const render = async (report: ReportData, locale: 'en' | 'es') =>
  renderToStaticMarkup(await ReportBody({ data: report, locale }))

describe('the report body of a shared link', () => {
  const changes: BasisChange[] = [
    { kind: 'ignoredAdded', parameters: [SECRET, 'utm_extra'] },
    { kind: 'ignoredRemoved', parameters: ['old_secret_q'] },
    { kind: 'settings', settings: ['maxDepth', 'userAgent', 'includePrefixes'] },
    { kind: 'rendering', to: 'rendered' },
  ]

  it.each(['en', 'es'] as const)(
    'says the ignored parameters changed without naming one (%s)',
    async (locale) => {
      const html = await render(data(changes), locale)
      expect(html).not.toContain(SECRET)
      expect(html).not.toContain('utm_extra')
      expect(html).not.toContain('old_secret_q')
      expect(html).toContain(
        locale === 'en'
          ? 'The ignored query parameters changed'
          : 'Cambiaron los parámetros de consulta ignorados',
      )
      // Setting names only, which say nothing of what was configured.
      expect(html).toContain(locale === 'en' ? 'maximum depth' : 'profundidad')
      // Nothing links into the app, and no internal id is printed.
      expect(html).not.toContain('href=')
      expect(html).not.toContain(CRAWL_ID)
    },
  )
})

describe('the Search Console figures of a report', () => {
  const ready = (property: Extract<ReportData['searchConsole'], { kind: 'ready' }>['property']) =>
    ({
      ...data([]),
      changes: null,
      order: 'clicks',
      fixFirst: [
        {
          issue: 'noindex',
          pages: 2,
          examples: [],
          traffic: { clicks: 1234, impressions: 5678, urls: 2, covered: 2 },
        },
      ],
      searchConsole: {
        kind: 'ready',
        start: '2026-11-01',
        end: '2026-11-28',
        truncated: true,
        pages: { clicks: 4321, impressions: 8765 },
        property,
      },
    }) satisfies ReportData

  it('on a shared link: the domain’s own pages and the window, as minimums, nothing of the property', async () => {
    const html = await render(ready(null), 'en')
    expect(html).toContain('Pages of client.example')
    expect(html).toContain('November 1, 2026')
    expect(html).toContain('November 28, 2026')
    expect(html).toContain('At least this much')
    expect(html).toContain('At least 1,234 clicks · 5,678 impressions')
    expect(html).toContain('the most clicks from Google Search first')
    expect(html).not.toContain('Whole property')
    expect(html).not.toContain('sc-domain')
  })

  it('in the app: also the whole property, labelled as including other subdomains', async () => {
    const html = await render(
      ready({ name: 'sc-domain:client.example', domainProperty: true, totals: null, days: 0 }),
      'es',
    )
    expect(html).toContain('sc-domain:client.example')
    expect(html).toContain('Al menos 1234 clics')
  })

  it('says when the figures are not available yet', async () => {
    const html = await render(
      {
        ...data([]),
        changes: null,
        searchConsole: { kind: 'pending', start: '2026-11-01', end: '2026-11-28' },
      },
      'en',
    )
    expect(html).toContain('not available yet')
    expect(html).not.toContain('Pages of')
  })
})

describe('the Search Console figures of an issue the property covers only in part', () => {
  const report = (traffic: {
    clicks: number
    impressions: number
    urls: number
    covered: number
  }) =>
    ({
      ...data([]),
      changes: null,
      order: 'clicks',
      fixFirst: [{ issue: 'noindex', pages: traffic.urls, examples: [], traffic }],
      searchConsole: {
        kind: 'ready',
        start: '2026-11-01',
        end: '2026-11-28',
        truncated: false,
        pages: { clicks: 5, impressions: 50 },
        property: null,
      },
    }) satisfies ReportData

  it('says when none of its URLs is measured, never 0 clicks', async () => {
    const html = await render(report({ clicks: 0, impressions: 0, urls: 3, covered: 0 }), 'en')
    expect(html).toContain('Not measured by Search Console')
    expect(html).not.toContain('0 clicks')
  })

  it('shows a minimum and how many URLs are covered when some are', async () => {
    const html = await render(report({ clicks: 5, impressions: 50, urls: 3, covered: 2 }), 'en')
    expect(html).toContain('At least 5 clicks · 50 impressions (2 of 3 URLs covered)')
    expect(html).toContain('that the linked Search Console property covers')
    const es = await render(report({ clicks: 5, impressions: 50, urls: 3, covered: 0 }), 'es')
    expect(es).toContain('Sin medir en Search Console')
  })
})
