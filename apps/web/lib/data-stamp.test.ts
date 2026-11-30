import { crawlUrlHash, searchConsoleBaseHash } from '@seotools/core'
import { createCompany, searchConsoleRunKey, type Database } from '@seotools/db'
import { createTestDatabase } from '@seotools/db/test'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { dataStamp } from './data-stamp'

let db: Database
afterEach(async () => {
  await db.close()
})
beforeEach(async () => {
  db = await createTestDatabase()
})

it('changes when a Search Console step ends, never for each inspection a sync saves', async () => {
  const company = await createCompany(db, { name: 'Stamp', domain: 'stamp.example.test' })
  if (!company.ok) throw new Error('test domain')
  const domainId = company.domain.id
  const property = 'sc-domain:stamp.example.test'
  const now = new Date('2026-03-20T13:00:00Z')
  await db.searchConsole.configure(domainId, property, 10, now)
  await db.jobs.claim({ workerId: 'w', now, limit: 1, types: ['search-console.sync'] })
  const lease = {
    domainId,
    property,
    workerId: 'w',
    runKey: searchConsoleRunKey({ createdAt: now }),
  }
  const url = 'https://stamp.example.test/page'
  const page = {
    url,
    urlHash: crawlUrlHash(url),
    baseHash: searchConsoleBaseHash(url)!,
    clicks: 1,
    impressions: 2,
    ctr: 0.5,
    position: 1,
  }
  const running = await dataStamp(db, domainId)

  // Inspections and budget reservations: the pages are not drawn again for each one.
  expect(await db.searchConsole.write(lease, { reserveInspection: { day: '2026-03-20' } })).toBe(
    true,
  )
  await db.searchConsole.write(lease, {
    inspection: { ...page, inspectedAt: now, result: { verdict: 'PASS' } },
    link: { lastAttempt: now },
  })
  expect(await dataStamp(db, domainId)).toBe(running)

  // A published snapshot and an outcome are what pages show: both change the stamp.
  await db.searchConsole.write(lease, {
    snapshot: {
      id: 'snapshot',
      domainId,
      property,
      finalDay: '2026-03-17',
      currentStart: '2026-02-18',
      previousStart: '2026-01-21',
      previousEnd: '2026-02-17',
      startedAt: now,
      fetchedAt: null,
      currentRows: 0,
      previousRows: 0,
      outside: 0,
      truncated: false,
    },
    page: { id: 'snapshot', window: 0, rows: [page], outside: 0, truncated: false },
    publish: 'snapshot',
  })
  const published = await dataStamp(db, domainId)
  expect(published).not.toBe(running)
  await db.searchConsole.write(lease, { link: { outcome: 'success', lastSuccess: now } })
  expect(await dataStamp(db, domainId)).not.toBe(published)
})
