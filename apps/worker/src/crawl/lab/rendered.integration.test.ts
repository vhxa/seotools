import { issuesOfCategory } from '@seotools/core/crawl/issues'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRenderService, type RenderService } from '../../render/service'
import {
  closeTestBrowsers,
  hasHeadlessShell,
  isolatedArgs,
  launchTestBrowser,
} from '../../render/test-browser'
import { truthOf } from './declaration'
import { anchorMismatches, answerMismatches, titleMismatches } from './expectations'
import { crawlLab } from './run'
import { labSite } from './site'
import { storedCrawl } from './stored'

/**
 * The reliability lab's site in a browser. It has no JavaScript that changes anything, so a
 * rendered crawl must find the links an HTML crawl finds and no difference between the documents.
 */

const site = labSite()
const truth = truthOf(site)
const SITE = 'https://example.com'
/** Its meta refresh leaves for another page before the capture: a redirect, not a document. */
const REFRESHES = `${SITE}/refresh`

const linksOf = (stored: ReturnType<typeof storedCrawl>) =>
  stored.links.map((link) => `${link.source} ${link.kind} ${link.target}`).sort()

describe.skipIf(!hasHeadlessShell)('the lab site crawled in a browser', () => {
  let service: RenderService
  let served: ReturnType<typeof storedCrawl>
  let rendered: ReturnType<typeof storedCrawl>
  beforeAll(async () => {
    const browser = await launchTestBrowser(isolatedArgs())
    service = createRenderService({
      browserUrl: `http://127.0.0.1:${new URL(browser.wsEndpoint()).port}`,
      concurrency: 4,
      writeStatus: async () => {},
    })
    served = storedCrawl(await crawlLab({ site, concurrency: 4 }))
    rendered = storedCrawl(
      await crawlLab({
        site,
        concurrency: 4,
        settings: { renderingMode: 'headless', renderWaitMs: 1000 },
        renderService: service,
      }),
    )
  }, 600_000)
  afterAll(async () => {
    try {
      await service?.close()
    } finally {
      await closeTestBrowsers()
    }
  })

  it('observes every page of the site in the browser', () => {
    expect(rendered.crawl.status).toBe('completed')
    const pages = [...truth.internal].flatMap(([url, { page }]) => (page ? [url] : [])).sort()
    expect(pages.length).toBeGreaterThan(200)
    expect(rendered.renders.map((render) => render.url).sort()).toEqual(pages)
    // Otherwise "no difference" below would only mean that nothing was looked at.
    const incomplete = rendered.renders.filter(
      (render) => render.status !== 'rendered' || render.truncated,
    )
    expect(incomplete.map((render) => render.url)).toEqual([])
    const redirected = rendered.renders.filter((render) => render.data.redirected)
    expect(redirected.map((render) => render.url)).toEqual([REFRESHES])
  })

  it('stores the URLs and answers the site has', () => {
    expect([...rendered.urls.keys()].sort()).toEqual([...served.urls.keys()].sort())
    expect(answerMismatches(rendered, truth)).toEqual([])
    expect(titleMismatches(rendered, truth)).toEqual([])
  })

  it('finds the links the HTML crawl finds, none of them only after rendering', () => {
    expect(rendered.links.filter((link) => link.rendered)).toEqual([])
    expect(linksOf(rendered)).toEqual(linksOf(served))
    expect(anchorMismatches(rendered, truth)).toEqual([])
  })

  it('reports no difference between what was served and what the browser shows', () => {
    const javascript = new Set<string>(issuesOfCategory('javascript'))
    expect(javascript.size).toBeGreaterThan(20)
    expect(
      rendered.issues
        .filter((finding) => javascript.has(finding.issue))
        .map((finding) => `${finding.url} ${finding.issue}`)
        .sort(),
    ).toEqual([])
  })
})
