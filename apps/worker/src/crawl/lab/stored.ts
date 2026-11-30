import type { StoredTable } from '@seotools/db/test'

/** What a lab crawl stored, read from its tables: by URL, and as a dump two crawls can compare. */

type Row = Record<string, unknown>

const rowsOf = (tables: readonly StoredTable[], name: string): Row[] => {
  const found = tables.find((table) => table.table === name)
  if (!found) throw new Error(`No table ${name}`)
  return found.rows
}

export function storedCrawl(tables: readonly StoredTable[]) {
  const rows = (name: string) => rowsOf(tables, name)
  const [crawl, ...others] = rows('crawls')
  if (!crawl || others.length > 0) throw new Error('Expected one crawl')
  const urlRows = rows('crawl_urls')
  const byHash = new Map(urlRows.map((row) => [row.url_hash, String(row.url)]))
  const bySeq = new Map(urlRows.map((row) => [row.seq, String(row.url)]))
  const urls = new Map(urlRows.map((row) => [String(row.url), row]))
  const finding = (row: Row) => ({ url: byHash.get(row.url_hash)!, issue: String(row.issue) })
  const issues = rows('crawl_url_issues').map(finding)
  return {
    crawl,
    urls,
    links: rows('crawl_url_links').map((row) => ({
      source: bySeq.get(row.source)!,
      target: bySeq.get(row.target)!,
      kind: String(row.kind),
      rendered: row.rendered === 1,
    })),
    issues,
    accepted: rows('crawl_url_accepted_issues').map(finding),
    renders: rows('crawl_url_renders').map((row) => ({
      url: byHash.get(row.url_hash)!,
      status: String(row.status),
      truncated: Boolean(row.truncated),
      data: JSON.parse(String(row.data)) as Row,
    })),
    /** The URLs with a pending finding. */
    withIssue: (issue: string) =>
      issues
        .filter((found) => found.issue === issue)
        .map((found) => found.url)
        .sort(),
    data: (url: string) => JSON.parse(String(urls.get(url)?.data ?? 'null')) as Row | null,
    snapshot: () => JSON.parse(String(crawl.audit_snapshot)) as { unobserved?: string[] },
  }
}

/**
 * Columns that say when, how long, or which row of this database: never what was found. `seq` and
 * `found_from` number the URLs in the order they were found, which is the order the answers came
 * in. Every other column of every table of a crawl is compared, new ones included.
 */
const VOLATILE_COLUMNS: Record<string, readonly string[]> = {
  crawls: [
    'id',
    'domain_id',
    'job_id',
    'active_key',
    'ref',
    'created_at',
    'started_at',
    'finished_at',
    'retry_after_until',
    'browser_wait_ms',
    // Which analysis wrote the findings: new with every one, whatever it found.
    'analysis_token',
    // How fast the answers and captures were.
    'capacity_metrics',
  ],
  crawl_urls: ['response_time_ms', 'fetched_at', 'seq', 'found_from'],
}

/** The same inside the JSON columns, by exact path (`*`: every item of an array). */
const VOLATILE_PATHS: Record<string, readonly string[]> = {
  'crawls.audit_snapshot': [
    'rules.*.id',
    'rules.*.domainId',
    'rules.*.createdAt',
    'rules.*.updatedAt',
  ],
  // The one setting two crawls of a comparison differ in on purpose.
  'crawls.discovery_settings': ['concurrency'],
  'crawl_urls.data': ['facts.servedAt', 'firstRequestFailure.at'],
  'crawl_answer_pairs.detail': ['original.at', 'repeat.at'],
}

function drop(value: unknown, [key, ...rest]: string[]): void {
  if (typeof value !== 'object' || value === null || key === undefined) return
  if (key === '*') {
    for (const item of Object.values(value)) drop(item, rest)
  } else if (rest.length === 0) delete (value as Row)[key]
  else drop((value as Row)[key], rest)
}

/** JSON with the keys of every object in order. Arrays keep theirs: their order is compared. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  )

function parsed(value: unknown): unknown {
  if (typeof value !== 'string' || !/^[[{]/.test(value)) return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

/**
 * Every row of every table of the crawl, with URLs in place of their numbers and hashes, in an
 * order that depends on nothing but what the rows say.
 */
export function canonicalDump(tables: readonly StoredTable[]): Record<string, string[]> {
  const stored = storedCrawl(tables)
  const urlRows = rowsOf(tables, 'crawl_urls')
  const byHash = new Map(urlRows.map((row) => [row.url_hash, row.url]))
  const bySeq = new Map(urlRows.map((row) => [row.seq, row.url]))
  // Each database numbers its own audit rules.
  const rules = rowsOf(tables, 'audit_rules').map(
    (row) => [String(row.id), `rule ${String(row.dimension)} ${String(row.selector)}`] as const,
  )
  const named = (text: string) => rules.reduce((out, [id, name]) => out.replaceAll(id, name), text)

  const ofACrawl = tables.filter(
    ({ table, rows }) =>
      table === 'crawls' ||
      rows.some((row) => 'crawl_id' in row || 'crawl_ref' in row || 'base_ref' in row),
  )
  return Object.fromEntries(
    ofACrawl.map(({ table, rows }) => [
      table,
      rows
        .map((row) => {
          const out: Row = {}
          for (const [column, value] of Object.entries(row)) {
            if (VOLATILE_COLUMNS[table]?.includes(column)) continue
            if (column === 'crawl_id' || column === 'crawl_ref') {
              if (value !== stored.crawl.id && value !== stored.crawl.ref) {
                throw new Error(`${table} holds a row of another crawl`)
              }
              continue
            }
            if (table === 'crawl_url_links' && (column === 'source' || column === 'target')) {
              out[column] = bySeq.get(value)
              continue
            }
            const content = parsed(value)
            for (const path of VOLATILE_PATHS[`${table}.${column}`] ?? []) {
              drop(content, path.split('.'))
            }
            out[column] =
              column.endsWith('_hash') || column === 'accepted_by'
                ? (byHash.get(content) ?? content)
                : content
          }
          return named(stable(out))
        })
        .sort(),
    ]),
  )
}
