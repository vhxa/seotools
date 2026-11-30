import { describe, expect, it } from 'vitest'
import { DomainArchivedError } from '../archive'
import {
  createReportLink,
  hashReportToken,
  openReportLink,
  reportLinkLabel,
  reportLinkStatus,
} from '../report-links'
import type { Database } from '../types'
import { createCompany } from '../workspace'

const DAY = 24 * 60 * 60_000

/** Links that show a domain's report without an account, on every dialect. */
export function describeReportLinks(
  getDb: () => Database,
  deleteUser: (id: string) => Promise<void>,
  countRows: (table: string) => Promise<number>,
) {
  describe('report links', () => {
    async function setup(host = 'report.example') {
      const db = getDb()
      const created = await createCompany(db, { name: `${host} Inc`, domain: host })
      if (!created.ok) throw new Error('setup')
      const user = await db.users.create({
        name: 'Editor Name',
        email: `editor@${host}`,
        role: 'member',
      })
      return { db, domainId: created.domain.id, user }
    }

    it('keeps only the hash of the token, and opens with the token alone', async () => {
      const { db, domainId, user } = await setup()
      const now = new Date('2026-11-01T10:00:00Z')
      const { token, link } = await createReportLink(db, {
        domainId,
        createdBy: user.id,
        locale: 'es',
        days: 30,
        now,
      })
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(link).toMatchObject({
        domainId,
        locale: 'es',
        createdBy: { id: user.id, name: 'Editor Name' },
        createdAt: now,
        expiresAt: new Date(now.getTime() + 30 * DAY),
        revokedAt: null,
        lastViewedAt: null,
        views: 0,
      })
      expect(JSON.stringify(link)).not.toContain(token)
      expect(JSON.stringify(link)).not.toContain(hashReportToken(token))
      expect(reportLinkLabel(link)).toHaveLength(6)
      expect(token.startsWith(reportLinkLabel(link))).toBe(false)

      // The hash is not the token: a link made of the stored value opens nothing.
      expect(await openReportLink(db, hashReportToken(token), now)).toBeNull()
      const later = new Date(now.getTime() + DAY)
      const opened = await openReportLink(db, token, later)
      expect(opened).toMatchObject({ id: link.id, domainId, views: 1, lastViewedAt: later })
      await openReportLink(db, token, new Date(later.getTime() + 1000))
      expect((await db.reportLinks.list(domainId))[0]).toMatchObject({ views: 2 })
    })

    it('opens nothing for unknown or malformed tokens, past its expiry or once revoked', async () => {
      const { db, domainId, user } = await setup()
      const now = new Date('2026-11-01T10:00:00Z')
      const { token, link } = await createReportLink(db, {
        domainId,
        createdBy: user.id,
        locale: 'en',
        days: 7,
        now,
      })
      expect(await openReportLink(db, 'x'.repeat(43), now)).toBeNull()
      expect(await openReportLink(db, `${token}=`, now)).toBeNull()
      expect(await openReportLink(db, '', now)).toBeNull()

      const expiry = new Date(now.getTime() + 7 * DAY)
      expect(await openReportLink(db, token, new Date(expiry.getTime() - 1))).not.toBeNull()
      expect(await openReportLink(db, token, expiry)).toBeNull()
      expect(reportLinkStatus(link, expiry)).toBe('expired')
      // A view that did not open counts nothing.
      expect((await db.reportLinks.list(domainId))[0]?.views).toBe(1)

      const fresh = await createReportLink(db, {
        domainId,
        createdBy: user.id,
        locale: 'en',
        days: 90,
        now: new Date(now.getTime() + 1000),
      })
      expect(await db.reportLinks.revoke({ domainId: 'other', id: fresh.link.id, now })).toBe(
        false,
      )
      expect(await openReportLink(db, fresh.token, now)).not.toBeNull()
      expect(await db.reportLinks.revoke({ domainId, id: fresh.link.id, now })).toBe(true)
      expect(await db.reportLinks.revoke({ domainId, id: fresh.link.id, now })).toBe(false)
      expect(await openReportLink(db, fresh.token, now)).toBeNull()
      const listed = await db.reportLinks.list(domainId)
      expect(listed.map((row) => row.id)).toEqual([fresh.link.id, link.id])
      expect(reportLinkStatus(listed[0]!, now)).toBe('revoked')
    })

    it('opens nothing while the domain is archived, and refuses new links for it', async () => {
      const { db, domainId, user } = await setup()
      const { token } = await createReportLink(db, {
        domainId,
        createdBy: user.id,
        locale: 'en',
        days: 30,
      })
      await db.domains.archive(domainId)
      expect(await openReportLink(db, token)).toBeNull()
      await expect(
        createReportLink(db, { domainId, createdBy: user.id, locale: 'en', days: 7 }),
      ).rejects.toBeInstanceOf(DomainArchivedError)
      await db.domains.unarchive(domainId)
      expect(await openReportLink(db, token)).not.toBeNull()
    })

    it('keeps a link when its author is deleted and goes with its domain', async () => {
      const { db, domainId, user } = await setup()
      const other = await setup('other-report.example')
      const { token } = await createReportLink(db, {
        domainId,
        createdBy: user.id,
        locale: 'en',
        days: 30,
      })
      await createReportLink(db, {
        domainId: other.domainId,
        createdBy: other.user.id,
        locale: 'en',
        days: 30,
      })
      await deleteUser(user.id)
      expect((await db.reportLinks.list(domainId))[0]?.createdBy).toBeNull()
      expect(await openReportLink(db, token)).not.toBeNull()
      // Each domain sees only its own.
      expect(await db.reportLinks.list(domainId)).toHaveLength(1)
      await db.domains.delete(domainId)
      expect(await countRows('report_links')).toBe(1)
      expect(await openReportLink(db, token)).toBeNull()
    })
  })
}
