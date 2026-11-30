import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { deflateSync, gzipSync } from 'node:zlib'
import type { CrawlEngineOptions } from '../engine'
import { createHttpFetcher, FetchError } from '../fetcher'
import { routeOf, type LabDeclaration, type Route } from './declaration'

/**
 * The declared site over real sockets on this machine. The crawl asks for `https://example.com/…`;
 * its fetcher is the real one, sent to this server instead. Nothing else leaves: any other host
 * fails as a name that does not resolve.
 */
export async function serveLab(site: LabDeclaration) {
  const pages = new Map(site.pages.map((page) => [page.path, page]))
  const bodies = new Map<string, Route>()
  const visits = new Map<string, number>()
  const send = (path: string): { route: Route; slowMs?: number } => {
    const [, prefix, rest] = /^\/__(http|www|ext)(\/.*)$/.exec(path) ?? []
    if (prefix === 'ext') return { route: page(site.external(rest!), '<title>External</title>') }
    if (prefix) {
      return {
        route: {
          status: 301,
          headers: { location: `https://example.com${rest!}` },
          body: Buffer.alloc(0),
        },
      }
    }
    const spec = pages.get(path)
    const visit = (visits.get(path) ?? 0) + 1
    visits.set(path, visit)
    const failure = spec?.failsFirst
    if (failure && visit <= failure.times) {
      return { route: page(failure.status, `<a href="${failure.from}">from an error</a>`) }
    }
    let route = site.routes.get(path) ?? bodies.get(path)
    if (!route && spec) bodies.set(path, (route = routeOf(spec)))
    return { route: route ?? page(404, '<title>404</title>'), slowMs: spec?.slowMs }
  }

  const server = createServer((request, response) => {
    const { route, slowMs } = send(request.url ?? '/')
    const accepted = String(request.headers['accept-encoding'] ?? '')
    const compression =
      route.compression && accepted.includes(route.compression) ? route.compression : undefined
    const body = compression
      ? (compression === 'gzip' ? gzipSync : deflateSync)(route.body)
      : route.body
    const respond = () => {
      response.writeHead(route.status, {
        ...route.headers,
        ...(compression ? { 'content-encoding': compression } : {}),
        'content-length': String(body.length),
      })
      response.end(request.method === 'HEAD' ? undefined : body)
    }
    if (slowMs) setTimeout(respond, slowMs)
    else respond()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  /** The address on this server that stands for `url`, or `null` for one that leads nowhere. */
  function local(url: string): string | null {
    const { protocol, hostname, port, pathname, search } = new URL(url)
    if (port !== '') return null
    const path = `${pathname}${search}`
    if (hostname === 'example.com')
      return `${origin}${protocol === 'http:' ? '/__http' : ''}${path}`
    if (hostname === 'www.example.com') return `${origin}/__www${path}`
    if (hostname === 'ext.example.net') return `${origin}/__ext${path}`
    return null
  }

  const createFetcher: CrawlEngineOptions['createFetcher'] = (config) => {
    const real = createHttpFetcher({ ...config, allowPrivateNetworks: true })
    return {
      close: () => real.close(),
      async fetch(url, options) {
        const address = local(url)
        if (!address) throw new FetchError('ENOTFOUND', `${url} is not part of the lab`)
        return real.fetch(address, options)
      },
    }
  }

  return {
    createFetcher,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

const page = (status: number, markup: string): Route => ({
  status,
  headers: { 'content-type': 'text/html' },
  body: Buffer.from(markup),
})
