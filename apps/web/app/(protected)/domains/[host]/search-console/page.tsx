import type { SearchMetrics } from '@seotools/core'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { SearchConsoleCheckTable } from '@/components/search-console-check-table'
import { SearchConsoleStatus, searchConsoleStatus } from '@/components/search-console-status'
import { SearchConsoleSyncButton } from '@/components/search-console-sync-button'
import { SearchConsoleTrend } from '@/components/search-console-trend'
import { Stat } from '@/components/stat'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getDb } from '@/lib/db'
import {
  dailyTrend,
  SEARCH_CONSOLE_CHECKS,
  searchConsoleChecks,
  summarizeSearchMetrics,
} from '@/lib/search-console-checks'
import { requireDomain } from '@/lib/workspace'

const METRICS = [
  'clicks',
  'impressions',
  'ctr',
  'position',
] as const satisfies readonly (keyof SearchMetrics)[]
const PAGE_SIZE = 10

export async function generateMetadata() {
  const t = await getTranslations('SearchConsole')
  return { title: t('title') }
}

export default async function SearchConsolePage({
  params,
  searchParams,
}: {
  params: Promise<{ host: string }>
  searchParams: Promise<{ check?: string; page?: string }>
}) {
  const { host } = await params
  const { domain, canEdit } = await requireDomain(host)
  const [t, format, db, query] = await Promise.all([
    getTranslations('SearchConsole'),
    getFormatter(),
    getDb(),
    searchParams,
  ])
  const link = await db.searchConsole.link(domain.id)
  const settingsHref = `/domains/${host}/settings/search-console`

  if (!link)
    return (
      <main className="grid gap-6">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <Card>
          <CardHeader>
            <CardTitle>{t('noProperty')}</CardTitle>
            <CardDescription>{t('linkPrompt')}</CardDescription>
          </CardHeader>
          {canEdit && !domain.archivedAt && (
            <CardContent>
              <Link className={buttonVariants({ variant: 'outline' })} href={settingsHref}>
                {t('openSettings')}
              </Link>
            </CardContent>
          )}
        </Card>
      </main>
    )

  const [latestSnapshot, crawl, status] = await Promise.all([
    db.searchConsole.latestSnapshot(domain.id),
    db.crawls.latestWithResults(domain.id, 'full'),
    searchConsoleStatus(link),
  ])
  const snapshot = latestSnapshot?.property === link.property ? latestSnapshot : null
  const check = SEARCH_CONSOLE_CHECKS.find((item) => item === query.check)
  const requestedPage = Math.max(1, Math.min(140_000, Math.floor(Number(query.page)) || 1))
  const [daily, comparison] = await Promise.all([
    snapshot ? db.searchConsole.daily(domain.id, snapshot.previousStart, snapshot.finalDay) : [],
    crawl
      ? searchConsoleChecks({
          db,
          crawl,
          snapshot,
          domainId: domain.id,
          host,
          check,
          page: requestedPage,
          pageSize: PAGE_SIZE,
        })
      : null,
  ])
  const current = snapshot ? daily.filter((row) => row.day >= snapshot.currentStart) : []
  const previous = snapshot ? daily.filter((row) => row.day <= snapshot.previousEnd) : []
  const metrics = summarizeSearchMetrics(current)
  const reference =
    !snapshot?.truncated && previous.length === 28 && current.length === 28
      ? summarizeSearchMetrics(previous)
      : null
  const dates = snapshot
    ? t('windowSource', { start: snapshot.currentStart, end: snapshot.finalDay })
    : t('noSnapshot')
  const date = (value: Date) => format.dateTime(value, { dateStyle: 'medium' })
  const showValue = (key: (typeof METRICS)[number], value: number) =>
    format.number(
      value,
      key === 'ctr'
        ? { style: 'percent', maximumFractionDigits: 2 }
        : key === 'position'
          ? { maximumFractionDigits: 1 }
          : {},
    )
  const inspectionDates =
    comparison?.firstInspection && comparison.lastInspection
      ? t('inspectionSource', {
          start: date(comparison.firstInspection),
          end: date(comparison.lastInspection),
        })
      : t('noInspections')
  const inspectionCoverage =
    comparison && snapshot
      ? t('inspectionCoverage', { count: comparison.inspectedVisitors, total: comparison.visitors })
      : comparison
        ? t('inspectionTotal', { count: comparison.inspections })
        : undefined

  return (
    <main className="grid min-w-0 gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h1 className="text-xl font-semibold">{t('title')}</h1>
          <p className="text-sm break-all text-muted-foreground">{link.property}</p>
          {snapshot && (
            <p className="text-sm text-muted-foreground">
              {t('headerWindow', { day: snapshot.finalDay })}
            </p>
          )}
          <SearchConsoleStatus link={link} status={status} />
        </div>
        {!domain.archivedAt && <SearchConsoleSyncButton host={host} disabled={!status.canSync} />}
      </header>

      {snapshot ? (
        <>
          <section className="grid min-w-0 gap-3" aria-labelledby="gsc-totals">
            {/* Daily totals are Google's figures for the whole property: a domain property also
            counts the other subdomains, which may be domains of their own here. */}
            <h2 id="gsc-totals" className="text-base font-medium break-all">
              {t(
                snapshot.property.startsWith('sc-domain:')
                  ? 'wholeDomainProperty'
                  : 'wholeProperty',
                {
                  property: snapshot.property,
                },
              )}
            </h2>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {METRICS.map((key) => (
                <Stat
                  key={key}
                  label={t(`metrics.${key}`)}
                  value={
                    metrics && (metrics.impressions || (key !== 'ctr' && key !== 'position'))
                      ? showValue(key, metrics[key])
                      : '—'
                  }
                  change={
                    reference &&
                    metrics &&
                    reference.impressions > 0 &&
                    metrics.impressions > 0 && (
                      <span className="text-xs text-muted-foreground">
                        {t('vsPrevious', {
                          change:
                            key === 'ctr'
                              ? t('percentagePoints', {
                                  value: format.number((metrics.ctr - reference.ctr) * 100, {
                                    signDisplay: 'exceptZero',
                                    maximumFractionDigits: 2,
                                  }),
                                })
                              : format.number(metrics[key] - reference[key], {
                                  signDisplay: 'exceptZero',
                                  maximumFractionDigits: 1,
                                }),
                        })}
                      </span>
                    )
                  }
                />
              ))}
            </div>
          </section>
          <Card>
            <CardHeader>
              <CardTitle>{t('dailyTrend')}</CardTitle>
              <CardDescription>{t('propertyTotals', { count: current.length })}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <SearchConsoleTrend days={dailyTrend(snapshot.currentStart, current)} />
              {snapshot.outside > 0 && (
                <p className="text-sm text-muted-foreground">
                  {t('outside', { count: snapshot.outside })}
                </p>
              )}
              {snapshot.truncated && (
                <p className="text-sm text-muted-foreground">{t('limited')}</p>
              )}
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t('noSnapshot')}</CardTitle>
            <CardDescription>{t('noSnapshotHelp')}</CardDescription>
          </CardHeader>
        </Card>
      )}

      <section className="grid min-w-0 gap-3">
        <h2 className="text-base font-medium">{t('comparison')}</h2>
        {comparison && crawl ? (
          SEARCH_CONSOLE_CHECKS.map((kind) => {
            const inspections = kind === 'canonical' || kind === 'not-indexed'
            const rows = comparison.checks[kind]
            return (
              <SearchConsoleCheckTable
                key={kind}
                host={host}
                check={kind}
                rows={rows.samples}
                count={rows.count}
                crawlDate={date(crawl.finishedAt ?? crawl.createdAt)}
                source={inspections ? inspectionDates : dates}
                inspectionCoverage={inspections ? inspectionCoverage : undefined}
                page={check === kind ? requestedPage : 1}
                pageSize={PAGE_SIZE}
              />
            )
          })
        ) : (
          <Card>
            <CardContent className="text-sm text-muted-foreground">
              {t(crawl ? 'comparisonChanged' : 'noCrawl')}
            </CardContent>
          </Card>
        )}
      </section>
    </main>
  )
}
