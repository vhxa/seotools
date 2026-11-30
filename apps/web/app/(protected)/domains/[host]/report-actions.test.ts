import { createCompany, hashReportToken, openReportLink } from '@seotools/db'
import { createTestDatabase } from '@seotools/db/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReportLinkAction, revokeReportLinkAction } from './report-actions'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), editor: vi.fn(), revalidate: vi.fn() }))
vi.mock('@/lib/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/lib/workspace', () => ({
  requireDomainEditor: mocks.editor,
  archivedMessage: async () => 'archived',
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }))

let db: Awaited<ReturnType<typeof createTestDatabase>>
let domainId: string
let userId: string
beforeEach(async () => {
  db = await createTestDatabase()
  mocks.getDb.mockResolvedValue(db)
  const created = await createCompany(db, { name: 'Client', domain: 'example.com' })
  if (!created.ok) throw new Error('setup failed')
  domainId = created.domain.id
  userId = (await db.users.create({ name: 'Ed', email: 'ed@example.com', role: 'member' })).id
  mocks.editor.mockImplementation(async () => ({
    domain: (await db.domains.get(domainId))!,
    session: { user: { id: userId } },
  }))
})
afterEach(async () => db.close())

const form = (values: Record<string, string>) => {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) data.set(key, value)
  return data
}

it('creates a link once, as an editor, keeping only its hash', async () => {
  const result = await createReportLinkAction('example.com', {}, form({ days: '7', locale: 'es' }))
  expect(mocks.editor).toHaveBeenCalledWith('example.com')
  expect(result.path).toMatch(/^\/r\/[A-Za-z0-9_-]{43}$/)
  const token = result.path!.slice(3)
  const [link] = await db.reportLinks.list(domainId)
  expect(link).toMatchObject({ locale: 'es', createdBy: { id: userId }, views: 0 })
  expect(link!.expiresAt.getTime() - link!.createdAt.getTime()).toBe(7 * 24 * 60 * 60_000)
  expect(JSON.stringify(link)).not.toContain(token)
  expect(JSON.stringify(link)).not.toContain(hashReportToken(token))
  expect(await openReportLink(db, token)).toMatchObject({ id: link!.id })
  expect(mocks.revalidate).toHaveBeenCalledWith('/domains/example.com/report')
})

it.each<Record<string, string>>([
  { days: '1', locale: 'en' },
  { days: '30', locale: 'fr' },
  { days: 'abc', locale: 'en' },
  { locale: 'en' },
])('refuses what the form does not offer: %o', async (values) => {
  expect(await createReportLinkAction('example.com', {}, form(values))).toEqual({
    error: 'invalid',
  })
  expect(await db.reportLinks.list(domainId)).toEqual([])
})

it('refuses a new link for an archived domain, but still revokes', async () => {
  const created = await createReportLinkAction(
    'example.com',
    {},
    form({ days: '30', locale: 'en' }),
  )
  await db.domains.archive(domainId)
  expect(
    await createReportLinkAction('example.com', {}, form({ days: '30', locale: 'en' })),
  ).toEqual({ error: 'archived' })
  const [link] = await db.reportLinks.list(domainId)
  expect(await revokeReportLinkAction('example.com', link!.id)).toEqual({})
  await db.domains.unarchive(domainId)
  expect(await openReportLink(db, created.path!.slice(3))).toBeNull()
})

it('revokes only a link of its own domain, once', async () => {
  const other = await createCompany(db, { name: 'Other', domain: 'other.com' })
  if (!other.ok) throw new Error('setup failed')
  await db.reportLinks.create({
    id: 'foreign',
    domainId: other.domain.id,
    tokenHash: 'x',
    locale: 'en',
    createdBy: userId,
    expiresAt: new Date(Date.now() + 60_000),
  })
  expect(await revokeReportLinkAction('example.com', 'foreign')).toEqual({ error: 'notRevoked' })
  expect((await db.reportLinks.list(other.domain.id))[0]?.revokedAt).toBeNull()
  const created = await createReportLinkAction(
    'example.com',
    {},
    form({ days: '90', locale: 'en' }),
  )
  const [link] = await db.reportLinks.list(domainId)
  expect(await revokeReportLinkAction('example.com', link!.id)).toEqual({})
  expect(await revokeReportLinkAction('example.com', link!.id)).toEqual({ error: 'notRevoked' })
  expect(await openReportLink(db, created.path!.slice(3))).toBeNull()
})

it('lets nobody but an editor act: the check refuses before anything is written', async () => {
  mocks.editor.mockRejectedValue(new Error('NEXT_NOT_FOUND'))
  await expect(
    createReportLinkAction('example.com', {}, form({ days: '7', locale: 'en' })),
  ).rejects.toThrow('NEXT_NOT_FOUND')
  await expect(revokeReportLinkAction('example.com', 'any')).rejects.toThrow('NEXT_NOT_FOUND')
  expect(await db.reportLinks.list(domainId)).toEqual([])
})
