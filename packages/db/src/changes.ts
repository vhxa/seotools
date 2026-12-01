import {
  PAGE_ISSUES,
  byAge,
  assessPair,
  compareIssueSeverity,
  evidenceOf,
  findingChangesBetween,
  indexTraces,
  isBrowsableStatus,
  isPageIssueId,
  type CompareView,
  type FindingChange,
  type PageIssueId,
  type PairNoteName,
  type UnknownReason,
  keepsUrlHistory,
  buildIdentity,
  type BuildInfo,
} from '@seotools/core'
import { EXPLANATION_VERSION } from '@seotools/core/crawl/comparison-reasons'
import { EXTRACTION_VERSION } from '@seotools/core/crawl/extraction'
import { ISSUE_CATALOG_VERSION } from '@seotools/core/crawl/issues'
import { createHash } from 'node:crypto'
import type { Crawl, Database } from './types'

/** URLs read from the database at a time. */
const BATCH = 200
/** Of one kind of change in one view, the most URLs classified. Beyond it the numbers are "at least". */
export const MAX_CLASSIFIED_URLS = 10_000
/** How many of the domain's newest crawls are read to find the one to compare with, and the history. */
const HISTORY_CRAWLS = 100
const VIEWS: CompareView[] = ['pages', 'other']
/** Samples of URLs kept per issue. */
const SAMPLES = 3

export interface FindingTally {
  issue: PageIssueId
  /** URLs with the finding. */
  count: number
  fresh: number
  back: number
  samples: string[]
}

/**
 * How one issue changed between two crawls, counting URLs, in the words of the comparison:
 * `fresh` (new), `back` (reappeared) and `resolved`, and `unverified` for the URLs whose findings
 * differ without the evidence saying why (a different catalog, audit configuration or a crawl cut at
 * its limit), with the reasons. Accepted, excluded and now-audited changes are in none of them.
 */
export interface IssueChangeTally {
  fresh: number
  back: number
  resolved: number
  unverified: number
  reasons: UnknownReason[]
}

export interface CrawlComparison {
  /** What the crawl is compared with. `null`: there is nothing to compare it with. */
  base: Crawl | null
  /** `first`: no earlier crawl with results. `no-base`: some, but none that completed and kept its results. */
  state: 'first' | 'no-base' | 'compared'
  urls: {
    /** Not counting `configuration`, once the pair is explained (`explained`). */
    added: number
    missing: number
    /** In one crawl only because of the user's settings (merged, split, paths, mode…). */
    configuration: number
    status: number
    title: number
    canonical: number
    gained: number
    lost: number
    robots: number
  }
  /** `null`: they cannot be compared on findings. */
  findings: {
    fresh: number
    back: number
    resolved: number
    unverified: number
    accepted: number
    excluded: number
    audited: number
  } | null
  /** Findings of high importance that are new or back, worst first. Empty unless `findings`. */
  important: FindingTally[]
  /** What changed per issue, for every issue with a change. Empty unless `findings`. */
  byIssue: Map<string, IssueChangeTally>
  notes: PairNoteName[]
  /** Some change was counted only up to `MAX_CLASSIFIED_URLS`. */
  cut: boolean
  /**
   * Why each URL is in one crawl only was worked out (`explainPair`): `added` and `missing` leave
   * out what the user's settings explain. `false`: they count everything, and must not be reported
   * as URLs that appeared or were not seen.
   */
  explained: boolean
}

const tallyOf = (byIssue: Map<string, IssueChangeTally>, issue: string): IssueChangeTally => {
  const found = byIssue.get(issue)
  if (found) return found
  const created: IssueChangeTally = { fresh: 0, back: 0, resolved: 0, unverified: 0, reasons: [] }
  byIssue.set(issue, created)
  return created
}

const EMPTY_URLS = {
  added: 0,
  missing: 0,
  configuration: 0,
  status: 0,
  title: 0,
  canonical: 0,
  robots: 0,
  gained: 0,
  lost: 0,
}

/**
 * The crawls a comparison with `target` reads: the domain's browsable full crawls up to it, oldest
 * first, and its base: the latest earlier crawl that completed and still has its results (`null`:
 * none). The pair a finished crawl is explained against (`explainPair`) and its alerts compare.
 */
export async function comparisonHistory(
  db: Pick<Database, 'crawls'>,
  target: Crawl,
): Promise<{ history: Crawl[]; earlier: Crawl[]; base: Crawl | null }> {
  const found = await db.crawls.list(target.domainId, { type: 'full', limit: HISTORY_CRAWLS })
  const history = found
    .filter((crawl) => isBrowsableStatus(crawl.status) && byAge(crawl, target) <= 0)
    .sort(byAge)
  if (!history.some((crawl) => crawl.id === target.id)) history.push(target)
  const earlier = history.filter((crawl) => byAge(crawl, target) < 0)
  const base =
    [...earlier].reverse().find((crawl) => crawl.status === 'completed' && !crawl.pruned) ?? null
  return { history, earlier, base }
}

/** The crawl `target` is compared with, if any (see `comparisonHistory`). */
export async function comparisonBaseOf(
  db: Pick<Database, 'crawls'>,
  target: Crawl,
): Promise<Crawl | null> {
  return (await comparisonHistory(db, target)).base
}

/**
 * What changed between a finished full crawl and the one before it, in the words of
 * `@seotools/core/crawl/compare`, which is the only place that names a change: a finding is new,
 * back, resolved or unverified exactly as the comparison page says. The one before is the latest
 * earlier crawl that completed and still has its results. Reads what the crawls stored; nothing is
 * requested.
 *
 * A change that only exists because the audit rules or the checks changed is `unverified` there, and
 * so is never counted as new or resolved here, and never reaches `important`.
 */
export async function compareWithPrevious(input: ComparisonInput): Promise<CrawlComparison> {
  return (await compareCrawls(input)).result
}

interface ComparisonInput {
  db: Pick<Database, 'crawls'>
  target: Crawl
  signal?: AbortSignal
  /** Web summaries need exact counts; alerts may cap classification work. */
  exact?: boolean
  /**
   * `false`: only the URL totals (one aggregate query per view), without classifying the findings
   * of every changed URL; `findings` stays `null`. For pages that show no per-issue change.
   */
  findings?: boolean
}

/** `compareWithPrevious`, and the length of its longest list of changed URLs (`longest`). */
async function compareCrawls(
  input: ComparisonInput,
): Promise<{ result: CrawlComparison; longest: number }> {
  const { db, target, signal } = input
  let longest = 0
  const maximum = input.exact ? Number.POSITIVE_INFINITY : MAX_CLASSIFIED_URLS
  const { history, earlier, base } = await comparisonHistory(db, target)
  const result: CrawlComparison = {
    base: null,
    state: 'first',
    urls: EMPTY_URLS,
    findings: null,
    important: [],
    byIssue: new Map(),
    notes: [],
    cut: false,
    explained: false,
  }
  if (earlier.length === 0) return { result, longest }
  if (!base) return { result: { ...result, state: 'no-base' }, longest }
  const assessment = assessPair(base, target)
  if (!assessment.urls) return { result: { ...result, state: 'no-base' }, longest }
  result.base = base
  result.state = 'compared'
  result.notes = assessment.notes.map((note) => note.code satisfies PairNoteName)
  const ids = { domainId: target.domainId, baseId: base.id, targetId: target.id }

  let explained = true
  for (const view of VIEWS) {
    const counts = await db.crawls.compareCounts({ ...ids, view })
    if (!counts) continue
    explained &&= counts.explained
    result.urls = {
      configuration: result.urls.configuration + counts.configuration,
      gained: result.urls.gained + counts.gained,
      lost: result.urls.lost + counts.lost,
      added: result.urls.added + counts.added,
      missing: result.urls.missing + counts.missing,
      status: result.urls.status + counts.status,
      title: result.urls.title + counts.title,
      canonical: result.urls.canonical + counts.canonical,
      robots: result.urls.robots + counts.robots,
    }
  }
  result.explained = explained
  if (!assessment.findings || input.findings === false) return { result, longest }

  const totals = {
    fresh: 0,
    back: 0,
    resolved: 0,
    unverified: 0,
    accepted: 0,
    excluded: 0,
    audited: 0,
  }
  const important = new Map<PageIssueId, FindingTally>()
  const crawlIds = history.filter(keepsUrlHistory).map((crawl) => crawl.id)

  for (const view of VIEWS) {
    for (const change of ['gained', 'lost'] as const) {
      // Every changed URL in the listing's order, read once; their findings a batch at a time.
      // One past the cap is enough to know a capped comparison was cut.
      const changed = await db.crawls.listCompared(
        { ...ids, view, change },
        input.exact ? undefined : maximum + 1,
      )
      longest = Math.max(longest, changed.length)
      if (changed.length > maximum) result.cut = true
      for (let offset = 0; offset < Math.min(changed.length, maximum); offset += BATCH) {
        if (signal?.aborted) throw new DOMException('Stopped', 'AbortError')
        const rows = changed.slice(offset, Math.min(offset + BATCH, maximum))
        const traces = indexTraces(
          await db.crawls.urlHistory({
            ...ids,
            crawlIds,
            urlHashes: rows.map((row) => row.urlHash),
          }),
        )
        for (const row of rows) {
          const changes: FindingChange[] =
            findingChangesBetween(
              history,
              evidenceOf(history, traces, row.urlHash),
              base.id,
              target.id,
            ) ?? []
          for (const finding of changes) {
            if (['lcp-poor', 'inp-poor', 'cls-poor'].includes(finding.issue)) continue
            // A URL can both gain and lose findings: each is counted in the direction it went.
            const gained = change === 'gained' && finding.reportedBy === 'target'
            const lost = change === 'lost' && finding.reportedBy === 'base'
            if (gained && finding.kind === 'new') {
              totals.fresh++
              tallyOf(result.byIssue, finding.issue).fresh++
            } else if (gained && finding.kind === 'reappeared') {
              totals.back++
              tallyOf(result.byIssue, finding.issue).back++
            } else if (gained && finding.kind === 'audited') totals.audited++
            else if (lost && finding.kind === 'resolved') {
              totals.resolved++
              tallyOf(result.byIssue, finding.issue).resolved++
            } else if (lost && finding.kind === 'accepted') totals.accepted++
            else if (lost && finding.kind === 'excluded') totals.excluded++
            else if ((gained || lost) && finding.kind === 'unverified') {
              totals.unverified++
              const perIssue = tallyOf(result.byIssue, finding.issue)
              perIssue.unverified++
              for (const reason of finding.reasons) {
                if (!perIssue.reasons.includes(reason)) perIssue.reasons.push(reason)
              }
            }

            if (
              gained &&
              (finding.kind === 'new' || finding.kind === 'reappeared') &&
              isPageIssueId(finding.issue) &&
              PAGE_ISSUES[finding.issue].importance === 'high'
            ) {
              const tally = important.get(finding.issue) ?? {
                issue: finding.issue,
                count: 0,
                fresh: 0,
                back: 0,
                samples: [],
              }
              tally.count++
              if (finding.kind === 'new') tally.fresh++
              else tally.back++
              if (tally.samples.length < SAMPLES) tally.samples.push(row.url)
              important.set(finding.issue, tally)
            }
          }
        }
      }
    }
  }
  result.findings = totals
  result.important = [...important.values()].sort(
    (a, b) =>
      compareIssueSeverity(a.issue, b.issue) || b.count - a.count || (a.issue < b.issue ? -1 : 1),
  )
  return { result, longest }
}

/** What `crawl_change_summaries` holds; bump it when the stored shape changes. */
const SUMMARY_FORMAT = 1

interface StoredSummary {
  format: typeof SUMMARY_FORMAT
  base: string | null
  state: CrawlComparison['state']
  urls: CrawlComparison['urls']
  findings: CrawlComparison['findings']
  important: FindingTally[]
  byIssue: [string, IssueChangeTally][]
  notes: PairNoteName[]
  explained: boolean
  /** The longest list of changed URLs: whether a capped comparison would have been cut. */
  longest: number
}

/**
 * The key of what changed since the crawl before `target`, as `compareWithPrevious` would work it
 * out now: a digest of the code that computes it (the build, and the versions of the catalog, the
 * explanation and the extraction, as this code defines them) and of everything it reads that
 * can change: the crawls of the history (each crawl's analysis and extraction versions among them: `analysisToken` is new
 * with every saved analysis; pruning, expired history and deletion change the list), the crawl it is
 * given and the explanation of the pair (its state, version and times). The rows it reads per URL
 * (URLs, findings, accepted findings and their audit, history, reasons) belong to those crawls and
 * pair and are only written together with one of them. `null`: a build that does not name its
 * commit, whose code cannot be told from another's, never stores or reads one.
 */
async function summaryKey(
  db: Pick<Database, 'crawls'>,
  target: Crawl,
  build: BuildInfo,
): Promise<{ key: string; history: Crawl[] } | null> {
  if (!build.commit) return null
  const { history, base } = await comparisonHistory(db, target)
  const header = base
    ? await db.crawls.comparisonHeader({
        domainId: target.domainId,
        baseId: base.id,
        targetId: target.id,
      })
    : null
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        SUMMARY_FORMAT,
        buildIdentity(build),
        ISSUE_CATALOG_VERSION,
        EXPLANATION_VERSION,
        EXTRACTION_VERSION,
        target,
        history,
        header,
      ]),
    )
    .digest('hex')
  return { key, history }
}

/**
 * Works out what changed since the crawl before `target` (`compareWithPrevious`, exact) and stores
 * it under its key, for `compareWithPreviousStored`. Stored only when nothing it read changed while
 * it was worked out (the key is the same before and after); nothing is worked out when what is
 * stored already has the current key. Returns whether the stored result is current.
 */
export async function storeChangeSummary(input: {
  db: Pick<Database, 'crawls'>
  target: Crawl
  build: BuildInfo
  signal?: AbortSignal
}): Promise<boolean> {
  const { db, target, build, signal } = input
  const before = await summaryKey(db, target, build)
  if (!before) return false
  // Already stored under the same key: worked out from the same inputs by the same code.
  if ((await db.crawls.changeSummary(target.id))?.key === before.key) return true
  const { result, longest } = await compareCrawls({ db, target, signal, exact: true })
  const after = await summaryKey(db, target, build)
  if (!after || after.key !== before.key) return false
  const stored: StoredSummary = {
    format: SUMMARY_FORMAT,
    base: result.base?.id ?? null,
    state: result.state,
    urls: result.urls,
    findings: result.findings,
    important: result.important,
    byIssue: [...result.byIssue],
    notes: result.notes,
    explained: result.explained,
    longest,
  }
  return db.crawls.saveChangeSummary({
    targetId: target.id,
    key: before.key,
    summary: JSON.stringify(stored),
  })
}

/**
 * What the worker stored for `target` (`storeChangeSummary`), only when its key matches the one
 * worked out now; `null` otherwise, and nothing is worked out. For a page that must never compute a
 * comparison itself (a shared report opened by anyone). A capped read (`exact` unset) also refuses a
 * summary where a list of changed URLs reached the cap.
 */
export async function readStoredComparison(
  input: Pick<ComparisonInput, 'db' | 'target' | 'exact' | 'findings'> & { build: BuildInfo },
): Promise<CrawlComparison | null> {
  const { db, target, build } = input
  const keyed = await summaryKey(db, target, build)
  const row = keyed ? await db.crawls.changeSummary(target.id) : null
  const stored = keyed && row?.key === keyed.key ? parseSummary(row.summary) : null
  const base = stored?.base ? keyed?.history.find((crawl) => crawl.id === stored.base) : null
  if (
    !stored ||
    (stored.base !== null && !base) ||
    (!input.exact && input.findings !== false && stored.longest > MAX_CLASSIFIED_URLS)
  ) {
    return null
  }
  const result: CrawlComparison = {
    base: base ?? null,
    state: stored.state,
    urls: stored.urls,
    findings: stored.findings,
    important: stored.important,
    byIssue: new Map(stored.byIssue),
    notes: stored.notes,
    cut: false,
    explained: stored.explained,
  }
  // Without findings, it stops after the URL totals.
  return input.findings === false
    ? { ...result, findings: null, important: [], byIssue: new Map() }
    : result
}

/**
 * `compareWithPrevious`, read from what the worker stored when its key matches the one worked out
 * now (`readStoredComparison`), and worked out live otherwise (exactly as `compareWithPrevious`).
 * A capped comparison (`exact` unset) is read from it only when no list of changed URLs reached the
 * cap.
 */
export async function compareWithPreviousStored(
  input: ComparisonInput & { build: BuildInfo },
): Promise<CrawlComparison> {
  return (await readStoredComparison(input)) ?? compareWithPrevious(input)
}

function parseSummary(text: string): StoredSummary | null {
  try {
    const parsed = JSON.parse(text) as Partial<StoredSummary> | null
    return parsed?.format === SUMMARY_FORMAT ? (parsed as StoredSummary) : null
  } catch {
    return null
  }
}
