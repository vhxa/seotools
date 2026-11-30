/**
 * How long the analysis of a large crawl and the comparison of a large pair take. Not part of
 * `pnpm test`. Every command takes a throwaway database (`build` wipes nothing, but fills it):
 *
 *   # Two full crawls of BENCH_URLS pages (22,000 by default) on SQLite, analysed and explained:
 *   BENCH_DATABASE_URL=file:/tmp/bench.db BENCH_URLS=22000 pnpm exec tsx apps/worker/src/crawl/analysis.benchmark.ts build
 *   # The same data on PostgreSQL (filling it through the repository would take hours):
 *   BENCH_DATABASE_URL=postgres://…/bench BENCH_SOURCE=file:/tmp/bench.db pnpm exec tsx apps/worker/src/crawl/analysis.benchmark.ts copy
 *   # Timings (median of BENCH_RUNS, 3 by default):
 *   BENCH_DATABASE_URL=… pnpm exec tsx apps/worker/src/crawl/analysis.benchmark.ts measure
 *   # What the analysis and the comparison return, to compare two builds of the code on one crawl:
 *   BENCH_DATABASE_URL=… BENCH_OUT=/tmp/a.json pnpm exec tsx apps/worker/src/crawl/analysis.benchmark.ts dump
 *
 * The site: page `i` links home, its section, the next three pages, the one before and one far away
 * (seven anchors), shows one of 500 images and declares a canonical; every 30th page links a URL that
 * answers 404, every 200th is a redirect, and a few lack a title, share one, are `noindex` or point
 * their canonical elsewhere. A sitemap lists every page. The later crawl changes a hundredth of the
 * titles, adds a `noindex` to some pages, breaks every 300th page and adds new pages, so the pair has
 * URLs in one crawl only and findings that come and go.
 */
import { createLogger, crawlUrlHash, type CrawlLinkKind, type LinkContext } from '@seotools/core'
import * as seotoolsDb from '@seotools/db'
import {
  compareWithPrevious,
  copySqliteToPostgres,
  createCompany,
  createDatabase,
  explainPair,
  type Crawl,
  type CrawlLink,
  type Database,
  type NewCrawlUrl,
} from '@seotools/db'
import { writeFileSync } from 'node:fs'
import { analyseCrawl, currentAuditConfig } from './analysis'
import { analyseResponse } from './response'
import { SAFE_HEADERS, words } from './test-site'

/**
 * The stored comparison, absent from builds before it existed: the same file measures both, so the
 * timings before and after come from one generator.
 */
const stored = seotoolsDb as Partial<
  Pick<typeof seotoolsDb, 'compareWithPreviousStored' | 'storeChangeSummary'>
>
const command = process.argv[2]
const url = process.env.BENCH_DATABASE_URL
if (!url) throw new Error('Set BENCH_DATABASE_URL to a throwaway database')
const N = Number(process.env.BENCH_URLS ?? 22_000)
const RUNS = Number(process.env.BENCH_RUNS ?? 3)
const HOST = 'bench.example'
const SITE = `https://${HOST}`
const log = createLogger('benchmark', 'silent')
/** A build that names its commit, as published images do: the only kind that stores comparisons. */
const BUILD = { version: '0.0.0', channel: 'development' as const, commit: 'benchmark' }

type Version = 'base' | 'target'

const pagePath = (i: number) => (i === 0 ? '/' : `/p/${i}`)
const pageUrl = (i: number) => `${SITE}${pagePath(i)}`
/** Pages only the later crawl has, linked from every 50th page. */
const NEW_PAGES = Math.floor(N / 50)

/** What the site answers for a page in one version of it. */
function pageHtml(
  i: number,
  version: Version,
): { status: number; headers: Record<string, string>; body: string } {
  if (i % 200 === 17) {
    return { status: 301, headers: { location: pageUrl((i + 1) % N) }, body: '' }
  }
  if (version === 'target' && i % 300 === 299) {
    return {
      status: 404,
      headers: { 'content-type': 'text/html' },
      body: '<title>Not found</title>',
    }
  }
  const changedTitle = version === 'target' && i % 97 === 0
  const title =
    i % 50 === 7
      ? null
      : i % 40 === 3
        ? 'A title many pages share on this site'
        : `${changedTitle ? 'A new title' : 'A good title'} for page ${i} of this site`
  const noindex = i % 100 === 11 || (version === 'target' && i % 150 === 1)
  const canonical = i % 100 === 13 ? pageUrl(i - 1) : pageUrl(i)
  const section = Math.floor(i / 100) * 100
  const anchors = [0, section, i + 1, i + 2, i + 3, i - 1, (i * 7919) % N]
    .filter((j) => j >= 0 && j < N && j !== i)
    .map((j) => `<a href="${pagePath(j)}">Page ${j}</a>`)
  if (i % 30 === 5) anchors.push(`<a href="/missing/${i}">A page that is gone</a>`)
  if (version === 'target' && i % 50 === 0 && i / 50 < NEW_PAGES)
    anchors.push(`<a href="/new/${i / 50}">A new page</a>`)
  const description = `A description of page ${i} that is long enough to say something about it.`
  return {
    status: 200,
    headers: { 'content-type': 'text/html', ...SAFE_HEADERS },
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${title === null ? '' : `<title>${title}</title>`}
<meta name="description" content="${description}">
${noindex ? '<meta name="robots" content="noindex">' : ''}
<link rel="canonical" href="${canonical}">
<script type="application/ld+json">{"@type":"WebPage"}</script>
</head><body><h1>Heading of page ${i}</h1><h2>A second heading</h2>
<p>${words(`${i}`, 120)}</p><img src="/img/${i % 500}.png" alt="An image" width="10" height="10">
${anchors.join('\n')}</body></html>`,
  }
}

const newPageHtml = (k: number) => ({
  status: 200,
  headers: { 'content-type': 'text/html', ...SAFE_HEADERS },
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>A new page ${k} of this site</title>
<meta name="description" content="A description of new page ${k} that is long enough to say something.">
<link rel="canonical" href="${SITE}/new/${k}"></head><body><h1>New page ${k}</h1>
<p>${words(`new${k}`, 120)}</p><a href="/">Home</a></body></html>`,
})

interface Answer {
  status: number
  headers: Record<string, string>
  body: string
}

/** Every URL of one version of the site the crawl requests, in the order it numbers them. */
function answerOf(address: string, version: Version): Answer | null {
  const { pathname } = new URL(address)
  if (pathname === '/') return pageHtml(0, version)
  let match = /^\/p\/(\d+)$/.exec(pathname)
  if (match) return pageHtml(Number(match[1]), version)
  match = /^\/new\/(\d+)$/.exec(pathname)
  if (match) return version === 'target' ? newPageHtml(Number(match[1])) : null
  if (pathname.startsWith('/img/'))
    return { status: 200, headers: { 'content-type': 'image/png' }, body: '' }
  if (pathname === '/sitemap.xml') {
    const locs = Array.from({ length: N }, (_, i) => `<url><loc>${pageUrl(i)}</loc></url>`)
    return {
      status: 200,
      headers: { 'content-type': 'application/xml' },
      body: `<?xml version="1.0"?><urlset>${locs.join('')}</urlset>`,
    }
  }
  return { status: 404, headers: { 'content-type': 'text/html' }, body: '<title>Not found</title>' }
}

/** One full crawl of a version of the site, written through the repository as the crawler does. */
async function crawlOf(db: Database, domainId: string, version: Version): Promise<string> {
  const crawl = await db.crawls.start({ domainId, type: 'full', trigger: 'manual' })
  if (!crawl) throw new Error('crawl did not start')
  await db.crawls.markRunning(crawl.id)
  const seqOf = new Map<string, number>()
  const queue: { url: string; source: NewCrawlUrl['source']; depth: number }[] = []
  const pending: NewCrawlUrl[] = []
  const add = (
    address: string,
    source: NewCrawlUrl['source'],
    depth: number,
    from?: { seq: number; kind: CrawlLinkKind },
  ) => {
    if (seqOf.has(address)) return
    const seq = seqOf.size + 1
    seqOf.set(address, seq)
    const internal = new URL(address).host === HOST
    pending.push({
      url: address,
      urlHash: crawlUrlHash(address),
      scope: internal ? 'internal' : 'external',
      source,
      depth,
      seq,
      foundFrom: from?.seq ?? null,
      foundKind: from?.kind ?? null,
    })
    if (internal) queue.push({ url: address, source, depth })
  }
  const flush = async () => {
    for (let i = 0; i < pending.length; i += 5000)
      await db.crawls.addUrls(crawl.id, pending.slice(i, i + 5000))
    pending.length = 0
  }
  add(`${SITE}/`, 'seed', 0)
  add(`${SITE}/sitemap.xml`, 'sitemap', 0)
  await flush()
  for (let next = 0; next < queue.length; next++) {
    const item = queue[next]!
    const answer = answerOf(item.url, version)
    if (!answer) continue
    const body = Buffer.from(answer.body)
    const found: { url: string; kind: CrawlLinkKind; context?: LinkContext }[] = []
    const { result, sitemap } = analyseResponse({
      item: { url: item.url, source: item.source },
      response: {
        statusCode: answer.status,
        headers: answer.headers,
        body: answer.body ? body : null,
        truncated: false,
        bytes: body.length,
        responseTimeMs: 20,
      },
      optionalFiles: [],
      log,
      discover: (to, kind, _source, context) => found.push({ url: to, kind, context }),
    })
    if (sitemap) for (const entry of sitemap.urls) found.push({ url: entry, kind: 'sitemap' })
    const source = seqOf.get(item.url)!
    const links: CrawlLink[] = []
    const seen = new Set<string>()
    for (const { url: to, kind, context } of found) {
      add(to, kind === 'sitemap' ? 'sitemap' : 'link', item.depth + 1, { seq: source, kind })
      const key = `${to} ${kind}`
      if (seen.has(key)) continue
      seen.add(key)
      links.push({
        sourceHash: crawlUrlHash(item.url),
        targetHash: crawlUrlHash(to),
        sourceSeq: source,
        targetSeq: seqOf.get(to)!,
        kind,
        ...(context ? { context } : {}),
      })
    }
    await flush()
    await db.crawls.recordResult({
      crawlId: crawl.id,
      urlHash: crawlUrlHash(item.url),
      result,
      links,
    })
  }
  await db.crawls.finish(crawl.id, { status: 'completed' })
  return crawl.id
}

const time = async <T>(run: () => Promise<T>) => {
  const started = performance.now()
  const value = await run()
  return { value, ms: performance.now() - started }
}

/** The median of `RUNS` runs, in milliseconds. */
async function median(label: string, run: () => Promise<unknown>) {
  const all: number[] = []
  for (let i = 0; i < RUNS; i++) all.push((await time(run)).ms)
  all.sort((a, b) => a - b)
  const ms = Math.round(all[Math.floor(all.length / 2)]!)
  console.log(`${label}: ${ms} ms (runs: ${all.map(Math.round).join(', ')})`)
  return ms
}

async function benchDomain(db: Database) {
  const domain = await db.domains.findByHost(HOST)
  if (!domain) throw new Error('Run `build` first')
  const [target, base] = (await db.crawls.list(domain.id, { type: 'full' })) as Crawl[]
  if (!target || !base) throw new Error('The benchmark needs two crawls')
  return { domainId: domain.id, base, target }
}

const db: Database = await createDatabase({ url })
// Brings a database built by an earlier version of this code to the current schema.
if (command !== 'copy') await db.migrate()

if (command === 'build') {
  await db.migrate()
  const created = await createCompany(db, { name: 'Bench', domain: HOST })
  if (!created.ok) throw new Error('setup failed')
  const domainId = created.domain.id
  for (const version of ['base', 'target'] as const) {
    const { value: crawlId, ms } = await time(() => crawlOf(db, domainId, version))
    const analysis = await time(async () =>
      analyseCrawl(db, crawlId, await currentAuditConfig(db, domainId)),
    )
    console.log(
      `${version}: built in ${Math.round(ms)} ms, analysed in ${Math.round(analysis.ms)} ms`,
    )
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const { base, target } = await benchDomain(db)
  const explained = await time(() =>
    explainPair({ db, baseId: base.id, targetId: target.id, runner: 'bench' }),
  )
  console.log(`explained (${explained.value}) in ${Math.round(explained.ms)} ms`)
} else if (command === 'copy') {
  const source = process.env.BENCH_SOURCE
  if (!source) throw new Error('Set BENCH_SOURCE to the SQLite database to copy')
  const from = await createDatabase({ url: source })
  await from.migrate()
  await copySqliteToPostgres(from, db)
  await from.close()
  console.log('copied')
} else if (command === 'measure') {
  const { domainId, base, target } = await benchDomain(db)
  const sizes = await db.crawls.viewCounts(target.id)
  const internal: string[] = []
  for (const view of ['pages', 'other'] as const) {
    for (let offset = 0; ; offset += 1000) {
      const batch = await db.crawls.listUrls({ crawlId: target.id, view, limit: 1000, offset })
      for (const row of batch) if (row.scope === 'internal') internal.push(row.urlHash)
      if (batch.length < 1000) break
    }
  }
  // As a page reads it on each request: after the analyses above, with their new token.
  const latest = async () => (await db.crawls.get(target.id))!
  let links = 0
  const results = {
    dialect: db.dialect,
    urls: sizes,
    linksFromMs: await median('linksFrom, every internal URL in batches of 1,000', async () => {
      links = 0
      for (let start = 0; start < internal.length; start += 1000)
        links += (await db.crawls.linksFrom(target.id, internal.slice(start, start + 1000))).length
    }),
    links: 0,
    analyseMs: await median('analyseCrawl', async () =>
      analyseCrawl(db, target.id, await currentAuditConfig(db, domainId)),
    ),
    compareExactMs: await median('compareWithPrevious exact', async () =>
      compareWithPrevious({ db, target: await latest(), exact: true }),
    ),
    compareIssuesMs: await median('compareWithPrevious (Issues page)', async () =>
      compareWithPrevious({ db, target: await latest() }),
    ),
    compareDashboardMs: await median('compareWithPrevious findings: false (dashboard)', async () =>
      compareWithPrevious({ db, target: await latest(), findings: false }),
    ),
    base: base.id,
  }
  results.links = links
  const { compareWithPreviousStored, storeChangeSummary } = stored
  const storedResults: Record<string, number> = {}
  if (compareWithPreviousStored && storeChangeSummary) {
    storedResults.storeMs = await median(
      'storeChangeSummary (worker, after an analysis)',
      async () => storeChangeSummary({ db, target: await latest(), build: BUILD }),
    )
    storedResults.storedDashboardMs = await median(
      'compareWithPreviousStored findings: false (dashboard)',
      async () =>
        compareWithPreviousStored({ db, target: await latest(), findings: false, build: BUILD }),
    )
    storedResults.storedIssuesMs = await median(
      'compareWithPreviousStored (Issues page)',
      async () => compareWithPreviousStored({ db, target: await latest(), build: BUILD }),
    )
    const json = (value: Awaited<ReturnType<typeof compareWithPrevious>>) =>
      JSON.stringify({ ...value, byIssue: [...value.byIssue] })
    for (const mode of [{ exact: true }, {}, { findings: false }]) {
      const live = await compareWithPrevious({ db, target: await latest(), ...mode })
      const read = await compareWithPreviousStored({
        db,
        target: await latest(),
        ...mode,
        build: BUILD,
      })
      console.log(`stored equals live (${JSON.stringify(mode)}): ${json(live) === json(read)}`)
    }
  }
  const rss = Math.round(process.memoryUsage().rss / 1024 / 1024)
  console.log(JSON.stringify({ ...results, ...storedResults, rssMiB: rss }, null, 2))
} else if (command === 'analyse') {
  // One analysis of the later crawl, to profile (`node --cpu-prof`).
  const { domainId, target } = await benchDomain(db)
  const { ms } = await time(async () =>
    analyseCrawl(db, target.id, await currentAuditConfig(db, domainId)),
  )
  console.log(`analyseCrawl: ${Math.round(ms)} ms`)
} else if (command === 'dump') {
  const out = process.env.BENCH_OUT
  if (!out) throw new Error('Set BENCH_OUT to the file to write')
  const { domainId, target } = await benchDomain(db)
  await analyseCrawl(db, target.id, await currentAuditConfig(db, domainId))
  const crawl = (await db.crawls.get(target.id))!
  const hashes: string[] = []
  for (const view of ['pages', 'other', 'external'] as const) {
    for (let offset = 0; ; offset += 1000) {
      const batch = await db.crawls.listUrls({ crawlId: target.id, view, limit: 1000, offset })
      hashes.push(...batch.map((row) => row.urlHash))
      if (batch.length < 1000) break
    }
  }
  hashes.sort()
  const sorted = <T>(rows: T[]) => rows.map((row) => JSON.stringify(row)).sort()
  const links: string[] = []
  for (let start = 0; start < hashes.length; start += 1000)
    links.push(...sorted(await db.crawls.linksFrom(target.id, hashes.slice(start, start + 1000))))
  const comparison = await compareWithPrevious({ db, target: crawl, exact: true })
  const dashboard = await compareWithPrevious({ db, target: crawl, findings: false })
  // New with every analysis, by design: not part of what an analysis found.
  const withoutToken = (base: Crawl | null) => base && { ...base, analysisToken: undefined }
  const {
    analysisBuild: _build,
    // New with every analysis, by design: not part of what an analysis found.
    analysisToken: _token,
    finishedAt: _finished,
    startedAt: _started,
    createdAt: _created,
    ...columns
  } = crawl as Crawl & Record<string, unknown>
  writeFileSync(
    out,
    JSON.stringify(
      {
        crawl: columns,
        issues: sorted(await db.crawls.issuesOf(target.id, hashes)),
        accepted: sorted(await db.crawls.acceptedOf(target.id, hashes)),
        audit: sorted(await db.crawls.auditOf(target.id, hashes)),
        links: links.sort(),
        comparison: {
          ...comparison,
          base: withoutToken(comparison.base),
          byIssue: [...comparison.byIssue].sort(),
        },
        dashboard: { ...dashboard, base: withoutToken(dashboard.base) },
      },
      null,
      1,
    ),
  )
  console.log(`wrote ${out}`)
} else {
  throw new Error('Command: build, copy, measure, analyse or dump')
}
await db.close()
