import type { LabTruth } from './declaration'
import type { storedCrawl } from './stored'

/**
 * What a stored crawl says differently from the truth, one line each, so that a failure names the
 * URLs. Shared by the HTML and the rendered crawls.
 */
type Stored = ReturnType<typeof storedCrawl>

const differs = (url: string, what: string, got: unknown, want: unknown) =>
  `${url} ${what}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`

export function answerMismatches(stored: Stored, truth: LabTruth): string[] {
  return [...truth.internal, ...truth.external].flatMap(([url, expected]) => {
    const row = stored.urls.get(url)
    if (!row) return [`${url} is not stored`]
    return [
      ...(row.status_code === expected.status
        ? []
        : [differs(url, 'status', row.status_code, expected.status)]),
      ...(row.redirect_to === expected.redirect
        ? []
        : [differs(url, 'redirect', row.redirect_to, expected.redirect)]),
    ]
  })
}

export function titleMismatches(stored: Stored, truth: LabTruth): string[] {
  return [...truth.internal].flatMap(([url, { page }]) => {
    if (!page) return []
    const title = stored.urls.get(url)?.title
    return title === page.title ? [] : [differs(url, 'title', title, page.title)]
  })
}

export function canonicalMismatches(stored: Stored, truth: LabTruth): string[] {
  return [...truth.internal].flatMap(([url, { page }]) => {
    if (!page) return []
    const expected = page.canonical === undefined ? url : (page.canonical?.to ?? null)
    const canonical = stored.urls.get(url)?.canonical
    return canonical === expected ? [] : [differs(url, 'canonical', canonical, expected)]
  })
}

/** The URLs whose robots meta or `X-Robots-Tag` says `noindex`. */
export const noindexObserved = (stored: Stored): string[] =>
  [...stored.urls]
    .filter(([, row]) => /noindex/.test(`${String(row.meta_robots)} ${String(row.x_robots_tag)}`))
    .map(([url]) => url)
    .sort()

/** Anchors missing or not declared, page by page, over every stored URL. */
export function anchorMismatches(stored: Stored, truth: LabTruth): string[] {
  const found = new Map<string, string[]>()
  for (const link of stored.links) {
    if (link.kind !== 'anchor' && link.kind !== 'anchor-nofollow') continue
    const list = found.get(link.source) ?? []
    list.push(`${link.kind} ${link.target}`)
    found.set(link.source, list)
  }
  return [...stored.urls.keys()].sort().flatMap((url) => {
    const got = (found.get(url) ?? []).sort()
    const want = truth.anchors.get(url) ?? []
    const missing = want.filter((anchor) => !got.includes(anchor))
    const extra = got.filter((anchor) => !want.includes(anchor))
    return missing.length === 0 && extra.length === 0 && got.length === want.length
      ? []
      : [`${url} missing [${missing.join(', ')}] extra [${extra.join(', ')}]`]
  })
}
