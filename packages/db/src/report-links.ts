import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Database, ReportLink, ReportLinkLocale, ReportLinkOrder } from './types'

/** How long a shared report link may work, in days: the only choices offered. */
export const REPORT_LINK_DAYS = [7, 30, 90] as const
export type ReportLinkDays = (typeof REPORT_LINK_DAYS)[number]

/** What a token looks like: 32 random bytes in base64url, nothing else is looked up. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/

/** What is kept of a token. It has no use without the token, which only the link holds. */
export const hashReportToken = (token: string) =>
  createHash('sha256').update(token, 'utf8').digest('hex')

/** A short label for a link in lists: the start of its id, which says nothing about the token. */
export const reportLinkLabel = (link: Pick<ReportLink, 'id'>) => link.id.slice(0, 6)

/** What state a link is in at `now`. */
export function reportLinkStatus(
  link: Pick<ReportLink, 'revokedAt' | 'expiresAt'>,
  now: Date,
): 'active' | 'expired' | 'revoked' {
  if (link.revokedAt) return 'revoked'
  return link.expiresAt.getTime() <= now.getTime() ? 'expired' : 'active'
}

/**
 * Makes a link to a domain's report and returns its token with it. The token is not stored and
 * cannot be asked for again: whoever made the link sees it once.
 */
export async function createReportLink(
  db: Pick<Database, 'reportLinks'>,
  input: {
    domainId: string
    createdBy: string
    locale: ReportLinkLocale
    /** The order of its "Fix first" list (`importance` by default). */
    issueOrder?: ReportLinkOrder
    days: ReportLinkDays
    now?: Date
  },
): Promise<{ token: string; link: ReportLink }> {
  const now = input.now ?? new Date()
  const token = randomBytes(32).toString('base64url')
  const link = await db.reportLinks.create({
    id: randomUUID(),
    domainId: input.domainId,
    tokenHash: hashReportToken(token),
    locale: input.locale,
    issueOrder: input.issueOrder ?? 'importance',
    createdBy: input.createdBy,
    expiresAt: new Date(now.getTime() + input.days * 24 * 60 * 60_000),
    now,
  })
  return { token, link }
}

/**
 * The link a token opens, counting the view, or `null` for anything that does not work: malformed,
 * unknown, expired, revoked, or of an archived domain. They all look the same to the caller.
 */
export async function openReportLink(
  db: Pick<Database, 'reportLinks'>,
  token: string,
  now: Date = new Date(),
): Promise<ReportLink | null> {
  if (!TOKEN.test(token)) return null
  return db.reportLinks.open({ tokenHash: hashReportToken(token), now })
}
