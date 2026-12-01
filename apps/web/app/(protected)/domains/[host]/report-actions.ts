'use server'

import {
  createReportLink,
  DomainArchivedError,
  REPORT_LINK_DAYS,
  REPORT_LINK_LOCALES,
  REPORT_LINK_ORDERS,
  type ReportLinkDays,
  type ReportLinkLocale,
  type ReportLinkOrder,
} from '@seotools/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import { getDb } from '@/lib/db'
import { archivedMessage, requireDomainEditor } from '@/lib/workspace'

export type CreateReportLinkState =
  | { error?: string; path?: undefined }
  /** The link's path (`/r/<token>`), shown once: only its hash is kept. */
  | { error?: undefined; path: string }

/** Makes a link that shows the domain's report without an account, for a few days. */
export async function createReportLinkAction(
  host: string,
  _state: CreateReportLinkState,
  form: FormData,
): Promise<CreateReportLinkState> {
  const { domain, session } = await requireDomainEditor(host)
  if (domain.archivedAt) return { error: await archivedMessage() }
  const t = await getTranslations('Report.share')
  const days = Number(form.get('days'))
  const locale = form.get('locale')
  // Not sent by an older form: the default order.
  const issueOrder = form.get('order') ?? 'importance'
  if (!(REPORT_LINK_DAYS as readonly number[]).includes(days)) return { error: t('invalid') }
  if (!(REPORT_LINK_LOCALES as readonly unknown[]).includes(locale)) return { error: t('invalid') }
  if (!(REPORT_LINK_ORDERS as readonly unknown[]).includes(issueOrder))
    return { error: t('invalid') }
  try {
    const { token } = await createReportLink(await getDb(), {
      domainId: domain.id,
      createdBy: session.user.id,
      locale: locale as ReportLinkLocale,
      issueOrder: issueOrder as ReportLinkOrder,
      days: days as ReportLinkDays,
    })
    revalidatePath(`/domains/${domain.host}/report`)
    return { path: `/r/${token}` }
  } catch (error) {
    if (error instanceof DomainArchivedError) return { error: await archivedMessage() }
    throw error
  }
}

/**
 * Stops a link from working at once. Allowed on an archived domain too: it only takes access away
 * (an archived domain's links already show nothing, and would again once it is restored).
 */
export async function revokeReportLinkAction(
  host: string,
  id: string,
): Promise<{ error?: string }> {
  const { domain } = await requireDomainEditor(host)
  const revoked = await (
    await getDb()
  ).reportLinks.revoke({
    domainId: domain.id,
    id,
    now: new Date(),
  })
  revalidatePath(`/domains/${domain.host}/report`)
  return revoked ? {} : { error: (await getTranslations('Report.share'))('notRevoked') }
}
