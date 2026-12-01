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
  searchConsoleSettings: async () => ({
    withAccess: async <T>(request: (access: { token: string }) => Promise<T>) =>
      request(await mocks.token()),
  }),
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

/** Submits the form as an editor saw it: the property and budget it showed are expected. */
const save = (property: string, budget: string, expected = linked, expectedBudget = '200') => {
  const form = new FormData()
  form.set('property', property)
  form.set('expectedProperty', expected)
  form.set('budget', budget)
  form.set('expectedBudget', expectedBudget)
  return saveSearchConsolePropertyAction(host, {}, form)
}
const prefix = `https://${host}/`
const other = `http://${host}/`
/** The installation's account is connected and Google lists these properties. */
const connected = (...properties: string[]) => {
  mocks.token.mockResolvedValue({ token: 'access' })
  mocks.sites.mockResolvedValue(
    properties.map((siteUrl) => ({ siteUrl, permissionLevel: 'siteOwner' })),
  )
}

it('changes the budget of the linked property without asking Google', async () => {
  expect(await save(linked, '50')).toEqual({ result: 'saved' })
  expect((await db.searchConsole.link(domainId))?.budget).toBe(50)
  expect(mocks.token).not.toHaveBeenCalled()
})

it('never relinks from a form opened before another editor unlinked', async () => {
  connected(linked)
  await db.searchConsole.configure(domainId, null, 0)
  // The stale form still shows the old property: this is a budget edit, not a new choice.
  expect(await save(linked, '50')).toEqual({ result: 'changed' })
  expect(await db.searchConsole.link(domainId)).toBeNull()
  expect(await db.jobs.get(core.searchConsoleSyncJobId(domainId))).toBeNull()
  expect(mocks.token).not.toHaveBeenCalled()
})

it('never replaces or removes a property another editor linked after the form was opened', async () => {
  connected(linked, prefix, other)
  await db.searchConsole.configure(domainId, other, 300)
  expect(await save(prefix, '200')).toEqual({ result: 'changed' })
  expect(await save('', '0')).toEqual({ result: 'changed' })
  expect(await db.searchConsole.link(domainId)).toMatchObject({ property: other, budget: 300 })
})

it('never links a new property when the link changed while Google was being asked', async () => {
  connected(linked, prefix)
  mocks.sites.mockImplementation(async () => {
    // Another editor unlinks while this action checks the new property with Google.
    await db.searchConsole.configure(domainId, null, 0)
    return [{ siteUrl: prefix, permissionLevel: 'siteOwner' }]
  })
  expect(await save(prefix, '200')).toEqual({ result: 'changed' })
  expect(await db.searchConsole.link(domainId)).toBeNull()
  expect(await db.jobs.get(core.searchConsoleSyncJobId(domainId))).toBeNull()
})

it('never overwrites a budget another editor saved after the form was opened', async () => {
  await db.searchConsole.setBudget(domainId, linked, 150)
  // The form still shows 200: saved untouched, or with another budget, it changes nothing.
  expect(await save(linked, '200')).toEqual({ result: 'changed' })
  expect(await save(linked, '75')).toEqual({ result: 'changed' })
  expect((await db.searchConsole.link(domainId))?.budget).toBe(150)
  // Nor through a change of property.
  connected(linked, prefix)
  expect(await save(prefix, '200')).toEqual({ result: 'changed' })
  expect(await db.searchConsole.link(domainId)).toMatchObject({ property: linked, budget: 150 })
})

it('never overwrites the budget of a property removed and linked again meanwhile', async () => {
  await db.searchConsole.configure(domainId, null, 0)
  await db.searchConsole.configure(domainId, linked, 0)
  expect(await save(linked, '200')).toEqual({ result: 'changed' })
  expect(await db.searchConsole.link(domainId)).toMatchObject({ property: linked, budget: 0 })
})

it('unlinks without asking Google', async () => {
  expect(await save('', '0')).toEqual({ result: 'saved' })
  expect(await db.searchConsole.link(domainId)).toBeNull()
  expect(mocks.token).not.toHaveBeenCalled()
})

it('checks a newly chosen property with Google before linking it', async () => {
  expect(await save(prefix, '200')).toEqual({ result: 'not-connected' })
  expect((await db.searchConsole.link(domainId))?.property).toBe(linked)

  connected(linked)
  expect(await save(prefix, '200')).toEqual({ result: 'forbidden' })
  expect((await db.searchConsole.link(domainId))?.property).toBe(linked)

  connected(prefix)
  expect(await save(prefix, '200')).toEqual({ result: 'saved' })
  expect((await db.searchConsole.link(domainId))?.property).toBe(prefix)
})
