import { crawlUrlHash, searchConsoleSyncJobId } from '@seotools/core'
import { describe, expect, it } from 'vitest'
import { searchConsoleRunKey } from '../search-console'
import type { Database } from '../types'
import { createCompany } from '../workspace'

export async function searchConsoleFixture(db: Database, domainId: string, url: string) {
  const now = new Date()
  const property = new URL(url).origin + '/'
  await db.searchConsole.configure(domainId, property, 2, now)
  const jobId = searchConsoleSyncJobId(domainId)
  const workerId = 'search-console-fixture'
  const lease = { domainId, property, workerId, runKey: searchConsoleRunKey({ createdAt: now }) }
  const metrics = { clicks: 4, impressions: 12, ctr: 1 / 3, position: 2 }
  const urlHash = crawlUrlHash(url)
  const page = { url, urlHash, baseHash: urlHash, ...metrics }
  return { now, property, lease, jobId, workerId, metrics, page }
}

export function describeSearchConsole(getDb: () => Database) {
  it('switches snapshots atomically, enforces leases and drops data when changing properties', async () => {
    const db = getDb()
    const result = await createCompany(db, { name: 'Search', domain: 'search.example.com' })
    if (!result.ok) throw new Error('test domain')
    const { id } = result.domain
    const { now, lease, workerId, metrics, page, jobId } = await searchConsoleFixture(
      db,
      id,
      'https://search.example.com/',
    )
    const later = new Date(now.getTime() + 1)
    expect(await db.searchConsole.due(later, 500)).toContain(id)
    expect(await db.searchConsole.queue(id, 0)).toBe('busy')
    expect(await db.searchConsole.write(lease, {})).toBe(false)
    await db.jobs.claim({ workerId, now, limit: 1, types: ['search-console.sync'] })
    expect(await db.searchConsole.active(lease)).toBe(true)
    expect(await db.searchConsole.active({ ...lease, workerId: 'stale' })).toBe(false)
    const snapshot = {
      id: 'test-draft',
      domainId: id,
      property: lease.property,
      finalDay: '2026-01-31',
      currentStart: '2026-01-04',
      previousStart: '2025-12-07',
      previousEnd: '2026-01-03',
      startedAt: now,
      fetchedAt: null,
      currentRows: 0,
      outside: 0,
      truncated: false,
    }
    await db.searchConsole.write(lease, {
      snapshot,
      daily: [{ day: snapshot.finalDay, ...metrics }],
      link: { lastAttempt: now },
    })
    await db.searchConsole.write(lease, {
      page: {
        id: snapshot.id,
        rows: [page],
        outside: 0,
        truncated: false,
      },
    })
    expect(await db.searchConsole.latestSnapshot(id)).toBeNull()
    await db.searchConsole.write(lease, { publish: snapshot.id })
    expect(await db.searchConsole.latestSnapshot(id)).toMatchObject({
      id: snapshot.id,
      currentRows: 1,
    })
    expect(await db.searchConsole.pagesAtPath(snapshot.id, page.baseHash, 10, 0)).toMatchObject([
      page,
    ])
    for (const expected of [true, true, false]) {
      expect(
        await db.searchConsole.write(lease, { reserveInspection: { day: snapshot.finalDay } }),
      ).toBe(expected)
    }
    await db.jobs.complete({ id: jobId, workerId })
    expect(await db.searchConsole.queue(id, 3600_000, later)).toBe('throttled')
    await db.searchConsole.queue(id, 0, later)
    await db.jobs.claim({ workerId, now: later, limit: 1, types: ['search-console.sync'] })
    const cancelled = { ...lease, runKey: searchConsoleRunKey({ createdAt: later }) }
    expect(await db.searchConsole.active(cancelled)).toBe(true)
    expect(await db.searchConsole.configure(id, 'sc-domain:search.example.com', 200, later)).toBe(
      'saved',
    )
    expect(await db.searchConsole.latestSnapshot(id)).toBeNull()
    expect(await db.searchConsole.latestDaily(id)).toBeNull()
    expect(await db.searchConsole.write(cancelled, {})).toBe(false)
    await db.jobs.complete({ id: jobId, workerId })
    expect((await db.jobs.get(jobId))?.status).toBe('pending')
  })

  it('changes only the budget, and only while the same property is still linked', async () => {
    const db = getDb()
    const result = await createCompany(db, { name: 'Budget', domain: 'budget.example.com' })
    if (!result.ok) throw new Error('test domain')
    const { id } = result.domain
    const { property, jobId } = await searchConsoleFixture(db, id, 'https://budget.example.com/')
    expect(await db.searchConsole.setBudget(id, property, 50)).toBe('saved')
    expect(await db.searchConsole.link(id)).toMatchObject({ property, budget: 50 })
    // Another editor unlinks: a budget saved from a page read before never brings the link back.
    expect(await db.searchConsole.configure(id, null, 0)).toBe('saved')
    expect(await db.searchConsole.setBudget(id, property, 70)).toBe('changed')
    expect(await db.searchConsole.link(id)).toBeNull()
    expect(await db.jobs.get(jobId)).toBeNull()
    // Another editor links another property: its budget stays.
    const other = 'sc-domain:budget.example.com'
    await db.searchConsole.configure(id, other, 300)
    expect(await db.searchConsole.setBudget(id, property, 10)).toBe('changed')
    expect(await db.searchConsole.link(id)).toMatchObject({ property: other, budget: 300 })
    expect(await db.searchConsole.setBudget('missing-domain', other, 10)).toBe('missing')
    // A change of property applies only while the link is still the one the editor saw, budget
    // included; a budget only while the property and its budget are unchanged.
    const saw = (expected: string | null, budget = 300) => ({ property: expected, budget })
    expect(await db.searchConsole.configure(id, null, 0, undefined, saw(property))).toBe('changed')
    expect(await db.searchConsole.configure(id, property, 5, undefined, saw(null))).toBe('changed')
    expect(await db.searchConsole.configure(id, null, 0, undefined, saw(other, 200))).toBe(
      'changed',
    )
    expect(await db.searchConsole.setBudget(id, other, 10, undefined, 200)).toBe('changed')
    expect(await db.searchConsole.link(id)).toMatchObject({ property: other, budget: 300 })
    expect(await db.searchConsole.setBudget(id, other, 250, undefined, 300)).toBe('saved')
    expect(await db.searchConsole.configure(id, null, 0, undefined, saw(other, 250))).toBe('saved')
    expect(await db.searchConsole.configure(id, property, 5, undefined, saw(other))).toBe('changed')
    expect(await db.searchConsole.configure(id, property, 5, undefined, saw(null))).toBe('saved')
    expect(await db.searchConsole.link(id)).toMatchObject({ property, budget: 5 })
    await db.domains.archive(id)
    await expect(db.searchConsole.setBudget(id, other, 10)).rejects.toThrow()
  })

  it('makes a sync that failed on the Google connection due again sooner than a day', async () => {
    const db = getDb()
    const result = await createCompany(db, { name: 'Retry', domain: 'retry.example.com' })
    if (!result.ok) throw new Error('test domain')
    const { id } = result.domain
    const { now, lease, workerId } = await searchConsoleFixture(
      db,
      id,
      'https://retry.example.com/',
    )
    await db.jobs.claim({ workerId, now, limit: 1, types: ['search-console.sync'] })
    await db.searchConsole.write(lease, { link: { lastAttempt: now, outcome: 'success' } })
    const later = now.getTime() + 2 * 3600_000
    const dayBefore = new Date(later - 20 * 3600_000)
    const hourBefore = new Date(later - 3600_000)
    expect(await db.searchConsole.due(dayBefore, 500, undefined, hourBefore)).not.toContain(id)
    await db.searchConsole.write(lease, { link: { outcome: 'reconnect' } })
    expect(await db.searchConsole.due(dayBefore, 500)).not.toContain(id)
    expect(await db.searchConsole.due(dayBefore, 500, undefined, hourBefore)).toContain(id)
    expect(
      await db.searchConsole.due(dayBefore, 500, undefined, new Date(now.getTime() - 1)),
    ).not.toContain(id)
  })

  it('keeps refusals apart from inspections and replaces one with the other', async () => {
    const db = getDb()
    const result = await createCompany(db, { name: 'Refusal', domain: 'refusal.example.com' })
    if (!result.ok) throw new Error('test domain')
    const { id } = result.domain
    const { now, lease, workerId, page } = await searchConsoleFixture(
      db,
      id,
      'https://refusal.example.com/',
    )
    await db.jobs.claim({ workerId, now, limit: 1, types: ['search-console.sync'] })
    const refusal = { ...page, inspectedAt: now, result: {}, refusedStatus: 400 }
    expect(await db.searchConsole.write(lease, { inspection: refusal })).toBe(true)
    expect(await db.searchConsole.inspectedHashes(id, [page.urlHash])).toEqual([])
    expect(await db.searchConsole.inspection(id, page.urlHash)).toMatchObject({
      refusedStatus: 400,
    })
    await db.searchConsole.write(lease, {
      inspection: { ...page, inspectedAt: now, result: { verdict: 'PASS' } },
    })
    expect(await db.searchConsole.inspectedHashes(id, [page.urlHash])).toEqual([page.urlHash])
    expect(await db.searchConsole.write(lease, { link: { refusalStreak: 3 } })).toBe(true)
    expect((await db.searchConsole.link(id))?.refusalStreak).toBe(3)
    // After refusals in a row, no inspection is reserved for the rest of that Google day.
    expect(await db.searchConsole.write(lease, { link: { refusedDay: '2026-03-12' } })).toBe(true)
    expect(await db.searchConsole.write(lease, { reserveInspection: { day: '2026-03-12' } })).toBe(
      false,
    )
    expect(await db.searchConsole.write(lease, { reserveInspection: { day: '2026-03-13' } })).toBe(
      true,
    )
    expect(await db.searchConsole.inspection(id, page.urlHash)).toMatchObject({
      refusedStatus: null,
      result: { verdict: 'PASS' },
    })
  })

  describe('Search Console OAuth settings', () => {
    it('only exchanges the stored revision once', async () => {
      const { settings } = getDb()
      const key = 'testing.search-console-cas'
      const first = { value: 'ciphertext', encrypted: true }
      expect(await settings.compareAndSet(key, null, first)).toBe(true)
      expect(await settings.compareAndSet(key, null, first)).toBe(false)
      const consumed = await Promise.all([
        settings.compareAndSet(key, first, null),
        settings.compareAndSet(key, first, null),
      ])
      expect(consumed.sort()).toEqual([false, true])
    })
  })
}
