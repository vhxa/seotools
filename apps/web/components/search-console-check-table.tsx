import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { Pagination } from '@/components/pagination'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { CheckRow, SearchConsoleCheck } from '@/lib/search-console-checks'
import { displayUrl } from '@/lib/url-display'

export async function SearchConsoleCheckTable({
  host,
  check,
  rows,
  count,
  crawlDate,
  source,
  inspectionCoverage,
  page,
  pageSize,
}: {
  host: string
  check: SearchConsoleCheck
  rows: CheckRow[]
  count: number
  crawlDate: string
  source: string
  inspectionCoverage?: string
  page: number
  pageSize: number
}) {
  const [t, format] = await Promise.all([getTranslations('SearchConsole'), getFormatter()])
  const date = (value: Date) => format.dateTime(value, { dateStyle: 'medium' })
  const infoOf = (row: CheckRow) => {
    switch (row.kind) {
      case 'risk':
        return (
          <>
            <p>{t('withClicks', { count: row.clicks })}</p>
            <p>
              {row.blockers
                .map((key) =>
                  key === 'http-error'
                    ? t('httpStatus', { status: row.status ?? '' })
                    : t(`blockers.${key}`),
                )
                .join(' · ')}
            </p>
          </>
        )
      case 'canonical':
        return (
          <>
            <p className="break-all">{t('googleCanonical', { url: row.google })}</p>
            <p className="break-all text-muted-foreground">
              {t('userCanonical', { url: row.declared })}
            </p>
            <p>{date(row.inspectedAt)}</p>
          </>
        )
      case 'not-indexed':
        return (
          <>
            <p>{row.coverage ?? t('unknown')}</p>
            <p>{date(row.inspectedAt)}</p>
          </>
        )
      case 'missing':
        return (
          <>
            <p>{t('withImpressions', { count: row.impressions })}</p>
            <p>{t(`coverage.${row.coverage}`)}</p>
          </>
        )
      case 'orphan':
        return t('withClicks', { count: row.clicks })
    }
  }
  return (
    <Card id={check} className="min-w-0 scroll-mt-20">
      <CardHeader>
        <CardTitle>
          {t(`checks.${check}`)}{' '}
          <span className="ml-1 text-muted-foreground tabular-nums">{format.number(count)}</span>
        </CardTitle>
        <CardDescription className="grid gap-1">
          <span>
            {t('comparedCrawl', { date: crawlDate })} · {source}
          </span>
          {inspectionCoverage && <span>{inspectionCoverage}</span>}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="overflow-hidden rounded-lg border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[45%]">{t('url')}</TableHead>
                <TableHead className="whitespace-normal">{t(`evidence.${check}`)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length ? (
                rows.map((row) => {
                  const address = displayUrl(row.url, host)
                  return (
                    <TableRow key={row.url}>
                      <TableCell className="align-top break-all whitespace-normal" title={row.url}>
                        {'hash' in row && row.hash ? (
                          <Link
                            href={`/domains/${host}/urls?url=${row.hash}`}
                            className="underline"
                          >
                            {address}
                          </Link>
                        ) : (
                          address
                        )}
                      </TableCell>
                      <TableCell className="align-top break-words whitespace-normal">
                        {infoOf(row)}
                      </TableCell>
                    </TableRow>
                  )
                })
              ) : (
                <TableRow>
                  <TableCell colSpan={2} className="whitespace-normal text-muted-foreground">
                    {t(count ? 'emptyPage' : 'noObservedMatches')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        {(page > 1 || count > pageSize) && (
          <Pagination
            page={page}
            pageCount={Math.max(1, Math.ceil(count / pageSize))}
            href={(next) => `/domains/${host}/search-console?check=${check}&page=${next}#${check}`}
          />
        )}
      </CardContent>
    </Card>
  )
}
