import { reportLinkLabel, reportLinkStatus } from '@seotools/db'
import { getLocale, getTranslations } from 'next-intl/server'
import { PrintButton } from '@/components/report/print-button'
import { ReportBody } from '@/components/report/report-body'
import { ReportLinks } from '@/components/report/report-links'
import type { Locale } from '@/i18n/locale'
import { getBuildInfo } from '@/lib/build-info'
import { getDb } from '@/lib/db'
import { ISSUE_ORDERS, parseIssueOrder } from '@/lib/pages-issues'
import { loadReport, reportIssueHref } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { requireDomain } from '@/lib/workspace'

export const dynamic = 'force-dynamic'

/** A plain `<select>`, so the order works as a GET form without script, styled like `Input`. */
const NATIVE_SELECT =
  'h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30'

export async function generateMetadata({ params }: { params: Promise<{ host: string }> }) {
  const { host } = await params
  const t = await getTranslations('Report')
  return { title: t('metaTitle', { host }) }
}

/**
 * The report of the latest full crawl, to print (or save as PDF) for a client, and, for editors,
 * the links that show it without an account.
 */
export default async function ReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ host: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { host } = await params
  const raw = (await searchParams).order
  // `clicks` without Search Console figures falls back to importance in `loadReport`.
  const requested = parseIssueOrder(Array.isArray(raw) ? raw[0] : raw, { clicks: true })
  const { domain, canEdit } = await requireDomain(host)
  const [t, locale, db] = await Promise.all([
    getTranslations('Report'),
    getLocale() as Promise<Locale>,
    getDb(),
  ])
  const now = new Date()
  const [data, links] = await Promise.all([
    loadReport(db, domain, { build: getBuildInfo(), now, order: requested }),
    canEdit ? db.reportLinks.list(domain.id) : [],
  ])
  const clicksAvailable = data.searchConsole?.kind === 'ready'

  return (
    <main className="grid gap-8" data-report>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <p className="text-sm text-muted-foreground">{t('description')}</p>
        <div className="flex flex-wrap items-center gap-2">
          {/* A GET form: the order is in the address, and works without script. */}
          <form method="get" className="flex items-center gap-2">
            <select
              aria-label={t('order.label')}
              className={NATIVE_SELECT}
              name="order"
              defaultValue={data.order}
            >
              {ISSUE_ORDERS.filter((value) => value !== 'clicks' || clicksAvailable).map(
                (value) => (
                  <option key={value} value={value}>
                    {t(`share.orders.${value}`)}
                  </option>
                ),
              )}
            </select>
            <Button type="submit" variant="outline">
              {t('order.apply')}
            </Button>
          </form>
          <PrintButton />
        </div>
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
          order={data.order}
          clicksAvailable={clicksAvailable}
          links={links.map((link) => ({
            id: link.id,
            label: reportLinkLabel(link),
            locale: link.locale,
            issueOrder: link.issueOrder,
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
