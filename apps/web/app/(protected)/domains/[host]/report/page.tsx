import { reportLinkLabel, reportLinkStatus } from '@seotools/db'
import { getLocale, getTranslations } from 'next-intl/server'
import { PrintButton } from '@/components/report/print-button'
import { ReportBody } from '@/components/report/report-body'
import { ReportLinks } from '@/components/report/report-links'
import type { Locale } from '@/i18n/locale'
import { getBuildInfo } from '@/lib/build-info'
import { getDb } from '@/lib/db'
import { loadReport, reportIssueHref } from '@/lib/report'
import { requireDomain } from '@/lib/workspace'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ host: string }> }) {
  const { host } = await params
  const t = await getTranslations('Report')
  return { title: t('metaTitle', { host }) }
}

/**
 * The report of the latest full crawl, to print (or save as PDF) for a client, and, for editors,
 * the links that show it without an account.
 */
export default async function ReportPage({ params }: { params: Promise<{ host: string }> }) {
  const { host } = await params
  const { domain, canEdit } = await requireDomain(host)
  const [t, locale, db] = await Promise.all([
    getTranslations('Report'),
    getLocale() as Promise<Locale>,
    getDb(),
  ])
  const now = new Date()
  const [data, links] = await Promise.all([
    loadReport(db, domain, { build: getBuildInfo(), now }),
    canEdit ? db.reportLinks.list(domain.id) : [],
  ])

  return (
    <main className="grid gap-8" data-report>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <p className="text-sm text-muted-foreground">{t('description')}</p>
        <PrintButton />
      </div>
      <ReportBody
        data={data}
        locale={locale}
        issueHref={
          data.crawl ? (issue) => reportIssueHref(domain.host, data.crawl!.id, issue) : undefined
        }
      />
      {canEdit && (
        <ReportLinks
          host={domain.host}
          archived={domain.archivedAt !== null}
          links={links.map((link) => ({
            id: link.id,
            label: reportLinkLabel(link),
            locale: link.locale,
            createdBy: link.createdBy?.name ?? null,
            createdAt: link.createdAt,
            expiresAt: link.expiresAt,
            lastViewedAt: link.lastViewedAt,
            views: link.views,
            status: reportLinkStatus(link, now),
          }))}
        />
      )}
    </main>
  )
}
