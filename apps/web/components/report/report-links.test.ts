import { NextIntlClientProvider } from 'next-intl'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DomainAccessProvider } from '@/components/domain-access'
import en from '@/messages/en.json'
import { ReportLinks, type ReportLinkRow } from './report-links'

vi.mock('@/app/(protected)/domains/[host]/report-actions', () => ({
  createReportLinkAction: vi.fn(),
  revokeReportLinkAction: vi.fn(),
}))

const link: ReportLinkRow = {
  id: 'abcdef12-0000-4000-8000-000000000000',
  label: 'abcdef',
  locale: 'en',
  createdBy: 'Ada',
  createdAt: new Date('2026-11-30T10:00:00Z'),
  expiresAt: new Date('2026-12-30T10:00:00Z'),
  lastViewedAt: null,
  views: 0,
  status: 'active',
}

const render = (archived: boolean, canEdit = true) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'en',
      messages: en,
      timeZone: 'UTC',
      children: createElement(DomainAccessProvider, {
        canEdit,
        children: createElement(ReportLinks, { host: 'example.com', links: [link], archived }),
      }),
    }),
  )

describe('the shared links of a report', () => {
  it('offers to create a link on an active domain', () => {
    const html = render(false)
    expect(html).toContain('Create link')
    expect(html).toContain('Revoke')
  })

  it('offers no new link on an archived domain, and still lists and revokes', () => {
    const html = render(true)
    expect(html).not.toContain('Create link')
    expect(html).toContain('abcdef')
    expect(html).toContain('Revoke')
    expect(html).toContain('This domain is archived')
  })

  it('shows nothing to a viewer', () => {
    expect(render(false, false)).toBe('')
  })
})
