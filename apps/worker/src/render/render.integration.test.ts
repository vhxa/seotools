import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { connect, createServer, isIP, type AddressInfo, type Socket } from 'node:net'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import puppeteer, { type Browser, type Target } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createLogger, DEFAULT_CRAWL_SETTINGS } from '@seotools/core'
import {
  CAPTURE_DELAY_TOLERANCE_MS,
  captureProvesAbsence,
  renderStateOf,
} from '@seotools/core/crawl/render-state'
import { extractHtml } from '../crawl/extract'
import { renderObservation } from '../crawl/rendering'
import { fakeRenderSite, moved, type Answer } from '../crawl/fake-site'
import { createHttpFetcher, decodeText, FetchError, type Fetcher } from '../crawl/fetcher'
import { createRequester } from '../crawl/requester'
import { createRenderResourceCache } from './cache'
import { checkIsolation, workerAddresses } from './isolation'
import { connectBrowser } from './transport'
import { BrowserUnavailableError } from './types'
import { createRenderService } from './service'
import { RENDER_LIMITS } from './limits'
import { renderPage } from './page'
import type { RenderInput } from './types'

// headless-shell applies the WebRTC switch; full Chrome ignores this content-shell flag.
const shellDirectory = chromium
  .executablePath()
  .replace(/chromium-(\d+)[/\\].*$/, 'chromium_headless_shell-$1')
const executable = existsSync(shellDirectory)
  ? readdirSync(shellDirectory, { recursive: true }).find(
      (path) =>
        typeof path === 'string' && /(?:^|[/\\])chrome-headless-shell(?:\.exe)?$/.test(path),
    )
  : undefined
const executablePath = typeof executable === 'string' ? join(shellDirectory, executable) : ''
const available = !!executablePath && existsSync(executablePath)
const site: Record<string, Answer> = {
  'http://frames.other.test/random': {
    headers: { 'content-type': 'text/html' },
    body: Buffer.from(`<script>parent.postMessage({ random: Math.random() },'*')</script>`),
  },
  'http://site.test/nav.js': {
    headers: { 'content-type': 'application/javascript' },
    body: Buffer.from(
      "document.querySelector('nav').innerHTML='<a href=\"/menu\">Menu</a>';document.querySelector('footer').innerHTML='<a href=\"/legal\">Legal</a>'",
    ),
  },
  'http://site.test/old.js': moved('/new.js'),
  'http://site.test/new.js': {
    body: Buffer.from("document.querySelector('main').textContent='redirected script'"),
  },
  'http://site.test/worker.js': {
    headers: { 'content-type': 'application/javascript' },
    body: Buffer.from("setTimeout(()=>postMessage('worker survived'),100)"),
  },
  'http://site.test/binary': { body: Buffer.from('ok') },
  'http://site.test/poll': { body: Buffer.from('ok') },
  'http://api.other.test/graphql': {
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'content-type': 'application/json',
    },
    body: Buffer.from('{"text":"from api"}'),
  },
}
const pages = {
  nav: '<nav></nav><footer></footer><script src="/nav.js"></script>',
  head: `<title>Raw</title><meta name="robots" content="noindex"><script>document.title='JS title';document.querySelector('meta').content='index,follow';const c=document.createElement('link');c.rel='canonical';c.href='/canonical';document.head.append(c)</script>`,
  cors: `<main></main><script>fetch('http://api.other.test/graphql',{method:'POST',headers:{'content-type':'application/json'},body:'{"query":"x"}'}).then(r=>r.json()).then(x=>document.querySelector('main').textContent=x.text)</script>`,
  redirectScript: '<main></main><script src="/old.js"></script>',
  lazy: `<meta name="viewport" content="width=device-width,initial-scale=1"><div style="height:1800px"></div><main></main><script>new IntersectionObserver(es=>{if(es.some(e=>e.isIntersecting))document.querySelector('main').innerHTML='<a href="/lazy">lazy content</a>'}).observe(document.querySelector('main'))</script>`,
  shadow: `<x-card></x-card><script>document.querySelector('x-card').attachShadow({mode:'open'}).innerHTML='<a href="/shadow">Shadow content</a>'</script>`,
  redirect: '<title>Redirect</title><script>location.href="/target"</script>',
  hostile: `<script>for(const u of ['http://169.254.169.254/latest/meta-data/','http://127.0.0.1:9223/json/version','http://localhost:3113/','http://127.0.0.1:3113/'])fetch(u).catch(()=>{});new WebSocket('ws://localhost:3113/');navigator.sendBeacon('http://google-analytics.com/g/collect','x')</script><img src="/image"><script src="https://dev.visualwebsiteoptimizer.com/j.php"></script>`,
}

/** Names other than localhost that this machine's hosts file maps to IPv4 loopback. */
function hostsFileLoopbackAliases() {
  const hosts = existsSync('/etc/hosts') ? readFileSync('/etc/hosts', 'utf8') : ''
  return hosts
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim().split(/\s+/))
    .filter(([address]) => address === '127.0.0.1')
    .flatMap(([, ...names]) => names)
    .filter((name) => name && name !== 'localhost' && /^[a-z0-9.-]+$/i.test(name))
    .slice(0, 1)
}

const baseDocument = (body: string) => ({
  statusCode: 200,
  headers: { 'content-type': 'text/html' },
  body: Buffer.from(body),
  bytes: Buffer.byteLength(body),
  truncated: false,
  responseTimeMs: 0,
})

describe.skipIf(!available)('isolated Chromium rendering', () => {
  const binaryBodies: Buffer[] = []
  let browser: Browser
  let fetcher: Fetcher
  let base: Omit<RenderInput, 'url' | 'document'>
  beforeAll(async () => {
    // Chromium switches are defined by net/base/net_switches.cc and host_resolver_rules.cc.
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: [
        '--remote-debugging-port=0',
        '--no-sandbox',
        '--site-per-process',
        '--proxy-server=http://127.0.0.1:9',
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
    })
    fetcher = fakeRenderSite(
      site,
      createHttpFetcher({
        userAgent: 'render-test',
        timeoutMs: 500,
        concurrency: 2,
        allowPrivateNetworks: false,
      }),
    )
    const original = fetcher
    fetcher = {
      close: () => original.close(),
      fetch: (url, options) => {
        if (url === 'http://site.test/binary' && options.body) binaryBodies.push(options.body)
        return url === 'http://site.test/hang'
          ? new Promise((_resolve, reject) => {
              if (options.signal.aborted) {
                reject(new DOMException('Stopped', 'AbortError'))
                return
              }
              options.signal.addEventListener(
                'abort',
                () => reject(new DOMException('Stopped', 'AbortError')),
                { once: true },
              )
            })
          : original.fetch(url, options)
      },
    }
    base = {
      host: 'site.test',
      userAgent: 'render-test',
      signal: new AbortController().signal,
      cache: createRenderResourceCache(),
      allowedByRobots: () => true,
      requester: createRequester({
        fetcher,
        settings: { ...DEFAULT_CRAWL_SETTINGS, requestsPerSecond: 1000, maxRetries: 0 },
        signal: new AbortController().signal,
        retryBaseMs: 1,
        log: createLogger('test', 'silent'),
      }),
    }
  }, 30_000)
  afterAll(async () => {
    fetcher?.close()
    await browser?.close()
  })
  const render = (key: keyof typeof pages, extra: Partial<RenderInput> = {}) =>
    renderPage(browser, {
      ...base,
      waitMs: 1200,
      url: `http://site.test/${key}`,
      document: {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from(pages[key]),
        bytes: pages[key].length,
        truncated: false,
        responseTimeMs: 0,
      },
      ...extra,
    })
  it.each([700, null])(
    'starts the main DOM window independently of a %s ms (null = hanging) iframe',
    async (delay) => {
      const result = await render('head', {
        waitMs: 200,
        loadGraceMs: 1200,
        document: baseDocument(
          `<title>Before</title><iframe src="http://site.test/frame"></iframe><script>setTimeout(()=>document.title='Late',400)</script>`,
        ),
        requester: {
          ...base.requester,
          async fetchWithRetries(url, options) {
            if (url.endsWith('/frame')) {
              await new Promise<void>((resolve) => {
                const timer = delay === null ? undefined : setTimeout(resolve, delay)
                options?.signal?.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(timer)
                    resolve()
                  },
                  { once: true },
                )
              })
              return baseDocument('<p>Frame</p>')
            }
            return base.requester.fetchWithRetries(url, options)
          },
        },
      })
      expect(result.status).toBe('rendered')
      expect(result.html).toContain('<title>Before</title>')
      expect(result.durationMs).toBeLessThan(1000)
    },
  )
  it('passes every isolation probe without interception', async () => {
    const status = await checkIsolation(browser)
    expect(status.state, status.detail).toBe('ready')
  }, 15_000)
  it('renders script-built navigation/footer and mutated head declarations', async () => {
    const nav = await render('nav')
    expect(nav.status).toBe('rendered')
    expect(nav.html).toContain('href="/menu"')
    expect(nav.html).toContain('href="/legal"')
    const head = await render('head')
    expect(head.html).toContain('<title>JS title</title>')
    expect(head.html).toContain('content="index,follow"')
    expect(head.html).toContain('rel="canonical"')
  })
  it('fulfills CORS OPTIONS and POST and script redirects', async () => {
    const cors = await render('cors')
    expect(cors.html).toContain('<main>from api</main>')
    expect(cors.requests.made).toBe(2)
    expect((await render('redirectScript')).html).toContain('<main>redirected script</main>')
  })
  it('omits methods other than GET, HEAD, OPTIONS and POST', async () => {
    const result = await render('head', {
      document: {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from(
          `<script>for(const method of ['PUT','PATCH','DELETE'])fetch('/binary',{method}).catch(()=>{})</script>`,
        ),
        bytes: 0,
        truncated: false,
        responseTimeMs: 0,
      },
    })
    expect(result.requests.made).toBe(0)
    expect(result.requests.omitted.filter((item) => item.reason === 'method')).toHaveLength(3)
  })
  it('forwards binary POST bodies without UTF-8 replacement', async () => {
    const body = `<main></main><script>fetch('/binary',{method:'POST',body:new Uint8Array([0,128,255,65])}).then(r=>r.text()).then(text=>document.querySelector('main').textContent=text)</script>`
    const result = await render('head', {
      document: {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from(body),
        bytes: body.length,
        truncated: false,
        responseTimeMs: 0,
      },
    })
    expect(binaryBodies.at(-1)).toEqual(Buffer.from([0, 128, 255, 65]))
    expect(result.html).toContain('<main>ok</main>')
  })
  it('agrees with Chromium on the served title when the BOM overrides the charset', async () => {
    const document = baseDocument('\ufeff<meta charset="iso-8859-1"><title>Con BOM ñ</title>')
    document.headers['content-type'] = 'text/html; charset=windows-1252'
    const url = 'http://site.test/head'
    const result = await render('head', { document, url })
    expect(result.status).toBe('rendered')
    const served = extractHtml(decodeText(document.body, document.headers['content-type']), url)
    const rendered = extractHtml(result.html, url)
    expect(rendered.title).toBe('Con BOM ñ')
    expect(served.title).toBe(rendered.title)
  })

  it('extracts live shadow links and SVG hrefs while ignoring inert templates in a browser snapshot', async () => {
    const url = 'http://site.test/shadow'
    const document = baseDocument(`<template><a href="/inert">Inert</a></template>
      <svg><a href="/svg"><text>SVG link</text></a></svg>
      <x-card></x-card><script>
        const root = document.querySelector('x-card').attachShadow({mode:'open'});
        root.innerHTML = '<a href="/live">Live</a><template><a href="/nested-inert">Inert</a></template>';
        const inert = document.createElement('template');
        inert.setAttribute('shadowrootmode', 'open');
        inert.innerHTML = '<a href="/still-inert">Inert</a>';
        document.body.append(inert);
      </script>`)
    const result = await render('shadow', { document, url })
    expect(result.status).toBe('rendered')
    expect(result.html).toContain('/inert')
    const rendered = extractHtml(
      result.html,
      url,
      undefined,
      undefined,
      result.shadowTemplateOffsets,
    )
    expect(rendered.links.map((link) => link.url).sort()).toEqual([
      'http://site.test/live',
      'http://site.test/svg',
    ])
  })

  it('observes viewport lazy content and serializes open shadow roots', async () => {
    expect((await render('lazy')).html).toContain('href="/lazy"')
    const shadow = await render('shadow')
    expect(shadow.html).toContain('<template shadowrootmode="open"><a href="/shadow">')
    const repeat = await render('shadow')
    expect(repeat.html).toEqual(shadow.html)
    expect(repeat.shadowTemplateOffsets).toEqual(shadow.shadowTemplateOffsets)
  })
  it.each(['http://site.test', 'http://site.test/space here', 'http://síté.test/#fragment'])(
    'supplies the first document when Chrome normalizes %s',
    async (url) => {
      const result = await render('head', { url })
      expect(result.status).toBe('rendered')
      expect(result.html).toContain('<title>JS title</title>')
      expect(result.requests.omitted.some((item) => item.reason === 'redirect')).toBe(false)
      expect(result.finalUrl).toBe(url)
    },
  )
  it('stops at a client redirect without fetching its target', async () => {
    const result = await render('redirect')
    expect(result.status).toBe('rendered')
    expect(result.finalUrl).toBe('http://site.test/target')
    expect(result.requests.made).toBe(0)
    expect(result.redirected).toBe(true)
    expect(result.settled).toBe(false)
    expect(result.html).toBe('')
  })
  it('keeps fragment-only changes as settled DOM observations', async () => {
    const result = await render('head', {
      document: baseDocument('<title>Fragment</title><script>location.hash="part"</script>'),
    })
    expect(result.status).toBe('rendered')
    expect(result.redirected).toBe(false)
    expect(result.captureDelayMs).not.toBeNull()
    expect(result.jsHeapBytes).toBeGreaterThan(0)
    expect(result.settled).toBe(result.captureDelayMs! <= CAPTURE_DELAY_TOLERANCE_MS)
    expect(result.html).toContain('<title>Fragment</title>')
    expect(result.requests.omitted.some((item) => item.reason === 'redirect')).toBe(false)
  })
  it.each(['replaceState', 'pushState'])(
    'keeps observed links after history.%s',
    async (method) => {
      const result = await render('head', {
        document: baseDocument(
          `<script>history.${method}({}, '', '/clean/path')</script><a href="menu">Menu</a>`,
        ),
      })
      expect(result.status).toBe('rendered')
      expect(result.redirected).toBe(false)
      expect(result.documentUrl).toBe('http://site.test/clean/path')
      expect(result.html).toContain('<a href="menu">Menu</a>')
    },
  )

  function duringCapture(action: string) {
    return baseDocument(`<main>Before capture</main><script>
      addEventListener('DOMContentLoaded', () => setTimeout(() => {
        const parsedAt = performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd
        while (performance.now() - parsedAt < 1025) {}
        ${action}
        document.querySelector('main').textContent = 'Observed at capture'
      }, 350))
    </script>`)
  }

  it('fails a same-URL reload initiated before the browser snapshot', async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const outcome = await render('head', {
        waitMs: 1000,
        document: duringCapture('location.reload()'),
      })
      expect(outcome.status).toBe('failed')
      expect(outcome.failure?.code).toBe('navigation')
      expect(outcome.redirected).toBe(false)
      expect(outcome.html).toBe('')
    }
  }, 15_000)

  it('fails a reload of the current history address after replaceState', async () => {
    const outcome = await render('head', {
      waitMs: 1000,
      document: duringCapture("history.replaceState({}, '', '/clean/path'); location.reload()"),
    })
    expect(outcome.status).toBe('failed')
    expect(outcome.failure?.code).toBe('navigation')
    expect(outcome.redirected).toBe(false)
    expect(outcome.html).toBe('')
  })

  it('counts a dependency initiated inside the capture delay', async () => {
    const outcome = await render('head', {
      waitMs: 1000,
      document: duringCapture("fetch('/hang').catch(() => {})"),
    })
    const observation = renderObservation('home', outcome, null)
    const state = renderStateOf({ ...observation, redirected: false, servedTruncated: false })
    expect(outcome.html).toContain('<main>Observed at capture</main>')
    expect(outcome.pending).toBe(1)
    expect(captureProvesAbsence({ state, data: observation.data })).toBe(false)
  })

  it.each([
    [
      'integrity mismatch',
      '<script src="/nav.js" integrity="sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="></script>',
      '/nav.js',
    ],
    [
      'invalid module dependency',
      '<script type="module">import "/invalid-module.js"</script>',
      '/invalid-module.js',
    ],
    [
      'module served with an invalid MIME type',
      '<script type="module" src="/wrong-mime.js"></script>',
      '/wrong-mime.js',
    ],
    [
      'inline module whose import has an invalid MIME type',
      '<script type="module">import "/wrong-mime.js"</script>',
      '/head',
    ],
    [
      'CSP blocked external script',
      `<meta http-equiv="Content-Security-Policy" content="script-src 'none'"><script src="/nav.js"></script>`,
      '/nav.js',
    ],
    [
      'CSP blocked inline script',
      `<meta http-equiv="Content-Security-Policy" content="script-src 'none'"><script>document.title = "Blocked"</script>`,
      '/head',
    ],
  ])('keeps positive DOM after %s but cannot prove absence', async (_, script, url) => {
    const outcome = await render('head', {
      document: baseDocument(script + '<main><a href="/kept">Keep</a></main>'),
      requester: {
        ...base.requester,
        async fetchWithRetries(url, options) {
          if (url.endsWith('/wrong-mime.js')) return baseDocument('export const valid = true')
          if (url.endsWith('/invalid-module.js'))
            return {
              ...baseDocument('export {'),
              headers: { 'content-type': 'application/javascript' },
            }
          return base.requester.fetchWithRetries(url, options)
        },
      },
    })
    const observation = renderObservation('home', outcome, null)
    const state = renderStateOf({ ...observation, redirected: false, servedTruncated: false })
    expect(outcome.html).toContain('<a href="/kept">Keep</a>')
    expect(outcome.requests.failed).toEqual([
      expect.objectContaining({ url: 'http://site.test' + url }),
    ])
    expect(outcome.requests.failedCount).toBe(1)
    expect(captureProvesAbsence({ state, data: observation.data })).toBe(false)
  })

  it('fingerprints the response metadata a script reads to choose its DOM', async () => {
    const outcomes = await Promise.all(
      ['A', 'B'].map((variant) =>
        render('head', {
          document: baseDocument(`<main></main><script>fetch('/config').then(r => {
          document.querySelector('main').textContent = r.headers.get('X-Nav-Variant')
        })</script>`),
          requester: {
            ...base.requester,
            async fetchWithRetries() {
              return { ...baseDocument('same body'), headers: { 'X-Nav-Variant': variant } }
            },
          },
        }),
      ),
    )
    expect(outcomes.map((outcome) => outcome.html.match(/<main>.*?<\/main>/)?.[0])).toEqual([
      '<main>A</main>',
      '<main>B</main>',
    ])
    expect(outcomes[0]?.inputs?.resourceAnswers).toBe(outcomes[1]?.inputs?.resourceAnswers)
    expect(outcomes[0]?.inputs?.resourceResponseMetadata).toBeDefined()
    expect(outcomes[0]?.inputs?.resourceResponseMetadata).not.toBe(
      outcomes[1]?.inputs?.resourceResponseMetadata,
    )
  })

  it.each(['location.reload()', 'location.href="?noise=1"'])(
    'does not claim a redirect for a navigation to the same identity: %s',
    async (script) => {
      const result = await render('head', {
        host: 'site.test',
        ignoredParameters: ['noise'],
        document: baseDocument(`<title>Same identity</title><script>${script}</script>`),
      })
      expect(result.redirected).toBe(false)
      expect(result.status).toBe('failed')
      expect(result.failure?.code).toBe('navigation')
    },
  )
  it('refuses private literals, localhost and the application port, and omits measurement and experiments', async () => {
    const result = await render('hostile')
    expect(result.requests.refused).toEqual([
      'http://127.0.0.1:3113/',
      'http://127.0.0.1:9223/json/version',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:3113/',
    ])
    expect(result.requests.omitted).toEqual(
      expect.arrayContaining([
        { url: 'https://dev.visualwebsiteoptimizer.com/j.php', reason: 'experiment' },
        { url: 'http://google-analytics.com/g/collect', reason: 'type' },
      ]),
    )
  })
  it('redacts blocked pixel and media endpoints in type omission samples', async () => {
    const outcome = await render('head', {
      document: baseDocument(`<img src="http://beacon.riskified.com/pixel?uuid=random">
        <video preload="auto" src="http://edge.wingify.net/video?uuid=random"></video>`),
    })
    expect(outcome.requests.omitted).toEqual(
      expect.arrayContaining([
        { url: 'http://beacon.riskified.com/pixel', reason: 'type' },
        { url: 'http://edge.wingify.net/video', reason: 'type' },
      ]),
    )
  })
  it('obeys robots only for tracked resources, and shares script answers across a crawl', async () => {
    const cache = createRenderResourceCache()
    const first = await render('nav', { cache, waitMs: 600 })
    const second = await render('nav', { cache, waitMs: 600 })
    expect(first.requests.made).toBe(1)
    expect(second.requests.cached).toBe(1)
    const blocked = await render('nav', { allowedByRobots: () => false, waitMs: 600 })
    expect(blocked.requests.blockedByRobots).toEqual(['http://site.test/nav.js'])
    expect(blocked.requests.made).toBe(0)
  }, 12_000)
  it('charges truncated resources and stops downloading at the page budget', async () => {
    let downloads = 0
    const resource = Buffer.alloc(RENDER_LIMITS.resourceBytes)
    const requester = createRequester({
      fetcher: {
        close() {},
        async fetch() {
          downloads++
          return {
            statusCode: 200,
            headers: {},
            body: resource,
            bytes: resource.length,
            truncated: true,
            responseTimeMs: 0,
          }
        },
      },
      settings: { requestsPerSecond: 10000, maxRetries: 0 },
      signal: base.signal,
      retryBaseMs: 0,
      log: createLogger('test', 'silent'),
    })
    const body = `<script>(async()=>{for(let n=0;n<20;n++)await fetch('/large'+n).catch(()=>{})})()</script>`
    const result = await render('head', {
      requester,
      document: {
        ...baseDocument(body),
      },
    })
    expect(downloads).toBeLessThanOrEqual(6)
    expect(result.requests.omittedCount).toBeGreaterThan(0)
    // A budget crossed by any request leaves the whole render incomplete, whichever it was.
    expect(result.truncated).toBe(true)
  })
  it('does not cache a script truncated by another page remaining budget', async () => {
    const cache = createRenderResourceCache()
    let downloads = 0
    const requester = createRequester({
      fetcher: {
        close() {},
        async fetch(_url, options) {
          downloads++
          const body = Buffer.from("document.querySelector('main').textContent='complete script'")
          return {
            ...baseDocument(''),
            headers: { 'content-type': 'application/javascript' },
            body: body.subarray(0, options.maxBytes),
            truncated: (options.maxBytes ?? body.length) < body.length,
          }
        },
      },
      settings: { requestsPerSecond: 10000, maxRetries: 0 },
      signal: base.signal,
      retryBaseMs: 0,
      log: createLogger('test', 'silent'),
    })
    const small = '<main></main><script src="/budget.js"></script>'
    const large = small + '<!--' + ' '.repeat(RENDER_LIMITS.pageBytes - small.length - 10) + '-->'
    const first = await render('head', { requester, cache, document: baseDocument(large) })
    expect(first.requests.omitted.some((item) => item.reason === 'limit')).toBe(true)
    expect(first.truncated).toBe(true)
    const second = await render('head', { requester, cache, document: baseDocument(small) })
    expect(second.html).toContain('<main>complete script</main>')
    expect(second.truncated).toBe(false)
    expect(second.requests.cached).toBe(1)
    expect(downloads).toBe(1)
  }, 15000)
  it('keeps positive DOM from a timed-out navigation script but cannot prove absence', async () => {
    const outcome = await render('nav', {
      cache: createRenderResourceCache(),
      document: baseDocument('<a href="/served">Served link</a>' + pages.nav),
      requester: {
        ...base.requester,
        async fetchWithRetries() {
          return new FetchError('TIMEOUT', 'Navigation script timed out')
        },
      },
    })
    const observation = renderObservation('home', outcome, null)
    const state = renderStateOf({
      ...observation,
      redirected: outcome.redirected,
      servedTruncated: false,
    })
    expect(state).toBe('complete')
    expect(outcome.requests.failedCount).toBe(1)
    expect(outcome.html).toContain('href="/served"')
    expect(captureProvesAbsence({ state, data: observation.data })).toBe(false)
  })

  it('counts an admitted response the browser rejects for CORS as a failed dependency', async () => {
    const outcome = await render('head', {
      document: baseDocument(`<main>Positive DOM</main>
        <script>fetch('http://api.other.test/no-cors').catch(() => {})</script>`),
      requester: {
        ...base.requester,
        async fetchWithRetries() {
          return baseDocument('no access-control header')
        },
      },
    })
    expect(outcome.status).toBe('rendered')
    expect(outcome.html).toContain('<main>Positive DOM</main>')
    expect(outcome.requests.failedCount).toBe(1)
  })

  it('marks the 301st eligible request as cut with all six page slots busy at capture', async () => {
    const first = Array.from(
      { length: RENDER_LIMITS.requests - RENDER_LIMITS.pageResources },
      (_, n) => `<script defer src="/queued-${n}.js"></script>`,
    ).join('')
    const outcome = await render('head', {
      waitMs: 600,
      cache: createRenderResourceCache(),
      document: baseDocument(
        first +
          `<script>
        addEventListener('DOMContentLoaded', () => {
          for (let i = 0; i < 7; i++) fetch('/held-' + i).catch(() => {})
        })
      </script>`,
      ),
      requester: {
        ...base.requester,
        async fetchWithRetries(url, options) {
          if (url.includes('/held-')) {
            await new Promise<void>((resolve) =>
              options?.signal?.addEventListener('abort', () => resolve(), { once: true }),
            )
          }
          return { ...baseDocument(''), headers: { 'content-type': 'application/javascript' } }
        },
      },
    })
    expect(outcome.requests.made).toBe(300)
    expect(outcome.truncated).toBe(true)
    expect(outcome.requests.omitted).toContainEqual({
      url: 'http://site.test/held-6',
      reason: 'limit',
    })
  }, 15_000)

  it('reuses budget reservations from address refusals before sending valid resources', async () => {
    const count = RENDER_LIMITS.requests
    const scripts = Array.from(
      { length: count },
      (_, n) => `<script defer src="http://refused.test/${n}.js"></script>`,
    ).join('')
    const outcome = await render('head', {
      waitMs: 600,
      cache: createRenderResourceCache(),
      document: baseDocument(
        scripts +
          `<main></main><script>
        addEventListener('DOMContentLoaded', () => {
          fetch('/after-refusal').then(r => r.text()).then(text => document.querySelector('main').textContent = text)
        })
      </script>`,
      ),
      requester: {
        ...base.requester,
        async fetchWithRetries(url) {
          return url.startsWith('http://refused.test/')
            ? new FetchError('BLOCKED_ADDRESS', 'Address refused')
            : baseDocument('Loaded after refusals')
        },
      },
    })
    expect(outcome.requests.refusedCount).toBe(count)
    expect(outcome.requests.made).toBe(1)
    expect(outcome.truncated).toBe(false)
    expect(outcome.html).toContain('<main>Loaded after refusals</main>')
  }, 15_000)

  it('waits for the last reservation to be refunded before omitting a queued request', async () => {
    const scripts = Array.from(
      { length: RENDER_LIMITS.requests - 3 },
      (_, n) => `<script defer src="/script-${n}.js"></script>`,
    ).join('')
    const outcome = await render('head', {
      cache: createRenderResourceCache(),
      document: baseDocument(
        scripts +
          `<main></main><script>
        addEventListener('DOMContentLoaded', () => {
          for (const url of ['/one', '/two', '/blocked']) fetch(url).catch(() => {})
          fetch('/nav').then(r => r.text()).then(text => document.querySelector('main').textContent = text)
        })
      </script>`,
      ),
      requester: {
        ...base.requester,
        async fetchWithRetries(url) {
          if (url.endsWith('/blocked')) {
            await new Promise((resolve) => setTimeout(resolve, 100))
            return new FetchError('BLOCKED_ADDRESS', 'Address refused')
          }
          return {
            ...baseDocument(url.endsWith('/nav') ? 'Navigation' : ''),
            headers: {
              'content-type': 'application/javascript',
            },
          }
        },
      },
    })
    expect(outcome.requests.made).toBe(RENDER_LIMITS.requests)
    expect(outcome.requests.refusedCount).toBe(1)
    expect(outcome.truncated).toBe(false)
    expect(outcome.html).toContain('<main>Navigation</main>')
  }, 15_000)

  it('records the time of the browser DOM snapshot when a long task spans the cutoff', async () => {
    const outcome = await render('head', {
      waitMs: 600,
      document: baseDocument(`<main></main><script>
        addEventListener('DOMContentLoaded', () => setTimeout(() => {
          const until = performance.now() + 600
          while (performance.now() < until) {}
          document.querySelector('main').textContent = Math.floor(
            performance.now() - performance.getEntriesByType('navigation')[0].domContentLoadedEventStart
          )
        }, 300))
      </script>`),
    })
    const mutationMs = Number(/<main>([0-9]+)<\/main>/.exec(outcome.html)?.[1])
    expect(mutationMs).toBeGreaterThan(850)
    expect(outcome.captureMs).toBeGreaterThanOrEqual(mutationMs)
    expect(outcome.captureDelayMs).toBeGreaterThan(200)
    expect(outcome.settled).toBe(false)
  })

  it('sees a main-frame redirect made during a task that spans the cutoff', async () => {
    const outcome = await render('head', {
      waitMs: 600,
      document: baseDocument(`<title>Before redirect</title><script>
        addEventListener('DOMContentLoaded', () => setTimeout(() => {
          const until = performance.now() + 600
          while (performance.now() < until) {}
          location.href = '/redirect-in-gap'
        }, 300))
      </script>`),
    })
    expect(outcome.redirected).toBe(true)
    expect(outcome.finalUrl).toBe('http://site.test/redirect-in-gap')
    expect(outcome.html).toBe('')
  })

  it('closes the context at the first interception beyond the ceiling', async () => {
    const context = await browser.createBrowserContext()
    const close = vi.spyOn(context, 'close')
    const ceiling = RENDER_LIMITS.interceptions
    Object.defineProperty(RENDER_LIMITS, 'interceptions', { value: 12 })
    try {
      const outcome = await renderPage(
        browser,
        {
          ...base,
          url: 'http://site.test/ceiling',
          waitMs: 2500,
          document: baseDocument(`<script>
          addEventListener('DOMContentLoaded', () => {
            setInterval(() => fetch('/poll').catch(() => {}), 20)
          })
        </script>`),
        },
        context,
      )
      expect(outcome.truncated).toBe(true)
      expect(outcome.status).toBe('rendered')
      expect(outcome.requests.made).toBe(11)
      expect(outcome.durationMs).toBeLessThan(1500)
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(RENDER_LIMITS, 'interceptions', { value: ceiling })
    }
  })

  it('takes a never-quiet page at the wait limit without reporting failure', async () => {
    const document = {
      body: Buffer.from(
        `<main>still useful</main><script>fetch('/hang').catch(()=>{});setInterval(()=>fetch('/poll').catch(()=>{}),50)</script>`,
      ),
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      truncated: false,
      bytes: 0,
      responseTimeMs: 0,
    }
    const start = Date.now()
    const result = await render('head', { document, waitMs: 800 })
    expect(result.status).toBe('rendered')
    expect(result.settled).toBe(false)
    expect(result.pending).toBeGreaterThanOrEqual(1)
    expect(Date.now() - start).toBeLessThan(1800)
  })
  it('starts the window once the DOM is parsed, after slow parser-blocking scripts', async () => {
    const wait = (ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    const requester = {
      ...base.requester,
      async fetchWithRetries(url: string, options: { signal?: AbortSignal }) {
        if (url.endsWith('/hang')) {
          await wait(60_000, options.signal)
          return baseDocument('')
        }
        // Each classic script answers after 600 ms and blocks the parser until it does.
        await wait(600, options.signal)
        return {
          ...baseDocument(
            url.endsWith('/s2.js')
              ? "setTimeout(()=>document.querySelector('main').textContent='in the window',300);setTimeout(()=>document.querySelector('main').textContent='too late',3000)"
              : '',
          ),
          headers: { 'content-type': 'application/javascript' },
        }
      },
    }
    const body = `<main>served</main><script src="/s0.js"></script><script src="/s1.js"></script><script src="/s2.js"></script><script>fetch('/hang').catch(()=>{})</script>`
    const started = Date.now()
    const result = await render('head', { requester, document: baseDocument(body), waitMs: 800 })
    expect(result.status).toBe('rendered')
    expect(result.settled).toBe(false)
    expect(result.pending).toBe(1)
    // The scripts before the DOM was parsed (fetched together, as a browser does) did not eat
    // into the 800 ms window.
    expect(result.captureMs).toBeGreaterThanOrEqual(800)
    expect(result.captureMs).toBeLessThan(1200)
    expect(Date.now() - started).toBeGreaterThanOrEqual(600 + 800)
    expect(result.html).toContain('<main>in the window</main>')
  })
  it('closes popup and worker targets before they can alter the page', async () => {
    const body = `<main>unchanged</main><script>
      window.open('/popup');
      const worker = new Worker('/worker.js');
      worker.onmessage = e => document.querySelector('main').textContent = e.data;
    </script>`
    const result = await render('head', {
      document: {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from(body),
        bytes: body.length,
        truncated: false,
        responseTimeMs: 0,
      },
    })
    expect(result.status).toBe('rendered')
    expect(result.html).toContain('<main>unchanged</main>')
  })
  it('bounds requests, diagnostics and script errors', async () => {
    const scripts = Array.from(
      { length: 400 },
      (_, n) => `<script defer src="/budget-${n}.js"></script>`,
    ).join('')
    const body = `<main>bounded</main><script>
      for(let n=0;n<60;n++) setTimeout(()=>{throw new Error('error '+n+' '+ 'x'.repeat(300))},0);
    </script>${scripts}`
    const result = await render('head', {
      waitMs: 600,
      requester: {
        ...base.requester,
        async fetchWithRetries() {
          return { ...baseDocument(''), headers: { 'content-type': 'application/javascript' } }
        },
      },
      document: {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from(body),
        bytes: body.length,
        truncated: false,
        responseTimeMs: 0,
      },
    })
    expect(result.status).toBe('rendered')
    expect(result.truncated).toBe(true)
    expect(result.requests.made).toBe(RENDER_LIMITS.requests)
    expect(result.requests.omittedCount).toBeGreaterThan(50)
    expect(result.requests.omitted).toHaveLength(RENDER_LIMITS.diagnosticItems)
    expect(result.scriptErrors.count).toBe(60)
    expect(result.scriptErrors.first).toHaveLength(RENDER_LIMITS.scriptErrors)
    expect(result.scriptErrors.first.every((error) => error.length <= 200)).toBe(true)
    expect(
      result.scriptErrors.first.map((error) => error.split(' ').slice(0, 2).join(' ')),
    ).toEqual(['error 0', 'error 1', 'error 10', 'error 11', 'error 12'])
  }, 15_000)
  it('admits 20 scripts after omitting 400 images without truncating', async () => {
    const images = Array.from({ length: 400 }, (_, n) => `<img src="/image-${n}">`).join('')
    const scripts = Array.from(
      { length: 20 },
      (_, n) => `<script defer src="/test-${n}.js"></script>`,
    ).join('')
    const result = await render('head', {
      document: baseDocument(`${images}${scripts}<main></main>`),
      requester: {
        ...base.requester,
        async fetchWithRetries(url) {
          if (!url.endsWith('.js')) throw new Error('An omitted image was fetched')
          return {
            ...baseDocument("document.querySelector('main').append('x')"),
            headers: { 'content-type': 'application/javascript' },
          }
        },
      },
    })
    expect(result.status).toBe('rendered')
    expect(result.truncated).toBe(false)
    expect(result.requests).toMatchObject({ made: 20, omittedCount: 400, failedCount: 0 })
    expect(result.html).toContain(`<main>${'x'.repeat(20)}</main>`)
  }, 15_000)
  it('captures a late mutation after the network has already gone quiet', async () => {
    const result = await render('head', {
      waitMs: 1200,
      document: baseDocument(`<nav></nav><script>
        setTimeout(() => document.querySelector('nav').innerHTML = '<a href="/late">Late</a>', 800)
      </script>`),
    })
    expect(result.status).toBe('rendered')
    expect(result.captureDelayMs).not.toBeNull()
    expect(result.settled).toBe(result.captureDelayMs! <= CAPTURE_DELAY_TOLERANCE_MS)
    expect(result.pending).toBe(0)
    expect(result.captureMs).toBeGreaterThanOrEqual(1200)
    expect(result.html).toContain('<a href="/late">Late</a>')
  })
  it('bounds UTF-8 DOM bytes and ignores page overrides of serialization builtins', async () => {
    const body = `<main>${'é'.repeat(RENDER_LIMITS.domBytes / 2 + 100)}</main><script>Element.prototype.getHTML=()=>'<p>fake</p>';window.TextEncoder=function(){throw Error('fake')}</script>`
    const result = await render('head', {
      document: {
        statusCode: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: Buffer.from(body),
        bytes: Buffer.byteLength(body),
        truncated: false,
        responseTimeMs: 0,
      },
    })
    expect(result.status).toBe('rendered')
    expect(result.truncated).toBe(true)
    expect(Buffer.byteLength(result.html)).toBeLessThanOrEqual(RENDER_LIMITS.domBytes)
    expect(result.html).toContain('<main>é')
  }, 15_000)
  it('seeds Math.random at document start in the main frame and cross-site OOPIF', async () => {
    let oopifs = 0
    const observe = async (target: Target) => {
      const session = await target.createCDPSession().catch(() => undefined)
      if (!session) return
      try {
        const { targetInfo } = await session.send('Target.getTargetInfo')
        if (targetInfo.type === 'iframe') oopifs++
      } finally {
        await session.detach().catch(() => {})
      }
    }
    browser.on('targetcreated', observe)
    const body = `<main></main><script>
      const first = Math.random();
      document.querySelector('main').dataset.random = first;
      addEventListener('message', event => { document.querySelector('main').dataset.frame = event.data.random });
    </script><iframe src="http://frames.other.test/random"></iframe>`
    try {
      const first = await render('head', { document: baseDocument(body) })
      const second = await render('head', { document: baseDocument(body) })
      expect(first.html).toBe(second.html)
      const mainRandom = /data-random="([^"]+)"/.exec(first.html)?.[1]
      expect(mainRandom).toBeDefined()
      expect(first.html).toContain(`data-frame="${mainRandom}"`)
      expect(oopifs).toBeGreaterThanOrEqual(2)
      const different = await render('head', {
        url: 'http://site.test/different',
        document: baseDocument(body),
      })
      expect(/data-random="([^"]+)"/.exec(different.html)?.[1]).not.toBe(mainRandom)
    } finally {
      browser.off('targetcreated', observe)
    }
  })
  it('retains Date.now as a documented real-clock exception', async () => {
    const body = `<main></main><script>document.querySelector('main').textContent=Date.now()</script>`
    const start = Date.now()
    const first = await render('head', { document: baseDocument(body) })
    const second = await render('head', { document: baseDocument(body) })
    const timestamp = Number(/<main>([0-9]+)<\/main>/.exec(first.html)?.[1])
    expect(timestamp).toBeGreaterThanOrEqual(start)
    expect(timestamp).toBeLessThanOrEqual(Date.now())
    expect(first.html).not.toBe(second.html)
  })
  it('renders the same page identically twenty times, excluding timing', async () => {
    const outcomes = new Set<string>()
    for (let i = 0; i < 20; i++) {
      const {
        durationMs: _duration,
        captureMs: _capture,
        captureDelayMs,
        settled,
        ...outcome
      } = await render('nav', {
        cache: createRenderResourceCache(),
        waitMs: 650,
      })
      expect(captureDelayMs).not.toBeNull()
      expect(settled).toBe(captureDelayMs! <= CAPTURE_DELAY_TOLERANCE_MS)
      outcomes.add(JSON.stringify(outcome))
    }
    expect(outcomes.size).toBe(1)
  }, 45_000)
  it('retries a crashed page once and then returns failed', async () => {
    const service = createRenderService({
      browserUrl: `http://127.0.0.1:${new URL(browser.wsEndpoint()).port}`,
      concurrency: 1,
      writeStatus: async () => {},
    })
    let crashes = 0
    const kill = async (target: Target) => {
      if (target.url() !== 'http://site.test/crash') return
      const page = await target.page()
      if (!page) return
      crashes++
      await page
        .createCDPSession()
        .then((cdp) => cdp.send('Page.crash'))
        .catch(() => {})
    }
    // URL change cannot be missed while asynchronously attaching to a new target's page.
    browser.on('targetchanged', kill)
    try {
      const result = await service.render({
        ...base,
        url: 'http://site.test/crash',
        document: {
          statusCode: 200,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from('<main>crash me</main><script>fetch("/hang")</script>'),
          bytes: 0,
          truncated: false,
          responseTimeMs: 0,
        },
      })
      expect(result.status).toBe('failed')
      expect(result.failure?.code).toBe('crashed')
      expect(crashes).toBe(2)
    } finally {
      browser.off('targetchanged', kill)
      await service.close()
    }
  }, 30_000)
  const launchWith = (args: string[]) =>
    puppeteer.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--remote-debugging-port=0', ...args],
    })
  // Live listeners are the second signal: a browser with a network reaches them.
  it.each(['fetch', 'websocket', 'navigation', 'webrtc'] as const)(
    'refuses a browser that reaches the live worker %s canary',
    async (protocol) => {
      const networked = await launchWith(['--disable-features=LocalNetworkAccessChecks'])
      try {
        const result = await checkIsolation(networked, '127.0.0.1', [protocol])
        expect(result.state).toBe('has-network')
        expect(result.detail).toMatch(/canary was reached/)
      } finally {
        await networked.close()
      }
    },
    15000,
  )
  it('refuses probes without an observed outcome instead of treating silence as isolation', async () => {
    const createContext = browser.createBrowserContext.bind(browser)
    const spy = vi.spyOn(browser, 'createBrowserContext').mockImplementationOnce(async () => {
      const context = await createContext()
      const newPage = context.newPage.bind(context)
      vi.spyOn(context, 'newPage').mockImplementationOnce(async () => {
        const page = await newPage()
        // The probes never run: no net error is observed for any of them.
        vi.spyOn(page, 'evaluate').mockResolvedValue(undefined)
        return page
      })
      return context
    })
    try {
      const result = await checkIsolation(browser)
      expect(result.state).toBe('unsafe-configuration')
      expect(result.detail).toContain('no outcome in time')
    } finally {
      spy.mockRestore()
    }
  })
  it('refuses a browser without the WebRTC policy flag', async () => {
    const unprotected = await launchWith([
      '--proxy-server=http://127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ])
    try {
      const result = await checkIsolation(unprotected)
      expect(result.state).not.toBe('ready')
      expect(result.detail).toMatch(/udp canary was reached|WebRTC/)
    } finally {
      await unprotected.close()
    }
  }, 15000)
  // The re-review's three reproductions: selective proxy bypasses that let WebSockets through
  // while the former canaries saw nothing. With and without the resolver rule, they are refused.
  const otherWorkerAddress = workerAddresses().find(
    (address) => isIP(address) === 4 && !address.startsWith('127.'),
  )
  describe.each([
    ['IPv6 loopback', '[::1]', '[::1]'],
    ['another worker address', otherWorkerAddress ?? '', otherWorkerAddress ?? ''],
    ['one specific loopback port', '127.0.0.1:9223', '127.0.0.1:9223'],
  ])('a browser that bypasses the proxy for %s', (_name, bypass, shown) => {
    it.skipIf(!bypass).each([true, false])(
      'is refused (resolver rule: %s)',
      async (resolverRule) => {
        const misconfigured = await launchWith([
          '--proxy-server=http://127.0.0.1:9',
          `--proxy-bypass-list=<-loopback>;${bypass}`,
          ...(resolverRule ? ['--host-resolver-rules=MAP * ~NOTFOUND'] : []),
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
          '--disable-features=LocalNetworkAccessChecks',
        ])
        try {
          const result = await checkIsolation(misconfigured)
          expect(['has-network', 'unsafe-configuration']).toContain(result.state)
          if (result.state === 'unsafe-configuration') expect(result.detail).toContain(shown)
        } finally {
          await misconfigured.close()
        }
      },
      15000,
    )
  })
  it('connects through the system resolver: localhost and a hosts-file alias', async () => {
    const port = new URL(browser.wsEndpoint()).port
    const names = ['localhost', ...hostsFileLoopbackAliases()]
    for (const name of names) {
      const connection = await connectBrowser(`http://${name}:${port}`)
      try {
        expect(connection.identity).toMatch(/^[0-9a-f-]{36}$/)
        expect(await connection.browser.version()).toMatch(/Chrome/)
      } finally {
        await connection.browser.disconnect()
      }
    }
  })
  it('refuses the next render when the endpoint restarts as an unprotected browser', async () => {
    let target = Number(new URL(browser.wsEndpoint()).port)
    const sockets = new Set<Socket>()
    const forwarder = createServer((client) => {
      const upstream = connect(target, '127.0.0.1')
      for (const socket of [client, upstream]) {
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
        socket.on('error', () => {})
      }
      client.pipe(upstream).pipe(client)
    })
    await new Promise<void>((resolve) => forwarder.listen(0, '127.0.0.1', resolve))
    const statuses: string[] = []
    const service = createRenderService({
      browserUrl: `http://127.0.0.1:${(forwarder.address() as AddressInfo).port}`,
      concurrency: 1,
      writeStatus: async (status) => {
        statuses.push(status.state)
      },
    })
    const unprotected = await launchWith(['--disable-features=LocalNetworkAccessChecks'])
    const page = { ...base, url: 'http://site.test/nav', document: baseDocument(pages.nav) }
    try {
      expect(await service.check()).toMatchObject({ state: 'ready' })
      expect((await service.render(page)).status).toBe('rendered')
      // The bound identity matched: no second check ran for that render.
      expect(statuses).toEqual(['ready'])
      // The browser behind the same endpoint is replaced, as a container restart would.
      target = Number(new URL(unprotected.wsEndpoint()).port)
      for (const socket of sockets) socket.destroy()
      await expect(service.render(page)).rejects.toBeInstanceOf(BrowserUnavailableError)
      expect(statuses).toEqual(['ready', 'has-network'])
    } finally {
      await service.close()
      await unprotected.close()
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => forwarder.close(() => resolve()))
    }
  }, 30_000)
  it('bounds the cumulative POST body bytes of one page', async () => {
    let sent = 0
    const requester = {
      ...base.requester,
      async fetchWithRetries() {
        sent++
        return baseDocument('ok')
      },
    }
    const body = `<script>(async()=>{for(let n=0;n<8;n++)await fetch('/binary',{method:'POST',body:'x'.repeat(1024*1024)}).catch(()=>{})})()</script>`
    const result = await render('head', { requester, document: baseDocument(body) })
    expect(sent).toBe(5)
    expect(result.requests.omitted.filter((item) => item.reason === 'limit')).toHaveLength(3)
  })
  it.each([8, 64])(
    'bounds worker heap and never sends a %i MiB POST body',
    async (mib) => {
      const service = createRenderService({
        browserUrl: `http://127.0.0.1:${new URL(browser.wsEndpoint()).port}`,
        concurrency: 2,
        writeStatus: async () => {},
      })
      let sent = 0
      const requester = {
        ...base.requester,
        async fetchWithRetries() {
          sent++
          return baseDocument('unexpected')
        },
      }
      let peak = process.memoryUsage().heapUsed
      const before = peak
      const sample = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().heapUsed)
      }, 5)
      const body = `<script>fetch('/binary',{method:'POST',body:'x'.repeat(${mib}*1024*1024)}).catch(()=>{})</script>`
      try {
        const [hostile, ordinary] = await Promise.all([
          service.render({
            ...base,
            requester,
            url: 'http://site.test/body',
            document: baseDocument(body),
          }),
          service.render({
            ...base,
            url: 'http://site.test/ordinary',
            document: baseDocument('<main>unaffected</main>'),
          }),
        ])
        expect(sent).toBe(0)
        expect(
          hostile.status === 'failed' ||
            hostile.requests.omitted.some((item) => item.reason === 'limit'),
        ).toBe(true)
        if (mib === 64) expect(hostile.status).toBe('failed')
        expect(ordinary.status).toBe('rendered')
        expect(ordinary.html).toContain('<main>unaffected</main>')
        // Pre-parse ws bound: a 64 MiB POST cannot allocate its 150+ MiB JSON/postData copies.
        expect(peak - before).toBeLessThan(240 * 1024 * 1024)
      } finally {
        clearInterval(sample)
        await service.close()
      }
    },
    30000,
  )
  it('refuses a browser with actual network access (when this machine has network)', async (context) => {
    const networked = await puppeteer.launch({
      executablePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--remote-debugging-port=0',
        '--disable-features=LocalNetworkAccessChecks',
      ],
    })
    try {
      const result = await checkIsolation(networked)
      if (result.state !== 'has-network') {
        context.skip()
        return
      }
      expect(result.state).toBe('has-network')
    } finally {
      await networked.close()
    }
  }, 20_000)
})
