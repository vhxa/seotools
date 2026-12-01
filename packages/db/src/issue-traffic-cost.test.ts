import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from './client'
import { computeIssueTraffic, readIssueTraffic, storeIssueTraffic } from './issue-traffic'
import { publishSearchConsoleSnapshot } from './test/search-console-snapshot'
import type { SearchConsoleSnapshot } from './search-console'
import type { Crawl, Database } from './types'
import { createCompany } from './workspace'

const url = process.env.TEST_POSTGRES_URL
/** Opt-in (`TRAFFIC_COST_TEST=1`): it seeds 100,000 crawl URLs and 100,000 Google URLs. */
const run = Boolean(url && process.env.TRAFFIC_COST_TEST === '1')

const URLS = Number(process.env.TRAFFIC_COST_URLS ?? 100_000)
const HOST = 'cost.example'

/**
 * What the traffic of a crawl's issues costs on PostgreSQL at the size the brief names: a crawl
 * of 100,000 URLs, each with two issues, and a snapshot of 100,000 Google URLs. Working it out
 * (the worker, or the page in the app when nothing is stored) is bounded batches; reading what
 * was stored (every view of a shared link) is one row. Timings are printed.
 */
describe.skipIf(!run)('Search Console traffic of issues at 100,000 URLs (PostgreSQL)', () => {
  const name = `seotools_traffic_${randomUUID().replaceAll('-', '')}`
  let admin: postgres.Sql
  let sql: postgres.Sql
  let db: Database
  let crawl: Crawl
  let snapshot: SearchConsoleSnapshot

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`create database ${name}`)
    const target = new URL(url!)
    target.pathname = `/${name}`
    db = await createDatabase({ url: target.toString(), dialect: 'pg' })
    await db.migrate()
    const created = await createCompany(db, { name: 'Cost', domain: HOST })
    if (!created.ok) throw new Error('setup')
    const started = await db.crawls.start({
      domainId: created.domain.id,
      type: 'full',
      trigger: 'manual',
    })
    if (!started) throw new Error('crawl')
    // One Google row, published the way the sync does; the other 99,999 are added below.
    snapshot = await publishSearchConsoleSnapshot(db, created.domain.id, [
      { url: `https://${HOST}/p000000`, clicks: 1, impressions: 1 },
    ])
    sql = postgres(target.toString(), { max: 1, onnotice: () => {} })
    const started_ = Date.now()
    await sql`
      insert into crawl_urls (crawl_id, url_hash, url, scope, state, kind, source, depth)
      select ${started.id}, left(encode(sha256(convert_to(address, 'UTF8')), 'hex'), 32), address,
        'internal', 'done', 'page', 'link', 1
      from (
        select 'https://' || ${HOST} || '/p' || lpad(i::text, 6, '0') as address
        from generate_series(0, ${URLS - 1}) as i
      ) as urls`
    await sql`
      insert into crawl_url_issues (crawl_id, url_hash, issue)
      select ${started.id}, url_hash, issue from crawl_urls,
        (values ('title-too-long'), ('h1-missing')) as issues(issue)
      where crawl_id = ${started.id}`
    await sql`
      insert into crawl_url_audit (crawl_id, url_hash, participation, intent, indexability)
      select ${started.id}, url_hash, 'audited', 'indexable',
        case when random() < 0.3 then 'not-indexable' else 'indexable' end
      from crawl_urls where crawl_id = ${started.id}`
    await sql`
      insert into search_console_pages
        (snapshot_id, url_hash, base_hash, url, clicks, impressions, ctr, position)
      select ${snapshot.id}, md5('g' || i), md5('b' || i),
        'https://' || ${HOST} || '/p' || lpad(i::text, 6, '0'), i % 50, i % 500, 0.1, 3
      from generate_series(1, ${URLS - 1}) as i`
    await sql`analyze`
    console.info(`seeded in ${Date.now() - started_} ms`)
    await db.crawls.finish(started.id, { status: 'completed' })
    crawl = (await db.crawls.get(started.id))!
  }, 300_000)

  afterAll(async () => {
    await sql?.end()
    await db?.close()
    await admin?.unsafe(`drop database if exists ${name} with (force)`)
    await admin?.end()
  })

  it('works it out in bounded batches, and a shared link reads one stored row', async () => {
    // Peak heap while working it out, sampled every 5 ms over what was in use before.
    const baseline = process.memoryUsage().heapUsed
    let peak = baseline
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().heapUsed)
    }, 5)
    let started = performance.now()
    const traffic = await computeIssueTraffic(db, crawl, snapshot, HOST)
    const compute = performance.now() - started
    clearInterval(sampler)
    peak = Math.max(peak, process.memoryUsage().heapUsed)
    console.info(`heap while computing: +${((peak - baseline) / 1048576).toFixed(1)} MB at peak`)
    started = performance.now()
    await storeIssueTraffic(db, crawl, snapshot, HOST)
    const store = performance.now() - started
    started = performance.now()
    const read = await readIssueTraffic(db, crawl, snapshot)
    const reading = performance.now() - started
    console.info(
      `compute ${compute.toFixed(0)} ms, compute + store ${store.toFixed(0)} ms, read ${reading.toFixed(1)} ms`,
    )
    expect(traffic.pages.clicks).toBeGreaterThan(0)
    // Every Google URL is a URL of the crawl here: both issues have traffic.
    expect(traffic.byIssue.get('h1-missing')?.clicks).toBeGreaterThan(0)
    expect(read?.snapshotId).toBe(snapshot.id)
    expect(reading).toBeLessThan(200)
  }, 300_000)
})
