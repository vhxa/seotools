import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from './client'
import type { Database } from './types'
import { createCompany } from './workspace'

const url = process.env.TEST_POSTGRES_URL

/** URLs with the issue, and how many of them the crawl saw as not indexable (listed first). */
const URLS = 60_000
const NOT_INDEXABLE = 45_000

/**
 * The URLs where an issue is pending (`pendingIssue`), on a PostgreSQL database large enough and
 * with little enough memory that `not in (subquery)` cannot keep its set in a hash: it then rescans
 * the subquery for every row and runs past the timeout, while the `not exists` anti join takes
 * milliseconds. In its own database (`work_mem`, `hash_mem_multiplier` and `statement_timeout`
 * are set on it), seeded with SQL in a second or two; skipped without `TEST_POSTGRES_URL`.
 */
describe.skipIf(!url)('pending issue filter on a large crawl (PostgreSQL)', () => {
  const name = `seotools_plan_${randomUUID().replaceAll('-', '')}`
  let admin: postgres.Sql
  let sql: postgres.Sql
  let db: Database
  let crawlId: string

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`create database ${name}`)
    // Every connection to it, the app's pool included, gets these.
    await admin.unsafe(`alter database ${name} set work_mem = '64kB'`)
    await admin.unsafe(`alter database ${name} set hash_mem_multiplier = 1`)
    await admin.unsafe(`alter database ${name} set statement_timeout = '20s'`)
    const target = new URL(url!)
    target.pathname = `/${name}`
    db = await createDatabase({ url: target.toString(), dialect: 'pg' })
    await db.migrate()
    const created = await createCompany(db, { name: 'Plan', domain: 'plan.example' })
    if (!created.ok) throw new Error('setup')
    const crawl = await db.crawls.start({
      domainId: created.domain.id,
      type: 'full',
      trigger: 'manual',
    })
    if (!crawl) throw new Error('crawl did not start')
    crawlId = crawl.id
    sql = postgres(target.toString(), { max: 1, onnotice: () => {} })
    await sql`
      insert into crawl_urls (crawl_id, url_hash, url, scope, state, kind, source, depth)
      select ${crawlId}, md5(i::text), 'https://plan.example/p' || lpad(i::text, 6, '0'),
        'internal', 'done', 'page', 'link', 1
      from generate_series(1, ${URLS}) as i`
    await sql`
      insert into crawl_url_issues (crawl_id, url_hash, issue)
      select ${crawlId}, md5(i::text), 'title-too-long' from generate_series(1, ${URLS}) as i`
    await sql`
      insert into crawl_url_audit (crawl_id, url_hash, participation, intent, indexability)
      select ${crawlId}, md5(i::text), 'audited', 'indexable',
        case when i <= ${NOT_INDEXABLE} then 'not-indexable' else 'indexable' end
      from generate_series(1, ${URLS}) as i`
    await sql`analyze`
  }, 120_000)

  afterAll(async () => {
    await sql?.end()
    await db?.close()
    await admin?.unsafe(`drop database if exists ${name} with (force)`)
    await admin?.end()
  })

  it('lists and counts the pending URLs quickly, as an anti join', async () => {
    const started = performance.now()
    const examples = await db.crawls.listUrls({
      crawlId,
      view: 'all',
      issue: 'title-too-long',
      pendingIssue: true,
      limit: 5,
      offset: 0,
    })
    const count = await db.crawls.countListed({
      crawlId,
      view: 'all',
      issue: 'title-too-long',
      pendingIssue: true,
    })
    const elapsed = performance.now() - started
    expect(examples.map((row) => row.url)).toEqual(
      Array.from(
        { length: 5 },
        (_, i) => `https://plan.example/p${String(NOT_INDEXABLE + 1 + i).padStart(6, '0')}`,
      ),
    )
    expect(count).toBe(URLS - NOT_INDEXABLE)
    // `not in (subquery)` here is cancelled by the 20 s statement timeout.
    expect(elapsed).toBeLessThan(5_000)
  }, 60_000)
})
