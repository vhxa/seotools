import { DEFAULT_CRAWL_SETTINGS } from '@seotools/core'
import {
  asset,
  document,
  html,
  raw,
  redirect,
  type Anchor,
  type LabDeclaration,
  type PageSpec,
  type Route,
} from './declaration'

/**
 * The reliability lab's site. Everything a crawl of it must find is declared here once; the markup
 * the server sends and the truth the lab asserts (`truthOf`) both come from these declarations.
 */

export const SITE = 'https://example.com'
export const HOST = 'example.com'
export const EXTERNAL = 'https://ext.example.net'

const SECTIONS = 6
const ITEMS = 36
/** The last items of each section are only in the sitemap. */
const ORPHANS_PER_SECTION = 2
const BLOCKED_SECTION = SECTIONS - 1

export const DISALLOWED = [`/s${BLOCKED_SECTION}/`, '/búsqueda']

/** Deterministic, so that every run serves the same bytes. */
function randomFrom(seed: number) {
  let state = seed >>> 0
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state >>> 8) % below
  }
}

const url = (path: string) => `${SITE}${path}`
const itemPath = (s: number, i: number) => `/s${s}/p${i}`
const isOrphan = (i: number) => i >= ITEMS - ORPHANS_PER_SECTION
const link = (path: string, href = path): Anchor => ({ href, to: url(path) })

/** The ways a page writes a link to another path of the site. */
const HREF_STYLES: ((from: string, to: string) => string)[] = [
  (_from, to) => url(to),
  (_from, to) => to,
  (_from, to) => `${to}#section-2`,
  (_from, to) => `HTTPS://EXAMPLE.COM${to}`,
  (_from, to) => `//example.com${to}`,
  (from, to) => '../'.repeat(from.split('/').length - 2) + to.slice(1),
  (from, to) => {
    const directory = from.slice(0, from.lastIndexOf('/') + 1)
    return to.startsWith(directory) ? `./${to.slice(directory.length)}` : to
  },
  (_from, to) => `  ${to}  `,
]

interface ItemKind {
  title?: string | null
  titleMarkup?: string
  noindex?: PageSpec['noindex']
  canonical?: PageSpec['canonical']
  compression?: Route['compression']
}

/** What sets some items apart. */
function itemKind(s: number, i: number): ItemKind {
  const key = `${s}/${i}`
  const own: ItemKind = {}
  if (key === '1/5' || key === '1/6') own.title = 'Título duplicado'
  if (key === '2/7') own.title = null
  if (key === '2/8') own.title = 'Un título muy largo '.repeat(12).trim()
  if (key === '3/3') {
    own.title = 'Título con espacios'
    own.titleMarkup = '\n   Título   con\n espacios   '
  }
  if (s === 4 && i < 6) own.noindex = 'meta'
  if (s === 3 && i >= 6 && i < 12) own.noindex = 'header'
  const canonicalTo = url(itemPath(2, 0))
  if (s === 2 && i >= 1 && i < 5) own.canonical = { to: canonicalTo, written: canonicalTo }
  if (key === '2/10') own.canonical = { to: canonicalTo, written: 'p0' }
  if (key === '2/11') own.canonical = { to: canonicalTo, written: canonicalTo, header: true }
  if (s === 1 && i < 12) own.compression = 'gzip'
  if (s === 1 && i >= 12 && i < 18) own.compression = 'deflate'
  return own
}

/** Edge cases of how an `href` is written: each line with the link it is, or `null` for none. */
const EDGE_LINES: [markup: string, to: string | null, nofollow?: true][] = [
  ['<a href="/s0/p1?x=1&amp;y=2">amp</a>', url('/s0/p1?x=1&y=2')],
  ['<a href="?page=2">query only</a>', url('/edge?page=2')],
  // An empty address and a bare fragment name no other place: the crawl keeps no link of them.
  ['<a href="">empty</a>', null],
  ['<a href="#top">fragment</a>', null],
  ['<a href="/path with space">space</a>', url('/path%20with%20space')],
  ['<A HREF="/s0/p2">upper</A>', url('/s0/p2')],
  ['<a href=/s0/p3>unquoted</a>', url('/s0/p3')],
  ['<noscript><a href="/s0/p4">noscript</a></noscript>', url('/s0/p4')],
  ['<a href="\\s0\\p5">backslash</a>', url('/s0/p5')],
  ['<a href="/s0/&#9;p6">tab entity</a>', url('/s0/p6')],
  ['<a href="https://example.com:443/s0/p7">default port</a>', url('/s0/p7')],
  ['<map name="m"><area href="/s0/p8" alt="area"></map>', url('/s0/p8')],
  ['<a href="/s0/p9" rel="nofollow ugc">nofollow ugc</a>', url('/s0/p9'), true],
  ['<a href="https://example.com/s0/p10" rel="NOFOLLOW">upper rel</a>', url('/s0/p10'), true],
  ['<a>no href</a>', null],
  // An SVG anchor is a link a browser follows.
  ['<svg><a href="/s0/p11"><text>svg</text></a></svg>', url('/s0/p11')],
  // With a final dot it is written as another host, and kept as one.
  ['<a href="https://example.com./s0/p13">trailing dot</a>', 'https://example.com./s0/p13'],
  // What a template holds is not part of the document: no link.
  ['<template><a href="/templated/edge">template</a></template>', null],
]

export function labSite(): LabDeclaration {
  const random = randomFrom(20261130)
  const pages: PageSpec[] = []
  const routes = new Map<string, Route>()
  /** Addresses written where they are not links: none may be in a crawl. */
  const mustNotFind: string[] = [url('/templated/edge')]

  const items: [number, number][] = []
  for (let s = 0; s < SECTIONS; s++) for (let i = 0; i < ITEMS; i++) items.push([s, i])
  const linked = items.filter(([, i]) => !isOrphan(i))
  const orphans = items.filter(([, i]) => isOrphan(i)).map(([s, i]) => url(itemPath(s, i)))

  for (const [s, i] of items) {
    const path = itemPath(s, i)
    const kind = itemKind(s, i)
    const title =
      kind.title === undefined ? `Página ${s}-${i} & más — “citas” en la sección ${s}` : kind.title
    const anchors: Anchor[] = [link(`/s${s}/`)]
    const images: string[] = []
    const extra: string[] = []
    if (!isOrphan(i)) {
      const styled = (to: string, style: number) => link(to, HREF_STYLES[style]!(path, to))
      if (!isOrphan(i + 1) && i + 1 < ITEMS) {
        anchors.push(styled(itemPath(s, i + 1), (s * 7 + i) % HREF_STYLES.length))
      }
      for (let n = 0; n < 3; n++) {
        const [toS, toI] = linked[random(linked.length)]!
        anchors.push(styled(itemPath(toS, toI), random(HREF_STYLES.length)))
      }
      if (i % 17 === 0) anchors.push(link(`/missing/${s * 1000 + i}`))
      if (i % 11 === 0) anchors.push(link(`/old/${s}`))
      if (i % 13 === 0) {
        const ok = `${EXTERNAL}/ok/${s}`
        const broken = `${EXTERNAL}/broken/${s}`
        anchors.push({ href: ok, to: ok }, { href: broken, to: broken, nofollow: true })
      }
      if (i % 19 === 0) {
        const plain = `http://example.com${itemPath(s, (i + 3) % (ITEMS - ORPHANS_PER_SECTION))}`
        anchors.push({ href: plain, to: plain })
      }
      if (i % 23 === 0) {
        const www = 'https://www.example.com/s0/p1'
        anchors.push({ href: www, to: www })
      }
      if (i === 2) {
        for (const where of ['commented', 'inscript', 'templated']) {
          mustNotFind.push(url(`/${where}/${s}`))
        }
        extra.push(
          `<!-- <a href="/commented/${s}">x</a> -->`,
          `<script>var u = "<a href=\\"/inscript/${s}\\">";</script>`,
          `<template><a href="/templated/${s}">x</a></template>`,
        )
      }
      if (i === 4) images.push(`/img/${s}.png`, `/img/missing-${s}.png`)
    }
    pages.push({
      path,
      title,
      titleMarkup: kind.titleMarkup,
      anchors,
      images,
      extra,
      noindex: kind.noindex,
      canonical: kind.canonical,
      compression: kind.compression,
      h1: !(s === 2 && i === 9),
    })
  }

  for (let s = 0; s < SECTIONS; s++) {
    pages.push({
      path: `/s${s}/`,
      title: `Sección ${s}`,
      anchors: [
        ...linked.filter(([of]) => of === s).map(([, i]) => link(itemPath(s, i), `p${i}`)),
        link('/'),
      ],
    })
    routes.set(`/old/${s}`, redirect(301, url(itemPath(s, 5)), itemPath(s, 5)))
    routes.set(`/img/${s}.png`, asset('image/png', '\x89PNG\r\n\x1a\n'))
  }

  const DEPTH = 8
  for (let n = 1; n <= DEPTH; n++) {
    pages.push({
      path: `/deep/${n}`,
      title: `Profundidad ${n}`,
      anchors: n < DEPTH ? [link(`/deep/${n + 1}`)] : [],
    })
  }

  // A raw non-ASCII address and its encoded form are one URL.
  pages.push({ path: '/caf%C3%A9', title: 'Café', anchors: [link('/caf%C3%A9', '/café')] })
  // `<base href>`: relative addresses resolve against it, not against the page.
  pages.push({
    path: '/base/page',
    title: 'Base',
    base: '/other/',
    anchors: [link('/other/target', 'target')],
  })
  pages.push({ path: '/other/target', title: 'Base target', anchors: [] })
  // The order of the parameters makes two URLs.
  pages.push({ path: '/search?q=a&b=1', title: 'Búsqueda q, b', anchors: [] })
  pages.push({ path: '/search?b=1&q=a', title: 'Búsqueda b, q', anchors: [] })
  // robots.txt rules it out with a pattern written with an accent; the crawl still requests it.
  pages.push({ path: '/b%C3%BAsqueda/resultados', title: 'Resultados', anchors: [] })
  pages.push({
    path: '/refresh',
    title: 'Refresh',
    anchors: [],
    head: '<meta http-equiv="refresh" content="0;url=/s0/p1">',
  })

  // A hub that fails every try of the main pass and answers the second pass: its children are
  // only linked from it, and must not become orphans.
  const hubChildren = [0, 1, 2, 3, 4].map((n) => `/hubchild/${n}`)
  const hubFailures = DEFAULT_CRAWL_SETTINGS.maxRetries + 1
  for (const [n, path] of hubChildren.entries()) {
    pages.push({ path, title: `Hijo del hub ${n}`, anchors: [link('/')] })
  }
  pages.push({
    path: '/hub',
    title: 'Hub con fallo transitorio',
    anchors: hubChildren.map((path) => link(path)),
    failsFirst: { times: hubFailures, status: 502, from: '/from-error-hub' },
  })
  // Fails once and recovers on the first retry.
  pages.push({
    path: '/flaky',
    title: 'Flaky',
    anchors: [link('/s0/p0')],
    failsFirst: { times: 1, status: 503, from: '/from-error-flaky' },
  })
  mustNotFind.push(url('/from-error'), url('/from-error-hub'), url('/from-error-flaky'))

  // Bounded evidence: two pages of one breadth level, the first of them slow, each linking its
  // own broken addresses, and a page below them that links them all. Which are found first
  // depends on how many requests run at once; what the findings say must not.
  const broken = (from: string) => Array.from({ length: 8 }, (_, n) => `${from}-${n}`)
  const slow = broken('slow')
  const fast = broken('fast')
  for (const [path, names, slowMs] of [
    ['/order/slow', slow, 60],
    ['/order/fast', fast, 0],
  ] as const) {
    pages.push({
      path,
      title: `Orden ${path}`,
      slowMs,
      anchors: names.map((name) => link(`/order/missing/${name}`)),
      images: names.map((name) => `/order/missing/${name}.png`),
    })
  }
  pages.push({ path: '/order/gate', title: 'Orden puerta', anchors: [link('/order/all')] })
  pages.push({
    path: '/order/all',
    title: 'Orden todo',
    anchors: [...slow, ...fast].map((name) => link(`/order/missing/${name}`)),
    images: [...slow, ...fast].map((name) => `/order/missing/${name}.png`),
  })

  routes.set(
    '/edge',
    raw(
      'text/html; charset=utf-8',
      Buffer.from(
        document({
          title: 'Casos raros de enlaces',
          canonical: url('/edge'),
          body: `<h1>Edge</h1>\n${EDGE_LINES.map(([markup]) => markup).join('\n')}`,
        }),
      ),
    ),
  )
  const edge: PageSpec = {
    path: '/edge',
    title: 'Casos raros de enlaces',
    anchors: EDGE_LINES.flatMap(([, to, nofollow]) =>
      to === null ? [] : [{ href: to, to, nofollow }],
    ),
  }

  // Charsets: how the bytes are encoded, and how that is declared.
  const charsetPages: [PageSpec, Route][] = [
    charsetPage('/charset/latin1', 'Café con leñe Ñandú', 'iso-8859-1', {
      contentType: 'text/html; charset=iso-8859-1',
      anchors: [link('/s0/p0')],
    }),
    charsetPage('/charset/meta-latin1', 'Año de la cigüeña', 'iso-8859-1', {
      contentType: 'text/html',
      meta: '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">',
    }),
    charsetPage('/charset/cp1252', '“Comillas” – guion €', 'windows-1252', {
      contentType: 'text/html',
      meta: '<meta charset="windows-1252">',
    }),
    charsetPage('/charset/sjis', '日本語のタイトル', 'shift_jis', {
      contentType: 'text/html',
      meta: '<meta charset="shift_jis">',
    }),
    // The byte order mark wins over a header that says something else, as in a browser.
    charsetPage('/charset/bom', 'Con BOM ñ', 'utf-8', {
      contentType: 'text/html; charset=windows-1252',
      bom: true,
    }),
  ]
  for (const [spec, route] of charsetPages) routes.set(spec.path, route)

  const homePaths = [
    ...Array.from({ length: SECTIONS }, (_, s) => `/s${s}/`),
    '/deep/1',
    '/base/page',
    ...charsetPages.map(([spec]) => spec.path),
    '/chain/a',
    '/loop/a',
    '/gone',
    '/err500',
    '/flaky',
    '/refresh',
    '/s1',
    '/files/doc.pdf',
    '/search?q=a&b=1',
    '/search?b=1&q=a',
    '/edge',
    '/hub',
    // In this order, next to each other in the queue.
    '/order/slow',
    '/order/fast',
    '/order/gate',
  ]
  pages.push({
    path: '/',
    title: 'Inicio',
    anchors: [
      ...homePaths.map((path) => link(path)),
      link('/caf%C3%A9'),
      link('/b%C3%BAsqueda/resultados', '/búsqueda/resultados'),
    ],
    scripts: ['/assets/app.js'],
    styles: ['/assets/site.css'],
    extra: ['mailto:a@example.com', 'javascript:void(0)', 'tel:+34000'].map(
      (href) => `<a href="${href}">not a page</a>`,
    ),
  })

  routes.set('/chain/a', redirect(301, url('/chain/b'), '/chain/b'))
  routes.set('/chain/b', redirect(302, url('/s0/p0'), '/s0/p0'))
  routes.set('/loop/a', redirect(301, url('/loop/b'), '/loop/b'))
  routes.set('/loop/b', redirect(301, url('/loop/a'), '/loop/a'))
  routes.set('/s1', redirect(301, url('/s1/'), '/s1/'))
  routes.set('/gone', html(410, '<title>Gone</title>'))
  routes.set('/err500', html(500, '<title>Error</title><a href="/from-error">x</a>'))
  routes.set('/assets/site.css', asset('text/css', 'body{color:#111}'))
  routes.set('/assets/app.js', asset('application/javascript', 'console.log(1)'))
  routes.set('/files/doc.pdf', asset('application/pdf', '%PDF-1.4\n%fake\n'))

  const sitemap = [
    url('/'),
    ...hubChildren.map(url),
    ...orphans,
    ...linked.slice(0, 10).map(([s, i]) => url(itemPath(s, i))),
    url('/missing/sitemap'),
    url('/old/3'),
  ]
  const robots = [
    'User-agent: *',
    ...DISALLOWED.map((path) => `Disallow: ${path}`),
    '',
    `Sitemap: ${url('/sitemap_index.xml')}`,
    '',
  ].join('\n')
  routes.set('/robots.txt', asset('text/plain; charset=utf-8', Buffer.from(robots, 'utf8')))
  addSitemaps(routes, sitemap)

  return {
    pages: [...pages, ...charsetPages.map(([spec]) => spec), edge],
    routes,
    external: (path) => (path.startsWith('/ok/') ? 200 : 404),
    sitemap,
    mustNotFind,
    disallowed: DISALLOWED,
  }
}

/** Two sitemaps under an index. */
function addSitemaps(routes: Map<string, Route>, addresses: readonly string[]) {
  const xml = (body: string) =>
    asset('application/xml', `<?xml version="1.0" encoding="UTF-8"?>\n${body}`)
  const namespace = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
  const half = Math.ceil(addresses.length / 2)
  for (const [n, part] of [addresses.slice(0, half), addresses.slice(half)].entries()) {
    routes.set(
      `/sitemap-${n + 1}.xml`,
      xml(
        `<urlset ${namespace}>${part
          .map((address) => `<url><loc>${address.replaceAll('&', '&amp;')}</loc></url>`)
          .join('')}</urlset>`,
      ),
    )
  }
  routes.set(
    '/sitemap_index.xml',
    xml(
      `<sitemapindex ${namespace}>${[1, 2]
        .map((n) => `<sitemap><loc>${url(`/sitemap-${n}.xml`)}</loc></sitemap>`)
        .join('')}</sitemapindex>`,
    ),
  )
}

type LabCharset = 'utf-8' | 'iso-8859-1' | 'windows-1252' | 'shift_jis'

/**
 * The bytes of the non-ASCII characters of these pages in charsets Node cannot write. Written
 * out, from the charsets' own tables, so that the truth never rests on the decoder under test.
 */
const CHARSET_BYTES: Partial<Record<LabCharset, Record<string, number[]>>> = {
  'windows-1252': { '“': [0x93], '”': [0x94], '–': [0x96], '€': [0x80] },
  shift_jis: {
    日: [0x93, 0xfa],
    本: [0x96, 0x7b],
    語: [0x8c, 0xea],
    の: [0x82, 0xcc],
    タ: [0x83, 0x5e],
    イ: [0x83, 0x43],
    ト: [0x83, 0x67],
    ル: [0x83, 0x8b],
  },
}

function encode(text: string, charset: LabCharset): Buffer {
  if (charset === 'utf-8') return Buffer.from(text, 'utf8')
  return Buffer.from(
    [...text].flatMap((character) => {
      const code = character.codePointAt(0)!
      if (code < 0x80 || (charset === 'iso-8859-1' && code <= 0xff)) return [code]
      const bytes = CHARSET_BYTES[charset]?.[character]
      if (!bytes) throw new Error(`No ${charset} bytes for ${character}`)
      return bytes
    }),
  )
}

function charsetPage(
  path: string,
  title: string,
  charset: LabCharset,
  options: { contentType: string; meta?: string; bom?: boolean; anchors?: Anchor[] },
): [PageSpec, Route] {
  const anchors = options.anchors ?? []
  const markup = `<!doctype html><html lang="es"><head>${options.meta ?? ''}<title>${title}</title></head><body><h1>x</h1>${anchors
    .map((anchor) => `<a href="${anchor.href}">a</a>`)
    .join('')}</body></html>`
  const bytes = encode(markup, charset)
  return [
    { path, title, anchors, canonical: null },
    raw(
      options.contentType,
      options.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]) : bytes,
    ),
  ]
}

/**
 * One page past the body limit, apart from the main site: it makes what the links of the whole
 * site do not show unknown. It links one page before the limit and one after it, both only in the
 * sitemap otherwise.
 */
export function overLimitSite(bodyLimit: number): LabDeclaration {
  const routes = new Map<string, Route>()
  const filler = `<p>${'x'.repeat(1000)}</p>\n`.repeat(Math.ceil((bodyLimit * 1.05) / 1008))
  routes.set(
    '/big',
    raw(
      'text/html; charset=utf-8',
      Buffer.from(
        `<!doctype html><html><head><title>Grande</title></head><body><h1>x</h1>` +
          `<a href="/early">early</a>${filler}<a href="/only-from-big">late</a></body></html>`,
      ),
    ),
  )
  const sitemap = [url('/'), url('/early'), url('/only-from-big')]
  addSitemaps(routes, sitemap)
  routes.set('/robots.txt', asset('text/plain', `Sitemap: ${url('/sitemap_index.xml')}\n`))
  return {
    pages: [
      { path: '/', title: 'Inicio', anchors: [link('/big')] },
      // What the crawl can read of the cut page.
      { path: '/big', title: 'Grande', anchors: [link('/early')], canonical: null },
      { path: '/early', title: 'Before the limit', anchors: [link('/')] },
      { path: '/only-from-big', title: 'After the limit', anchors: [link('/')] },
    ],
    routes,
    external: () => 404,
    sitemap,
    mustNotFind: [],
    disallowed: [],
  }
}
