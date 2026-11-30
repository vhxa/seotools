import { crawlFileRequests, DEFAULT_CRAWL_SETTINGS } from '@seotools/core'
import { words } from '../test-site'

/** How the lab declares a site, writes it, and works out what a crawl of it must find. */

const SITE = 'https://example.com'
const HOST = 'example.com'
const EXTERNAL_HOST = 'ext.example.net'

export interface Anchor {
  /** As the page writes it. */
  href: string
  /** The URL a crawl must store for it. */
  to: string
  nofollow?: boolean
}

export interface PageSpec {
  /** The path and query, as the crawl stores them. */
  path: string
  /** The title a crawl must store; `null`: the page has none. */
  title: string | null
  /** The title as written, when it is not just the title escaped. */
  titleMarkup?: string
  anchors: Anchor[]
  /** Paths of what it loads. */
  images?: string[]
  scripts?: string[]
  styles?: string[]
  /** Markup that adds no link. */
  extra?: string[]
  head?: string
  base?: string
  h1?: boolean
  noindex?: 'meta' | 'header'
  /** Left out: itself. `null`: none declared. */
  canonical?: { to: string; written: string; header?: boolean } | null
  compression?: 'gzip' | 'deflate'
  slowMs?: number
  /** Answers an error this many times first, with a link that must not be followed. */
  failsFirst?: { times: number; status: number; from: string }
}

export interface Route {
  status: number
  headers: Record<string, string>
  body: Buffer
  /** The URL it redirects to. */
  redirect?: string
  compression?: 'gzip' | 'deflate'
}

export interface LabDeclaration {
  pages: PageSpec[]
  /** What is not written from a `PageSpec`, by path and query. These win over a page's. */
  routes: Map<string, Route>
  /** The status of a path of the external site. */
  external: (path: string) => number
  sitemap: string[]
  mustNotFind: string[]
  /** The `Disallow` rules of robots.txt, as written. */
  disallowed: string[]
}

export const redirect = (status: number, to: string, location: string): Route => ({
  status,
  headers: { location },
  body: Buffer.alloc(0),
  redirect: to,
})
export const raw = (contentType: string, body: Buffer): Route => ({
  status: 200,
  headers: { 'content-type': contentType },
  body,
})
export const asset = (contentType: string, body: string | Buffer): Route =>
  raw(contentType, Buffer.from(body))
export const html = (status: number, markup: string): Route => ({
  status,
  headers: { 'content-type': 'text/html' },
  body: Buffer.from(markup),
})

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

export function document(parts: {
  title: string | null
  canonical?: string | null
  robots?: string
  base?: string
  head?: string
  body: string
}): string {
  return [
    '<!doctype html><html lang="es"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    parts.base ? `<base href="${parts.base}">` : '',
    parts.title === null ? '' : `<title>${parts.title}</title>`,
    parts.canonical ? `<link rel="canonical" href="${escape(parts.canonical)}">` : '',
    parts.robots ? `<meta name="robots" content="${parts.robots}">` : '',
    parts.head ?? '',
    '</head><body>',
    parts.body,
    '</body></html>',
  ].join('\n')
}

export function routeOf(page: PageSpec): Route {
  const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }
  if (page.noindex === 'header') headers['x-robots-tag'] = 'noindex'
  if (page.canonical?.header) headers.link = `<${page.canonical.written}>; rel="canonical"`
  const written =
    page.canonical === undefined
      ? `${SITE}${page.path}`
      : page.canonical && !page.canonical.header
        ? page.canonical.written
        : null
  const body = [
    page.h1 === false ? '' : `<h1>Heading ${page.path}</h1>`,
    `<main><p>${words(page.path, 120)}</p>`,
    ...page.anchors.map(
      (anchor) =>
        `<p><a href="${escape(anchor.href)}"${anchor.nofollow ? ' rel="nofollow"' : ''}>link to ${escape(anchor.to)}</a></p>`,
    ),
    ...(page.images ?? []).map((src) => `<img src="${src}" alt="An image">`),
    ...(page.extra ?? []),
    '</main>',
  ].join('\n')
  const markup = document({
    title: page.title === null ? null : (page.titleMarkup ?? escape(page.title)),
    canonical: written,
    robots: page.noindex === 'meta' ? 'noindex, follow' : undefined,
    base: page.base,
    head: [
      page.head ?? '',
      ...(page.styles ?? []).map((href) => `<link rel="stylesheet" href="${href}">`),
      ...(page.scripts ?? []).map((src) => `<script src="${src}"></script>`),
    ].join(''),
    body,
  })
  return { status: 200, headers, body: Buffer.from(markup), compression: page.compression }
}

export interface UrlTruth {
  /** `null`: nothing answers there. */
  status: number | null
  redirect: string | null
  /** Set for a declared page that answers 200. */
  page?: PageSpec
}

export interface LabTruth {
  /** Every URL of the site a crawl must store, and nothing else of the site. */
  internal: Map<string, UrlTruth>
  external: Map<string, UrlTruth>
  /** The anchors of each page, as `<kind> <url>`, once each. */
  anchors: Map<string, string[]>
  /** URLs of the sitemap that are pages no other page links to. */
  orphans: string[]
  /** What the robots.txt rules rule out, by decoded path. */
  blocked: (url: string) => boolean
  noindex: string[]
}

const anchorKey = (anchor: Anchor) =>
  `${anchor.nofollow ? 'anchor-nofollow' : 'anchor'} ${anchor.to}`

/** What a crawl of the declared site must find, following only what the declaration says. */
export function truthOf(site: LabDeclaration): LabTruth {
  const pages = new Map(site.pages.map((page) => [`${SITE}${page.path}`, page]))

  function answer(url: string): UrlTruth {
    const { protocol, hostname, pathname, search } = new URL(url)
    const path = `${pathname}${search}`
    if (hostname !== HOST && hostname !== `www.${HOST}`) {
      return { status: hostname === EXTERNAL_HOST ? site.external(path) : null, redirect: null }
    }
    // The server sends every other form of the home address to this one.
    if (protocol !== 'https:' || hostname !== HOST) {
      return { status: 301, redirect: `${SITE}${path}` }
    }
    const route = site.routes.get(path)
    if (route?.redirect) return { status: route.status, redirect: route.redirect }
    const page = pages.get(url)
    if (page) return { status: 200, redirect: null, page }
    return { status: route?.status ?? 404, redirect: null }
  }

  function references(truth: UrlTruth): string[] {
    if (truth.redirect) return [truth.redirect]
    const page = truth.page
    if (!page) return []
    return [
      ...page.anchors.map((anchor) => anchor.to),
      ...(page.canonical ? [page.canonical.to] : []),
      ...[...(page.images ?? []), ...(page.scripts ?? []), ...(page.styles ?? [])].map(
        (path) => `${SITE}${path}`,
      ),
    ]
  }

  const internal = new Map<string, UrlTruth>()
  const external = new Map<string, UrlTruth>()
  const waiting = [
    // The home address in its four forms, the files a crawl always asks for, and the sitemaps.
    ...['https', 'http'].flatMap((scheme) =>
      [HOST, `www.${HOST}`].map((name) => `${scheme}://${name}/`),
    ),
    ...crawlFileRequests(HOST, DEFAULT_CRAWL_SETTINGS).map((request) => request.url),
    `${SITE}/sitemap-1.xml`,
    `${SITE}/sitemap-2.xml`,
    ...site.sitemap,
  ]
  while (waiting.length > 0) {
    const url = waiting.pop()!
    const { hostname } = new URL(url)
    const own = hostname === HOST || hostname === `www.${HOST}`
    const known = own ? internal : external
    if (known.has(url)) continue
    const truth = answer(url)
    known.set(url, truth)
    if (own) waiting.push(...references(truth))
  }

  const anchors = new Map<string, string[]>()
  const linked = new Set<string>()
  for (const [url, truth] of internal) {
    if (!truth.page) continue
    anchors.set(url, [...new Set(truth.page.anchors.map(anchorKey))].sort())
    for (const anchor of truth.page.anchors) if (anchor.to !== url) linked.add(anchor.to)
  }

  return {
    internal,
    external,
    anchors,
    orphans: site.sitemap.filter((url) => internal.get(url)?.page && !linked.has(url)).sort(),
    blocked: (url) => {
      const { origin, pathname } = new URL(url)
      // The robots.txt of every other form of the address answers a redirect, which the crawl
      // does not follow: of those URLs it claims nothing.
      if (origin !== SITE) return false
      const path = decodeURIComponent(pathname)
      return site.disallowed.some((rule) => path.startsWith(rule))
    },
    noindex: [...internal].flatMap(([url, truth]) => (truth.page?.noindex ? [url] : [])).sort(),
  }
}
