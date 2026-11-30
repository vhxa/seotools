import { createLogger, crawlUrlHash } from '@seotools/core'
import { compareWithPrevious, createCompany } from '@seotools/db'
import { createTestDatabase, type Database } from '@seotools/db/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserUnavailableError, type RenderInput } from '../render/types'
import { JobInterruptedError } from '../types'
import { runCrawl, type CrawlEngineOptions } from './engine'
import { fakeSite, type Answer } from './fake-site'
import { renderedOutcome } from './render-fixture'
import { SITE, page, xml, sitemapOf, UNPACED } from './test-site'
import { analyseCrawl, currentAuditConfig } from './analysis'
import { loadSite } from './site-audit'
import { presenceOf } from './conditions'
import { RENDERED_GRAPH_ISSUES } from './observed-inputs'
import { detectFindings } from './issue-checks'
import { runCrawlAlerts } from '../alerts/run'

let db: Database
let domainId: string
const log = createLogger('test', 'silent')
const menu = '<a href="/menu">Menu</a><a href="/only-js">Only JS</a>'
const siteData: Record<string, Answer> = {
  [`${SITE}/`]: page('/', { links: '' }),
  [`${SITE}/menu`]: page('/menu'),
  [`${SITE}/only-js`]: page('/only-js'),
  [`${SITE}/orphan`]: page('/orphan'),
  [`${SITE}/sitemap.xml`]: xml(sitemapOf(['/menu', '/orphan'])),
}
const ready = async () => ({ state: 'ready' as const, checkedAt: new Date().toISOString() })
const render = (input: RenderInput) =>
  Promise.resolve(renderedOutcome(input, input.url === `${SITE}/` ? menu : ''))
const hash = (path: string) => crawlUrlHash(`${SITE}${path}`)
const issues = async (crawlId: string, path: string) =>
  (await db.crawls.issuesOf(crawlId, [hash(path)])).map((row) => row.issue)

beforeEach(async () => {
  db = await createTestDatabase()
  const created = await createCompany(db, { name: 'Rendered', domain: 'example.com' })
  if (!created.ok) throw new Error('setup failed')
  domainId = created.domain.id
  await db.crawls.saveSettings(domainId, {
    ...(await db.crawls.settings(domainId)),
    renderingMode: 'headless',
    requestsPerSecond: UNPACED,
    maxRetries: 0,
    retainCrawls: null,
  })
})
afterEach(async () => {
  await db.close()
})
async function start(type: 'full' | 'priority' = 'full') {
  const crawl = await db.crawls.start({ domainId, type, trigger: 'manual' })
  if (!crawl) throw new Error('start failed')
  return crawl
}
function options(extra: Partial<CrawlEngineOptions> = {}): CrawlEngineOptions {
  return {
    db,
    log,
    signal: new AbortController().signal,
    createFetcher: fakeSite(siteData, 0).createFetcher,
    renderService: { check: ready, render },
    browserMaxWaitMs: 30,
    browserPollMs: 5,
    ...extra,
  }
}
it('keeps a conflicting response charset from creating a JavaScript title finding', async () => {
  const html = '<meta charset="iso-8859-1"><title>Con BOM ñ</title>'
  const crawl = await start()
  const fake = fakeSite(
    {
      [SITE + '/']: {
        body: Buffer.from('\ufeff' + html),
        headers: { 'content-type': 'text/html; charset=windows-1252' },
      },
    },
    0,
  )
  await runCrawl(
    crawl.id,
    options({
      createFetcher: fake.createFetcher,
      renderService: {
        check: ready,
        render: async (input) => ({ ...renderedOutcome(input), html }),
      },
    }),
  )
  expect(await db.crawls.getUrl(crawl.id, hash('/'))).toMatchObject({ title: 'Con BOM ñ' })
  expect(await db.crawls.renderOf(crawl.id, hash('/'))).toMatchObject({ status: 'rendered' })
  expect(await issues(crawl.id, '/')).not.toContain('title-changed-by-javascript')
})

it('stores the same bounded rendered inlink and outgoing samples in either discovery order', async () => {
  const paths = Array.from({ length: 14 }, (_, i) => `/p-${String(i).padStart(2, '0')}`)
  const anchor = (path: string) => `<a href="${path}">Open</a>`
  const rows = async (order: string[]) => {
    const site = fakeSite(
      {
        [SITE + '/']: page('/', { links: [...order, '/referrer'].map(anchor).join('') }),
        [SITE + '/referrer']: page('/referrer'),
        [SITE + '/hub']: page('/hub'),
        ...Object.fromEntries(paths.map((path) => [SITE + path, page(path)])),
      },
      0,
    )
    const crawl = await start()
    await runCrawl(
      crawl.id,
      options({
        createFetcher: site.createFetcher,
        renderService: {
          check: ready,
          render: async (input) => {
            const path = new URL(input.url).pathname
            return renderedOutcome(
              input,
              path === '/referrer'
                ? paths.map(anchor).join('')
                : paths.includes(path)
                  ? anchor('/hub')
                  : '',
            )
          },
        },
      }),
    )
    const issues = await db.crawls.issuesOf(crawl.id, [hash('/referrer'), hash('/hub')])
    return issues
      .filter(
        ({ issue }) =>
          issue === 'links-only-after-rendering' || issue === 'linked-only-by-javascript',
      )
      .sort((a, b) => a.urlHash.localeCompare(b.urlHash) || a.issue.localeCompare(b.issue))
  }
  const evidence = await rows(paths)
  expect(evidence).toHaveLength(2)
  for (const row of evidence)
    expect(row.evidence).toMatchObject({
      kind: 'related-urls',
      total: 14,
      urls: paths.slice(0, 10).map((path) => SITE + path),
    })
  expect(await rows([...paths].reverse())).toEqual(evidence)
})

it('discovers and follows the rendered menu, retains HTML checks and both graph origins', async () => {
  const crawl = await start()
  const rendering = vi.fn(render)
  const fake = fakeSite(siteData, 0)
  await runCrawl(
    crawl.id,
    options({
      createFetcher: fake.createFetcher,
      renderService: { check: ready, render: rendering },
    }),
  )
  expect(await issues(crawl.id, '/menu')).toContain('linked-only-by-javascript')
  expect(await issues(crawl.id, '/menu')).not.toContain('orphan-in-sitemap')
  expect(await issues(crawl.id, '/only-js')).toContain('linked-only-by-javascript')
  expect(await issues(crawl.id, '/')).toContain('links-only-after-rendering')
  expect(await issues(crawl.id, '/')).toContain('few-html-links')
  expect((await db.crawls.get(crawl.id))?.pairedSummary).toMatchObject({
    comparable: 4,
    different: 0,
  })
  expect(fake.requests).toContain(`${SITE}/only-js`)
  const links = await db.crawls.linksFrom(crawl.id, [hash('/')])
  expect(links.filter((link) => link.rendered === 1)).toHaveLength(2)
  expect((await db.crawls.getUrl(crawl.id, hash('/only-js')))?.depth).toBe(1)
  expect(await db.crawls.renders(crawl.id)).toHaveLength(4)
  expect(new Set(rendering.mock.calls.map(([input]) => input.url)).size).toBe(4)
  const homeInput = rendering.mock.calls.find(([input]) => input.url === `${SITE}/`)![0]
  expect(homeInput.document.body).toEqual((siteData[`${SITE}/`] as { body: Buffer }).body)
  expect(homeInput.allowedByRobots('https://unseen.test/a')).toBe('unknown')
  expect((await db.crawls.get(crawl.id))?.auditSnapshot?.rendersUnobserved).toBe(0)
})
it('renders a page recovered by the delayed retry and drains links found in its render', async () => {
  const crawl = await start()
  let calls = 0
  const site = fakeSite(
    {
      [SITE + '/']: page('/', { links: '<a href="/hub">Hub</a>' }),
      [SITE + '/hub']: () =>
        ++calls === 1 ? { statusCode: 502, headers: {} } : page('/hub', { links: '' }),
      [SITE + '/child']: page('/child'),
    },
    0,
  )
  await runCrawl(
    crawl.id,
    options({
      createFetcher: site.createFetcher,
      secondPassWaitMs: 0,
      renderService: {
        check: ready,
        render: async (input) =>
          renderedOutcome(input, input.url === SITE + '/hub' ? '<a href="/child">Child</a>' : ''),
      },
    }),
  )

  expect(calls).toBe(2)
  expect((await db.crawls.get(crawl.id))?.secondPass).toMatchObject({ state: 'done', answered: 1 })
  expect(await db.crawls.renderOf(crawl.id, hash('/hub'))).toMatchObject({ status: 'rendered' })
  expect(await db.crawls.linksFrom(crawl.id, [hash('/hub')])).toContainEqual(
    expect.objectContaining({ targetHash: hash('/child'), rendered: 1 }),
  )
  expect(await db.crawls.renderOf(crawl.id, hash('/child'))).toMatchObject({ status: 'rendered' })
})

it('repairs a missing render on a page discovered after resuming the planned second pass', async () => {
  const crawl = await start()
  const stop = new AbortController()
  let calls = 0
  const site = fakeSite(
    {
      [SITE + '/']: page('/', { links: '<a href="/hub">Hub</a>' }),
      [SITE + '/hub']: () =>
        ++calls === 1
          ? { statusCode: 502, headers: {} }
          : page('/hub', { links: '<a href="/child">Child</a>' }),
      [SITE + '/child']: page('/child'),
    },
    0,
  )
  const plan = db.crawls.planSecondPass.bind(db.crawls)
  const planned = vi.spyOn(db.crawls, 'planSecondPass').mockImplementation(async (...args) => {
    const saved = await plan(...args)
    stop.abort()
    return saved
  })
  let loseRender = true
  const record = db.crawls.recordResult.bind(db.crawls)
  vi.spyOn(db.crawls, 'recordResult').mockImplementation(async (input) => {
    if (input.urlHash === hash('/child') && input.render && loseRender) {
      loseRender = false
      await record({ ...input, render: undefined })
    } else await record(input)
  })
  const fixture = options({
    createFetcher: site.createFetcher,
    renderService: { check: ready, render: async (input) => renderedOutcome(input) },
    secondPassWaitMs: 0,
    signal: stop.signal,
  })

  await expect(runCrawl(crawl.id, fixture)).rejects.toBeInstanceOf(JobInterruptedError)
  expect((await db.crawls.get(crawl.id))?.secondPass?.state).toBe('pending')
  await runCrawl(crawl.id, { ...fixture, signal: new AbortController().signal })

  expect(planned).toHaveBeenCalledTimes(1)
  expect(calls).toBe(2)
  expect(loseRender).toBe(false)
  expect(await db.crawls.renderOf(crawl.id, hash('/child'))).toMatchObject({ status: 'rendered' })
  expect(await db.crawls.unrenderedPages(crawl.id, 10)).toEqual([])
  expect((await db.crawls.get(crawl.id))?.status).toBe('completed')
})

it('never flags a stable served answer when the rendered menu rotates between crawls', async () => {
  for (const target of ['/only-js', '/orphan']) {
    const crawl = await start()
    await runCrawl(
      crawl.id,
      options({
        renderService: {
          check: ready,
          render: async (input) =>
            renderedOutcome(input, input.url === SITE + '/' ? `<a href="${target}">Offer</a>` : ''),
        },
      }),
    )
    const links = await db.crawls.linksFrom(crawl.id, [hash('/')])
    expect(links.some((link) => link.rendered === 1 && link.targetHash === hash(target))).toBe(true)
    const [home] = await db.crawls.answerPairs(crawl.id, [hash('/')])
    expect(home).toMatchObject({ unknown: null, changed: [] })
    expect((await db.crawls.get(crawl.id))?.pairedSummary?.different).toBe(0)
  }
})

it('HTML crawls do not render and report the sitemap orphan with JavaScript unknown', async () => {
  await db.crawls.saveSettings(domainId, {
    ...(await db.crawls.settings(domainId)),
    renderingMode: 'http',
  })
  const crawl = await start()
  const rendering = vi.fn(render)
  await runCrawl(crawl.id, options({ renderService: { check: ready, render: rendering } }))
  expect(rendering).not.toHaveBeenCalled()
  expect(await issues(crawl.id, '/menu')).toContain('orphan-in-sitemap')
  expect((await db.crawls.get(crawl.id))?.auditSnapshot?.unobserved).toEqual(
    expect.arrayContaining(['linked-only-by-javascript', 'links-only-after-rendering']),
  )
  expect(await db.crawls.renders(crawl.id)).toEqual([])
})
it('keeps a twice-failed page unknown, suppressing orphan and unlinked absence everywhere', async () => {
  const crawl = await start()
  const rendering = vi.fn(async (input: RenderInput) =>
    input.url.endsWith('/menu')
      ? {
          ...renderedOutcome(input),
          status: 'failed' as const,
          failure: { code: 'serialization' as const, message: 'failed' },
        }
      : render(input),
  )
  await runCrawl(crawl.id, options({ renderService: { check: ready, render: rendering } }))
  expect(rendering.mock.calls.filter(([input]) => input.url.endsWith('/menu'))).toHaveLength(2)
  expect(await issues(crawl.id, '/orphan')).not.toContain('orphan-in-sitemap')
  const stored = (await db.crawls.get(crawl.id))!
  expect(stored.auditSnapshot?.rendersUnobserved).toBe(1)
  expect(stored.auditSnapshot?.unobserved).toEqual(
    expect.arrayContaining(['linked-only-by-javascript', 'links-only-after-rendering']),
  )
  const allUrls = await db.crawls.listUrls({
    crawlId: crawl.id,
    view: 'all',
    limit: 1000,
    offset: 0,
  })
  const allFindings = await db.crawls.issuesOf(
    crawl.id,
    allUrls.map((url) => url.urlHash),
  )
  expect(allFindings.some((row) => row.issue === 'orphan-in-sitemap')).toBe(false)
  const site = await loadSite(db, stored, stored.auditSnapshot!)
  for (const url of site.urls.filter((url) => url.contentPage && url.anchorsIn === 0))
    expect(presenceOf('unlinked', url, site)).toBe('unknown')
})
it('replaces only a successful second attempt, and follows its newly discovered links', async () => {
  const crawl = await start()
  let attempts = 0
  const rendering = vi.fn(async (input: RenderInput) => {
    if (input.url === `${SITE}/` && ++attempts === 1)
      return { ...renderedOutcome(input), status: 'failed' as const }
    return render(input)
  })
  await runCrawl(crawl.id, options({ renderService: { check: ready, render: rendering } }))
  expect(attempts).toBe(2)
  expect(await issues(crawl.id, '/only-js')).toContain('linked-only-by-javascript')
  expect((await db.crawls.renders(crawl.id)).every((row) => row.status === 'rendered')).toBe(true)
})
it.each([false, true])('recovers from a mid-crawl disconnect: recovery=%s', async (recovers) => {
  const crawl = await start()
  let disconnected = false
  let checks = 0
  let thrown = false
  const successes: string[] = []
  const rendering = vi.fn(async (input: RenderInput) => {
    if (!input.url.endsWith('/') && !thrown) {
      thrown = true
      disconnected = true
      throw new BrowserUnavailableError()
    }
    if (disconnected) throw new BrowserUnavailableError()
    successes.push(input.url)
    return render(input)
  })
  const check = async () => {
    if (disconnected && recovers && ++checks >= 2) disconnected = false
    return {
      state: disconnected ? ('unreachable' as const) : ('ready' as const),
      checkedAt: new Date().toISOString(),
    }
  }
  await runCrawl(crawl.id, options({ renderService: { check, render: rendering } }))
  const stored = (await db.crawls.get(crawl.id))!
  expect(stored.status).toBe(recovers ? 'completed' : 'failed')
  expect(stored.error).toBe(recovers ? null : 'browser-unavailable')
  expect(new Set(successes).size).toBe(successes.length)
  if (recovers) expect(await db.crawls.renders(crawl.id)).toHaveLength(4)
  else expect(stored.browserWaitMs).toBe(30)
})
it('shutdown hands back waiting work with its budget and no done URL or render', async () => {
  const crawl = await start()
  const shutdown = new AbortController()
  const save = db.crawls.saveBrowserWait
  db.crawls.saveBrowserWait = async (...args) => {
    await save(...args)
    shutdown.abort()
  }
  await expect(
    runCrawl(
      crawl.id,
      options({
        signal: shutdown.signal,
        renderService: {
          check: async () => ({ state: 'unreachable', checkedAt: new Date().toISOString() }),
          render,
        },
      }),
    ),
  ).rejects.toBeInstanceOf(JobInterruptedError)
  expect((await db.crawls.get(crawl.id))?.browserWaitMs).toBe(5)
  expect((await db.crawls.countUrls(crawl.id)).urlsDoneCount).toBe(0)
  expect(await db.crawls.renders(crawl.id)).toEqual([])
})
it('resumes from committed results without re-rendering done URLs, using its original mode', async () => {
  const crawl = await start()
  const shutdown = new AbortController()
  const record = db.crawls.recordResult
  db.crawls.recordResult = async (input) => {
    await record(input)
    if (input.render) shutdown.abort()
  }
  await expect(runCrawl(crawl.id, options({ signal: shutdown.signal }))).rejects.toBeInstanceOf(
    JobInterruptedError,
  )
  const committed = await db.crawls.renders(crawl.id)
  expect(committed.length).toBeGreaterThan(0)
  db.crawls.recordResult = record
  await db.crawls.saveSettings(domainId, {
    ...(await db.crawls.settings(domainId)),
    renderingMode: 'http',
    renderWaitMs: 30000,
  })
  const rendering = vi.fn(render)
  await runCrawl(crawl.id, options({ renderService: { check: ready, render: rendering } }))
  for (const row of committed)
    expect(
      rendering.mock.calls.some(([input]) => hash(new URL(input.url).pathname) === row.urlHash),
    ).toBe(false)
  for (const [input] of rendering.mock.calls) expect(input.waitMs).toBe(5000)
  expect((await db.crawls.get(crawl.id))?.status).toBe('completed')
})
it('renders priority URLs without analysing the priority crawl', async () => {
  await db.priorityUrls.add({ domainId, url: `${SITE}/` })
  const crawl = await start('priority')
  await runCrawl(crawl.id, options())
  expect(await db.crawls.renders(crawl.id)).toHaveLength(1)
  expect((await db.crawls.get(crawl.id))?.issueCatalog).toBeNull()
})
it('keeps other 2xx pages served-only and their render unknown', async () => {
  const crawl = await start()
  const data = { ...siteData, [`${SITE}/menu`]: { ...page('/menu'), statusCode: 201 } }
  await runCrawl(crawl.id, options({ createFetcher: fakeSite(data, 0).createFetcher }))
  expect((await db.crawls.renders(crawl.id)).some((row) => row.urlHash === hash('/menu'))).toBe(
    false,
  )
  expect((await db.crawls.get(crawl.id))?.auditSnapshot?.rendersUnobserved).toBe(1)
  await analyseCrawl(db, crawl.id, await currentAuditConfig(db, domainId))
  expect((await db.crawls.get(crawl.id))?.auditSnapshot?.rendering).toBe('rendered')
})

it('keeps a committed failed render unknown on resume without retrying its lost body', async () => {
  const crawl = await start()
  const shutdown = new AbortController()
  const record = db.crawls.recordResult
  db.crawls.recordResult = async (input) => {
    await record(input)
    if (input.render?.status === 'failed') shutdown.abort()
  }
  await expect(
    runCrawl(
      crawl.id,
      options({
        signal: shutdown.signal,
        renderService: {
          check: ready,
          render: async (input) => ({
            ...renderedOutcome(input),
            status: 'failed' as const,
            failure: { code: 'serialization', message: 'failed' },
          }),
        },
      }),
    ),
  ).rejects.toBeInstanceOf(JobInterruptedError)
  const failed = (await db.crawls.renders(crawl.id)).filter((row) => row.status === 'failed')
  expect(failed.length).toBeGreaterThan(0)
  db.crawls.recordResult = record
  const rendering = vi.fn(render)
  await runCrawl(crawl.id, options({ renderService: { check: ready, render: rendering } }))
  for (const row of failed) {
    expect(rendering.mock.calls.some(([input]) => crawlUrlHash(input.url) === row.urlHash)).toBe(
      false,
    )
    expect(
      (await db.crawls.renders(crawl.id)).find((kept) => kept.urlHash === row.urlHash),
    ).toEqual(row)
  }
  expect((await db.crawls.get(crawl.id))?.auditSnapshot?.rendersUnobserved).toBe(failed.length)
})

it.each(['failed', 'truncated', 'unsettled', 'served-truncated', 'legacy'] as const)(
  '%s observation never resolves or creates graph findings or alert regressions in either direction',
  async (cause) => {
    const user = await db.users.create({
      email: 'render@example.com',
      name: 'Render',
      role: 'admin',
    })
    await db.alerts.save({
      userId: user.id,
      locale: 'en',
      domains: [{ domainId, kinds: ['change-summary', 'important-findings'] }],
    })
    // The unrelated /menu changes observation quality only; /orphan never gains a link.
    for (const partial of [false, true, false]) {
      const crawl = await start()
      const data = {
        ...siteData,
        ...(partial && cause === 'served-truncated'
          ? { [`${SITE}/menu`]: { ...page('/menu'), truncated: true } }
          : {}),
      }
      await runCrawl(
        crawl.id,
        options({
          createFetcher: fakeSite(data, 0).createFetcher,
          renderService: {
            check: ready,
            render: async (input) => {
              const outcome = await render(input)
              if (!partial || !input.url.endsWith('/menu')) return outcome
              if (cause === 'failed') return { ...outcome, status: 'failed' as const }
              if (cause === 'truncated') return { ...outcome, truncated: true }
              if (cause === 'unsettled') return { ...outcome, settled: false }
              return outcome
            },
          },
        }),
      )
      if (partial && cause === 'legacy') {
        const url = (await db.crawls.getUrl(crawl.id, hash('/menu')))!
        const row = (await db.crawls.renders(crawl.id)).find((row) => row.urlHash === url.urlHash)!
        await db.crawls.recordResult({
          crawlId: crawl.id,
          urlHash: url.urlHash,
          result: url,
          render: { ...row, truncated: null },
        })
        await analyseCrawl(db, crawl.id, await currentAuditConfig(db, domainId))
      }
      const stored = (await db.crawls.get(crawl.id))!
      // A page captured while still loading is an observation: the graph stays known.
      const unknown = partial && cause !== 'unsettled'
      expect(stored.auditSnapshot?.rendersUnobserved).toBe(unknown ? 1 : 0)
      expect(stored.auditSnapshot?.renderCoverage).toEqual({
        failedOrMissing: partial && (cause === 'failed' || cause === 'legacy') ? 1 : 0,
        truncated: partial && (cause === 'truncated' || cause === 'served-truncated') ? 1 : 0,
        unsettled: partial && cause === 'unsettled' ? 1 : 0,
      })
      expect((await issues(crawl.id, '/orphan')).includes('orphan-in-sitemap')).toBe(!unknown)
      const site = await loadSite(db, stored, stored.auditSnapshot!)
      expect(presenceOf('unlinked', site.get(`${SITE}/orphan`)!, site)).toBe(
        unknown ? 'unknown' : 'present',
      )
      // Even in a partial snapshot, the rendered menu positively proves that /only-js is linked.
      expect(presenceOf('unlinked', site.get(`${SITE}/only-js`)!, site)).toBe('absent')
      if (unknown)
        expect(stored.auditSnapshot?.unobserved).toEqual(
          expect.arrayContaining([...RENDERED_GRAPH_ISSUES]),
        )
      else
        for (const issue of RENDERED_GRAPH_ISSUES)
          expect(stored.auditSnapshot?.unobserved ?? []).not.toContain(issue)
      // A served page cut at the body limit cannot prove `few-html-links` absent anywhere.
      expect(stored.auditSnapshot?.unobserved?.includes('few-html-links') ?? false).toBe(
        partial && cause === 'served-truncated',
      )
      const comparison = await compareWithPrevious({ db, target: stored, exact: true })
      if (comparison.base) {
        if (cause === 'unsettled')
          expect(comparison.byIssue.get('orphan-in-sitemap')?.unverified ?? 0).toBe(0)
        else
          expect(comparison.byIssue.get('orphan-in-sitemap')).toMatchObject({
            fresh: 0,
            back: 0,
            resolved: 0,
            unverified: 1,
            reasons: ['unobserved'],
          })
        expect(
          [...comparison.byIssue].filter(
            ([id, counts]) => id !== 'render-failed' && (counts.resolved > 0 || counts.fresh > 0),
          ),
        ).toEqual([])
        expect(comparison.findings).toMatchObject({
          fresh: cause === 'failed' && partial ? 1 : 0,
          back: 0,
          resolved: cause === 'failed' && !partial ? 1 : 0,
        })
        expect(comparison.important.every((finding) => finding.issue === 'render-failed')).toBe(
          true,
        )
        const messages: string[] = []
        await runCrawlAlerts({
          db,
          log,
          crawlId: crawl.id,
          signal: new AbortController().signal,
          publicUrl: 'https://seo.example.com',
          getMailer: async () => ({
            send: async (message) => {
              messages.push(message.text ?? '')
              return { id: 'sent' }
            },
            verify: async () => {},
          }),
        })
        expect(messages).toHaveLength(1)
        expect(messages[0]).toContain(
          `Findings: ${cause === 'failed' && partial ? 1 : 0} new, 0 back, ${cause === 'failed' && !partial ? 1 : 0} resolved,`,
        )
      }
    }
  },
)

// A page captured while still loading is an observation: only these leave the graph unknown.
it.each(['failed', 'truncated'] as const)(
  'a %s /menu cannot prove only-nofollow/noindex inlinks or deep pages, including accepted findings',
  async (cause) => {
    await db.audit.setThresholds({ domainId, thresholds: { clickDepthMax: 1 } })
    const data = {
      [`${SITE}/`]: page('/', {
        links:
          '<a href="/nofollow" rel="nofollow">Target</a><a href="/noindex-source">Source</a><a href="/step">Step</a><a href="/menu">Menu</a>',
      }),
      [`${SITE}/noindex-source`]: page('/noindex-source', {
        head: '<meta name="robots" content="noindex">',
        links: '<a href="/noindex">Target</a><a href="/accepted">Accepted</a>',
      }),
      [`${SITE}/step`]: page('/step', { links: '<a href="/deep">Deep</a>' }),
      [`${SITE}/deep`]: page('/deep'),
      [`${SITE}/nofollow`]: page('/nofollow'),
      [`${SITE}/noindex`]: page('/noindex'),
      [`${SITE}/accepted`]: page('/accepted', { head: '<meta name="robots" content="noindex">' }),
      [`${SITE}/menu`]: page('/menu'),
    }
    await db.audit.saveRule({
      domainId,
      rule: {
        dimension: 'intent',
        value: 'not-indexable',
        selector: { kind: 'path', path: '/accepted', query: { mode: 'any' }, scope: 'literal' },
        reason: null,
        enabled: true,
      },
    })
    const rendering = vi.fn(async (input: RenderInput) => {
      const outcome = renderedOutcome(input)
      if (!input.url.endsWith('/menu')) return outcome
      // The omitted menu could have followed, indexable links and shorter routes to these pages.
      if (cause === 'failed') return { ...outcome, status: 'failed' as const }
      return { ...outcome, truncated: true }
    })
    const crawl = await start()
    await runCrawl(
      crawl.id,
      options({
        createFetcher: fakeSite(data, 0).createFetcher,
        renderService: { check: ready, render: rendering },
      }),
    )
    if (cause === 'failed')
      expect(rendering.mock.calls.filter(([input]) => input.url.endsWith('/menu'))).toHaveLength(2)
    const stored = (await db.crawls.get(crawl.id))!
    const site = await loadSite(db, stored, stored.auditSnapshot!)
    const absent = ['only-nofollow-inlinks', 'only-noindex-inlinks', 'deep-page']
    for (const url of site.urls) {
      const findings = detectFindings(url, site)
      expect(
        [...findings.found, ...findings.accepted].filter(({ issue }) => absent.includes(issue)),
      ).toEqual([])
    }
    // Prove the fixtures would reproduce all three errors without the coverage guard.
    const unchecked = { ...site, rendersUnobserved: 0, documentUnobserved: new Set<string>() }
    expect(
      detectFindings(site.get(`${SITE}/nofollow`)!, unchecked).found.map(({ issue }) => issue),
    ).toContain('only-nofollow-inlinks')
    expect(
      detectFindings(site.get(`${SITE}/noindex`)!, unchecked).found.map(({ issue }) => issue),
    ).toContain('only-noindex-inlinks')
    expect(
      detectFindings(site.get(`${SITE}/deep`)!, unchecked).found.map(({ issue }) => issue),
    ).toContain('deep-page')
    expect(
      detectFindings(site.get(`${SITE}/accepted`)!, unchecked).accepted.map(({ issue }) => issue),
    ).toContain('only-noindex-inlinks')
  },
)

it.each([false, true])(
  'keeps resources-broken unverified across a twice-failed home render (HTML embed=%s)',
  async (htmlEmbed) => {
    const data = {
      ...siteData,
      [`${SITE}/`]: page('/', { links: htmlEmbed ? '<img src="/html-missing.png">' : '' }),
      [`${SITE}/js-missing.png`]: { statusCode: 404, headers: {}, body: Buffer.from('missing') },
      [`${SITE}/html-missing.png`]: { statusCode: 404, headers: {}, body: Buffer.from('missing') },
    }
    const findings = []
    for (const partial of [false, true, false]) {
      const crawl = await start()
      const rendering = vi.fn(async (input: RenderInput) => {
        const outcome = renderedOutcome(
          input,
          input.url === `${SITE}/` ? '<img src="/js-missing.png">' : '',
        )
        return partial && input.url === `${SITE}/`
          ? { ...outcome, status: 'failed' as const }
          : outcome
      })
      await runCrawl(
        crawl.id,
        options({
          createFetcher: fakeSite(data, 0).createFetcher,
          renderService: { check: ready, render: rendering },
        }),
      )
      expect(rendering.mock.calls.filter(([input]) => input.url === `${SITE}/`)).toHaveLength(
        partial ? 2 : 1,
      )
      const rows = (await db.crawls.issuesOf(crawl.id, [hash('/')]))
        .filter((row) => row.issue === 'resources-broken')
        .map(({ issue, details }) => ({ issue, details }))
      expect(rows).toHaveLength(partial ? 0 : 1)
      findings.push(rows)
      const links = await db.crawls.linksFrom(crawl.id, [hash('/')])
      expect(
        links.some((link) => link.targetHash === hash('/js-missing.png') && link.rendered === 1),
      ).toBe(!partial)
      const comparison = await compareWithPrevious({
        db,
        target: (await db.crawls.get(crawl.id))!,
        exact: true,
      })
      const changes = comparison.byIssue.get('resources-broken')
      expect(changes?.fresh ?? 0).toBe(0)
      expect(changes?.back ?? 0).toBe(0)
      expect(changes?.resolved ?? 0).toBe(0)
    }
    expect(findings[1]).toEqual([])
    expect(findings[2]).toEqual(findings[0])
  },
)

it.each(['failed', 'truncated', 'unsettled', 'legacy-values', 'redirected'] as const)(
  'keeps difference comparisons unverified through a %s render in both directions',
  async (cause) => {
    const { RENDER_DIFFERENCE_IDS } = await import('./render-differences')
    const snapshots = []
    for (let iteration = 0; iteration < 3; iteration++) {
      const partial = iteration === 1
      const crawl = await start()
      await runCrawl(
        crawl.id,
        options({
          renderService: {
            check: ready,
            render: async (input) => {
              const result = renderedOutcome(input, '<title>Rendered title</title>')
              // Replace rather than add a second title: the extractor keeps the first one.
              result.html = result.html.replace(
                /<title>.*?<\/title>/,
                '<title>Changed rendered title</title>',
              )
              if (partial && input.url === SITE + '/') {
                if (cause === 'failed')
                  return {
                    ...result,
                    status: 'failed',
                    failure: { code: 'serialization', message: 'failed' },
                  }
                if (cause === 'truncated') result.truncated = true
                if (cause === 'unsettled') result.settled = false
                if (cause === 'redirected') {
                  result.redirected = true
                  result.settled = false
                  result.finalUrl = SITE + '/target'
                }
              }
              return result
            },
          },
        }),
      )
      if (partial && cause === 'legacy-values') {
        const url = (await db.crawls.getUrl(crawl.id, hash('/')))!
        const row = (await db.crawls.renders(crawl.id)).find((row) => row.urlHash === hash('/'))!
        delete row.data.page
        await db.crawls.recordResult({
          crawlId: crawl.id,
          urlHash: hash('/'),
          result: url,
          render: row,
        })
        await analyseCrawl(db, crawl.id, await currentAuditConfig(db, domainId))
      }
      const stored = (await db.crawls.get(crawl.id))!
      snapshots.push(stored)
      const home = await issues(crawl.id, '/')
      const [homeAudit] = await db.crawls.auditOf(crawl.id, [hash('/')])
      if (partial && cause === 'unsettled') {
        // Captured while still loading: an observation, and the title had already changed.
        expect(home).toContain('title-changed-by-javascript')
        expect(homeAudit!.documentLoading).toBe(true)
        expect(stored.auditSnapshot?.rendersUnobserved).toBe(0)
      } else if (partial) {
        expect(home.filter((id) => RENDER_DIFFERENCE_IDS.some((issue) => issue === id))).toEqual(
          cause === 'failed'
            ? ['render-failed']
            : cause === 'redirected'
              ? ['javascript-redirect']
              : [],
        )
        // Unknown for that page only, never for the whole crawl.
        const unknown = RENDER_DIFFERENCE_IDS.filter(
          (id) =>
            id !== 'render-failed' &&
            (id !== 'javascript-redirect' || (cause !== 'redirected' && cause !== 'legacy-values')),
        )
        expect(homeAudit!.documentUnobserved).toEqual(expect.arrayContaining(unknown))
        for (const id of unknown) expect(stored.auditSnapshot?.unobserved ?? []).not.toContain(id)
      } else expect(home).toContain('title-changed-by-javascript')
      expect(stored.auditSnapshot?.unobserved).not.toContain('render-failed')
      if (partial && cause === 'redirected') {
        expect(stored.auditSnapshot?.rendersUnobserved).toBe(0)
        expect(stored.auditSnapshot?.unobserved).not.toContain('javascript-redirect')
        expect(stored.auditSnapshot?.unobserved).not.toContain('orphan-in-sitemap')
      }
      if (iteration > 0 && cause === 'unsettled') {
        const comparison = await compareWithPrevious({ db, target: stored, exact: true })
        // Reported by both crawls: nothing changed, so it is not listed at all.
        expect(comparison.byIssue.get('title-changed-by-javascript')).toBeUndefined()
      } else if (iteration > 0) {
        const comparison = await compareWithPrevious({ db, target: stored, exact: true })
        expect(comparison.byIssue.get('title-changed-by-javascript')?.unverified).toBeGreaterThan(0)
        expect(comparison.byIssue.get('title-changed-by-javascript')).toMatchObject({
          fresh: 0,
          back: 0,
          resolved: 0,

          reasons: ['unobserved'],
        })
      }
    }
    // With the same rendered input but HTML mode, every JavaScript issue is still unknown.
    const html = snapshots[0]!
    await analyseCrawl(db, html.id, { ...html.auditSnapshot!, rendering: undefined })
    // The persisted crawl mode, not a caller's supplied snapshot, decides what was observed.
    expect((await db.crawls.get(html.id))?.auditSnapshot?.rendering).toBe('rendered')
  },
)

it.each([
  ['once', 1],
  ['every time', Number.POSITIVE_INFINITY],
])('never completes with a page recorded without its render (lost %s)', async (_label, losses) => {
  // However a render goes missing (the cause seen on a real site is not known), a rendered crawl
  // crawls such a page again, and records it as not rendered if it still has none.
  let left = losses
  const record = db.crawls.recordResult.bind(db.crawls)
  vi.spyOn(db.crawls, 'recordResult').mockImplementation(async (input) =>
    record(
      input.urlHash === hash('/menu') && input.render && left-- > 0
        ? { ...input, render: undefined }
        : input,
    ),
  )
  const crawl = await start()
  await runCrawl(crawl.id, options())
  const stored = (await db.crawls.get(crawl.id))!
  expect(stored.status).toBe('completed')
  expect(await db.crawls.unrenderedPages(crawl.id, 10)).toEqual([])
  const render = await db.crawls.renderOf(crawl.id, hash('/menu'))
  const counts = await db.crawls.countUrls(crawl.id)
  expect(stored.pagesCount).toBe(counts.pagesCount)
  expect(stored.urlsDoneCount).toBe(counts.urlsDoneCount)
  const audit = (await db.crawls.auditOf(crawl.id, [hash('/menu')]))[0]!
  if (losses === 1) {
    expect(render?.status).toBe('rendered')
    expect(audit.documentObservation).toBe('complete')
  } else {
    expect(render).toMatchObject({ status: 'failed', failure: 'not-rendered' })
    expect(await issues(crawl.id, '/menu')).toContain('render-failed')
    // Unknown for that page only: its JavaScript findings, never the whole crawl's.
    expect(audit.documentUnobserved).toContain('title-changed-by-javascript')
    expect(stored.auditSnapshot?.unobserved ?? []).not.toContain('title-changed-by-javascript')
    expect(stored.auditSnapshot?.unobserved).toEqual(expect.arrayContaining(RENDERED_GRAPH_ISSUES))
  }
})
