import * as core from '@seotools/core'
import { createCompany, type Database } from '@seotools/db'
import { createTestDatabase } from '@seotools/db/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveSearchConsolePropertyAction } from './search-console-actions'

const host = 'example.test'
const linked = `sc-domain:${host}`
const mocks = vi.hoisted(() => ({
  db: undefined as Database | undefined,
  domain: undefined as unknown,
  token: vi.fn(),
  sites: vi.fn(),
}))
vi.mock('@/lib/db', () => ({ getDb: async () => mocks.db }))
vi.mock('@/lib/workspace', () => ({ requireDomainEditor: async () => ({ domain: mocks.domain }) }))
vi.mock('@/lib/search-console', () => ({
  searchConsoleSettings: async () => ({ token: mocks.token }),
}))
vi.mock('@/lib/env', () => ({ getEnv: () => ({ SEOTOOLS_PAUSE_AUTOMATION: false }) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@seotools/core', async (original) => ({
  ...(await original<typeof core>()),
  createSearchConsoleClient: () => ({ sites: mocks.sites }),
}))

let db: Database
let domainId: string
beforeEach(async () => {
  vi.clearAllMocks()
  db = mocks.db = await createTestDatabase()
  const company = await createCompany(db, { name: 'Search', domain: host })
  if (!company.ok) throw new Error('test domain')
  domainId = company.domain.id
  mocks.domain = company.domain
  await db.searchConsole.configure(domainId, linked, 200)
  // The installation's Google account is disconnected.
  mocks.token.mockRejectedValue(new core.SearchConsoleError('not-connected'))
})
afterEach(async () => {
  await db.close()
})

const save = (property: string, budget: string) => {
  const form = new FormData()
  form.set('property', property)
  form.set('budget', budget)
  return saveSearchConsolePropertyAction(host, {}, form)
}

it('changes the budget of the linked property without asking Google', async () => {
  expect(await save(linked, '50')).toEqual({ result: 'saved' })
  expect((await db.searchConsole.link(domainId))?.budget).toBe(50)
  expect(mocks.token).not.toHaveBeenCalled()
})

it('never brings back a link another editor removed while the budget was being saved', async () => {
  const real = db.searchConsole
  // The other editor unlinks right after this action read the link.
  mocks.db = {
    ...db,
    searchConsole: {
      ...real,
      async link(id) {
        const link = await real.link(id)
        await real.configure(id, null, 0)
        return link
      },
    },
  }
  expect(await save(linked, '50')).toEqual({ result: 'changed' })
  expect(await db.searchConsole.link(domainId)).toBeNull()
  expect(await db.jobs.get(core.searchConsoleSyncJobId(domainId))).toBeNull()
  expect(mocks.token).not.toHaveBeenCalled()
})

it('unlinks without asking Google', async () => {
  expect(await save('', '0')).toEqual({ result: 'saved' })
  expect(await db.searchConsole.link(domainId)).toBeNull()
  expect(mocks.token).not.toHaveBeenCalled()
})

it('checks a newly chosen property with Google before linking it', async () => {
  const prefix = `https://${host}/`
  expect(await save(prefix, '200')).toEqual({ result: 'not-connected' })
  expect((await db.searchConsole.link(domainId))?.property).toBe(linked)

  mocks.token.mockResolvedValue({ token: 'access' })
  mocks.sites.mockResolvedValue([{ siteUrl: linked, permissionLevel: 'siteOwner' }])
  expect(await save(prefix, '200')).toEqual({ result: 'forbidden' })
  expect((await db.searchConsole.link(domainId))?.property).toBe(linked)

  mocks.sites.mockResolvedValue([{ siteUrl: prefix, permissionLevel: 'siteOwner' }])
  expect(await save(prefix, '200')).toEqual({ result: 'saved' })
  expect((await db.searchConsole.link(domainId))?.property).toBe(prefix)
})
