import type { Crawl } from '@seotools/db'
import { getFormatter, getTranslations } from 'next-intl/server'
import { getDb } from '@/lib/db'
import { urlSearchConsole } from '@/lib/search-console-checks'

export async function UrlSearchConsole({
  crawl,
  host,
  url,
}: {
  crawl: Crawl
  host: string
  url: string
}) {
  const data = await urlSearchConsole(await getDb(), crawl, host, url)
  if (!data) return null
  const [t, format] = await Promise.all([getTranslations('SearchConsole'), getFormatter()])
  const { metrics, snapshot, inspection } = data
  const value = (key: 'clicks' | 'impressions' | 'ctr' | 'position') =>
    !metrics || (!metrics.impressions && (key === 'ctr' || key === 'position'))
      ? '—'
      : format.number(
          metrics[key],
          key === 'ctr'
            ? { style: 'percent', maximumFractionDigits: 2 }
            : { maximumFractionDigits: 1 },
        )
  const inspected = inspection
    ? format.dateTime(inspection.inspectedAt, { dateStyle: 'medium', timeStyle: 'short' })
    : ''
  return (
    <section className="grid min-w-0 gap-2 text-sm">
      <h2 className="font-medium">{t('title')}</h2>
      {snapshot && (
        <p className="text-muted-foreground">
          {t('windowSource', { start: snapshot.currentStart, end: snapshot.finalDay })}
        </p>
      )}
      {metrics ? (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(['clicks', 'impressions', 'ctr', 'position'] as const).map((key) => (
            <div key={key} className="min-w-0 rounded-lg border p-2">
              <dt className="text-xs text-muted-foreground">{t(`metrics.${key}`)}</dt>
              <dd className="font-medium tabular-nums">{value(key)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted-foreground">
          {t(data.unknown ? 'unknownMetrics' : 'noReportedImpressions')}
        </p>
      )}
      {inspection?.refusedStatus != null ? (
        <p className="text-muted-foreground">
          {t('inspectionRefused', { date: inspected, status: String(inspection.refusedStatus) })}
        </p>
      ) : inspection ? (
        <div className="grid gap-1">
          <p className="font-medium">{t('inspectedAt', { date: inspected })}</p>
          <p>{inspection.result.coverageState ?? t('unknown')}</p>
          {inspection.result.googleCanonical && (
            <p className="break-all">
              {t('googleCanonical', { url: inspection.result.googleCanonical })}
            </p>
          )}
          {inspection.result.userCanonical && (
            <p className="break-all">
              {t('userCanonical', { url: inspection.result.userCanonical })}
            </p>
          )}
        </div>
      ) : (
        <p className="text-muted-foreground">
          {t(data.inside ? 'notInspected' : 'outsideProperty')}
        </p>
      )}
    </section>
  )
}
