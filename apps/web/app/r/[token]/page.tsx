import { openReportLink } from '@seotools/db'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { cache } from 'react'
import { ReportBody } from '@/components/report/report-body'
import { getBuildInfo } from '@/lib/build-info'
import { getDb } from '@/lib/db'
import { loadReport } from '@/lib/report'

export const dynamic = 'force-dynamic'

/**
 * The link a token opens, once per request (the metadata and the page share it, so a visit counts
 * once). `null` for anything that does not work.
 */
const openLink = cache(async (token: string) => {
  const db = await getDb()
  const link = await openReportLink(db, token)
  if (!link) return null
  const domain = await db.domains.get(link.domainId)
  return domain && !domain.archivedAt ? { link, domain, db } : null
})

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>
}): Promise<Metadata> {
  const opened = await openLink((await params).token)
  const robots = { index: false, follow: false, noarchive: true }
  if (!opened) {
    return { title: (await getTranslations('Report.unavailable'))('metaTitle'), robots }
  }
  const t = await getTranslations({ locale: opened.link.locale, namespace: 'Report' })
  return { title: t('publicMetaTitle', { host: opened.domain.host }), robots }
}

/**
 * A domain's report for someone without an account (public on purpose: the token is the
 * authorization). It shows the latest full crawl at the moment it is opened, in the link's
 * language, with nothing of the app around it: no links into it, no names, no company, no rules,
 * no version. Unknown, expired and revoked links and archived domains all get the same 404
 * (`not-found.tsx`), so a link says nothing about why it does not work.
 */
export default async function SharedReportPage({ params }: { params: Promise<{ token: string }> }) {
  const opened = await openLink((await params).token)
  if (!opened) notFound()
  const { link, domain, db } = opened
  // Never a comparison worked out for an anonymous request: only what the worker stored.
  const data = await loadReport(db, domain, {
    build: getBuildInfo(),
    live: false,
    order: link.issueOrder,
  })
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8 md:px-8" data-report>
      <ReportBody data={data} locale={link.locale} />
    </main>
  )
}
