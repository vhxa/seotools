import { PAGE_ISSUES, type PageIssueId } from '@seotools/core/crawl/issues'
import { vitalState } from '@seotools/core/vitals-state'
import type { VitalMetrics } from '@seotools/core'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { ISSUE_TYPE_STYLES } from '@/components/pages/issue-mark'
import { Stat } from '@/components/stat'
import { Card, CardContent } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { describeBasisChange } from '@/lib/basis-change-text'
import { REPORT_FIX_FIRST, type ReportData } from '@/lib/report'
import { trafficLabel } from '@/lib/traffic-label'
import { displayUrl } from '@/lib/url-display'
import { cn } from '@/lib/utils'
import type { Locale } from '@/i18n/locale'

const VITALS = ['lcp', 'inp', 'cls', 'fcp', 'ttfb'] as const

/** A bordered table in a card, as lists of things are shown in the app. */
function TableCard({ children }: { children: React.ReactNode }) {
  return (
    <Card className="gap-0 border py-0">
      <CardContent className="px-0 [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
        <Table>{children}</Table>
      </CardContent>
    </Card>
  )
}

/**
 * The body of a domain's report: the same for the page in the app and for a shared link. Every
 * word is read in `locale` (a shared link has its own language) and nothing links into the app
 * unless `issueHref` is given: a shared link has none, and print shows links as plain text.
 */
export async function ReportBody({
  data,
  locale,
  issueHref,
}: {
  data: ReportData
  locale: Locale
  issueHref?: (issue: PageIssueId) => string
}) {
  const [t, tDashboard, tIssues, tIssueList, tCatalog, tCompare, tVitals, tSearch, format] =
    await Promise.all([
      getTranslations({ locale, namespace: 'Report' }),
      getTranslations({ locale, namespace: 'Dashboard' }),
      getTranslations({ locale, namespace: 'PageIssues' }),
      getTranslations({ locale, namespace: 'Issues' }),
      getTranslations({ locale, namespace: 'IssueCatalog' }),
      getTranslations({ locale, namespace: 'CrawlCompare' }),
      getTranslations({ locale, namespace: 'Vitals' }),
      getTranslations({ locale, namespace: 'SearchConsole' }),
      getFormatter({ locale }),
    ])
  const date = (value: Date) => format.dateTime(value, { dateStyle: 'long' })
  const dateTime = (value: Date) =>
    format.dateTime(value, { dateStyle: 'long', timeStyle: 'short' })
  const number = (value: number | null) => (value === null ? '—' : format.number(value))
  const list = (items: string[]) => format.list(items)
  const { crawl, changes, searchConsole } = data
  // Google's dates are calendar days in its own time zone: shown as such, never moved.
  const googleDate = (day: string) =>
    format.dateTime(new Date(`${day}T00:00:00Z`), { dateStyle: 'long', timeZone: 'UTC' })
  const atLeast = searchConsole?.kind === 'ready' && searchConsole.truncated
  // "Missing" means nothing without its category: named as in lists without one around them.
  const qualified = (issue: PageIssueId) =>
    tCatalog('qualified', {
      category: tCatalog(`categories.${PAGE_ISSUES[issue].category}`),
      name: tIssues(`${issue}.name`),
    })

  return (
    <div className="grid gap-8" lang={locale}>
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold break-all">{t('heading', { host: data.host })}</h1>
        {crawl && (
          <p className="text-sm text-muted-foreground">
            {t('crawlLine', {
              date: dateTime(crawl.finishedAt),
              mode: t(crawl.rendered ? 'mode.rendered' : 'mode.html'),
            })}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {t('generated', { date: dateTime(data.generatedAt) })}
        </p>
      </header>

      {!crawl ? (
        <p className="text-sm text-muted-foreground">{t('noCrawl')}</p>
      ) : (
        <>
          {crawl.incomplete && (
            <p className="rounded-xl bg-card px-4 py-3 text-sm shadow-card ring-1 ring-foreground/10">
              {t('incomplete', { urls: crawl.urlsCount })}
            </p>
          )}

          <section aria-labelledby="report-summary" className="@container grid gap-3">
            <h2 id="report-summary" className="text-base font-medium">
              {t('summary')}
            </h2>
            <div className="grid grid-cols-2 gap-4 @2xl:grid-cols-3 @4xl:grid-cols-5 print:grid-cols-5">
              {data.tiles.map(({ key, value, hint }) => (
                <Stat
                  key={key}
                  label={tDashboard(`tiles.${key}`)}
                  value={number(value)}
                  hint={hint && tDashboard(hint)}
                />
              ))}
            </div>
            {data.unknownIndexability > 0 && (
              <p className="text-xs text-muted-foreground">
                {tDashboard('unknownIndexability', { count: data.unknownIndexability })}
              </p>
            )}
          </section>

          {data.state === 'pruned' && (
            <p className="text-sm text-muted-foreground">{t('pruned')}</p>
          )}
          {data.state === 'notChecked' && (
            <p className="text-sm text-muted-foreground">{t('notChecked')}</p>
          )}

          {changes && (
            <section aria-labelledby="report-changes" className="grid gap-3">
              <h2 id="report-changes" className="text-base font-medium">
                {t('changes.title')}
              </h2>
              {changes.kind === 'first' || changes.kind === 'noBase' ? (
                <p className="text-sm text-muted-foreground">{t(`changes.${changes.kind}`)}</p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">
                    {t('changes.since', { date: date(changes.baseAt) })}
                  </p>
                  {changes.kind === 'pending' && (
                    <p className="text-sm text-muted-foreground">{t('changes.pending')}</p>
                  )}
                  {changes.kind === 'notComparable' && (
                    <Reasons
                      title={t('changes.notComparable')}
                      reasons={changes.changes.map((change) =>
                        change.kind === 'ignoredParameters'
                          ? t('changes.ignoredParameters')
                          : describeBasisChange(change, tDashboard, list),
                      )}
                    />
                  )}
                  {changes.kind === 'findingsUnknown' && (
                    <Reasons
                      title={t('changes.findingsUnknown')}
                      reasons={changes.reasons.map((reason) => tCompare(`reasons.${reason}`))}
                    />
                  )}
                  {changes.kind === 'compared' && (
                    <>
                      {changes.rows.length === 0 ? (
                        <p className="text-sm">{t('changes.noChanges')}</p>
                      ) : (
                        <TableCard>
                          <TableHeader className="bg-muted/50">
                            <TableRow>
                              <TableHead>{t('changes.columns.issue')}</TableHead>
                              <TableHead className="text-right">
                                {t('changes.columns.new')}
                              </TableHead>
                              <TableHead className="text-right">
                                {t('changes.columns.reappeared')}
                              </TableHead>
                              <TableHead className="text-right">
                                {t('changes.columns.resolved')}
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {changes.rows.map((row) => (
                              <TableRow key={row.issue} className="break-inside-avoid">
                                <TableCell className="whitespace-normal">
                                  {qualified(row.issue)}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {format.number(row.fresh)}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {format.number(row.back)}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {format.number(row.resolved)}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </TableCard>
                      )}
                      {changes.rows.length > 0 && (
                        <p className="text-xs text-muted-foreground">{t('changes.counted')}</p>
                      )}
                      {changes.unknown.issues > 0 && (
                        <Reasons
                          title={t('changes.unknown', { count: changes.unknown.issues })}
                          reasons={[
                            ...(changes.unknown.cut ? [t('changes.cut')] : []),
                            ...changes.unknown.reasons.map((reason) =>
                              tCompare(`reasons.${reason}`),
                            ),
                          ]}
                        />
                      )}
                    </>
                  )}
                </>
              )}
            </section>
          )}

          {(data.state === 'current' || data.state === 'stale') && (
            <section aria-labelledby="report-fix-first" className="grid gap-3">
              <h2 id="report-fix-first" className="text-base font-medium">
                {t('fixFirst.title')}
              </h2>
              {data.fixFirst === null ? (
                <p className="text-sm text-muted-foreground">{t('stale')}</p>
              ) : data.fixFirst.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('fixFirst.empty')}</p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">
                    {t(`fixFirst.byOrder.${data.order}`, { count: REPORT_FIX_FIRST })}
                  </p>
                  {data.orderFallback && (
                    <p className="text-sm text-muted-foreground">{t('fixFirst.orderFallback')}</p>
                  )}
                  <ol className="grid gap-3">
                    {data.fixFirst.map((item, index) => {
                      const definition = PAGE_ISSUES[item.issue]
                      const style = ISSUE_TYPE_STYLES[definition.type]
                      const name = qualified(item.issue)
                      return (
                        <li key={item.issue} className="break-inside-avoid">
                          <Card size="sm" className="border">
                            <CardContent className="grid gap-2 text-sm">
                              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                                <span className="text-muted-foreground tabular-nums">
                                  {index + 1}.
                                </span>
                                <h3 className="font-medium">
                                  {issueHref ? (
                                    <Link
                                      href={issueHref(item.issue)}
                                      className="hover:underline print:no-underline"
                                    >
                                      {name}
                                    </Link>
                                  ) : (
                                    name
                                  )}
                                </h3>
                                <span
                                  className={cn(
                                    'rounded px-1.5 py-0.5 text-xs font-medium',
                                    style.badge,
                                  )}
                                >
                                  {tCatalog(`types.${definition.type}`)}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  {tIssueList(`importance.${definition.importance}`)}
                                </span>
                                <span className="ml-auto grid justify-items-end tabular-nums">
                                  <span>{t('fixFirst.pages', { count: item.pages })}</span>
                                  {item.traffic !== null && (
                                    <span className="text-xs text-muted-foreground">
                                      {(() => {
                                        const label = trafficLabel(item.traffic, atLeast)
                                        return label.key === 'notMeasured'
                                          ? tIssueList('traffic.notMeasured')
                                          : label.key === 'rowPartial'
                                            ? tIssueList('traffic.rowPartial', label.values)
                                            : tIssueList(`traffic.${label.key}`, label.values)
                                      })()}
                                    </span>
                                  )}
                                </span>
                              </div>
                              <p className="text-muted-foreground">
                                {tIssues(`${item.issue}.description`)}
                              </p>
                              {item.examples.length > 0 && (
                                <div className="grid gap-1">
                                  <p className="text-xs font-medium text-muted-foreground">
                                    {t('fixFirst.examples')}
                                  </p>
                                  <ul className="grid gap-0.5">
                                    {item.examples.map((url) => (
                                      <li
                                        key={url}
                                        title={url}
                                        className="font-mono text-xs break-all"
                                      >
                                        {displayUrl(url, data.host)}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </CardContent>
                          </Card>
                        </li>
                      )
                    })}
                  </ol>
                </>
              )}
              {data.accepted > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('fixFirst.accepted', { count: data.accepted })}
                </p>
              )}
            </section>
          )}

          {data.vitals && (
            <section aria-labelledby="report-vitals" className="grid gap-3">
              <h2 id="report-vitals" className="text-base font-medium">
                {tVitals('title')}
              </h2>
              <p className="text-sm text-muted-foreground">{t('vitals.description')}</p>
              <TableCard>
                <TableHeader className="bg-muted/50">
                  <TableRow>
                    <TableHead>{t('vitals.metric')}</TableHead>
                    <TableHead className="text-right">{tVitals('PHONE')}</TableHead>
                    <TableHead className="text-right">{tVitals('DESKTOP')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {VITALS.map((metric) => (
                    <TableRow key={metric} className="break-inside-avoid">
                      <TableCell className="whitespace-normal">
                        {tVitals(`names.${metric}`)} ({tVitals(`metrics.${metric}`)})
                      </TableCell>
                      {[data.vitals!.phone, data.vitals!.desktop].map((metrics, index) => (
                        <TableCell key={index} className="text-right tabular-nums">
                          <VitalValue
                            metrics={metrics}
                            metric={metric}
                            format={(value) =>
                              `${format.number(value, {
                                minimumFractionDigits: metric === 'cls' ? 2 : 0,
                                maximumFractionDigits: metric === 'cls' ? 2 : 0,
                              })}${metric === 'cls' ? '' : ' ms'}`
                            }
                            stateLabel={(state) => tVitals(`states.${state}`)}
                          />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </TableCard>
            </section>
          )}

          {searchConsole && (
            <section aria-labelledby="report-search-console" className="@container grid gap-3">
              <h2 id="report-search-console" className="text-base font-medium">
                {t('searchConsole.title')}
              </h2>
              <p className="text-sm text-muted-foreground">
                {t('searchConsole.window', {
                  start: googleDate(searchConsole.start),
                  end: googleDate(searchConsole.end),
                })}
              </p>
              <p className="text-sm text-muted-foreground">
                {t('searchConsole.coverage', { host: data.host })}
              </p>
              {searchConsole.kind === 'pending' ? (
                <p className="text-sm text-muted-foreground">{t('searchConsole.pending')}</p>
              ) : (
                <>
                  <h3 className="text-sm font-medium break-all">
                    {t('searchConsole.pages', { host: data.host })}
                  </h3>
                  <div className="grid grid-cols-2 gap-4 @2xl:grid-cols-4 print:grid-cols-4">
                    {(['clicks', 'impressions'] as const).map((key) => (
                      <Stat
                        key={key}
                        label={tSearch(`metrics.${key}`)}
                        value={format.number(searchConsole.pages[key])}
                        hint={searchConsole.truncated ? t('searchConsole.atLeast') : null}
                      />
                    ))}
                  </div>
                  {searchConsole.property && (
                    <>
                      {/* Google's totals for the property: a domain property also counts other
                          subdomains. Only in the app: a shared link shows nothing of them. */}
                      <h3 className="text-sm font-medium break-all">
                        {tSearch(
                          searchConsole.property.domainProperty
                            ? 'wholeDomainProperty'
                            : 'wholeProperty',
                          { property: searchConsole.property.name },
                        )}
                      </h3>
                      <div className="grid grid-cols-2 gap-4 @2xl:grid-cols-4 print:grid-cols-4">
                        {(['clicks', 'impressions'] as const).map((key) => (
                          <Stat
                            key={key}
                            label={tSearch(`metrics.${key}`)}
                            value={
                              searchConsole.property?.totals
                                ? format.number(searchConsole.property.totals[key])
                                : '—'
                            }
                            hint={tSearch('propertyTotals', {
                              count: searchConsole.property!.days,
                            })}
                          />
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}

function Reasons({ title, reasons }: { title: string; reasons: string[] }) {
  return (
    <div className="grid gap-1 rounded-xl bg-card px-4 py-3 text-sm text-muted-foreground shadow-card ring-1 ring-foreground/10">
      <p className="font-medium text-foreground">{title}</p>
      {reasons.length > 0 && (
        <ul className="list-disc pl-5">
          {[...new Set(reasons)].map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

function VitalValue({
  metrics,
  metric,
  format,
  stateLabel,
}: {
  metrics: VitalMetrics | null
  metric: (typeof VITALS)[number]
  format: (value: number) => string
  stateLabel: (state: ReturnType<typeof vitalState>) => string
}) {
  const value = metrics?.[metric] ?? null
  if (value === null) return <span className="text-muted-foreground">—</span>
  const state = vitalState(metric, value)
  return (
    <span>
      {format(value)}
      {state !== 'no-data' && (
        <span className="block text-xs text-muted-foreground">{stateLabel(state)}</span>
      )}
    </span>
  )
}
