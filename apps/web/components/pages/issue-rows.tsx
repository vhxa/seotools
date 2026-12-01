import type { ReactNode } from 'react'
import { PAGE_ISSUES, type PageIssueId } from '@seotools/core/crawl/issues'
import { ChevronRightIcon } from 'lucide-react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { InfoHelp } from '@/components/help'
import { IssueMark } from '@/components/pages/issue-mark'
import type { IssueCount } from '@/lib/pages-issues'

/**
 * Findings with how many URLs have each, each row leading to those URLs: the mark of its type, its
 * name, its category and, muted, what the same finding has on URLs that cannot be indexed (it is
 * listed, never counted as pending).
 */
export function IssueRows({
  rows,
  hrefOf,
  countLabel,
  secondaryLabel,
  trafficLabel,
  extra,
}: {
  /** Search Console figures of the issue, under its count: only given when there are some. */
  trafficLabel?: (issue: PageIssueId) => string
  extra?: (issue: PageIssueId, pages: number) => ReactNode
  rows: IssueCount[]
  hrefOf: (issue: PageIssueId) => string
  countLabel: (pages: number) => string
  /** What the finding has on non-indexable pages; `alone` when nothing else has it. */
  secondaryLabel?: (pages: number, alone: boolean) => string
}) {
  const tIssues = useTranslations('PageIssues')
  const tCatalog = useTranslations('IssueCatalog')
  return (
    <ul className="grid divide-y rounded-xl bg-card px-4 shadow-card ring-1 ring-foreground/10">
      {rows.map(({ issue, pages, secondary }) => (
        <li key={issue} className="flex items-center gap-1">
          <Link
            href={hrefOf(issue)}
            className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 rounded-md py-3 text-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <IssueMark issue={issue} />
            <span className="min-w-0 font-medium">{tIssues(`${issue}.name`)}</span>
            <span className="text-muted-foreground">
              {tCatalog(`categories.${PAGE_ISSUES[issue].category}`)}
            </span>
            <span className="ml-auto flex flex-col items-end tabular-nums">
              {pages === 0 && secondary && secondaryLabel ? (
                <span className="text-muted-foreground">{secondaryLabel(secondary, true)}</span>
              ) : (
                <>
                  <span>{countLabel(pages)}</span>
                  {secondary && secondaryLabel ? (
                    <span className="text-xs text-muted-foreground">
                      {secondaryLabel(secondary, false)}
                    </span>
                  ) : null}
                </>
              )}
              {trafficLabel && (
                <span className="text-xs text-muted-foreground">{trafficLabel(issue)}</span>
              )}
            </span>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Link>
          {extra?.(issue, pages)}
          <InfoHelp label={tIssues(`${issue}.name`)}>{tIssues(`${issue}.description`)}</InfoHelp>
        </li>
      ))}
    </ul>
  )
}
