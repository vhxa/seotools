import { inspectionSchema, searchConsoleSyncJobId } from '@seotools/core'
import {
  isExpectedLink,
  readSearchConsoleProgress,
  SEARCH_CONSOLE_CONNECTION_OUTCOMES,
  searchConsoleJob,
  type SearchConsoleLease,
  type SearchConsoleRepository,
} from '../search-console'
import { isPageIssueId, isSecondaryFinding } from '@seotools/core/crawl/issues'
import { sameExtraction } from '@seotools/core/crawl/extraction'
import { CAPACITY_KEY, CAPACITY_UPGRADE_KEY } from '@seotools/core/capacity'
import { recordRenderSlots, summarizeCapacity, type CapacityUpgrade } from '../capacity'
import type { AnswerPair } from '@seotools/core/crawl/paired'
import type { BotTestResult } from '../types'
import {
  emptyRenderCounts,
  type RenderCounts,
  type RenderState,
} from '@seotools/core/crawl/render-state'
import { detectIncidents, INCIDENT_STAGES } from '@seotools/core/incidents'
import { incidentAlertJobId, toReportLink, vitalsAlertJobId } from '../mapping'
import type { SiteIncident, NewCrawlFile } from '../types'
import { referenceGroup } from '@seotools/core/crawl/links'
import {
  CONFIGURATION_REASONS,
  EXPLANATION_VERSION,
  isComparisonReason,
  type ComparisonSide,
} from '@seotools/core/crawl/comparison-reasons'
import type { CompareView } from '@seotools/core/crawl/compare'
import { CRAWL_LINK_KINDS } from '@seotools/core'
import { randomUUID } from 'node:crypto'
import {
  GOOGLE_VITALS_KEY,
  AUDIT_SEMANTICS,
  DEFAULT_CRAWL_SETTINGS,
  JOB_TYPES,
  BACKUP_JOB_ID,
  JOB_LOCK_EXPIRED_ERROR,
  nextScheduledRun,
  type CrawlLinkKind,
} from '@seotools/core'
import type { AlertKind } from '@seotools/core'
import {
  and,
  count,
  notLike,
  asc,
  countDistinct,
  desc,
  eq,
  getTableName,
  exists,
  getTableColumns,
  gt,
  gte,
  inArray,
  max,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  not,
  notExists,
  notInArray,
  or,
  sql,
  sum,
  type SQL,
} from 'drizzle-orm'
import { alias, type PgColumn, type PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { DomainArchivedError } from '../archive'
import { ComparisonSupersededError } from '../comparison-errors'
import {
  AUDIT_SEMANTICS_SETTING,
  UPGRADED_DIMENSIONS,
  inApplyOrder,
  languageColumns,
  languagesOf,
  mutationResult,
  planChanges,
  planDeleteRule,
  planDeleteMany,
  planLanguages,
  planUpgradeSemantics,
  planSaveRule,
  planSaveRuleSet,
  planSetEnabled,
  planSetEnabledMany,
  planUrlConfig,
  readAuditConfig,
  recomputeJobValues,
  recomputePayload,
  toAuditRule,
  type AuditPlan,
  type AuditRuleRow,
  type PlanContext,
  planThresholds,
  thresholdColumns,
  thresholdsOf,
  type AuditStateRow,
} from '../audit'
import {
  CREDENTIAL_PROVIDER,
  accessRows,
  foldGrants,
  removesLastAdmin,
  toUserRecord,
  EMPTY_COUNTS,
  byUrl,
  changeCondition,
  chunk,
  compareViewEither,
  compareViewOf,
  comparePlan,
  compareWhere,
  foldTraces,
  HISTORY_BATCH,
  pgDiffers,
  sumOf,
  toUrlComparison,
  type FindingDifferences,
  crawlJobValues,
  crawlResultColumns,
  crawlRobotsColumn,
  crawlAcceptedRows,
  crawlIssueRows,
  crawlAnalysisColumns,
  crawlAuditRows,
  crawlAuditWhere,
  foldRuleCounts,
  supersedes,
  toCrawlUrlAudit,
  sitemapHreflangRow,
  toCrawlUrlAcceptedIssue,
  toCrawlUrlIssue,
  crawlUrlOrder,
  crawlUrlWhere,
  crawlLinkJoin,
  crawlLinkOrder,
  crawlLinkWhere,
  toCrawlLinkRow,
  crawlFileColumns,
  crawlFileRow,
  crawlSettingsColumns,
  assertVerificationUrls,
  enabledFilesByDomain,
  expiredVerifications,
  faviconRow,
  foldCrawlCounts,
  foldUsage,
  foldViewCounts,
  groupDomains,
  newCrawlLinkRow,
  pairedQueryHashes,
  newCrawlUrlRow,
  newestPerUrl,
  newestVerifiedPerUrl,
  newVerificationUrlRows,
  priorityUrlRow,
  parseJson,
  toCrawl,
  toHeartbeat,
  crawlStartColumns,
  parseExtractionVersions,
  recordExtractionVersion,
  recordRunBuild,
  toCrawlSchedule,
  toCrawlUrl,
  toCrawlFile,
  toCrawlFileCheck,
  toCrawlSettings,
  toDomainFavicon,
  toJob,
  toVerification,
  toVerifiedUrl,
  truncateError,
  verificationAnswerColumns,
  verificationJobValues,
  verificationOutcomeColumn,
  crawlHistoryRow,
  groupAcceptedIssues,
  groupIssues,
  historyExpired,
  historyTrace,
  type LinkScope,
  foldIssueCounts,
  issueCategorySplit,
  toLinkContext,
  foldPortfolio,
  compareSearch,
  comparisonUrlValues,
  isCurrentExplanation,
  STALE_EXPLANATION_MS,
  RENDER_BATCH,
  toComparisonHeader,
  toExplainedUrl,
  toStoredPage,
  toOneSidedUrl,
} from '../mapping'
import {
  alertColumns,
  backupJobValues,
  backupRow,
  toActiveBackup,
  alertJobId,
  vitalsJobId,
  vitalsJobValues,
  alertJobValues,
  knownAlertKinds,
  mailDeliveryRow,
  toAlertSubscription,
  toMailDelivery,
  renderStateSql,
} from '../mapping'
import { assertKnownMigrations } from '../migration-guard'
import * as schema from '../schema/pg'
import type {
  CrawlComparisonCounts,
  CrawlComparisonQuery,
  ExplanationDetails,
  SourceCounterpart,
  RenderRow,
  CrawlLink,
  CrawlUrlRender,
  CrawlUrlAudit,
  CrawlUrlBrief,
  CrawlUrlAcceptedIssue,
  CrawlUrlIssue,
  UserTokenKind,
  Database,
  NewCrawlUrl,
  SecondAttemptCandidate,
  NewVerificationUrl,
  SitemapHreflang,
  VerifiedUrl,
  CrawlUrlTrace,
  DiscoveryStep,
  CrawlUrl,
  StructureUrl,
} from '../types'

const {
  jobs,
  backups,
  mailDeliveries,
  alertSubscriptions,
  alertNotices,
  workerHeartbeats,
  settings,
  user,
  account,
  userAccess,
  userTokens,
  companies,
  domains,
  domainFavicons,
  crawlFileChecks,
  crawlFiles,
  crawlSettings,
  crawlVitals,
  crawlUrlVitals,
  crawlUrlRenders,
  crawlSchedules,
  crawls,
  crawlUrls,
  crawlUrlAcceptedIssues,
  crawlUrlIssues,
  crawlUrlAudit,
  crawlSitemapHreflang,
  crawlUrlHistory,
  crawlAnswerPairs,
  crawlUrlLinks,
  crawlChangeSummaries,
  crawlComparisons,
  crawlComparisonUrls,
  priorityUrls,
  auditRules,
  domainAuditConfig,
  botTestRuns,
  botTestResults,
  urlVerifications,
  urlVerificationUrls,
  siteIncidents,
  incidentNotices,
} = schema

/** `limit` when a list is not capped. */
const MAX_LIMIT = 2_147_483_647
/** Steps of a discovery path read at most: crawls are not deeper than this in practice. */
const MAX_DISCOVERY_STEPS = 200

const urlColumns = {
  state: crawlUrls.state,
  crawlId: crawlUrls.crawlId,
  scope: crawlUrls.scope,
  kind: crawlUrls.kind,
  urlHash: crawlUrls.urlHash,
  url: crawlUrls.url,
  title: crawlUrls.title,
  status: crawlUrls.statusCode,
  depth: crawlUrls.depth,
  responseTime: crawlUrls.responseTimeMs,
  bytes: crawlUrls.bytes,
  data: crawlUrls.data,
}

/** Parameters of one insert built by `insertRows`, well under PostgreSQL's 65,535. */
const INSERT_PARAMETERS = 30_000

export function createPgDatabase(options: {
  url: string
  defaultMigrationsDir: () => string
}): Database {
  const client = postgres(options.url, { max: 10, onnotice: () => {} })
  const db = drizzle(client, { schema })

  /**
   * Inserts rows in statements of as many rows as `INSERT_PARAMETERS` allows, each built once with
   * placeholders and run for every full batch, in the caller's transaction: the rows a multi-row
   * insert writes, without building its SQL again for every batch. Rows that do not all set the same
   * columns go in the usual batches.
   */
  const insertRows = async <T extends PgTable>(
    tx: Pick<typeof db, 'insert'>,
    table: T,
    rows: readonly T['$inferInsert'][],
  ) => {
    const first = rows[0]
    if (!first) return
    const columns = Object.keys(first)
    const uniform = rows.every((row) => {
      const values = row as Record<string, unknown>
      return (
        Object.keys(values).length === columns.length &&
        columns.every((column) => values[column] !== undefined)
      )
    })
    if (!uniform) {
      for (const batch of chunk([...rows])) await tx.insert(table).values(batch)
      return
    }
    const size = Math.max(1, Math.floor(INSERT_PARAMETERS / columns.length))
    const statement = (count: number) =>
      tx
        .insert(table)
        .values(
          Array.from({ length: count }, (_, i) =>
            Object.fromEntries(
              columns.map((column) => [column, sql.placeholder(`${column}:${i}`)]),
            ),
          ) as T['$inferInsert'][],
        )
        .prepare(`insert_rows_${getTableName(table)}_${count}`)
    // Only the full-size statement is prepared: the server keeps every prepared text for the life
    // of the connection, and a leftover batch has a new size almost every time.
    const full = rows.length >= size ? statement(size) : null
    for (let start = 0; start < rows.length; start += size) {
      const batch = rows.slice(start, start + size)
      if (batch.length < size || !full) {
        await tx.insert(table).values(batch)
        continue
      }
      const values: Record<string, unknown> = {}
      batch.forEach((row, i) => {
        for (const column of columns)
          values[`${column}:${i}`] = (row as Record<string, unknown>)[column]
      })
      await full.execute(values)
    }
  }

  async function checkMigrations(dir = options.defaultMigrationsDir()) {
    const [table] = await client`select to_regclass('drizzle.__drizzle_migrations') as name`
    const rows = table?.name
      ? await client<
          { hash: string; created_at: string }[]
        >`select hash, created_at from drizzle.__drizzle_migrations`
      : []
    assertKnownMigrations(dir, rows)
  }

  /** Who can administer the instance right now, locked so that two changes cannot both pass. */
  const lockActiveAdmins = async (tx: Pick<typeof db, 'select'>) =>
    (
      await tx
        .select({ id: user.id })
        .from(user)
        .innerJoin(account, eq(account.userId, user.id))
        .where(
          and(
            eq(user.role, 'admin'),
            isNull(user.disabledAt),
            eq(account.providerId, CREDENTIAL_PROVIDER),
          ),
        )
        .for('update')
    ).map(({ id }) => id)

  /** The hashes of the URLs of a crawl that have an issue, and of those a filter on the audit keeps. */
  const subqueries = (crawlId: string) => ({
    withIssue: (issue: string, pending: boolean) =>
      db
        .select({ urlHash: crawlUrlIssues.urlHash })
        .from(crawlUrlIssues)
        .where(
          and(
            eq(crawlUrlIssues.crawlId, crawlId),
            eq(crawlUrlIssues.issue, issue),
            // Secondary (`isSecondaryFinding`): on a URL the crawl saw as not indexable. A
            // correlated `not exists` on the audit's primary key, never `not in (subquery)`, which
            // PostgreSQL cannot plan as an anti join and rescans per row on large crawls.
            pending && isPageIssueId(issue) && isSecondaryFinding(issue, 'not-indexable')
              ? notExists(
                  db
                    .select({ urlHash: crawlUrlAudit.urlHash })
                    .from(crawlUrlAudit)
                    .where(
                      and(
                        eq(crawlUrlAudit.crawlId, crawlUrlIssues.crawlId),
                        eq(crawlUrlAudit.urlHash, crawlUrlIssues.urlHash),
                        eq(crawlUrlAudit.indexability, 'not-indexable'),
                      ),
                    ),
                )
              : undefined,
          ),
        ),
    withAccepted: (issue: string | null) =>
      db
        .select({ urlHash: crawlUrlAcceptedIssues.urlHash })
        .from(crawlUrlAcceptedIssues)
        .where(
          and(
            eq(crawlUrlAcceptedIssues.crawlId, crawlId),
            issue === null ? undefined : eq(crawlUrlAcceptedIssues.issue, issue),
          ),
        ),
    withAudit: (filter: Parameters<typeof crawlAuditWhere>[2]) =>
      db
        .select({ urlHash: crawlUrlAudit.urlHash })
        .from(crawlUrlAudit)
        .where(crawlAuditWhere(crawlUrlAudit, crawlId, filter)),
    withRender: (states: readonly RenderState[] | null) =>
      states === null
        ? db
            .select({ urlHash: crawlUrlRenders.urlHash })
            .from(crawlUrlRenders)
            .where(eq(crawlUrlRenders.crawlId, crawlId))
        : db
            .select({ urlHash: crawlUrlRenders.urlHash })
            .from(crawlUrlRenders)
            .innerJoin(
              renderedUrls,
              and(
                eq(renderedUrls.crawlId, crawlUrlRenders.crawlId),
                eq(renderedUrls.urlHash, crawlUrlRenders.urlHash),
              ),
            )
            .where(and(eq(crawlUrlRenders.crawlId, crawlId), inArray(renderState, [...states]))),
  })

  async function insertSitemapHreflang(
    executor: Pick<typeof db, 'insert'>,
    crawlId: string,
    entries: SitemapHreflang[],
  ) {
    for (const batch of chunk(entries)) {
      await executor
        .insert(crawlSitemapHreflang)
        .values(batch.map((entry) => sitemapHreflangRow(crawlId, entry)))
        .onConflictDoNothing()
    }
  }

  /** The URL of a render, to read whether its served HTML was cut. */
  const renderedUrls = alias(crawlUrls, 'rendered_urls')
  const servedLinks = alias(crawlUrlLinks, 'served_links')
  const renderState = renderStateSql(crawlUrlRenders, renderedUrls.data)
  /** Internal pages that answered 200 and have no render: a rendered crawl must leave none. */
  const unrenderedWhere = (crawlId: string) =>
    and(
      eq(crawlUrls.crawlId, crawlId),
      eq(crawlUrls.scope, 'internal'),
      eq(crawlUrls.state, 'done'),
      eq(crawlUrls.kind, 'page'),
      eq(crawlUrls.statusCode, 200),
      notExists(
        db
          .select({ urlHash: crawlUrlRenders.urlHash })
          .from(crawlUrlRenders)
          .where(
            and(
              eq(crawlUrlRenders.crawlId, crawlUrls.crawlId),
              eq(crawlUrlRenders.urlHash, crawlUrls.urlHash),
            ),
          ),
      ),
    )

  /** The same URL as the other side of a comparison, and the issues of each crawl being compared. */
  const otherUrls = alias(crawlUrls, 'other_urls')
  const baseIssues = alias(crawlUrlIssues, 'base_issues')
  const targetIssues = alias(crawlUrlIssues, 'target_issues')

  /**
   * Whether a URL of the later crawl has an issue the earlier crawl does not report for it, and the
   * other way round. The outer row is the URL in `crawl_urls`: callers list the later crawl.
   */
  const findingDifferences = (baseId: string, targetId: string): FindingDifferences => ({
    gained: (issue) =>
      exists(
        db
          .select({ one: sql`1` })
          .from(targetIssues)
          .where(
            and(
              eq(targetIssues.crawlId, targetId),
              eq(targetIssues.urlHash, crawlUrls.urlHash),
              issue ? eq(targetIssues.issue, issue) : undefined,
              notExists(
                db
                  .select({ one: sql`1` })
                  .from(baseIssues)
                  .where(
                    and(
                      eq(baseIssues.crawlId, baseId),
                      eq(baseIssues.urlHash, targetIssues.urlHash),
                      eq(baseIssues.issue, targetIssues.issue),
                    ),
                  ),
              ),
            ),
          ),
      ),
    lost: (issue) =>
      exists(
        db
          .select({ one: sql`1` })
          .from(baseIssues)
          .where(
            and(
              eq(baseIssues.crawlId, baseId),
              eq(baseIssues.urlHash, crawlUrls.urlHash),
              issue ? eq(baseIssues.issue, issue) : undefined,
              notExists(
                db
                  .select({ one: sql`1` })
                  .from(targetIssues)
                  .where(
                    and(
                      eq(targetIssues.crawlId, targetId),
                      eq(targetIssues.urlHash, baseIssues.urlHash),
                      eq(targetIssues.issue, baseIssues.issue),
                    ),
                  ),
              ),
            ),
          ),
      ),
  })

  /** What a comparison selects of a URL: its columns in either the crawl or its other side. */
  const snapshotOf = (t: typeof crawlUrls | typeof otherUrls) => ({
    state: t.state,
    kind: t.kind,
    statusCode: t.statusCode,
    redirectTo: t.redirectTo,
    title: t.title,
    canonical: t.canonical,
    metaRobots: t.metaRobots,
    xRobotsTag: t.xRobotsTag,
    error: t.error,
    depth: t.depth,
  })

  /** Explaining a pair: the source of a link, its row in the pair, and what the other crawl has. */
  const sourceUrls = alias(crawlUrls, 'source_urls')
  const counterpartUrls = alias(crawlUrls, 'counterpart_urls')
  const sourceRows = alias(crawlComparisonUrls, 'source_rows')

  /** Both crawls of a pair by id, with their `ref`s. `null` unless both have one. */
  const pairOf = async (baseId: string, targetId: string) => {
    const rows = await db
      .select({ id: crawls.id, ref: crawls.ref, domainId: crawls.domainId })
      .from(crawls)
      .where(inArray(crawls.id, [baseId, targetId]))
    const base = rows.find((row) => row.id === baseId)
    const target = rows.find((row) => row.id === targetId)
    if (!base || !target || base.ref === null || target.ref === null || baseId === targetId)
      return null
    return { baseRef: base.ref, targetRef: target.ref, domainId: base.domainId }
  }

  const ofPair = (
    pair: { baseRef: number; targetRef: number },
    table: { baseRef: PgColumn; targetRef: PgColumn } = crawlComparisonUrls,
  ) => and(eq(table.baseRef, pair.baseRef), eq(table.targetRef, pair.targetRef))

  const headerOf = async (pair: { baseRef: number; targetRef: number }) => {
    const [row] = await db.select().from(crawlComparisons).where(ofPair(pair, crawlComparisons))
    return row ? toComparisonHeader(row) : null
  }

  /** The `ref`s of a pair whose stored explanation is current and done; `null` otherwise. */
  const explainedPair = async (baseId: string, targetId: string) => {
    const pair = await pairOf(baseId, targetId)
    if (!pair) return null
    return isCurrentExplanation(await headerOf(pair)) ? pair : null
  }

  /** The stored reason of a listed URL (`main`), joined on the pair's primary key. */
  const explanationColumns = {
    side: crawlComparisonUrls.side,
    urlHash: crawlComparisonUrls.urlHash,
    seq: crawlComparisonUrls.seq,
    reason: crawlComparisonUrls.reason,
    detail: crawlComparisonUrls.detail,
    via: crawlComparisonUrls.via,
    viaKind: crawlComparisonUrls.viaKind,
    viaRendered: crawlComparisonUrls.viaRendered,
    through: crawlComparisonUrls.through,
    sources: crawlComparisonUrls.sources,
    unseen: crawlComparisonUrls.unseen,
    intoHash: crawlComparisonUrls.intoHash,
    intoUrl: crawlComparisonUrls.intoUrl,
    intoPresent: crawlComparisonUrls.intoPresent,
  }

  /** Which stored reasons a listing of `added`/`missing`/`configuration` shows. */
  const reasonFilter = (change: string, reason: string | undefined) => {
    const configuration = inArray(crawlComparisonUrls.reason, [...CONFIGURATION_REASONS])
    return and(
      change === 'configuration' ? configuration : not(configuration),
      reason ? eq(crawlComparisonUrls.reason, reason) : undefined,
    )
  }

  /** The URLs a crawl has and the other does not, by side and reason, in the view. */
  const reasonCounts = async (
    pair: { baseRef: number; targetRef: number },
    ids: { baseId: string; targetId: string },
    view: CompareView,
  ) => {
    const reasons: CrawlComparisonCounts['reasons'] = { base: {}, target: {} }
    for (const side of ['base', 'target'] as const) {
      const rows = await db
        .select({ reason: crawlComparisonUrls.reason, count: sql<number>`count(*)` })
        .from(crawlComparisonUrls)
        .innerJoin(
          crawlUrls,
          and(
            eq(crawlUrls.crawlId, side === 'base' ? ids.baseId : ids.targetId),
            eq(crawlUrls.urlHash, crawlComparisonUrls.urlHash),
          ),
        )
        .where(
          and(ofPair(pair), eq(crawlComparisonUrls.side, side), compareViewOf(crawlUrls, view)),
        )
        .groupBy(crawlComparisonUrls.reason)
      for (const row of rows) {
        if (isComparisonReason(row.reason)) reasons[side][row.reason] = sumOf(row.count)
      }
    }
    return reasons
  }

  /** The listing of `configuration`: URLs of either side whose stored reason is a setting. */
  const explanationList = (
    query: CrawlComparisonQuery,
    pair: { baseRef: number; targetRef: number },
  ) => ({
    join: and(
      eq(
        crawlUrls.crawlId,
        sql`case when ${crawlComparisonUrls.side} = 'base' then ${query.baseId} else ${query.targetId} end`,
      ),
      eq(crawlUrls.urlHash, crawlComparisonUrls.urlHash),
    ),
    where: and(
      ofPair(pair),
      reasonFilter('configuration', query.reason),
      compareViewOf(crawlUrls, query.view),
      compareSearch(crawlUrls.url, crawlUrls.title, query.search),
    ),
  })

  /**
   * Inside a write's transaction: the pair is still claimed by `runner` and running. Otherwise the
   * run was taken over or a crawl was pruned (which removed the claim): nothing more is written.
   */
  const assertClaimed = async (
    tx: Pick<typeof db, 'select'>,
    pair: { baseRef: number; targetRef: number },
    runner: string,
  ) => {
    const claim = (
      await tx
        .select({ runner: crawlComparisons.runner })
        .from(crawlComparisons)
        .where(
          and(
            ofPair(pair, crawlComparisons),
            eq(crawlComparisons.runner, runner),
            eq(crawlComparisons.state, 'running'),
          ),
        )
        .for('update')
    )[0]
    if (!claim) throw new ComparisonSupersededError()
  }

  /** A claim's values without its job: an attempt with none keeps the pair's queued job. */
  const withoutJob = <T extends { jobId: unknown }>({ jobId: _jobId, ...rest }: T) => rest

  /** What `counterparts` reads of a page in either crawl. */
  const pageColumns = (table: typeof sourceUrls | typeof counterpartUrls) => ({
    urlHash: table.urlHash,
    state: table.state,
    kind: table.kind,
    statusCode: table.statusCode,
    notRequested: sql<
      string | null
    >`case when ${table.data} like '%"notRequested":"excluded"%' then 'excluded' when ${table.data} like '%"notRequested":"depth"%' then 'depth' end`,
    servedTruncated: sql<number>`case when ${table.data} like '%"truncated":true%' then 1 else 0 end`,
  })

  /** Two different full crawls of the domain that finished with results and still have them. */
  const comparablePair = async (domainId: string, baseId: string, targetId: string) => {
    if (baseId === targetId) return null
    const rows = await db
      .select({ pruned: crawls.pruned, extractionVersions: crawls.extractionVersions })
      .from(crawls)
      .where(
        and(
          eq(crawls.domainId, domainId),
          eq(crawls.type, 'full'),
          inArray(crawls.status, ['completed', 'incomplete']),
          inArray(crawls.id, [baseId, targetId]),
        ),
      )
    const [first, second] = rows
    if (!first || !second || first.pruned || second.pruned) return null
    return {
      comparableExtraction: sameExtraction(
        parseExtractionVersions(first.extractionVersions),
        parseExtractionVersions(second.extractionVersions),
      ),
    }
  }

  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

  /**
   * The row that versions a domain's rules and serializes the changes to them. Created apart from
   * the transaction that locks it, so that concurrent first changes cannot deadlock creating it.
   */
  const ensureAuditConfig = async (domainId: string) => {
    await db
      .insert(domainAuditConfig)
      .values({ domainId, version: 0, updatedAt: new Date() })
      .onConflictDoNothing()
  }

  /** Asks for the latest full crawl to be analysed again, unless there is none or it is already asked. */
  const requestRecompute = async (tx: Tx, domainId: string, now: Date) => {
    const usable = (
      await tx
        .select({ id: crawls.id })
        .from(crawls)
        .where(
          and(
            eq(crawls.domainId, domainId),
            eq(crawls.type, 'full'),
            inArray(crawls.status, ['completed', 'incomplete']),
            eq(crawls.pruned, false),
          ),
        )
        .limit(1)
    )[0]
    if (!usable) return
    const waiting = (
      await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.type, JOB_TYPES.auditRecompute),
            eq(jobs.status, 'pending'),
            eq(jobs.payload, recomputePayload(domainId)),
          ),
        )
        .limit(1)
    )[0]
    if (waiting) return
    await tx.insert(jobs).values(recomputeJobValues(domainId, randomUUID(), now))
  }

  /**
   * Runs a change to the rules of a domain: see `AuditRepository`. The row of the domain's version
   * is locked first, so changes to one domain take turns and each plans from the rules the one
   * before left.
   */
  const changeRules = (
    domainId: string,
    plan: (
      rows: AuditRuleRow[],
      context: PlanContext,
      config: AuditStateRow | undefined,
    ) => AuditPlan,
  ) =>
    ensureAuditConfig(domainId).then(() =>
      db.transaction(async (tx) => {
        const now = new Date()
        const config = (
          await tx
            .select()
            .from(domainAuditConfig)
            .where(eq(domainAuditConfig.domainId, domainId))
            .for('update')
        )[0]
        let version = config?.version ?? 0
        const rows = await tx
          .select()
          .from(auditRules)
          .where(eq(auditRules.domainId, domainId))
          .orderBy(asc(auditRules.createdAt), asc(auditRules.id))
        const decided = plan(
          rows,
          { now, newId: randomUUID, languages: languagesOf(config) },
          config,
        )
        if (decided.ok && planChanges(decided)) {
          for (const change of inApplyOrder(decided.changes)) {
            if (change.op === 'delete')
              await tx.delete(auditRules).where(eq(auditRules.id, change.id))
            else if (change.op === 'update') {
              await tx.update(auditRules).set(change.patch).where(eq(auditRules.id, change.id))
            } else await tx.insert(auditRules).values(change.row)
          }
          version += 1
          await tx
            .update(domainAuditConfig)
            .set({
              version,
              recomputeError: null,
              recomputeErrorVersion: null,
              updatedAt: now,
              ...(decided.languages ? languageColumns(decided.languages) : {}),
              ...(decided.thresholds ? thresholdColumns(decided.thresholds) : {}),
            })
            .where(eq(domainAuditConfig.domainId, domainId))
          await requestRecompute(tx, domainId, now)
        }
        const saved =
          decided.ok && decided.result
            ? (await tx.select().from(auditRules).where(eq(auditRules.id, decided.result)))[0]
            : undefined
        return mutationResult(decided, version, () => (saved ? toAuditRule(saved) : null))
      }),
    )

  /**
   * Brings the rules of every domain to the current meaning of a configuration, once (see
   * `AuditRepository.upgradeSemantics`). The rules of a domain that has none, and no crawl to
   * analyse again, have nothing to change: what a new domain is expected to be is the default.
   */
  const upgradeAuditSemantics = async () => {
    const done = (
      await db.select().from(settings).where(eq(settings.key, AUDIT_SEMANTICS_SETTING))
    )[0]
    if (done?.value === String(AUDIT_SEMANTICS)) return
    // What the rules mean now. Nothing recorded: they predate the setting, which is the first meaning.
    const from = Number(done?.value) || 1
    const withRules = await db
      .selectDistinct({ id: auditRules.domainId })
      .from(auditRules)
      .where(from < 2 ? undefined : inArray(auditRules.dimension, UPGRADED_DIMENSIONS))
    // From the first meaning every domain with a crawl moves too: its latest crawl is analysed again.
    const withCrawls =
      from < 2
        ? await db
            .selectDistinct({ id: crawls.domainId })
            .from(crawls)
            .where(
              and(
                eq(crawls.type, 'full'),
                inArray(crawls.status, ['completed', 'incomplete']),
                eq(crawls.pruned, false),
              ),
            )
        : []
    for (const domainId of new Set([...withRules, ...withCrawls].map((row) => row.id))) {
      await changeRules(domainId, (rows, context) => planUpgradeSemantics(rows, context, from))
    }
    const value = String(AUDIT_SEMANTICS)
    const updatedAt = new Date()
    await db
      .insert(settings)
      .values({ key: AUDIT_SEMANTICS_SETTING, value, encrypted: false, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } })
  }

  /** Refuses, inside the transaction that would create something, a domain that is archived. */
  /** The `ref` of a crawl, which its rows of links carry. `null`: no such crawl. */
  const refOf = async (crawlId: string) =>
    (await db.select({ ref: crawls.ref }).from(crawls).where(eq(crawls.id, crawlId)))[0]?.ref ??
    null

  /** The numbers (`seq`) of these URLs of a crawl, to their hashes; URLs without one are left out. */
  const sourceSeqs = async (crawlId: string, urlHashes: string[]) =>
    new Map(
      (
        await db
          .select({ seq: crawlUrls.seq, urlHash: crawlUrls.urlHash })
          .from(crawlUrls)
          .where(and(eq(crawlUrls.crawlId, crawlId), inArray(crawlUrls.urlHash, urlHashes)))
      ).flatMap(({ seq, urlHash }) => (seq === null ? [] : [[seq, urlHash] as const])),
    )

  /** Where the links of a URL of a crawl are (`ref` and `seq`), or `null` when it has none. */
  const linkScope = async (crawlId: string, urlHash: string): Promise<LinkScope | null> => {
    const [row] = await db
      .select({ ref: crawls.ref, seq: crawlUrls.seq })
      .from(crawlUrls)
      .innerJoin(crawls, eq(crawls.id, crawlUrls.crawlId))
      .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.urlHash, urlHash)))
    return row && row.ref !== null && row.seq !== null ? { ref: row.ref, seq: row.seq } : null
  }

  /** The `seq` of each of these URLs of a crawl that it has. */
  const seqsOf = async (tx: Pick<typeof db, 'select'>, crawlId: string, hashes: string[]) => {
    const seqs = new Map<string, number>()
    for (const batch of chunk([...new Set(hashes)])) {
      for (const row of await tx
        .select({ urlHash: crawlUrls.urlHash, seq: crawlUrls.seq })
        .from(crawlUrls)
        .where(and(eq(crawlUrls.crawlId, crawlId), inArray(crawlUrls.urlHash, batch)))) {
        if (row.seq !== null) seqs.set(row.urlHash, row.seq)
      }
    }
    return seqs
  }

  /** Writes the compact history of a crawl (`crawl_url_history`) from its results per URL. */
  const writeHistory = async (tx: Pick<typeof db, 'select' | 'insert'>, crawlId: string) => {
    let after = ''
    for (;;) {
      const urls = await tx
        .select({ urlHash: crawlUrls.urlHash, url: crawlUrls.url, ...snapshotOf(crawlUrls) })
        .from(crawlUrls)
        .where(
          and(
            eq(crawlUrls.crawlId, crawlId),
            eq(crawlUrls.scope, 'internal'),
            gt(crawlUrls.urlHash, after),
          ),
        )
        .orderBy(asc(crawlUrls.urlHash))
        .limit(HISTORY_BATCH)
      if (urls.length === 0) return
      after = urls[urls.length - 1]!.urlHash
      const hashes = urls.map((url) => url.urlHash)
      const issues = groupIssues(
        await tx
          .select({ urlHash: crawlUrlIssues.urlHash, issue: crawlUrlIssues.issue })
          .from(crawlUrlIssues)
          .where(and(eq(crawlUrlIssues.crawlId, crawlId), inArray(crawlUrlIssues.urlHash, hashes))),
      )
      const accepted = groupAcceptedIssues(
        await tx
          .select({
            urlHash: crawlUrlAcceptedIssues.urlHash,
            issue: crawlUrlAcceptedIssues.issue,
            details: crawlUrlAcceptedIssues.details,
          })
          .from(crawlUrlAcceptedIssues)
          .where(
            and(
              eq(crawlUrlAcceptedIssues.crawlId, crawlId),
              inArray(crawlUrlAcceptedIssues.urlHash, hashes),
            ),
          ),
      )
      const audits = new Map(
        (
          await tx
            .select()
            .from(crawlUrlAudit)
            .where(and(eq(crawlUrlAudit.crawlId, crawlId), inArray(crawlUrlAudit.urlHash, hashes)))
        ).map(({ crawlId: _crawl, ...row }) => [row.urlHash, row]),
      )
      await tx
        .insert(crawlUrlHistory)
        .values(
          urls.map((url) =>
            crawlHistoryRow(
              crawlId,
              url,
              issues.get(url.urlHash) ?? [],
              accepted.get(url.urlHash) ?? [],
              audits.get(url.urlHash) ?? null,
            ),
          ),
        )
        .onConflictDoNothing()
    }
  }

  const assertNotArchived = async (tx: Pick<typeof db, 'select'>, domainId: string) => {
    // Shared lock: archiving a domain waits for a start in flight, and a start sees it archived.
    const [row] = await tx
      .select({ archivedAt: domains.archivedAt })
      .from(domains)
      .where(eq(domains.id, domainId))
      .for('share')
    if (row?.archivedAt) throw new DomainArchivedError(domainId)
  }

  const {
    searchConsoleLinks,
    searchConsoleDaily,
    searchConsoleSnapshots,
    searchConsolePages,
    searchConsoleInspections,
  } = schema

  const activeSearchConsoleDomain = async (tx: Pick<typeof db, 'select'>, domainId: string) =>
    (
      await tx
        .select({ archivedAt: domains.archivedAt })
        .from(domains)
        .where(eq(domains.id, domainId))
        .for('no key update')
    )[0]

  const createSearchConsoleJob = async (
    tx: Pick<typeof db, 'insert'>,
    domainId: string,
    now: Date,
  ) => {
    const job = searchConsoleJob(domainId, now)
    await tx.insert(jobs).values(job).onConflictDoUpdate({ target: jobs.id, set: job })
  }

  const searchConsoleJobRow = async (tx: Pick<typeof db, 'select'>, domainId: string) =>
    (
      await tx
        .select()
        .from(jobs)
        .where(eq(jobs.id, searchConsoleSyncJobId(domainId)))
        .for('update')
    )[0]

  const searchConsoleOwned = (lease: SearchConsoleLease) =>
    and(
      eq(searchConsoleLinks.domainId, lease.domainId),
      eq(searchConsoleLinks.property, lease.property),
      isNull(domains.archivedAt),
      eq(jobs.id, searchConsoleSyncJobId(lease.domainId)),
      eq(jobs.lockedBy, lease.workerId),
      eq(jobs.createdAt, new Date(lease.runKey)),
      eq(jobs.status, 'running'),
    )

  const mapSearchConsoleLink = (row: typeof searchConsoleLinks.$inferSelect) => ({
    ...row,
    progress: readSearchConsoleProgress(row.progress),
  })

  const mapInspection = (row: typeof searchConsoleInspections.$inferSelect) => ({
    ...row,
    result: inspectionSchema.parse(parseJson(row.result)),
  })

  const searchConsole: SearchConsoleRepository = {
    async link(domainId) {
      const row = (
        await db.select().from(searchConsoleLinks).where(eq(searchConsoleLinks.domainId, domainId))
      )[0]
      return row ? mapSearchConsoleLink(row) : null
    },
    async configure(domainId, property, budget, now = new Date(), expected) {
      return db.transaction(async (tx) => {
        // The domain row lock serialises every change of the link: `expected` is checked under it.
        const domain = await activeSearchConsoleDomain(tx, domainId)
        if (!domain) return 'missing'
        if (domain.archivedAt) throw new DomainArchivedError(domainId)
        const link = (
          await tx
            .select()
            .from(searchConsoleLinks)
            .where(eq(searchConsoleLinks.domainId, domainId))
        )[0]
        if (expected !== undefined && !isExpectedLink(link, expected)) return 'changed'
        if (link?.property === property) {
          await tx
            .update(searchConsoleLinks)
            .set({ budget, updatedAt: now })
            .where(eq(searchConsoleLinks.domainId, domainId))
          return 'saved'
        }
        const job = await searchConsoleJobRow(tx, domainId)
        await tx.delete(searchConsoleLinks).where(eq(searchConsoleLinks.domainId, domainId))
        if (property) {
          await tx.insert(searchConsoleLinks).values({ domainId, property, budget, updatedAt: now })
          await createSearchConsoleJob(tx, domainId, now)
        } else if (job) {
          await tx.delete(jobs).where(eq(jobs.id, job.id))
        }
        return 'saved'
      })
    },
    async setBudget(domainId, property, budget, now = new Date(), expectedBudget) {
      return db.transaction(async (tx) => {
        // The domain row is the lock `configure` takes too: a link change waits, or is seen.
        const domain = await activeSearchConsoleDomain(tx, domainId)
        if (!domain) return 'missing'
        if (domain.archivedAt) throw new DomainArchivedError(domainId)
        const updated = await tx
          .update(searchConsoleLinks)
          .set({ budget, updatedAt: now })
          .where(
            and(
              eq(searchConsoleLinks.domainId, domainId),
              eq(searchConsoleLinks.property, property),
              expectedBudget === undefined
                ? undefined
                : eq(searchConsoleLinks.budget, expectedBudget),
            ),
          )
          .returning({ domainId: searchConsoleLinks.domainId })
        return updated.length > 0 ? 'saved' : 'changed'
      })
    },
    async due(before, limit, after, connectionBefore) {
      const due = await db
        .select({ domainId: searchConsoleLinks.domainId })
        .from(searchConsoleLinks)
        .innerJoin(domains, eq(domains.id, searchConsoleLinks.domainId))
        .where(
          and(
            isNull(domains.archivedAt),
            after ? gt(searchConsoleLinks.domainId, after) : undefined,
            or(
              isNull(searchConsoleLinks.lastAttempt),
              lt(searchConsoleLinks.lastAttempt, before),
              connectionBefore
                ? and(
                    inArray(searchConsoleLinks.outcome, [...SEARCH_CONSOLE_CONNECTION_OUTCOMES]),
                    lt(searchConsoleLinks.lastAttempt, connectionBefore),
                  )
                : undefined,
            ),
          ),
        )
        .orderBy(asc(searchConsoleLinks.domainId))
        .limit(limit)
      return due.map((row) => row.domainId)
    },
    async queue(domainId, minimumAgeMs, now = new Date()) {
      return db.transaction(async (tx) => {
        const domain = await activeSearchConsoleDomain(tx, domainId)
        if (!domain) return 'missing'
        if (domain.archivedAt) throw new DomainArchivedError(domainId)
        const link = (
          await tx
            .select()
            .from(searchConsoleLinks)
            .where(eq(searchConsoleLinks.domainId, domainId))
        )[0]
        if (!link) return 'missing'
        const job = await searchConsoleJobRow(tx, domainId)
        if (job?.status === 'pending' || job?.status === 'running') return 'busy'
        const lastAttempt = link.lastAttempt?.getTime()
        if (lastAttempt !== undefined && now.getTime() - lastAttempt < minimumAgeMs)
          return 'throttled'
        await createSearchConsoleJob(tx, domainId, now)
        return 'queued'
      })
    },
    async active(lease) {
      return Boolean(
        (
          await db
            .select({ domainId: searchConsoleLinks.domainId })
            .from(searchConsoleLinks)
            .innerJoin(domains, eq(domains.id, searchConsoleLinks.domainId))
            .innerJoin(jobs, eq(jobs.id, searchConsoleSyncJobId(lease.domainId)))
            .where(searchConsoleOwned(lease))
        )[0],
      )
    },
    async write(lease, change, now = new Date()) {
      return db.transaction(async (tx) => {
        const { domainId, property, workerId, runKey } = lease
        const domain = await activeSearchConsoleDomain(tx, domainId)
        if (!domain || domain.archivedAt) return false
        const job = await searchConsoleJobRow(tx, domainId)
        if (
          job?.status !== 'running' ||
          job.lockedBy !== workerId ||
          job.createdAt.toISOString() !== runKey
        )
          return false
        const link = (
          await tx
            .select()
            .from(searchConsoleLinks)
            .where(eq(searchConsoleLinks.domainId, domainId))
        )[0]
        if (!link || link.property !== property) return false
        const ownedSnapshots = eq(searchConsoleSnapshots.domainId, domainId)
        const unfinished = and(ownedSnapshots, isNull(searchConsoleSnapshots.fetchedAt))
        const next = change.link
        const { progress, ...patch } = next ?? {}
        const budgetPatch: { inspectionDay?: string; inspectionAttempts?: number } = {}
        if (change.reserveInspection) {
          const { day } = change.reserveInspection
          const count = day === link.inspectionDay ? link.inspectionAttempts : 0
          if (link.quotaDay === day || link.refusedDay === day || count >= link.budget) return false
          budgetPatch.inspectionDay = day
          budgetPatch.inspectionAttempts = count + 1
        }
        if (change.abandonIncomplete) {
          await tx.delete(searchConsoleSnapshots).where(unfinished)
        }
        if (change.snapshot) {
          await tx
            .insert(searchConsoleSnapshots)
            .values({ ...change.snapshot, domainId, property })
            .onConflictDoNothing()
        }
        if (change.daily) {
          for (const batch of chunk(change.daily)) {
            await tx
              .insert(searchConsoleDaily)
              .values(batch.map((row) => ({ ...row, domainId })))
              .onConflictDoNothing()
          }
        }
        if (change.page) {
          const { id, rows, outside, truncated } = change.page
          const draft = and(eq(searchConsoleSnapshots.id, id), unfinished)
          const header = (await tx.select().from(searchConsoleSnapshots).where(draft))[0]
          if (!header) return false
          let inserted = 0
          for (const batch of chunk(rows)) {
            inserted += (
              await tx
                .insert(searchConsolePages)
                .values(batch.map((row) => ({ ...row, snapshotId: id })))
                .onConflictDoNothing()
                .returning({ id: searchConsolePages.urlHash })
            ).length
          }
          await tx
            .update(searchConsoleSnapshots)
            .set({
              currentRows: header.currentRows + inserted,
              outside: header.outside + outside,
              truncated: header.truncated || truncated || inserted !== rows.length,
            })
            .where(draft)
        }
        if (change.publish) {
          await tx
            .update(searchConsoleSnapshots)
            .set({ fetchedAt: now })
            .where(and(unfinished, eq(searchConsoleSnapshots.id, change.publish)))
          const keep = tx
            .select({ id: searchConsoleSnapshots.id })
            .from(searchConsoleSnapshots)
            .where(and(ownedSnapshots, isNotNull(searchConsoleSnapshots.fetchedAt)))
            .orderBy(
              desc(searchConsoleSnapshots.fetchedAt),
              desc(searchConsoleSnapshots.startedAt),
              desc(searchConsoleSnapshots.id),
            )
            .limit(2)
          await tx
            .delete(searchConsoleSnapshots)
            .where(
              and(
                ownedSnapshots,
                isNotNull(searchConsoleSnapshots.fetchedAt),
                notInArray(searchConsoleSnapshots.id, keep),
              ),
            )
        }
        if (change.inspection) {
          const { result, ...row } = change.inspection
          // A later inspection replaces a refusal, and the other way round.
          const values = {
            ...row,
            domainId,
            result: JSON.stringify(result),
            refusedStatus: row.refusedStatus ?? null,
          }
          await tx
            .insert(searchConsoleInspections)
            .values(values)
            .onConflictDoUpdate({
              target: [searchConsoleInspections.domainId, searchConsoleInspections.urlHash],
              set: values,
            })
        }
        await tx
          .update(searchConsoleLinks)
          .set({
            ...patch,
            ...budgetPatch,
            updatedAt: now,
            ...(progress !== undefined ? { progress: progress && JSON.stringify(progress) } : {}),
          })
          .where(eq(searchConsoleLinks.domainId, domainId))
        return true
      })
    },
    async latestDaily(domainId) {
      const row = (
        await db
          .select({ day: searchConsoleDaily.day })
          .from(searchConsoleDaily)
          .where(eq(searchConsoleDaily.domainId, domainId))
          .orderBy(desc(searchConsoleDaily.day))
          .limit(1)
      )[0]
      return row?.day ?? null
    },
    async daily(domainId, start, end) {
      return await db
        .select()
        .from(searchConsoleDaily)
        .where(
          and(
            eq(searchConsoleDaily.domainId, domainId),
            gte(searchConsoleDaily.day, start),
            lte(searchConsoleDaily.day, end),
          ),
        )
        .orderBy(asc(searchConsoleDaily.day))
    },
    async latestSnapshot(domainId) {
      return (
        (
          await db
            .select()
            .from(searchConsoleSnapshots)
            .where(
              and(
                eq(searchConsoleSnapshots.domainId, domainId),
                isNotNull(searchConsoleSnapshots.fetchedAt),
              ),
            )
            .orderBy(
              desc(searchConsoleSnapshots.fetchedAt),
              desc(searchConsoleSnapshots.startedAt),
              desc(searchConsoleSnapshots.id),
            )
            .limit(1)
        )[0] ?? null
      )
    },
    async snapshot(domainId, id) {
      return (
        (
          await db
            .select()
            .from(searchConsoleSnapshots)
            .where(
              and(eq(searchConsoleSnapshots.domainId, domainId), eq(searchConsoleSnapshots.id, id)),
            )
        )[0] ?? null
      )
    },
    async pages(id, limit, after) {
      return await db
        .select()
        .from(searchConsolePages)
        .where(
          and(
            eq(searchConsolePages.snapshotId, id),
            after ? gt(searchConsolePages.urlHash, after) : undefined,
          ),
        )
        .orderBy(asc(searchConsolePages.urlHash))
        .limit(limit)
    },
    async pagesByTraffic(id, limit, offset) {
      return await db
        .select()
        .from(searchConsolePages)
        .where(eq(searchConsolePages.snapshotId, id))
        .orderBy(
          desc(searchConsolePages.clicks),
          desc(searchConsolePages.impressions),
          desc(searchConsolePages.urlHash),
        )
        .limit(limit)
        .offset(offset)
    },
    async inspections(domainId, limit, after) {
      const rows = await db
        .select()
        .from(searchConsoleInspections)
        .where(
          and(
            eq(searchConsoleInspections.domainId, domainId),
            after ? gt(searchConsoleInspections.urlHash, after) : undefined,
          ),
        )
        .orderBy(asc(searchConsoleInspections.urlHash))
        .limit(limit)
      return rows.map(mapInspection)
    },
    async inspectedHashes(domainId, hashes) {
      if (hashes.length === 0) return []
      const rows = await db
        .select({ hash: searchConsoleInspections.urlHash })
        .from(searchConsoleInspections)
        .where(
          and(
            eq(searchConsoleInspections.domainId, domainId),
            inArray(searchConsoleInspections.urlHash, hashes),
            isNull(searchConsoleInspections.refusedStatus),
          ),
        )
      return rows.map((row) => row.hash)
    },
    async inspection(domainId, hash) {
      const row = (
        await db
          .select()
          .from(searchConsoleInspections)
          .where(
            and(
              eq(searchConsoleInspections.domainId, domainId),
              eq(searchConsoleInspections.urlHash, hash),
            ),
          )
      )[0]
      return row ? mapInspection(row) : null
    },
    async pagesAtBases(id, baseHashes) {
      const rows: (typeof searchConsolePages.$inferSelect)[] = []
      for (const batch of chunk(baseHashes)) {
        rows.push(
          ...(await db
            .select()
            .from(searchConsolePages)
            .where(
              and(
                eq(searchConsolePages.snapshotId, id),
                inArray(searchConsolePages.baseHash, batch),
              ),
            )),
        )
      }
      return rows
    },
    async pageTotals(id) {
      const [row] = await db
        .select({
          clicks: sum(searchConsolePages.clicks),
          impressions: sum(searchConsolePages.impressions),
        })
        .from(searchConsolePages)
        .where(eq(searchConsolePages.snapshotId, id))
      return { clicks: Number(row?.clicks ?? 0), impressions: Number(row?.impressions ?? 0) }
    },
    async currentDaily(domainId, snapshotId, property) {
      // Under the domain row, shared, like `issueTraffic.save`: a relink or a sync that publishes
      // waits for this read, or went first and is seen.
      return db.transaction(async (tx) => {
        await tx
          .select({ id: domains.id })
          .from(domains)
          .where(eq(domains.id, domainId))
          .for('share')
        const [link] = await tx
          .select({ property: searchConsoleLinks.property })
          .from(searchConsoleLinks)
          .where(eq(searchConsoleLinks.domainId, domainId))
        const [newest] = await tx
          .select()
          .from(searchConsoleSnapshots)
          .where(
            and(
              eq(searchConsoleSnapshots.domainId, domainId),
              isNotNull(searchConsoleSnapshots.fetchedAt),
            ),
          )
          .orderBy(
            desc(searchConsoleSnapshots.fetchedAt),
            desc(searchConsoleSnapshots.startedAt),
            desc(searchConsoleSnapshots.id),
          )
          .limit(1)
        if (link?.property !== property || newest?.id !== snapshotId) return null
        if (newest.property !== property) return null
        return await tx
          .select()
          .from(searchConsoleDaily)
          .where(
            and(
              eq(searchConsoleDaily.domainId, domainId),
              gte(searchConsoleDaily.day, newest.currentStart),
              lte(searchConsoleDaily.day, newest.finalDay),
            ),
          )
          .orderBy(asc(searchConsoleDaily.day))
      })
    },
    async pagesAtPath(id, baseHash, limit, offset) {
      return await db
        .select()
        .from(searchConsolePages)
        .where(
          and(eq(searchConsolePages.snapshotId, id), eq(searchConsolePages.baseHash, baseHash)),
        )
        .orderBy(asc(searchConsolePages.urlHash))
        .limit(limit)
        .offset(offset)
    },
    async inspectionsAtPath(domainId, baseHash, limit, offset) {
      const rows = await db
        .select()
        .from(searchConsoleInspections)
        .where(
          and(
            eq(searchConsoleInspections.domainId, domainId),
            eq(searchConsoleInspections.baseHash, baseHash),
          ),
        )
        .orderBy(asc(searchConsoleInspections.urlHash))
        .limit(limit)
        .offset(offset)
      return rows.map(mapInspection)
    },
    async sitemapCandidates(crawlId, after, limit) {
      const rows = await db
        .select({ seq: crawlUrls.seq, url: crawlUrls.url, urlHash: crawlUrls.urlHash })
        .from(crawlUrls)
        .innerJoin(
          crawlUrlAudit,
          and(
            eq(crawlUrlAudit.crawlId, crawlUrls.crawlId),
            eq(crawlUrlAudit.urlHash, crawlUrls.urlHash),
          ),
        )
        .innerJoin(crawls, eq(crawlUrls.crawlId, crawls.id))
        .where(
          and(
            eq(crawlUrls.crawlId, crawlId),
            eq(crawls.pruned, false),
            eq(crawlUrls.scope, 'internal'),
            eq(crawlUrls.statusCode, 200),
            gt(crawlUrls.seq, after),
            eq(crawlUrlAudit.indexability, 'indexable'),
            exists(
              db
                .select({ target: crawlUrlLinks.target })
                .from(crawlUrlLinks)
                .where(
                  and(
                    eq(crawlUrlLinks.crawlRef, crawls.ref),
                    eq(crawlUrlLinks.target, crawlUrls.seq),
                    eq(crawlUrlLinks.kind, 'sitemap'),
                  ),
                ),
            ),
          ),
        )
        .orderBy(asc(crawlUrls.seq))
        .limit(limit)
      return rows.flatMap((row) => (row.seq === null ? [] : [{ ...row, seq: row.seq }]))
    },
  }

  /**
   * Removes the jobs that work on these domains: their crawls' and rechecks'. The domain's rows
   * go by cascade, and a job that finds its crawl gone has nothing left to do; deleting the job
   * too means a running one is not retried, and a queued one never starts.
   */
  const recordFiles = async (
    tx: Pick<typeof db, 'select' | 'insert' | 'update'>,
    domainId: string,
    files: NewCrawlFile[],
    check?: { outcome: 'ok' | 'unreachable' | 'tls-error'; checkedAt: Date; nextCheckAt: Date },
  ) => {
    const [domain] = await tx.select().from(domains).where(eq(domains.id, domainId)).for('update')
    if (!domain || domain.archivedAt) return
    const previous = (await tx.select().from(crawlFiles).where(eq(crawlFiles.domainId, domainId)))
      .filter((row) => row.incidentObserved)
      .map(toCrawlFile)
    const [previousCheck] = await tx
      .select()
      .from(crawlFileChecks)
      .where(eq(crawlFileChecks.domainId, domainId))
    const active = (await tx
      .select()
      .from(siteIncidents)
      .where(
        and(eq(siteIncidents.domainId, domainId), isNull(siteIncidents.resolvedAt)),
      )) as SiteIncident[]
    const now = check?.checkedAt ?? files[files.length - 1]?.fetchedAt ?? new Date()
    if (
      check?.outcome === 'unreachable' &&
      files.some(
        (file) => file.error && /CERT_|TLS_|SSL_|SELF_SIGNED|UNABLE_TO_VERIFY/.test(file.error),
      )
    )
      check = { ...check, outcome: 'tls-error' }
    const changes = detectIncidents({
      origin: `https://${domain.host}/`,
      previous,
      files,
      previousCheck: previousCheck ? toCrawlFileCheck(previousCheck) : null,
      ...(check ? { check } : {}),
      active,
      now,
    })
    for (const file of check && check.outcome !== 'ok' ? [] : files) {
      await tx
        .insert(crawlFiles)
        .values({ ...crawlFileRow(domainId, file), incidentObserved: true })
        .onConflictDoUpdate({
          target: [crawlFiles.domainId, crawlFiles.urlHash],
          set: { ...crawlFileColumns(file), incidentObserved: true },
        })
    }
    if (check) {
      const values = { ...check, requestedAt: null }
      await tx
        .insert(crawlFileChecks)
        .values({ domainId, ...values })
        .onConflictDoUpdate({ target: crawlFileChecks.domainId, set: values })
    }
    const queue = async (id: string, stage: string, details: string) => {
      await tx
        .insert(jobs)
        .values({
          id: incidentAlertJobId(id, stage),
          type: 'incident.alerts',
          payload: JSON.stringify({
            incidentId: id,
            stage,
            observedAt: now.toISOString(),
            details,
          }),
          runAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
    }
    for (const incident of changes.open) {
      const id = randomUUID(),
        event = incident.stage === 'changed'
      await tx.insert(siteIncidents).values({
        ...incident,
        id,
        domainId,
        activeKey: event ? null : `${incident.kind} ${incident.subject}`,
        openedAt: now,
        lastSeenAt: now,
        resolvedAt: event ? now : null,
      })
      await queue(id, incident.stage, incident.details)
    }
    for (const incident of changes.escalate) {
      const old = active.find((i) => i.id === incident.id)!
      await tx
        .update(siteIncidents)
        .set({ stage: incident.stage, details: incident.details, lastSeenAt: now })
        .where(eq(siteIncidents.id, incident.id))
      if (old.stage !== incident.stage) await queue(incident.id, incident.stage, incident.details)
    }
    for (const incident of changes.resolve) {
      await tx
        .update(siteIncidents)
        .set({ activeKey: null, resolvedAt: now, lastSeenAt: now })
        .where(eq(siteIncidents.id, incident.id))
      await queue(incident.id, 'resolved', incident.details)
    }
  }

  const removeJobsOf = async (tx: Pick<typeof db, 'select' | 'delete'>, domainIds: string[]) => {
    if (domainIds.length === 0) return
    const ids = [
      ...domainIds.map(searchConsoleSyncJobId),
      ...(
        await tx
          .select({ id: crawls.jobId, crawlId: crawls.id })
          .from(crawls)
          .where(inArray(crawls.domainId, domainIds))
      ).flatMap((row) => [
        row.id,
        alertJobId(row.crawlId),
        vitalsJobId(row.crawlId),
        vitalsAlertJobId(row.crawlId),
      ]),
      ...(
        await tx
          .select({ id: urlVerifications.jobId })
          .from(urlVerifications)
          .where(inArray(urlVerifications.domainId, domainIds))
      ).map((row) => row.id),
    ]
    ids.push(
      ...(
        await tx
          .select({ id: botTestRuns.jobId })
          .from(botTestRuns)
          .where(inArray(botTestRuns.domainId, domainIds))
      ).map((row) => row.id),
    )
    // The jobs that explain a pair of the domain's crawls (`requestComparison`).
    for (const row of await tx
      .select({ id: crawlComparisons.jobId })
      .from(crawlComparisons)
      .innerJoin(crawls, eq(crawls.ref, crawlComparisons.targetRef))
      .where(and(inArray(crawls.domainId, domainIds), isNotNull(crawlComparisons.jobId)))) {
      if (row.id) ids.push(row.id)
    }
    const incidentIds = await tx
      .select({ id: siteIncidents.id })
      .from(siteIncidents)
      .where(inArray(siteIncidents.domainId, domainIds))
    ids.push(
      ...incidentIds.flatMap((row) =>
        INCIDENT_STAGES.map((stage) => incidentAlertJobId(row.id, stage)),
      ),
    )
    for (const batch of chunk(ids)) await tx.delete(jobs).where(inArray(jobs.id, batch))
  }

  /** Report links with the name of who made each, newest first. */
  const reportLinkRows = async (where: SQL | undefined) =>
    (
      await db
        .select({
          ...getTableColumns(schema.reportLinks),
          creatorName: schema.user.name,
        })
        .from(schema.reportLinks)
        .leftJoin(schema.user, eq(schema.user.id, schema.reportLinks.createdBy))
        .where(where)
        .orderBy(desc(schema.reportLinks.createdAt), desc(schema.reportLinks.id))
    ).map(toReportLink)

  return {
    dialect: 'pg',
    orm: {
      db,
      schema: { user, session: schema.session, account, verification: schema.verification },
    },

    async ping() {
      await db.execute(sql`select 1`)
    },

    checkMigrations,
    async compact() {
      return null
    },

    async migrate(dir) {
      await checkMigrations(dir)
      await migrate(db, { migrationsFolder: dir ?? options.defaultMigrationsDir() })
      await upgradeAuditSemantics()
    },

    async close() {
      await client.end({ timeout: 5 })
    },

    jobs: {
      async enqueue(input) {
        const now = new Date()
        const [row] = await db
          .insert(jobs)
          .values({
            id: randomUUID(),
            type: input.type,
            payload: JSON.stringify(input.payload ?? {}),
            runAt: input.runAt ?? now,
            ...(input.maxAttempts ? { maxAttempts: input.maxAttempts } : {}),
            createdAt: now,
            updatedAt: now,
          })
          .returning()
        return toJob(row!)
      },

      async get(id) {
        const [row] = await db.select().from(jobs).where(eq(jobs.id, id))
        return row ? toJob(row) : null
      },

      async list({ limit = 20, status } = {}) {
        const rows = await db
          .select()
          .from(jobs)
          .where(status ? eq(jobs.status, status) : undefined)
          .orderBy(desc(jobs.createdAt))
          .limit(limit)
        return rows.map(toJob)
      },

      async countByStatus() {
        const rows = await db
          .select({ status: jobs.status, count: sql<number>`count(*)` })
          .from(jobs)
          .groupBy(jobs.status)
        const counts = { ...EMPTY_COUNTS }
        for (const r of rows) counts[r.status] = Number(r.count)
        return counts
      },

      async claim({ workerId, limit, now = new Date(), types, excludeTypes }) {
        // FOR UPDATE SKIP LOCKED: concurrent workers each get a disjoint set of rows.
        const claimed = await db.transaction(async (tx) => {
          const due = await tx
            .select()
            .from(jobs)
            .where(
              and(
                eq(jobs.status, 'pending'),
                lte(jobs.runAt, now),
                types ? inArray(jobs.type, [...types]) : undefined,
                excludeTypes ? notInArray(jobs.type, [...excludeTypes]) : undefined,
              ),
            )
            .orderBy(asc(jobs.runAt), asc(jobs.createdAt))
            .limit(limit)
            .for('update', { skipLocked: true })
          const out = []
          for (const row of due) {
            const patch = {
              status: 'running' as const,
              attempts: row.attempts + 1,
              lockedAt: now,
              lockedBy: workerId,
              updatedAt: now,
            }
            await tx.update(jobs).set(patch).where(eq(jobs.id, row.id))
            out.push({ ...row, ...patch })
          }
          return out
        })
        return claimed.map(toJob)
      },

      async complete({ id, workerId, result }) {
        await db
          .update(jobs)
          .set({
            status: 'completed',
            result: result === undefined ? null : JSON.stringify(result),
            lastError: null,
            lockedAt: null,
            lockedBy: null,
            updatedAt: new Date(),
          })
          .where(and(eq(jobs.id, id), eq(jobs.status, 'running'), eq(jobs.lockedBy, workerId)))
      },

      async fail({ id, workerId, error, retryAt }) {
        await db
          .update(jobs)
          .set({
            status: retryAt ? 'pending' : 'failed',
            ...(retryAt ? { runAt: retryAt } : {}),
            lastError: truncateError(error),
            lockedAt: null,
            lockedBy: null,
            updatedAt: new Date(),
          })
          .where(and(eq(jobs.id, id), eq(jobs.status, 'running'), eq(jobs.lockedBy, workerId)))
      },

      async renewLock({ id, workerId, now = new Date() }) {
        await db
          .update(jobs)
          .set({ lockedAt: now, updatedAt: now })
          .where(and(eq(jobs.id, id), eq(jobs.status, 'running'), eq(jobs.lockedBy, workerId)))
      },

      async release({ id, workerId, runAt }) {
        await db
          .update(jobs)
          .set({
            status: 'pending',
            attempts: sql`${jobs.attempts} - 1`,
            ...(runAt ? { runAt } : {}),
            lockedAt: null,
            lockedBy: null,
            updatedAt: new Date(),
          })
          .where(and(eq(jobs.id, id), eq(jobs.status, 'running'), eq(jobs.lockedBy, workerId)))
      },

      async requeueStale({ lockedBefore }) {
        const now = new Date()
        const stale = and(eq(jobs.status, 'running'), lt(jobs.lockedAt, lockedBefore))
        const reset = {
          lockedAt: null,
          lockedBy: null,
          lastError: JOB_LOCK_EXPIRED_ERROR,
          updatedAt: now,
        }
        return db.transaction(async (tx) => {
          const failed = await tx
            .update(jobs)
            .set({ ...reset, status: 'failed' })
            .where(and(stale, gte(jobs.attempts, jobs.maxAttempts)))
            .returning({ id: jobs.id })
          const requeued = await tx
            .update(jobs)
            .set({ ...reset, status: 'pending', runAt: now })
            .where(stale)
            .returning({ id: jobs.id })
          return failed.length + requeued.length
        })
      },

      async prune({ finishedBefore, failedBefore }) {
        // `updated_at` is when the job last changed: for a finished job, when it ended.
        const old = or(
          and(eq(jobs.status, 'completed'), lt(jobs.updatedAt, finishedBefore)),
          and(eq(jobs.status, 'failed'), lt(jobs.updatedAt, failedBefore)),
        )
        const notInUse = and(
          notInArray(
            jobs.id,
            db
              .select({ id: botTestRuns.jobId })
              .from(botTestRuns)
              .where(isNotNull(botTestRuns.activeKey)),
          ),
          notInArray(
            jobs.id,
            db.select({ id: crawls.jobId }).from(crawls).where(isNotNull(crawls.activeKey)),
          ),
          notInArray(
            jobs.id,
            db
              .select({ id: urlVerifications.jobId })
              .from(urlVerifications)
              .where(isNotNull(urlVerifications.activeKey)),
          ),
        )
        return (await db.delete(jobs).where(and(old, notInUse)).returning({ id: jobs.id })).length
      },
    },

    backups: {
      async request(trigger) {
        const values = backupJobValues(trigger)
        // One statement: of two requests at once, only one finds no job that has not finished.
        const queued = await db
          .insert(jobs)
          .values(values)
          .onConflictDoUpdate({
            target: jobs.id,
            set: values,
            setWhere: inArray(jobs.status, ['completed', 'failed']),
          })
          .returning({ id: jobs.id })
        return queued.length > 0
      },
      async active() {
        const [row] = await db
          .select({ status: jobs.status, payload: jobs.payload })
          .from(jobs)
          .where(and(eq(jobs.id, BACKUP_JOB_ID), inArray(jobs.status, ['pending', 'running'])))
        return row ? toActiveBackup(row) : null
      },
      async add(backup) {
        const [row] = await db.insert(backups).values(backupRow(backup)).returning()
        return row!
      },
      async get(id) {
        const [row] = await db.select().from(backups).where(eq(backups.id, id))
        return row ?? null
      },
      async successful() {
        return db
          .select()
          .from(backups)
          .where(eq(backups.status, 'ok'))
          .orderBy(desc(backups.createdAt), desc(backups.id))
      },
      async failed(limit) {
        return db
          .select()
          .from(backups)
          .where(eq(backups.status, 'failed'))
          .orderBy(desc(backups.createdAt), desc(backups.id))
          .limit(limit)
      },
      async latest({ status, trigger, notAfter }) {
        const [row] = await db
          .select()
          .from(backups)
          .where(
            and(
              eq(backups.status, status),
              trigger ? eq(backups.trigger, trigger) : undefined,
              notAfter ? lte(backups.createdAt, notAfter) : undefined,
            ),
          )
          .orderBy(desc(backups.createdAt), desc(backups.id))
          .limit(1)
        return row ?? null
      },
      async remove(id) {
        const removed = await db
          .delete(backups)
          .where(eq(backups.id, id))
          .returning({ id: backups.id })
        return removed.length > 0
      },
      async pruneFailed(before) {
        const removed = await db
          .delete(backups)
          .where(and(eq(backups.status, 'failed'), lt(backups.createdAt, before)))
          .returning({ id: backups.id })
        return removed.length
      },
    },

    heartbeats: {
      async beat({ workerId, startedAt, build, outdated, now = new Date() }) {
        const values = {
          lastSeenAt: now,
          build: build ? JSON.stringify(build) : null,
          outdated: outdated ?? null,
        }
        await db
          .insert(workerHeartbeats)
          .values({ workerId, startedAt, ...values })
          .onConflictDoUpdate({ target: workerHeartbeats.workerId, set: values })
        await db
          .delete(workerHeartbeats)
          .where(lt(workerHeartbeats.lastSeenAt, new Date(now.getTime() - 24 * 3600_000)))
      },
      async latest() {
        const [row] = await db
          .select()
          .from(workerHeartbeats)
          .orderBy(desc(workerHeartbeats.lastSeenAt))
          .limit(1)
        return row ? toHeartbeat(row) : null
      },
      async recent(since) {
        const rows = await db
          .select()
          .from(workerHeartbeats)
          .where(gte(workerHeartbeats.lastSeenAt, since))
          .orderBy(desc(workerHeartbeats.lastSeenAt))
        return rows.map(toHeartbeat)
      },
    },

    searchConsole,
    vitals: {
      async queueAlerts(crawlId) {
        await db
          .insert(jobs)
          .values({
            id: vitalsAlertJobId(crawlId),
            type: 'vitals.alerts',
            payload: JSON.stringify({ crawlId }),
            runAt: new Date(),
          })
          .onConflictDoNothing()
      },
      async latestCrawl(domainId, before) {
        const [row] = await db
          .select()
          .from(crawls)
          .where(
            and(
              eq(crawls.domainId, domainId),
              eq(crawls.type, 'full'),
              before ? lt(crawls.createdAt, before) : undefined,
              inArray(crawls.status, ['completed', 'incomplete']),
              exists(
                db
                  .select()
                  .from(crawlVitals)
                  .where(
                    and(
                      eq(crawlVitals.crawlId, crawls.id),
                      before ? eq(crawlVitals.status, 'collected') : undefined,
                    ),
                  ),
              ),
            ),
          )
          .orderBy(desc(crawls.createdAt), desc(crawls.id))
          .limit(1)
        return row ? toCrawl(row) : null
      },
      async origins(crawlId) {
        return db.select().from(crawlVitals).where(eq(crawlVitals.crawlId, crawlId))
      },
      async urls(crawlId) {
        return db.select().from(crawlUrlVitals).where(eq(crawlUrlVitals.crawlId, crawlId))
      },
      async saveOrigin(row) {
        await db
          .insert(crawlVitals)
          .values(row)
          .onConflictDoUpdate({ target: [crawlVitals.crawlId, crawlVitals.formFactor], set: row })
      },
      async saveUrl(row) {
        await db
          .insert(crawlUrlVitals)
          .values(row)
          .onConflictDoUpdate({
            target: [
              crawlUrlVitals.crawlId,
              crawlUrlVitals.formFactor,
              crawlUrlVitals.urlHash,
              crawlUrlVitals.source,
            ],
            set: row,
          })
      },
    },
    userPreferences: {
      async favouriteDomainId(userId) {
        const [row] = await db
          .select()
          .from(schema.userPreferences)
          .where(eq(schema.userPreferences.userId, userId))
        return row?.favouriteDomainId ?? null
      },
      async setFavouriteDomain(userId, domainId) {
        await db
          .insert(schema.userPreferences)
          .values({ userId, favouriteDomainId: domainId })
          .onConflictDoUpdate({
            target: schema.userPreferences.userId,
            set: { favouriteDomainId: domainId },
          })
      },
      async locale(userId) {
        const [row] = await db
          .select()
          .from(schema.userPreferences)
          .where(eq(schema.userPreferences.userId, userId))
        return row?.locale ?? null
      },
      async setLocale(userId, locale) {
        await db
          .insert(schema.userPreferences)
          .values({ userId, locale })
          .onConflictDoUpdate({ target: schema.userPreferences.userId, set: { locale } })
      },
    },
    capacity: {
      async initialize(recommended) {
        await db.transaction(async (tx) => {
          const updatedAt = new Date()
          // Claim the migration marker and commit it with the domain writes and notice.
          const claimed = await tx
            .update(settings)
            .set({ value: 'null', updatedAt })
            .where(and(eq(settings.key, CAPACITY_UPGRADE_KEY), eq(settings.value, 'pending')))
            .returning({ key: settings.key })
          const existing = claimed.length > 0
          const values = { value: JSON.stringify(recommended), encrypted: false, updatedAt }
          const saveCapacity = tx.insert(settings).values({ key: CAPACITY_KEY, ...values })
          if (!existing) {
            await saveCapacity.onConflictDoNothing()
            return
          }

          const legacyDomains = await tx
            .select({
              id: domains.id,
              host: domains.host,
              concurrency: crawlSettings.concurrency,
            })
            .from(domains)
            .leftJoin(crawlSettings, eq(crawlSettings.domainId, domains.id))
            .orderBy(asc(domains.host))
          const [priorCapacity] = await tx
            .select({ value: settings.value })
            .from(settings)
            .where(eq(settings.key, CAPACITY_KEY))
          await saveCapacity.onConflictDoUpdate({ target: settings.key, set: values })
          const concurrency = DEFAULT_CRAWL_SETTINGS.concurrency
          for (const domain of legacyDomains) {
            await tx
              .insert(crawlSettings)
              .values({
                domainId: domain.id,
                ...crawlSettingsColumns(DEFAULT_CRAWL_SETTINGS),
                updatedAt,
              })
              .onConflictDoUpdate({
                target: crawlSettings.domainId,
                set: { concurrency, updatedAt },
              })
          }
          const notice: CapacityUpgrade = {
            from: parseJson(priorCapacity?.value ?? null) as CapacityUpgrade['from'],
            to: recommended,
            domains: legacyDomains
              .filter((domain) => (domain.concurrency ?? 2) !== concurrency)
              .map(({ host, concurrency: from }) => ({ host, from: from ?? 2, to: concurrency })),
          }
          await tx
            .update(settings)
            .set({ value: JSON.stringify(notice), updatedAt })
            .where(eq(settings.key, CAPACITY_UPGRADE_KEY))
        })
      },
    },

    settings: {
      async compareAndSet(key, previous, next) {
        const updatedAt = new Date()
        if (!previous) {
          if (!next) return false
          return (
            (
              await db
                .insert(settings)
                .values({ key, ...next, updatedAt })
                .onConflictDoNothing()
                .returning({ key: settings.key })
            ).length > 0
          )
        }
        const match = and(
          eq(settings.key, key),
          eq(settings.value, previous.value),
          eq(settings.encrypted, previous.encrypted),
        )
        const result = next
          ? await db
              .update(settings)
              .set({ ...next, updatedAt })
              .where(match)
              .returning({ key: settings.key })
          : await db.delete(settings).where(match).returning({ key: settings.key })
        return result.length > 0
      },
      async get(key) {
        const [row] = await db.select().from(settings).where(eq(settings.key, key))
        return row ? { value: row.value, encrypted: row.encrypted } : null
      },
      async set(key, value, encrypted) {
        const updatedAt = new Date()
        await db
          .insert(settings)
          .values({ key, value, encrypted, updatedAt })
          .onConflictDoUpdate({ target: settings.key, set: { value, encrypted, updatedAt } })
      },
      async delete(key) {
        await db.delete(settings).where(eq(settings.key, key))
      },
    },

    admin: {
      async findByEmail(email) {
        const [found] = await db.select().from(user).where(eq(user.email, email))
        if (!found) return null
        const [cred] = await db
          .select({ password: account.password })
          .from(account)
          .where(and(eq(account.userId, found.id), eq(account.providerId, CREDENTIAL_PROVIDER)))
        return { id: found.id, email: found.email, passwordHash: cred?.password ?? null }
      },
      async create({ id, email, name, passwordHash }) {
        await db.transaction(async (tx) => {
          await tx.insert(user).values({ id, email, name, role: 'admin', emailVerified: true })
          await tx.insert(account).values({
            id: randomUUID(),
            accountId: id,
            providerId: CREDENTIAL_PROVIDER,
            userId: id,
            password: passwordHash,
          })
        })
      },
      async exists() {
        const rows = await db.select({ id: user.id }).from(user).limit(1)
        return rows.length > 0
      },
    },

    users: {
      async list() {
        const [rows, withPassword] = await Promise.all([
          db.select().from(user).orderBy(asc(user.name), asc(user.email)),
          db
            .select({ userId: account.userId })
            .from(account)
            .where(eq(account.providerId, CREDENTIAL_PROVIDER)),
        ])
        const known = new Set(withPassword.map(({ userId }) => userId))
        return rows.map((row) => toUserRecord(row, known.has(row.id)))
      },
      async get(id) {
        const [row] = await db.select().from(user).where(eq(user.id, id))
        if (!row) return null
        const [cred] = await db
          .select({ id: account.id })
          .from(account)
          .where(and(eq(account.userId, id), eq(account.providerId, CREDENTIAL_PROVIDER)))
        return toUserRecord(row, cred !== undefined)
      },
      async findByEmail(email) {
        const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
        return row ? this.get(row.id) : null
      },
      async create({ email, name, role }) {
        const id = randomUUID()
        await db.insert(user).values({ id, email, name, role, emailVerified: false })
        const created = await this.get(id)
        if (!created) throw new Error(`User ${id} not found after creating it`)
        return created
      },
      async setRole(id, role) {
        return db.transaction(async (tx) => {
          const admins = await lockActiveAdmins(tx)
          const [found] = await tx.select({ id: user.id }).from(user).where(eq(user.id, id))
          if (!found) return 'not-found'
          if (role !== 'admin' && removesLastAdmin(admins, id)) return 'last-admin'
          await tx.update(user).set({ role }).where(eq(user.id, id))
          return 'ok'
        })
      },
      async setDisabled(id, disabled) {
        return db.transaction(async (tx) => {
          const admins = await lockActiveAdmins(tx)
          const [found] = await tx.select({ id: user.id }).from(user).where(eq(user.id, id))
          if (!found) return 'not-found'
          if (disabled && removesLastAdmin(admins, id)) return 'last-admin'
          await tx
            .update(user)
            .set({ disabledAt: disabled ? new Date() : null })
            .where(eq(user.id, id))
          if (disabled) {
            await tx.delete(schema.session).where(eq(schema.session.userId, id))
            await tx.delete(userTokens).where(eq(userTokens.userId, id))
          }
          return 'ok'
        })
      },
      async grantsOf(userId) {
        const rows = await db.select().from(userAccess).where(eq(userAccess.userId, userId))
        return foldGrants(rows).get(userId) ?? []
      },
      async allGrants() {
        return foldGrants(await db.select().from(userAccess))
      },
      async setGrants(userId, grants) {
        return db.transaction(async (tx) => {
          const [found] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId))
          if (!found) return false
          for (const { companyId, domainId } of grants) {
            const [target] = companyId
              ? await tx
                  .select({ id: companies.id })
                  .from(companies)
                  .where(eq(companies.id, companyId))
              : await tx.select({ id: domains.id }).from(domains).where(eq(domains.id, domainId!))
            if (!target) return false
          }
          await tx.delete(userAccess).where(eq(userAccess.userId, userId))
          for (const batch of chunk(accessRows(userId, grants))) {
            await tx.insert(userAccess).values(batch)
          }
          return true
        })
      },
      async addToken(input) {
        await db.insert(userTokens).values(input)
      },
      async findToken(tokenHash, now) {
        const [row] = await db
          .select({ kind: userTokens.kind, userId: userTokens.userId })
          .from(userTokens)
          .innerJoin(user, eq(user.id, userTokens.userId))
          .where(
            and(
              eq(userTokens.tokenHash, tokenHash),
              gt(userTokens.expiresAt, now),
              isNull(user.disabledAt),
            ),
          )
        if (!row) return null
        const found = await this.get(row.userId)
        return found ? { kind: row.kind as UserTokenKind, user: found } : null
      },
      async redeemToken({ tokenHash, passwordHash, now }) {
        return db.transaction(async (tx) => {
          // Locked: of two uses of one link at once, the second finds it gone.
          const [token] = await tx
            .select({ userId: userTokens.userId })
            .from(userTokens)
            .innerJoin(user, eq(user.id, userTokens.userId))
            .where(
              and(
                eq(userTokens.tokenHash, tokenHash),
                gt(userTokens.expiresAt, now),
                isNull(user.disabledAt),
              ),
            )
            .for('update')
          if (!token) return false
          const { userId } = token
          const credential = and(
            eq(account.userId, userId),
            eq(account.providerId, CREDENTIAL_PROVIDER),
          )
          const [existing] = await tx.select({ id: account.id }).from(account).where(credential)
          if (existing) {
            await tx.update(account).set({ password: passwordHash }).where(credential)
          } else {
            await tx.insert(account).values({
              id: randomUUID(),
              accountId: userId,
              providerId: CREDENTIAL_PROVIDER,
              userId,
              password: passwordHash,
            })
          }
          await tx.update(user).set({ emailVerified: true }).where(eq(user.id, userId))
          await tx.delete(userTokens).where(eq(userTokens.userId, userId))
          await tx.delete(schema.session).where(eq(schema.session.userId, userId))
          return true
        })
      },
      async markResetRequested(id, at) {
        await db.update(user).set({ resetRequestedAt: at }).where(eq(user.id, id))
      },
    },

    mail: {
      async record(input) {
        await db.insert(mailDeliveries).values(mailDeliveryRow(input))
      },
      async recent({ limit, outcome }) {
        const rows = await db
          .select()
          .from(mailDeliveries)
          .where(
            outcome === 'sent'
              ? eq(mailDeliveries.status, 'sent')
              : outcome === 'problems'
                ? ne(mailDeliveries.status, 'sent')
                : undefined,
          )
          .orderBy(desc(mailDeliveries.createdAt))
          .limit(limit)
        return rows.map(toMailDelivery)
      },
      async prune({ before, keep }) {
        let removed = (
          await db
            .delete(mailDeliveries)
            .where(lt(mailDeliveries.createdAt, before))
            .returning({ id: mailDeliveries.id })
        ).length
        const edge = (
          await db
            .select({ createdAt: mailDeliveries.createdAt })
            .from(mailDeliveries)
            .orderBy(desc(mailDeliveries.createdAt))
            .limit(1)
            .offset(Math.max(1, keep) - 1)
        )[0]
        if (edge) {
          removed += (
            await db
              .delete(mailDeliveries)
              .where(lt(mailDeliveries.createdAt, edge.createdAt))
              .returning({ id: mailDeliveries.id })
          ).length
        }
        return removed
      },
    },

    alerts: {
      async forUser(userId) {
        const rows = await db
          .select()
          .from(alertSubscriptions)
          .where(eq(alertSubscriptions.userId, userId))
          .orderBy(asc(alertSubscriptions.domainId))
        return rows.map(toAlertSubscription)
      },
      async forDomain(domainId) {
        const rows = await db
          .select()
          .from(alertSubscriptions)
          .where(eq(alertSubscriptions.domainId, domainId))
          .orderBy(asc(alertSubscriptions.userId))
        return rows.map(toAlertSubscription)
      },
      async save({ userId, locale, domains: entries }) {
        await db.transaction(async (tx) => {
          for (const { domainId, kinds } of entries) {
            const known = knownAlertKinds(kinds)
            if (known.length === 0) {
              await tx
                .delete(alertSubscriptions)
                .where(
                  and(
                    eq(alertSubscriptions.userId, userId),
                    eq(alertSubscriptions.domainId, domainId),
                  ),
                )
              continue
            }
            const columns = alertColumns(known, locale)
            await tx
              .insert(alertSubscriptions)
              .values({ userId, domainId, ...columns })
              .onConflictDoUpdate({
                target: [alertSubscriptions.userId, alertSubscriptions.domainId],
                set: columns,
              })
          }
          await tx
            .update(alertSubscriptions)
            .set({ locale })
            .where(eq(alertSubscriptions.userId, userId))
        })
      },
      async claim({ crawlId, userId, kinds }) {
        const taken: AlertKind[] = []
        for (const kind of knownAlertKinds(kinds)) {
          const inserted = await db
            .insert(alertNotices)
            .values({ crawlId, userId, kind })
            .onConflictDoNothing()
            .returning({ kind: alertNotices.kind })
          if (inserted.length > 0) taken.push(kind)
        }
        return taken
      },
      async release({ crawlId, userId, kinds }) {
        await db
          .delete(alertNotices)
          .where(
            and(
              eq(alertNotices.crawlId, crawlId),
              eq(alertNotices.userId, userId),
              inArray(alertNotices.kind, knownAlertKinds(kinds)),
            ),
          )
      },
    },

    companies: {
      async list() {
        // Domains first: every domain read has its company, so the second read can't miss one.
        const domainRows = await db.select().from(domains)
        const companyRows = await db.select().from(companies)
        return groupDomains(companyRows, domainRows)
      },
      async get(id) {
        const [row] = await db.select().from(companies).where(eq(companies.id, id))
        return row ?? null
      },
      async create({ name, host, crawlSettings: initialSettings }) {
        const now = new Date()
        const company = { id: randomUUID(), name, createdAt: now }
        const domain = {
          id: randomUUID(),
          companyId: company.id,
          host,
          createdAt: now,
          archivedAt: null,
        }
        await db.transaction(async (tx) => {
          await tx.insert(companies).values(company)
          await tx.insert(domains).values(domain)
          await tx.insert(crawlSettings).values({
            domainId: domain.id,
            ...crawlSettingsColumns(initialSettings ?? DEFAULT_CRAWL_SETTINGS),
          })
        })
        return { company, domain }
      },
      async rename(id, name) {
        await db.update(companies).set({ name }).where(eq(companies.id, id))
        const [row] = await db.select().from(companies).where(eq(companies.id, id))
        return row ?? null
      },
      async delete(id) {
        return db.transaction(async (tx) => {
          const [company] = await tx.select().from(companies).where(eq(companies.id, id))
          if (!company) return false
          const ids = (
            await tx.select({ id: domains.id }).from(domains).where(eq(domains.companyId, id))
          ).map((row) => row.id)
          await removeJobsOf(tx, ids)
          await tx.delete(companies).where(eq(companies.id, id))
          return true
        })
      },
    },

    domains: {
      async get(id) {
        const [row] = await db.select().from(domains).where(eq(domains.id, id))
        return row ?? null
      },
      async findByHost(host) {
        const [row] = await db
          .select({ domain: domains, company: companies })
          .from(domains)
          .innerJoin(companies, eq(domains.companyId, companies.id))
          .where(eq(domains.host, host))
        return row ? { ...row.domain, company: row.company } : null
      },
      async add({ companyId, host, crawlSettings: initialSettings }) {
        const domain = {
          id: randomUUID(),
          companyId,
          host,
          createdAt: new Date(),
          archivedAt: null,
        }
        await db.transaction(async (tx) => {
          await tx.insert(domains).values(domain)
          await tx.insert(crawlSettings).values({
            domainId: domain.id,
            ...crawlSettingsColumns(initialSettings ?? DEFAULT_CRAWL_SETTINGS),
          })
        })
        return domain
      },
      async archive(id) {
        return db.transaction(async (tx) => {
          const [found] = await tx.select().from(domains).where(eq(domains.id, id))
          if (!found) return null
          const now = new Date()
          if (!found.archivedAt) {
            await tx.update(domains).set({ archivedAt: now }).where(eq(domains.id, id))
          }
          const activeBotRun = await tx
            .select({ id: botTestRuns.id })
            .from(botTestRuns)
            .where(and(eq(botTestRuns.domainId, id), isNotNull(botTestRuns.activeKey)))
          if (activeBotRun.length) {
            const previous = await tx
              .select({ id: botTestRuns.id, jobId: botTestRuns.jobId })
              .from(botTestRuns)
              .where(and(eq(botTestRuns.domainId, id), isNull(botTestRuns.activeKey)))
            if (previous.length) {
              await tx.delete(jobs).where(
                inArray(
                  jobs.id,
                  previous.map((row) => row.jobId),
                ),
              )
              await tx.delete(botTestRuns).where(
                inArray(
                  botTestRuns.id,
                  previous.map((row) => row.id),
                ),
              )
            }
          }
          await tx
            .update(botTestRuns)
            .set({ status: 'cancelled', activeKey: null, finishedAt: now })
            .where(and(eq(botTestRuns.domainId, id), isNotNull(botTestRuns.activeKey)))
          // The same statements as `crawls.cancel` and `verifications.cancel`: the jobs notice
          // at their next check that the crawl is no longer running, and stop requesting.
          const ended = { status: 'cancelled', activeKey: null, finishedAt: now } as const
          await tx
            .update(crawls)
            .set(ended)
            .where(and(eq(crawls.domainId, id), isNotNull(crawls.activeKey)))
          await tx
            .update(urlVerifications)
            .set(ended)
            .where(and(eq(urlVerifications.domainId, id), isNotNull(urlVerifications.activeKey)))
          const [archived] = await tx.select().from(domains).where(eq(domains.id, id))
          return archived ?? null
        })
      },
      async unarchive(id) {
        return db.transaction(async (tx) => {
          const [found] = await tx.select().from(domains).where(eq(domains.id, id))
          if (!found) return null
          const now = new Date()
          await tx.update(domains).set({ archivedAt: null }).where(eq(domains.id, id))
          const schedules = await tx
            .select()
            .from(crawlSchedules)
            .where(and(eq(crawlSchedules.domainId, id), eq(crawlSchedules.enabled, true)))
          for (const row of schedules) {
            await tx
              .update(crawlSchedules)
              .set({ nextRunAt: nextScheduledRun(toCrawlSchedule(row), now) })
              .where(eq(crawlSchedules.id, row.id))
          }
          const [active] = await tx.select().from(domains).where(eq(domains.id, id))
          return active ?? null
        })
      },
      async move({ id, companyId }) {
        return db.transaction(async (tx) => {
          const [company] = await tx.select().from(companies).where(eq(companies.id, companyId))
          if (!company) return null
          await tx.update(domains).set({ companyId }).where(eq(domains.id, id))
          const [moved] = await tx.select().from(domains).where(eq(domains.id, id))
          return moved ?? null
        })
      },
      async delete(id) {
        return db.transaction(async (tx) => {
          const [found] = await tx.select().from(domains).where(eq(domains.id, id))
          if (!found) return false
          await removeJobsOf(tx, [id])
          await tx.delete(domains).where(eq(domains.id, id))
          return true
        })
      },
      async usage() {
        return foldUsage(await db.select({ id: domains.id }).from(domains), {
          crawls: await db
            .select({ domainId: crawls.domainId, n: sql<number>`count(*)` })
            .from(crawls)
            .groupBy(crawls.domainId),
          urls: await db
            .select({ domainId: crawls.domainId, n: sql<number>`count(*)` })
            .from(crawlUrls)
            .innerJoin(crawls, eq(crawlUrls.crawlId, crawls.id))
            .groupBy(crawls.domainId),
          rules: await db
            .select({ domainId: auditRules.domainId, n: sql<number>`count(*)` })
            .from(auditRules)
            .groupBy(auditRules.domainId),
          rechecks: await db
            .select({ domainId: urlVerifications.domainId, n: sql<number>`count(*)` })
            .from(urlVerifications)
            .groupBy(urlVerifications.domainId),
          schedules: await db
            .select({ domainId: crawlSchedules.domainId, n: sql<number>`count(*)` })
            .from(crawlSchedules)
            .groupBy(crawlSchedules.domainId),
          priorityUrls: await db
            .select({ domainId: priorityUrls.domainId, n: sql<number>`count(*)` })
            .from(priorityUrls)
            .groupBy(priorityUrls.domainId),
          crawlFiles: await db
            .select({ domainId: crawlFiles.domainId, n: sql<number>`count(*)` })
            .from(crawlFiles)
            .groupBy(crawlFiles.domainId),
        })
      },
    },

    crawls: {
      async requestSecrets(domainId) {
        const row = (
          await db.select().from(crawlSettings).where(eq(crawlSettings.domainId, domainId))
        )[0]
        return row?.requestSecrets ?? null
      },
      async saveRequestSecrets(domainId, encrypted) {
        await this.saveSettings(domainId, await this.settings(domainId))
        await db
          .update(crawlSettings)
          .set({ requestSecrets: encrypted })
          .where(eq(crawlSettings.domainId, domainId))
      },
      async settings(domainId) {
        const row = (
          await db.select().from(crawlSettings).where(eq(crawlSettings.domainId, domainId))
        )[0]
        if (!row) return { ...DEFAULT_CRAWL_SETTINGS }
        return toCrawlSettings(row)
      },

      async enabledFiles() {
        return enabledFilesByDomain(await db.select().from(crawlSettings))
      },

      async saveIgnoredParameters(domainId, patterns) {
        const values = { ignoredParameters: JSON.stringify(patterns), updatedAt: new Date() }
        await db
          .insert(crawlSettings)
          .values({ domainId, ...crawlSettingsColumns(DEFAULT_CRAWL_SETTINGS), ...values })
          .onConflictDoUpdate({ target: crawlSettings.domainId, set: values })
      },

      async saveSettings(domainId, input) {
        const values = crawlSettingsColumns(input)
        const updatedAt = new Date()
        await db
          .insert(crawlSettings)
          .values({ domainId, ...values, updatedAt })
          .onConflictDoUpdate({ target: crawlSettings.domainId, set: { ...values, updatedAt } })
      },

      async start({ domainId, type, trigger, seedUrls, build }) {
        const now = new Date()
        const id = randomUUID()
        const jobId = randomUUID()
        try {
          // Two crawls of different domains can take the same next number at once: the unique
          // `ref` refuses the second, which then takes the one after.
          for (let attempt = 1; ; attempt++) {
            try {
              await db.transaction(async (tx) => {
                await assertNotArchived(tx, domainId)
                const [snapshot] = await tx
                  .select()
                  .from(crawlSettings)
                  .where(eq(crawlSettings.domainId, domainId))
                await tx.insert(jobs).values(crawlJobValues(id, jobId, now))
                const [last] = await tx.select({ ref: max(crawls.ref) }).from(crawls)
                await tx.insert(crawls).values({
                  id,
                  domainId,
                  type,
                  trigger,
                  admissionDropped: false,
                  seedUrls: seedUrls ? JSON.stringify(seedUrls) : null,
                  ...crawlStartColumns(snapshot, build),
                  jobId,
                  activeKey: domainId,
                  ref: (last?.ref ?? 0) + 1,
                  createdAt: now,
                })
              })
              break
            } catch (error) {
              if (error instanceof DomainArchivedError || attempt >= 5) throw error
              if (await this.active(domainId)) throw error
            }
          }
        } catch (error) {
          if (error instanceof DomainArchivedError) throw error
          // Lost the race on the unique `active_key`: some other crawl of this domain is active.
          if (await this.active(domainId)) return null
          throw error
        }
        return this.get(id)
      },

      async get(id) {
        const row = (await db.select().from(crawls).where(eq(crawls.id, id)))[0]
        return row ? toCrawl(row) : null
      },

      async getInDomain(domainId, id) {
        const row = (
          await db
            .select()
            .from(crawls)
            .where(and(eq(crawls.id, id), eq(crawls.domainId, domainId)))
        )[0]
        return row ? toCrawl(row) : null
      },

      async active(domainId) {
        const row = (await db.select().from(crawls).where(eq(crawls.activeKey, domainId)))[0]
        return row ? toCrawl(row) : null
      },

      async list(domainId, { limit = 20, type } = {}) {
        const rows = await db
          .select()
          .from(crawls)
          .where(and(eq(crawls.domainId, domainId), type ? eq(crawls.type, type) : undefined))
          .orderBy(desc(crawls.createdAt))
          .limit(limit)
        return rows.map(toCrawl)
      },

      async latestWithResults(domainId, type, mode) {
        const row = (
          await db
            .select()
            .from(crawls)
            .where(
              and(
                eq(crawls.domainId, domainId),
                eq(crawls.type, type),
                mode ? like(crawls.rendering, `%"mode":"${mode}"%`) : undefined,
                inArray(crawls.status, ['completed', 'incomplete']),
                mode ? undefined : eq(crawls.pruned, false),
              ),
            )
            .orderBy(desc(crawls.createdAt))
            .limit(1)
        )[0]
        return row ? toCrawl(row) : null
      },

      async latestMeasuredRender() {
        const [row] = await db
          .select({ metrics: crawls.capacityMetrics })
          .from(crawls)
          .where(
            and(
              eq(crawls.type, 'full'),
              inArray(crawls.status, ['completed', 'incomplete']),
              notLike(crawls.capacityMetrics, '%"heapP95":null%'),
            ),
          )
          .orderBy(desc(crawls.finishedAt))
          .limit(1)
        return parseJson(row?.metrics ?? null) as Awaited<
          ReturnType<Database['crawls']['latestMeasuredRender']>
        >
      },

      async recordSlowdown(crawlId) {
        await db
          .update(crawls)
          .set({ siteSlowdown: true })
          .where(and(eq(crawls.id, crawlId), isNotNull(crawls.activeKey)))
      },

      async measureCapacity(crawlId, rendered) {
        const responses = await db
          .select({
            ms: crawlUrls.responseTimeMs,
            status: crawlUrls.statusCode,
            count: count(),
          })
          .from(crawlUrls)
          .where(
            and(
              eq(crawlUrls.crawlId, crawlId),
              eq(crawlUrls.scope, 'internal'),
              isNotNull(crawlUrls.fetchedAt),
            ),
          )
          .groupBy(crawlUrls.responseTimeMs, crawlUrls.statusCode)
        const [crawl] = await db
          .select({ slowed: crawls.siteSlowdown })
          .from(crawls)
          .where(eq(crawls.id, crawlId))
        const summary = summarizeCapacity(
          responses,
          crawl?.slowed === true ||
            responses.some(({ status }) => status === 429 || status === 503),
        )
        if (rendered) {
          let after = ''
          for (;;) {
            const batch = await db
              .select({
                hash: crawlUrlRenders.urlHash,
                status: crawlUrlRenders.status,
                durationMs: crawlUrlRenders.durationMs,
                settled: crawlUrlRenders.settled,
                data: crawlUrlRenders.data,
              })
              .from(crawlUrlRenders)
              .where(and(eq(crawlUrlRenders.crawlId, crawlId), gt(crawlUrlRenders.urlHash, after)))
              .orderBy(asc(crawlUrlRenders.urlHash))
              .limit(200)
            if (!batch.length) break
            for (const row of batch) summary.render(row)
            after = batch.at(-1)!.hash
          }
        }
        return summary.result()
      },

      async portfolio({ recent = 8 } = {}) {
        const ranked = db
          .select({
            id: crawls.id,
            rank: sql<number>`row_number() over (partition by ${crawls.domainId} order by ${crawls.createdAt} desc)`.as(
              'rank',
            ),
          })
          .from(crawls)
          .where(
            and(
              eq(crawls.type, 'full'),
              inArray(crawls.status, ['completed', 'incomplete', 'failed', 'cancelled']),
            ),
          )
          .as('ranked')
        const { robots: _r, seedUrls: _s, auditSnapshot: _a, ...columns } = getTableColumns(crawls)
        const rows = await db
          .select(columns)
          .from(crawls)
          .where(
            inArray(
              crawls.id,
              db.select({ id: ranked.id }).from(ranked).where(lte(ranked.rank, recent)),
            ),
          )
          .orderBy(desc(crawls.createdAt))
        const active = await db
          .select({ domainId: crawls.domainId })
          .from(crawls)
          .where(isNotNull(crawls.activeKey))
        return foldPortfolio(
          rows.map((row) => ({ ...row, robots: null, seedUrls: null, auditSnapshot: null })),
          active,
        )
      },

      async listStructureUrls(crawlId, { after, limit }) {
        const rows = await db
          .select({
            urlHash: crawlUrls.urlHash,
            url: crawlUrls.url,
            kind: crawlUrls.kind,
            statusCode: crawlUrls.statusCode,
            state: crawlUrls.state,
          })
          .from(crawlUrls)
          .where(
            and(
              eq(crawlUrls.crawlId, crawlId),
              eq(crawlUrls.scope, 'internal'),
              after === null ? undefined : gt(crawlUrls.urlHash, after),
            ),
          )
          .orderBy(asc(crawlUrls.urlHash))
          .limit(limit)
        return rows as StructureUrl[]
      },

      async outdatedAnalyses(catalog, limit) {
        const rows = await db
          .select()
          .from(crawls)
          .where(
            and(
              isNotNull(crawls.pagesWorstIssueCount),
              inArray(crawls.status, ['completed', 'incomplete']),
              eq(crawls.pruned, false),
              or(isNull(crawls.issueCatalog), ne(crawls.issueCatalog, catalog)),
            ),
          )
          .orderBy(asc(crawls.createdAt))
          .limit(limit)
        return rows.map(toCrawl)
      },

      async markRunning(id, build, renderSlots, extractionVersion) {
        return db.transaction(async (tx) => {
          const active = and(eq(crawls.id, id), isNotNull(crawls.activeKey))
          const [current] = await tx.select().from(crawls).where(active).for('update')
          if (!current) return null
          const [row] = await tx
            .update(crawls)
            .set({
              status: 'running',
              rendering:
                renderSlots === undefined
                  ? undefined
                  : recordRenderSlots(current.rendering, [renderSlots]),
              startedAt: current.startedAt ?? new Date(),
              runBuilds: build
                ? recordRunBuild(current.runBuilds, build, current.startedAt !== null)
                : current.runBuilds,
              extractionVersions:
                extractionVersion === undefined
                  ? undefined
                  : recordExtractionVersion(
                      current.extractionVersions,
                      extractionVersion,
                      current.startedAt !== null,
                    ),
            })
            .where(active)
            .returning()
          return row ? toCrawl(row) : null
        })
      },

      async updateCounts(id, counts) {
        await db
          .update(crawls)
          .set(counts)
          .where(and(eq(crawls.id, id), isNotNull(crawls.activeKey)))
      },

      async saveRobots(id, robots) {
        await db
          .update(crawls)
          .set({ robots: crawlRobotsColumn(robots) })
          .where(eq(crawls.id, id))
      },

      async finish(id, { status, error, observations, capacity }) {
        const counts = await this.countUrls(id)
        return db.transaction(async (tx) => {
          const crawl = (
            await tx
              .select({ type: crawls.type, domainId: crawls.domainId, rendering: crawls.rendering })
              .from(crawls)
              .where(eq(crawls.id, id))
          )[0]
          const result = await tx
            .update(crawls)
            .set({
              ...counts,
              capacityMetrics: capacity ? JSON.stringify(capacity.metrics) : undefined,
              rendering:
                crawl && capacity ? recordRenderSlots(crawl.rendering, capacity.slots) : undefined,
              pairedSummary: observations ? JSON.stringify(observations.summary) : null,
              status,
              error: error === undefined ? null : truncateError(error),
              activeKey: null,
              finishedAt: new Date(),
            })
            .where(and(eq(crawls.id, id), isNotNull(crawls.activeKey)))
          if (result.count === 0) return false
          if (observations?.pairs.length) {
            await tx.insert(crawlAnswerPairs).values(
              observations.pairs.map((pair) => ({
                crawlId: id,
                sourceHash: pair.sourceHash,
                detail: JSON.stringify(pair),
              })),
            )
          }
          // The one place a crawl ends: whoever asked to be told hears of a full crawl from here.
          if (crawl?.type === 'full') {
            await tx.insert(jobs).values(alertJobValues(id, new Date())).onConflictDoNothing()
            const [key] = await tx
              .select()
              .from(settings)
              .where(eq(settings.key, GOOGLE_VITALS_KEY))
            const [config] = await tx
              .select()
              .from(crawlSettings)
              .where(eq(crawlSettings.domainId, crawl.domainId))
            if (key && config?.collectVitals !== false)
              await tx.insert(jobs).values(vitalsJobValues(id, new Date())).onConflictDoNothing()
          }
          return true
        })
      },

      async cancel(id) {
        const result = await db
          .update(crawls)
          .set({ status: 'cancelled', activeKey: null, finishedAt: new Date() })
          .where(and(eq(crawls.id, id), isNotNull(crawls.activeKey)))
        return result.count > 0
      },

      async failOrphaned() {
        const orphans = await db
          .select({ id: crawls.id, jobError: jobs.lastError })
          .from(crawls)
          .innerJoin(jobs, eq(crawls.jobId, jobs.id))
          .where(and(isNotNull(crawls.activeKey), inArray(jobs.status, ['failed', 'completed'])))
        let failed = 0
        for (const orphan of orphans) {
          const ended = await this.finish(orphan.id, {
            status: 'failed',
            error: orphan.jobError ?? 'The crawl job ended unexpectedly',
          })
          if (ended) failed++
        }
        return failed
      },

      async prune({ domainId, type, keep }) {
        const candidates = await db
          .select({ id: crawls.id, status: crawls.status })
          .from(crawls)
          .where(
            and(
              eq(crawls.domainId, domainId),
              eq(crawls.type, type),
              isNull(crawls.activeKey),
              eq(crawls.pruned, false),
            ),
          )
          .orderBy(desc(crawls.createdAt), desc(crawls.ref))
        let usable = 0
        const expired = candidates
          .filter((crawl) => {
            if (crawl.status !== 'completed' && crawl.status !== 'incomplete') return true
            usable++
            return keep !== null && usable > keep
          })
          .map((crawl) => crawl.id)
        if (expired.length === 0) return 0
        const usableIds = new Set(
          candidates
            .filter((crawl) => crawl.status === 'completed' || crawl.status === 'incomplete')
            .map((crawl) => crawl.id),
        )
        for (const crawlId of expired) {
          // What each URL of a usable full crawl was stays, compact, for the history of a URL.
          const keepHistory = type === 'full' && usableIds.has(crawlId)
          await db.transaction(async (tx) => {
            // The crawl first: a claim of a pair holds it in share mode (`begin`,
            // `requestComparison`), so this waits for one in progress, and none can start until the
            // crawl is marked pruned. `no key update`: the foreign-key checks of a run's writes
            // (key share) are not blocked, so a run that is saving finishes instead of deadlocking.
            const [crawl] = await tx
              .select({ ref: crawls.ref, pruned: crawls.pruned })
              .from(crawls)
              .where(eq(crawls.id, crawlId))
              .for('no key update')
            if (!crawl || crawl.pruned) return
            if (keepHistory) await writeHistory(tx, crawlId)
            if (crawl.ref != null) {
              const ref = crawl.ref
              // Why URLs differ goes with the results it explains: the header first (a run that is
              // saving holds it), then its rows, so no row outlives it.
              // What changed since the crawl before is only kept for crawls with their results.
              await tx.delete(crawlChangeSummaries).where(eq(crawlChangeSummaries.targetRef, ref))
              const headers = await tx
                .delete(crawlComparisons)
                .where(or(eq(crawlComparisons.baseRef, ref), eq(crawlComparisons.targetRef, ref)))
                .returning({ jobId: crawlComparisons.jobId })
              // Their jobs that have not started have nothing left to explain.
              const queued = headers.flatMap((header) => (header.jobId ? [header.jobId] : []))
              if (queued.length > 0)
                await tx
                  .delete(jobs)
                  .where(and(inArray(jobs.id, queued), eq(jobs.status, 'pending')))
              await tx
                .delete(crawlComparisonUrls)
                .where(
                  or(eq(crawlComparisonUrls.baseRef, ref), eq(crawlComparisonUrls.targetRef, ref)),
                )
              await tx.delete(crawlUrlLinks).where(eq(crawlUrlLinks.crawlRef, ref))
            }
            await tx.delete(crawlUrlIssues).where(eq(crawlUrlIssues.crawlId, crawlId))
            await tx
              .delete(crawlUrlAcceptedIssues)
              .where(eq(crawlUrlAcceptedIssues.crawlId, crawlId))
            await tx.delete(crawlUrlAudit).where(eq(crawlUrlAudit.crawlId, crawlId))
            await tx.delete(crawlSitemapHreflang).where(eq(crawlSitemapHreflang.crawlId, crawlId))
            await tx.delete(crawlUrlRenders).where(eq(crawlUrlRenders.crawlId, crawlId))
            await tx.delete(crawlUrlVitals).where(eq(crawlUrlVitals.crawlId, crawlId))
            await tx.delete(crawlUrls).where(eq(crawlUrls.crawlId, crawlId))
            await tx
              .update(crawls)
              .set({ pruned: true, history: keepHistory })
              .where(eq(crawls.id, crawlId))
          })
        }
        return expired.length
      },

      async expireHistory({ now, defaultDays }) {
        const rows = await db
          .select({
            id: crawls.id,
            finishedAt: crawls.finishedAt,
            createdAt: crawls.createdAt,
            saved: crawlSettings.domainId,
            days: crawlSettings.historyDays,
          })
          .from(crawls)
          .innerJoin(domains, eq(domains.id, crawls.domainId))
          .leftJoin(crawlSettings, eq(crawlSettings.domainId, crawls.domainId))
          // An archived domain keeps everything it had, history included.
          .where(and(eq(crawls.history, true), isNull(domains.archivedAt)))
        const expired = rows
          .filter((row) => historyExpired(row, now, defaultDays))
          .map((row) => row.id)
        for (const batch of chunk(expired)) {
          await db.transaction(async (tx) => {
            await tx.delete(crawlUrlHistory).where(inArray(crawlUrlHistory.crawlId, batch))
            await tx.update(crawls).set({ history: false }).where(inArray(crawls.id, batch))
          })
        }
        return expired.length
      },

      async addUrls(crawlId, urls) {
        for (const batch of chunk(urls)) {
          await db
            .insert(crawlUrls)
            .values(batch.map((url) => newCrawlUrlRow(crawlId, url)))
            .onConflictDoNothing()
        }
      },

      async markAdmissionDropped(crawlId) {
        await db.update(crawls).set({ admissionDropped: true }).where(eq(crawls.id, crawlId))
      },
      async extendRetryAfter(crawlId, until) {
        await db
          .update(crawls)
          .set({ retryAfterUntil: until })
          .where(
            and(
              eq(crawls.id, crawlId),
              or(isNull(crawls.retryAfterUntil), lt(crawls.retryAfterUntil, until)),
            ),
          )
      },

      async pairedCandidates(crawlId) {
        const eligible = and(
          eq(crawlUrls.crawlId, crawlId),
          eq(crawlUrls.scope, 'internal'),
          eq(crawlUrls.state, 'done'),
          eq(crawlUrls.kind, 'page'),
          isNull(crawlUrls.secondAttempt),
          gte(crawlUrls.statusCode, 200),
          ne(crawlUrls.statusCode, 206),
          lt(crawlUrls.statusCode, 300),
          sql`coalesce(${crawlUrls.data}::jsonb ->> 'truncated', 'false') = 'false'`,
        )
        const [total] = await db
          .select({ count: sql<number>`count(*)` })
          .from(crawlUrls)
          .where(eligible)
        const hashes = await pairedQueryHashes((after) =>
          db
            .select({ urlHash: crawlUrls.urlHash, url: crawlUrls.url })
            .from(crawlUrls)
            .where(and(eligible, like(crawlUrls.url, '%?%'), gt(crawlUrls.urlHash, after)))
            .orderBy(asc(crawlUrls.urlHash))
            .limit(256),
        )
        const queryRows = hashes.length
          ? await db
              .select()
              .from(crawlUrls)
              .where(and(eligible, inArray(crawlUrls.urlHash, hashes)))
          : []
        const query = hashes.map((hash) => queryRows.find((row) => row.urlHash === hash)!)
        const general = await db
          .select()
          .from(crawlUrls)
          .where(
            and(
              eligible,
              query.length
                ? notInArray(
                    crawlUrls.urlHash,
                    query.map((row) => row.urlHash),
                  )
                : undefined,
            ),
          )
          .orderBy(asc(crawlUrls.urlHash), asc(crawlUrls.url))
          .limit(16)
        return { eligible: Number(total?.count ?? 0), rows: [...query, ...general].map(toCrawlUrl) }
      },

      async servedAnchorBatch(crawlId, ref, seq, after) {
        return db
          .selectDistinct({ hash: crawlUrls.urlHash, url: crawlUrls.url })
          .from(crawlUrlLinks)
          .innerJoin(
            crawlUrls,
            and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.seq, crawlUrlLinks.target)),
          )
          .where(
            and(
              eq(crawlUrlLinks.crawlRef, ref),
              eq(crawlUrlLinks.source, seq),
              inArray(crawlUrlLinks.kind, ['anchor', 'anchor-nofollow']),
              or(isNull(crawlUrlLinks.rendered), eq(crawlUrlLinks.rendered, 0)),
              eq(crawlUrls.scope, 'internal'),
              gt(crawlUrls.urlHash, after),
            ),
          )
          .orderBy(asc(crawlUrls.urlHash))
          .limit(256)
      },

      async answerPairs(crawlId, sourceHashes) {
        // A crawl has at most 24 pairs, even when WP4 requests many source URLs.
        const wanted = new Set(sourceHashes)
        const rows = await db
          .select()
          .from(crawlAnswerPairs)
          .where(eq(crawlAnswerPairs.crawlId, crawlId))
        return rows
          .filter((row) => wanted.has(row.sourceHash))
          .map((row) => JSON.parse(row.detail) as AnswerPair)
      },

      async nextQueued(crawlId, limit) {
        const rows = await db
          .select({
            url: crawlUrls.url,
            urlHash: crawlUrls.urlHash,
            scope: crawlUrls.scope,
            source: crawlUrls.source,
            depth: crawlUrls.depth,
            seq: crawlUrls.seq,
            foundFrom: crawlUrls.foundFrom,
            foundKind: crawlUrls.foundKind,
          })
          .from(crawlUrls)
          .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.state, 'queued')))
          .orderBy(
            asc(crawlUrls.depth),
            asc(isNull(crawlUrls.seq)),
            asc(crawlUrls.seq),
            asc(crawlUrls.urlHash),
          )
          .limit(limit)
        return rows as NewCrawlUrl[]
      },

      async transientFailureCandidates({ crawlId, ref, guessSources, after, limit }) {
        return db
          .select({ urlHash: crawlUrls.urlHash, error: crawlUrls.error })
          .from(crawlUrls)
          .where(
            and(
              eq(crawlUrls.crawlId, crawlId),
              eq(crawlUrls.scope, 'internal'),
              eq(crawlUrls.state, 'done'),
              gt(crawlUrls.urlHash, after),
              or(
                eq(crawlUrls.statusCode, 429),
                and(gte(crawlUrls.statusCode, 500), lt(crawlUrls.statusCode, 600)),
                and(isNull(crawlUrls.statusCode), isNotNull(crawlUrls.error)),
              ),
              guessSources.length === 0
                ? undefined
                : or(
                    notInArray(crawlUrls.source, [...guessSources]),
                    exists(
                      db
                        .select({ source: crawlUrlLinks.source })
                        .from(crawlUrlLinks)
                        .where(
                          and(
                            eq(crawlUrlLinks.crawlRef, ref ?? -1),
                            eq(crawlUrlLinks.target, crawlUrls.seq),
                            ne(crawlUrlLinks.source, crawlUrls.seq),
                            ne(crawlUrlLinks.kind, 'redirect'),
                          ),
                        ),
                    ),
                  ),
            ),
          )
          .orderBy(asc(crawlUrls.urlHash))
          .limit(limit)
      },

      async planSecondPass(crawlId, pass, hashes) {
        return db.transaction(async (tx) => {
          const claimed = await tx
            .update(crawls)
            .set({ secondPass: JSON.stringify(pass) })
            .where(
              and(eq(crawls.id, crawlId), eq(crawls.status, 'running'), isNull(crawls.secondPass)),
            )
            .returning({ id: crawls.id })
          if (claimed.length === 0) return false
          for (const batch of chunk(hashes)) {
            await tx
              .update(crawlUrls)
              .set({ secondAttempt: 'queued' })
              .where(and(eq(crawlUrls.crawlId, crawlId), inArray(crawlUrls.urlHash, batch)))
          }
          return true
        })
      },

      async nextSecondAttempt(crawlId, limit) {
        const rows = await db
          .select()
          .from(crawlUrls)
          .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.secondAttempt, 'queued')))
          .orderBy(
            asc(crawlUrls.depth),
            asc(isNull(crawlUrls.seq)),
            asc(crawlUrls.seq),
            asc(crawlUrls.urlHash),
          )
          .limit(limit)
        return rows.map((row): SecondAttemptCandidate => {
          const { data, ...url } = toCrawlUrl(row)
          return { ...url, seq: url.seq ?? 0, firstRequestFailure: data?.firstRequestFailure }
        })
      },

      async claimSecondAttempt(crawlId, urlHash) {
        const rows = await db
          .update(crawlUrls)
          .set({ secondAttempt: 'started' })
          .where(
            and(
              eq(crawlUrls.crawlId, crawlId),
              eq(crawlUrls.urlHash, urlHash),
              eq(crawlUrls.secondAttempt, 'queued'),
              exists(
                db
                  .select({ id: crawls.id })
                  .from(crawls)
                  .where(and(eq(crawls.id, crawlId), eq(crawls.status, 'running'))),
              ),
            ),
          )
          .returning({ hash: crawlUrls.urlHash })
        return rows.length > 0
      },

      async finishSecondPass(crawlId, skip) {
        await db.transaction(async (tx) => {
          const rows = await tx
            .select({ state: crawlUrls.secondAttempt, count: sql<number>`count(*)` })
            .from(crawlUrls)
            .where(and(eq(crawlUrls.crawlId, crawlId), isNotNull(crawlUrls.secondAttempt)))
            .groupBy(crawlUrls.secondAttempt)
          const counts = new Map(rows.map(({ state, count }) => [state, Number(count)]))
          if (counts.has('queued') && !skip) return
          const totals = {
            answered: counts.get('answered') ?? 0,
            failed: counts.get('failed') ?? 0,
            unconfirmed: counts.get('started') ?? 0,
          }
          const pass = skip
            ? { state: 'skipped', reason: skip, ...totals }
            : { state: 'done', ...totals }
          await tx
            .update(crawls)
            .set({ secondPass: JSON.stringify(pass) })
            .where(and(eq(crawls.id, crawlId), eq(crawls.status, 'running')))
          if (skip) {
            await tx
              .update(crawlUrls)
              .set({ secondAttempt: null })
              .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.secondAttempt, 'queued')))
          }
        })
      },

      async secondAttemptedUrls(crawlId) {
        const rows = await db
          .select({ url: crawlUrls.url })
          .from(crawlUrls)
          .where(and(eq(crawlUrls.crawlId, crawlId), isNotNull(crawlUrls.secondAttempt)))
        return rows.map(({ url }) => url)
      },

      async knownUrls(crawlId) {
        return await db
          .select({ urlHash: crawlUrls.urlHash, scope: crawlUrls.scope, seq: crawlUrls.seq })
          .from(crawlUrls)
          .where(eq(crawlUrls.crawlId, crawlId))
      },

      async renderOf(crawlId, urlHash) {
        const rows = await db
          .select()
          .from(crawlUrlRenders)
          .where(and(eq(crawlUrlRenders.crawlId, crawlId), eq(crawlUrlRenders.urlHash, urlHash)))
        const row = rows[0]
        return row ? { ...row, data: JSON.parse(row.data) as CrawlUrlRender['data'] } : null
      },
      async renders(crawlId) {
        const rows = await db
          .select()
          .from(crawlUrlRenders)
          .where(eq(crawlUrlRenders.crawlId, crawlId))
        return rows.map((row) => ({
          ...row,
          data: JSON.parse(row.data) as CrawlUrlRender['data'],
        }))
      },
      async renderStatesOf(crawlId, urlHashes) {
        const states = new Map<string, RenderState>()
        for (const batch of chunk([...new Set(urlHashes)])) {
          const rows = await db
            .select({ urlHash: crawlUrlRenders.urlHash, state: renderState })
            .from(crawlUrlRenders)
            .innerJoin(
              renderedUrls,
              and(
                eq(renderedUrls.crawlId, crawlUrlRenders.crawlId),
                eq(renderedUrls.urlHash, crawlUrlRenders.urlHash),
              ),
            )
            .where(
              and(eq(crawlUrlRenders.crawlId, crawlId), inArray(crawlUrlRenders.urlHash, batch)),
            )
          for (const row of rows) states.set(row.urlHash, row.state)
        }
        return states
      },
      async renderCounts(crawlIds) {
        const counts = new Map<string, RenderCounts>()
        for (const batch of chunk([...new Set(crawlIds)])) {
          const rows = await db
            .select({
              crawlId: crawlUrlRenders.crawlId,
              state: renderState,
              count: sql<number>`count(*)`,
            })
            .from(crawlUrlRenders)
            .innerJoin(
              renderedUrls,
              and(
                eq(renderedUrls.crawlId, crawlUrlRenders.crawlId),
                eq(renderedUrls.urlHash, crawlUrlRenders.urlHash),
              ),
            )
            .where(inArray(crawlUrlRenders.crawlId, batch))
            .groupBy(sql`1`, sql`2`)
          for (const row of rows) {
            const found = counts.get(row.crawlId) ?? emptyRenderCounts()
            found[row.state] += Number(row.count)
            counts.set(row.crawlId, found)
          }
        }
        return counts
      },
      async renderedLinksOf(crawlId, urlHash, limit) {
        const scope = await linkScope(crawlId, urlHash)
        if (!scope) return { served: 0, total: 0, items: [] }
        const anchors = ['anchor', 'anchor-nofollow'] as const
        const from = and(
          eq(crawlUrlLinks.crawlRef, scope.ref),
          eq(crawlUrlLinks.source, scope.seq),
          inArray(crawlUrlLinks.kind, anchors),
          eq(crawlUrls.scope, 'internal'),
        )
        const join = crawlLinkJoin(crawlUrlLinks, crawlUrls, 'out', crawlId)
        // What the served HTML links to, as the targets of the anchors that were not found by rendering.
        const servedTargets = db
          .select({ target: servedLinks.target })
          .from(servedLinks)
          .where(
            and(
              eq(servedLinks.crawlRef, scope.ref),
              eq(servedLinks.source, scope.seq),
              inArray(servedLinks.kind, anchors),
              isNull(servedLinks.rendered),
            ),
          )
        const onlyRendered = and(
          from,
          eq(crawlUrlLinks.rendered, 1),
          notInArray(crawlUrlLinks.target, servedTargets),
        )
        const served = db
          .select({ count: sql<number>`count(distinct ${crawlUrls.urlHash})` })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, join)
          .where(and(from, isNull(crawlUrlLinks.rendered)))
        const total = db
          .select({ count: sql<number>`count(distinct ${crawlUrls.urlHash})` })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, join)
          .where(onlyRendered)
        const rows = db
          .selectDistinct({ url: crawlUrls.url, urlHash: crawlUrls.urlHash })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, join)
          .where(onlyRendered)
          .orderBy(asc(crawlUrls.url), asc(crawlUrls.urlHash))
          .limit(limit)
        const [servedRow, totalRow, items] = await Promise.all([served, total, rows])

        return {
          served: Number(servedRow[0]?.count ?? 0),
          total: Number(totalRow[0]?.count ?? 0),
          items,
        }
      },
      async saveBrowserWait(crawlId, milliseconds) {
        await db.update(crawls).set({ browserWaitMs: milliseconds }).where(eq(crawls.id, crawlId))
      },

      async unrenderedPages(crawlId, limit) {
        return db
          .select({ urlHash: crawlUrls.urlHash, url: crawlUrls.url })
          .from(crawlUrls)
          .where(unrenderedWhere(crawlId))
          .orderBy(asc(crawlUrls.urlHash))
          .limit(limit)
      },

      async requeueUnrendered(crawlId) {
        const rows = await db
          .update(crawlUrls)
          .set({ state: 'queued' })
          .where(unrenderedWhere(crawlId))
          .returning({ urlHash: crawlUrls.urlHash })
        return rows.length
      },

      async saveRenders(crawlId, renders) {
        await db.transaction(async (tx) => {
          for (const render of renders) {
            const values = { crawlId, ...render, data: JSON.stringify(render.data) }
            await tx
              .insert(crawlUrlRenders)
              .values(values)
              .onConflictDoUpdate({
                target: [crawlUrlRenders.crawlId, crawlUrlRenders.urlHash],
                set: values,
              })
          }
        })
      },

      async recordResult({
        crawlId,
        urlHash,
        result,
        render,
        secondAttempt,
        robots,
        sitemapHreflang = [],
        urls = [],
        links = [],
      }) {
        const columns = crawlResultColumns(result, new Date())
        await db.transaction(async (tx) => {
          for (const batch of chunk(urls)) {
            await tx
              .insert(crawlUrls)
              .values(batch.map((url) => newCrawlUrlRow(crawlId, url)))
              .onConflictDoNothing()
          }
          if (links.length > 0) {
            const [crawl] = await tx
              .select({ ref: crawls.ref })
              .from(crawls)
              .where(eq(crawls.id, crawlId))
            const seqs = await seqsOf(
              tx,
              crawlId,
              links.flatMap((link) => [link.sourceHash, link.targetHash]),
            )
            const rows = links.flatMap((link) => {
              const source = link.sourceSeq ?? seqs.get(link.sourceHash)
              const target = link.targetSeq ?? seqs.get(link.targetHash)
              return crawl?.ref == null || source === undefined || target === undefined
                ? []
                : [newCrawlLinkRow(crawl.ref, source, target, link)]
            })
            for (const batch of chunk(rows)) {
              await tx.insert(crawlUrlLinks).values(batch).onConflictDoNothing()
            }
          }
          if (robots) {
            await tx
              .update(crawls)
              .set({ robots: crawlRobotsColumn(robots) })
              .where(eq(crawls.id, crawlId))
          }
          await insertSitemapHreflang(tx, crawlId, sitemapHreflang)
          if (render) {
            const values = { crawlId, ...render, data: JSON.stringify(render.data) }
            await tx
              .insert(crawlUrlRenders)
              .values(values)
              .onConflictDoUpdate({
                target: [crawlUrlRenders.crawlId, crawlUrlRenders.urlHash],
                set: values,
              })
          }
          await tx
            .update(crawlUrls)
            .set({ ...columns, secondAttempt })
            .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.urlHash, urlHash)))
        })
      },

      async countUrls(crawlId) {
        const rows = await db
          .select({
            scope: crawlUrls.scope,
            kind: crawlUrls.kind,
            state: crawlUrls.state,
            statusCode: crawlUrls.statusCode,
            count: sql<number>`count(*)`,
          })
          .from(crawlUrls)
          .where(eq(crawlUrls.crawlId, crawlId))
          .groupBy(crawlUrls.scope, crawlUrls.kind, crawlUrls.state, crawlUrls.statusCode)
        return foldCrawlCounts(rows)
      },

      async viewCounts(crawlId) {
        const rows = await db
          .select({
            scope: crawlUrls.scope,
            kind: crawlUrls.kind,
            state: crawlUrls.state,
            statusCode: crawlUrls.statusCode,
            count: sql<number>`count(*)`,
          })
          .from(crawlUrls)
          .where(eq(crawlUrls.crawlId, crawlId))
          .groupBy(crawlUrls.scope, crawlUrls.kind, crawlUrls.state, crawlUrls.statusCode)
        return foldViewCounts(rows)
      },

      async listUrls({ limit, offset, sort, direction, ...query }) {
        const crawl = (
          await db.select({ ref: crawls.ref }).from(crawls).where(eq(crawls.id, query.crawlId))
        )[0]
        const references = sql<number>`(select count(distinct ${crawlUrlLinks.source}) from ${crawlUrlLinks} where ${crawlUrlLinks.crawlRef} = ${crawl?.ref ?? -1} and ${crawlUrlLinks.target} = ${crawlUrls.seq})`
        const rows = await db
          .select()
          .from(crawlUrls)
          .where(crawlUrlWhere(urlColumns, query, subqueries(query.crawlId)))
          .orderBy(
            ...(sort === 'referencedBy'
              ? [
                  (direction === 'desc' ? desc : asc)(references),
                  ...crawlUrlOrder(urlColumns, 'url', 'asc'),
                ]
              : crawlUrlOrder(urlColumns, sort, direction)),
          )
          .limit(limit)
          .offset(offset)
        const seqs = rows.flatMap((row) => (row.seq === null ? [] : [row.seq]))
        if (!seqs.length || crawl?.ref == null) return rows.map(toCrawlUrl)
        const referenceKind = sql<string>`case when ${inArray(
          crawlUrlLinks.kind,
          CRAWL_LINK_KINDS.filter((kind) => referenceGroup(kind) === 'resource'),
        )} then 'resource' when ${inArray(crawlUrlLinks.kind, ['canonical', 'hreflang', 'sitemap'])} then ${crawlUrlLinks.kind} else 'link' end`
        const grouped = await db
          .select({
            target: crawlUrlLinks.target,
            kind: referenceKind,
            count: sql<number>`count(distinct ${crawlUrlLinks.source})`,
          })
          .from(crawlUrlLinks)
          .where(and(eq(crawlUrlLinks.crawlRef, crawl.ref), inArray(crawlUrlLinks.target, seqs)))
          .groupBy(crawlUrlLinks.target, sql`2`)
        const totals = await db
          .select({
            target: crawlUrlLinks.target,
            count: sql<number>`count(distinct ${crawlUrlLinks.source})`,
          })
          .from(crawlUrlLinks)
          .where(and(eq(crawlUrlLinks.crawlRef, crawl.ref), inArray(crawlUrlLinks.target, seqs)))
          .groupBy(crawlUrlLinks.target)
        return rows.map((row) => ({
          ...toCrawlUrl(row),
          referencedBy: {
            total: Number(totals.find((item) => item.target === row.seq)?.count ?? 0),
            kinds: Object.fromEntries(
              grouped
                .filter((item) => item.target === row.seq)
                .map((item) => [item.kind, Number(item.count)]),
            ),
          },
        }))
      },

      async listUrlHashes(query) {
        const rows = await db
          .select({ urlHash: crawlUrls.urlHash })
          .from(crawlUrls)
          .where(crawlUrlWhere(urlColumns, query, subqueries(query.crawlId)))
          .orderBy(...crawlUrlOrder(urlColumns))
        return rows.map((row) => row.urlHash)
      },

      async countListed(query) {
        const row = (
          await db
            .select({ count: sql<number>`count(*)` })
            .from(crawlUrls)
            .where(crawlUrlWhere(urlColumns, query, subqueries(query.crawlId)))
        )[0]
        return Number(row?.count ?? 0)
      },

      async urlsOf(crawlId, urlHashes) {
        const found: CrawlUrl[] = []
        for (const batch of chunk([...new Set(urlHashes)])) {
          const rows = await db
            .select()
            .from(crawlUrls)
            .where(and(eq(crawlUrls.crawlId, crawlId), inArray(crawlUrls.urlHash, batch)))
          for (const row of rows) found.push(toCrawlUrl(row))
        }
        return found
      },

      async outlinksOf(crawlId, sourceHash, { after, limit }) {
        const ref = await refOf(crawlId)
        if (ref === null) return { links: [], next: null }
        const source = (
          await db
            .select({ seq: crawlUrls.seq })
            .from(crawlUrls)
            .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.urlHash, sourceHash)))
        )[0]
        if (!source || source.seq === null) return { links: [], next: null }
        const rows = await db
          .select({
            target: crawlUrlLinks.target,
            url: crawlUrls.url,
            urlHash: crawlUrls.urlHash,
            kind: crawlUrlLinks.kind,
            scope: crawlUrls.scope,
            urlKind: crawlUrls.kind,
            state: crawlUrls.state,
            statusCode: crawlUrls.statusCode,
            error: crawlUrls.error,
            text: crawlUrlLinks.text,
            element: crawlUrlLinks.element,
            region: crawlUrlLinks.region,
            snippet: crawlUrlLinks.snippet,
          })
          .from(crawlUrlLinks)
          .innerJoin(
            crawlUrls,
            and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.seq, crawlUrlLinks.target)),
          )
          .where(
            and(
              eq(crawlUrlLinks.crawlRef, ref),
              eq(crawlUrlLinks.source, source.seq),
              after
                ? or(
                    gt(crawlUrlLinks.target, after.target),
                    and(eq(crawlUrlLinks.target, after.target), gt(crawlUrlLinks.kind, after.kind)),
                  )
                : undefined,
            ),
          )
          .orderBy(asc(crawlUrlLinks.target), asc(crawlUrlLinks.kind))
          .limit(limit)
        const last = rows.at(-1)
        return {
          links: rows.map(({ target: _target, ...row }) => ({
            sourceHash,
            ...toCrawlLinkRow(row),
          })),
          next: last && rows.length === limit ? { target: last.target, kind: last.kind } : null,
        }
      },

      async queryUrls(crawlId, { after, limit }) {
        const rows = await db
          .select({ url: crawlUrls.url, canonical: crawlUrls.canonical, seq: crawlUrls.seq })
          .from(crawlUrls)
          .where(
            and(
              eq(crawlUrls.crawlId, crawlId),
              isNotNull(crawlUrls.seq),
              after === null ? undefined : gt(crawlUrls.seq, after),
              eq(crawlUrls.scope, 'internal'),
              like(crawlUrls.url, '%?%'),
            ),
          )
          .orderBy(asc(crawlUrls.seq))
          .limit(limit)
        const last = rows.at(-1)
        return {
          urls: rows.map((row) => row.url),
          observations: rows.map(({ url, canonical }) => ({ url, canonical })),
          next: last && last.seq !== null && rows.length === limit ? last.seq : null,
        }
      },

      async parameterEntries(crawlId, { limit, offset }) {
        const ref = await refOf(crawlId)
        if (ref === null) return { entries: [], total: 0 }
        const sources = alias(crawlUrls, 'entry_sources')
        const where = and(eq(crawlUrlLinks.crawlRef, ref), isNotNull(crawlUrlLinks.snippet))
        const rows = await db
          .select({
            sourceUrl: sources.url,
            sourceHash: sources.urlHash,
            url: crawlUrls.url,
            urlHash: crawlUrls.urlHash,
            kind: crawlUrlLinks.kind,
            text: crawlUrlLinks.text,
            element: crawlUrlLinks.element,
            region: crawlUrlLinks.region,
            snippet: crawlUrlLinks.snippet,
          })
          .from(crawlUrlLinks)
          .innerJoin(
            sources,
            and(eq(sources.crawlId, crawlId), eq(sources.seq, crawlUrlLinks.source)),
          )
          .innerJoin(
            crawlUrls,
            and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.seq, crawlUrlLinks.target)),
          )
          .where(where)
          .orderBy(
            asc(crawlUrls.url),
            asc(crawlUrls.urlHash),
            asc(sources.url),
            asc(sources.urlHash),
            asc(crawlUrlLinks.kind),
          )
          .limit(limit)
          .offset(offset)
        const counted = (
          await db
            .select({ count: sql<number>`count(*)` })
            .from(crawlUrlLinks)
            .where(where)
        )[0]
        return {
          entries: rows.map(({ text, element, region, snippet, ...row }) => ({
            ...row,
            kind: row.kind as CrawlLinkKind,
            context: toLinkContext({ text, element, region, snippet }),
          })),
          total: Number(counted?.count ?? 0),
        }
      },

      async discoveryPath(crawlId, urlHash) {
        const steps: DiscoveryStep[] = []
        const ref = await refOf(crawlId)
        const columns = {
          url: crawlUrls.url,
          urlHash: crawlUrls.urlHash,
          seq: crawlUrls.seq,
          foundFrom: crawlUrls.foundFrom,
          foundKind: crawlUrls.foundKind,
        }
        let row = (
          await db
            .select(columns)
            .from(crawlUrls)
            .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.urlHash, urlHash)))
        )[0]
        const seen = new Set<string>()
        while (row && !seen.has(row.urlHash) && steps.length < MAX_DISCOVERY_STEPS) {
          seen.add(row.urlHash)
          const from = row.foundFrom
          const link =
            from === null || ref === null || row.seq === null
              ? undefined
              : (
                  await db
                    .select({
                      text: crawlUrlLinks.text,
                      element: crawlUrlLinks.element,
                      region: crawlUrlLinks.region,
                      snippet: crawlUrlLinks.snippet,
                    })
                    .from(crawlUrlLinks)
                    .where(
                      and(
                        eq(crawlUrlLinks.crawlRef, ref),
                        eq(crawlUrlLinks.source, from),
                        eq(crawlUrlLinks.target, row.seq),
                        ...(row.foundKind ? [eq(crawlUrlLinks.kind, row.foundKind)] : []),
                      ),
                    )
                    .limit(1)
                )[0]
          steps.unshift({
            url: row.url,
            urlHash: row.urlHash,
            foundKind: from === null ? null : (row.foundKind as CrawlLinkKind | null),
            context: link ? toLinkContext(link) : null,
          })
          if (from === null) break
          row = (
            await db
              .select(columns)
              .from(crawlUrls)
              .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.seq, from)))
          )[0]
        }
        return steps
      },

      async getUrl(crawlId, urlHash) {
        const row = (
          await db
            .select()
            .from(crawlUrls)
            .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.urlHash, urlHash)))
        )[0]
        return row ? toCrawlUrl(row) : null
      },

      async linkSources(crawlId, targetHash, { limit = MAX_LIMIT } = {}) {
        const scope = await linkScope(crawlId, targetHash)
        if (!scope) return []
        const rows = await db
          .select({ url: crawlUrls.url, kind: crawlUrlLinks.kind })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, crawlLinkJoin(crawlUrlLinks, crawlUrls, 'in', crawlId))
          .where(crawlLinkWhere(crawlUrlLinks, crawlUrls.url, { direction: 'in' }, scope))
          .orderBy(asc(crawlUrls.url), asc(crawlUrlLinks.kind))
          .limit(limit)
        return rows as { url: string; kind: CrawlLinkKind }[]
      },

      async linkTargets(crawlId, sourceHash, { limit = MAX_LIMIT } = {}) {
        const scope = await linkScope(crawlId, sourceHash)
        if (!scope) return []
        const rows = await db
          .select({ url: crawlUrls.url, kind: crawlUrlLinks.kind })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, crawlLinkJoin(crawlUrlLinks, crawlUrls, 'out', crawlId))
          .where(crawlLinkWhere(crawlUrlLinks, crawlUrls.url, { direction: 'out' }, scope))
          .orderBy(asc(crawlUrls.url), asc(crawlUrlLinks.kind))
          .limit(limit)
        return rows as { url: string; kind: CrawlLinkKind }[]
      },

      async listLinks({ limit, offset, crawlId, urlHash, ...query }) {
        if (query.kinds?.length === 0) return []
        const scope = await linkScope(crawlId, urlHash)
        if (!scope) return []
        const rows = await db
          .select({
            url: crawlUrls.url,
            urlHash: crawlUrls.urlHash,
            kind: crawlUrlLinks.kind,
            scope: crawlUrls.scope,
            urlKind: crawlUrls.kind,
            state: crawlUrls.state,
            statusCode: crawlUrls.statusCode,
            error: crawlUrls.error,
            text: crawlUrlLinks.text,
            element: crawlUrlLinks.element,
            region: crawlUrlLinks.region,
            snippet: crawlUrlLinks.snippet,
          })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, crawlLinkJoin(crawlUrlLinks, crawlUrls, query.direction, crawlId))
          .where(crawlLinkWhere(crawlUrlLinks, crawlUrls.url, query, scope))
          .orderBy(...crawlLinkOrder(crawlUrls.url, crawlUrls.urlHash, crawlUrlLinks.kind))
          .limit(limit)
          .offset(offset)
        return rows.map(toCrawlLinkRow)
      },

      async countLinks({ crawlId, urlHash, ...query }) {
        if (query.kinds?.length === 0) return 0
        const scope = await linkScope(crawlId, urlHash)
        if (!scope) return 0
        const [row] = await db
          .select({ count: sql<number>`count(*)` })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, crawlLinkJoin(crawlUrlLinks, crawlUrls, query.direction, crawlId))
          .where(crawlLinkWhere(crawlUrlLinks, crawlUrls.url, query, scope))
        return Number(row?.count ?? 0)
      },

      async linkKindCounts(crawlId, urlHash, direction) {
        const scope = await linkScope(crawlId, urlHash)
        if (!scope) return []
        const rows = await db
          .select({ kind: crawlUrlLinks.kind, count: sql<number>`count(*)` })
          .from(crawlUrlLinks)
          .innerJoin(crawlUrls, crawlLinkJoin(crawlUrlLinks, crawlUrls, direction, crawlId))
          .where(crawlLinkWhere(crawlUrlLinks, crawlUrls.url, { direction }, scope))
          .groupBy(crawlUrlLinks.kind)
        return rows.map((row) => ({ kind: row.kind as CrawlLinkKind, count: Number(row.count) }))
      },

      async linksFrom(crawlId, sourceHashes) {
        const ref = await refOf(crawlId)
        if (ref === null) return []
        const targets = alias(crawlUrls, 'targets')
        // Each link's target by its number, one index lookup per link: a join can scan every URL
        // of the crawl for each batch.
        const targetHash = sql<string | null>`(${db
          .select({ urlHash: targets.urlHash })
          .from(targets)
          .where(and(eq(targets.crawlId, crawlId), eq(targets.seq, crawlUrlLinks.target)))})`
        const found: CrawlLink[] = []
        for (const batch of chunk(sourceHashes)) {
          // The sources' numbers first, then their links by the links' primary key: each link is read
          // once, never every link of the crawl for each batch.
          const hashOf = await sourceSeqs(crawlId, batch)
          if (hashOf.size === 0) continue
          const rows = await db
            .select({
              source: crawlUrlLinks.source,
              targetHash,
              kind: crawlUrlLinks.kind,
              rendered: crawlUrlLinks.rendered,
            })
            .from(crawlUrlLinks)
            .where(
              and(
                eq(crawlUrlLinks.crawlRef, ref),
                inArray(crawlUrlLinks.source, [...hashOf.keys()]),
              ),
            )
            .orderBy(asc(crawlUrlLinks.source), asc(crawlUrlLinks.target), asc(crawlUrlLinks.kind))
          for (const { source, targetHash, kind, rendered } of rows) {
            // A target the crawl has no row for is not a link of it.
            if (targetHash === null) continue
            found.push({
              sourceHash: hashOf.get(source)!,
              targetHash,
              kind: kind as CrawlLinkKind,
              ...(rendered ? { rendered } : {}),
            })
          }
        }
        return found
      },

      async addSitemapHreflang(crawlId, entries) {
        await insertSitemapHreflang(db, crawlId, entries)
      },

      async sitemapHreflangOf(crawlId, pageHashes) {
        const found: SitemapHreflang[] = []
        for (const batch of chunk(pageHashes)) {
          found.push(
            ...(await db
              .select({
                pageHash: crawlSitemapHreflang.pageHash,
                lang: crawlSitemapHreflang.lang,
                url: crawlSitemapHreflang.url,
              })
              .from(crawlSitemapHreflang)
              .where(
                and(
                  eq(crawlSitemapHreflang.crawlId, crawlId),
                  inArray(crawlSitemapHreflang.pageHash, batch),
                ),
              )),
          )
        }
        return found
      },

      async pendingExternalLinks(crawlId, limit) {
        const ref = (await refOf(crawlId)) ?? -1
        const rows = await db
          .select({
            url: crawlUrls.url,
            urlHash: crawlUrls.urlHash,
            scope: crawlUrls.scope,
            source: crawlUrls.source,
            depth: crawlUrls.depth,
            seq: crawlUrls.seq,
          })
          .from(crawlUrls)
          .where(
            and(
              eq(crawlUrls.crawlId, crawlId),
              eq(crawlUrls.scope, 'external'),
              eq(crawlUrls.state, 'skipped'),
              inArray(
                crawlUrls.seq,
                db
                  .select({ seq: crawlUrlLinks.target })
                  .from(crawlUrlLinks)
                  .where(
                    and(
                      eq(crawlUrlLinks.crawlRef, ref),
                      inArray(crawlUrlLinks.kind, ['anchor', 'anchor-nofollow']),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(asc(crawlUrls.urlHash))
          .limit(limit)
        return rows as NewCrawlUrl[]
      },

      async saveAnalysis({
        crawlId,
        issues,
        accepted = [],
        pages,
        withType,
        catalog,
        audit,
        build,
      }) {
        const issueRows = crawlIssueRows(crawlId, issues)
        const acceptedRows = crawlAcceptedRows(crawlId, accepted)
        const auditRows = crawlAuditRows(crawlId, audit.urls)
        return db.transaction(async (tx) => {
          // Locked: of two analyses of one crawl at once, the second reads what the first saved.
          const current = (
            await tx
              .select({ version: crawls.auditVersion, pruned: crawls.pruned })
              .from(crawls)
              .where(eq(crawls.id, crawlId))
              .for('update')
          )[0]
          if (!current || current.pruned || supersedes(current.version, audit.snapshot.version)) {
            return false
          }
          await tx.delete(crawlUrlIssues).where(eq(crawlUrlIssues.crawlId, crawlId))
          await insertRows(tx, crawlUrlIssues, issueRows)
          await tx.delete(crawlUrlAcceptedIssues).where(eq(crawlUrlAcceptedIssues.crawlId, crawlId))
          await insertRows(tx, crawlUrlAcceptedIssues, acceptedRows)
          await tx.delete(crawlUrlAudit).where(eq(crawlUrlAudit.crawlId, crawlId))
          await insertRows(tx, crawlUrlAudit, auditRows)
          await tx
            .update(crawls)
            .set({
              ...crawlAnalysisColumns({
                pages,
                withType,
                catalog,
                snapshot: audit.snapshot,
                audit: audit.pages,
              }),
              analysisBuild: build ? JSON.stringify(build) : null,
              analysisToken: randomUUID(),
            })
            .where(eq(crawls.id, crawlId))
          return true
        })
      },

      async issueCounts(crawlId) {
        const rows = await db
          .select({
            issue: crawlUrlIssues.issue,
            indexability: crawlUrlAudit.indexability,
            pages: sql<number>`count(*)`,
          })
          .from(crawlUrlIssues)
          .leftJoin(
            crawlUrlAudit,
            and(
              eq(crawlUrlAudit.crawlId, crawlUrlIssues.crawlId),
              eq(crawlUrlAudit.urlHash, crawlUrlIssues.urlHash),
            ),
          )
          .where(eq(crawlUrlIssues.crawlId, crawlId))
          .groupBy(crawlUrlIssues.issue, crawlUrlAudit.indexability)
        return foldIssueCounts(rows)
      },

      async issueCategoryCounts(crawlId) {
        const found: { category: string; pages: number }[] = []
        for (const { category, always, unlessNotIndexable } of issueCategorySplit()) {
          const matching = [
            ...(always.length > 0 ? [inArray(crawlUrlIssues.issue, always)] : []),
            ...(unlessNotIndexable.length > 0
              ? [
                  and(
                    inArray(crawlUrlIssues.issue, unlessNotIndexable),
                    or(
                      isNull(crawlUrlAudit.indexability),
                      ne(crawlUrlAudit.indexability, 'not-indexable'),
                    ),
                  ),
                ]
              : []),
          ]
          if (matching.length === 0) continue
          const [row] = await db
            .select({ pages: countDistinct(crawlUrlIssues.urlHash) })
            .from(crawlUrlIssues)
            .leftJoin(
              crawlUrlAudit,
              and(
                eq(crawlUrlAudit.crawlId, crawlUrlIssues.crawlId),
                eq(crawlUrlAudit.urlHash, crawlUrlIssues.urlHash),
              ),
            )
            .where(and(eq(crawlUrlIssues.crawlId, crawlId), or(...matching)))
          const pages = Number(row?.pages ?? 0)
          if (pages > 0) found.push({ category, pages })
        }
        return found
      },

      async urlsByHash(crawlId, after, limit) {
        return await db
          .select({ urlHash: crawlUrls.urlHash, url: crawlUrls.url })
          .from(crawlUrls)
          .where(
            and(
              eq(crawlUrls.crawlId, crawlId),
              after === null ? undefined : gt(crawlUrls.urlHash, after),
            ),
          )
          .orderBy(asc(crawlUrls.urlHash))
          .limit(limit)
      },
      async issuesOf(crawlId, urlHashes) {
        const found: CrawlUrlIssue[] = []
        for (const batch of chunk(urlHashes)) {
          const rows = await db
            .select({
              urlHash: crawlUrlIssues.urlHash,
              issue: crawlUrlIssues.issue,
              details: crawlUrlIssues.details,
            })
            .from(crawlUrlIssues)
            .where(and(eq(crawlUrlIssues.crawlId, crawlId), inArray(crawlUrlIssues.urlHash, batch)))
          for (const row of rows) found.push(toCrawlUrlIssue(row))
        }
        return found
      },

      async acceptedCounts(crawlId) {
        const rows = await db
          .select({
            issue: crawlUrlAcceptedIssues.issue,
            pages: countDistinct(crawlUrlAcceptedIssues.urlHash),
          })
          .from(crawlUrlAcceptedIssues)
          .where(eq(crawlUrlAcceptedIssues.crawlId, crawlId))
          .groupBy(crawlUrlAcceptedIssues.issue)
        return rows.map(({ issue, pages }) => ({ issue, pages: Number(pages) }))
      },

      async acceptedOf(crawlId, urlHashes) {
        const found: CrawlUrlAcceptedIssue[] = []
        for (const batch of chunk(urlHashes)) {
          const rows = await db
            .select()
            .from(crawlUrlAcceptedIssues)
            .where(
              and(
                eq(crawlUrlAcceptedIssues.crawlId, crawlId),
                inArray(crawlUrlAcceptedIssues.urlHash, batch),
              ),
            )
          for (const row of rows) {
            const finding = toCrawlUrlAcceptedIssue(row)
            if (finding) found.push(finding)
          }
        }
        return found
      },

      async acceptedBecauseOf(crawlId, urlHash, { limit }) {
        const where = and(
          eq(crawlUrlAcceptedIssues.crawlId, crawlId),
          eq(crawlUrlAcceptedIssues.acceptedBy, urlHash),
          ne(crawlUrlAcceptedIssues.urlHash, urlHash),
        )
        const [counted] = await db
          .select({ total: sql<number>`count(*)` })
          .from(crawlUrlAcceptedIssues)
          .where(where)
        const findings = await db
          .select({
            urlHash: crawlUrlAcceptedIssues.urlHash,
            url: crawlUrls.url,
            issue: crawlUrlAcceptedIssues.issue,
          })
          .from(crawlUrlAcceptedIssues)
          .innerJoin(
            crawlUrls,
            and(
              eq(crawlUrls.crawlId, crawlUrlAcceptedIssues.crawlId),
              eq(crawlUrls.urlHash, crawlUrlAcceptedIssues.urlHash),
            ),
          )
          .where(where)
          .orderBy(asc(crawlUrls.url), asc(crawlUrlAcceptedIssues.issue))
          .limit(limit)
        return { total: Number(counted?.total ?? 0), findings }
      },

      async auditOf(crawlId, urlHashes) {
        const found: CrawlUrlAudit[] = []
        for (const batch of chunk(urlHashes)) {
          const rows = await db
            .select()
            .from(crawlUrlAudit)
            .where(and(eq(crawlUrlAudit.crawlId, crawlId), inArray(crawlUrlAudit.urlHash, batch)))
          for (const row of rows) found.push(toCrawlUrlAudit(row))
        }
        return found
      },

      async auditRuleCounts(crawlId) {
        const count = sql<number>`count(*)`
        const byDimension = await Promise.all(
          [
            crawlUrlAudit.participationRule,
            crawlUrlAudit.intentRule,
            crawlUrlAudit.noindexRule,
            crawlUrlAudit.nofollowRule,
            crawlUrlAudit.robotsRule,
            crawlUrlAudit.sitemapRule,
          ].map((column) =>
            db
              .select({ rule: column, count })
              .from(crawlUrlAudit)
              .where(and(eq(crawlUrlAudit.crawlId, crawlId), isNotNull(column)))
              .groupBy(column),
          ),
        )
        return foldRuleCounts(byDimension.flat())
      },

      async urlBriefs(crawlId, { limit, offset }) {
        const rows = await db
          .select({
            urlHash: crawlUrls.urlHash,
            url: crawlUrls.url,
            kind: crawlUrls.kind,
            state: crawlUrls.state,
          })
          .from(crawlUrls)
          .where(and(eq(crawlUrls.crawlId, crawlId), eq(crawlUrls.scope, 'internal')))
          .orderBy(asc(crawlUrls.urlHash))
          .limit(limit)
          .offset(offset)
        return rows as CrawlUrlBrief[]
      },

      async latestResults(domainId, urlHashes) {
        if (urlHashes.length === 0) return []
        const rows = await db
          .select({ row: crawlUrls })
          .from(crawlUrls)
          .innerJoin(crawls, eq(crawls.id, crawlUrls.crawlId))
          .where(
            and(
              eq(crawls.domainId, domainId),
              inArray(crawlUrls.urlHash, urlHashes),
              eq(crawlUrls.state, 'done'),
            ),
          )
        return newestPerUrl(rows.map(({ row }) => toCrawlUrl(row)))
      },

      async compareCounts({ domainId, baseId, targetId, view }) {
        const comparison = await comparablePair(domainId, baseId, targetId)
        if (!comparison) return null
        const differences = findingDifferences(baseId, targetId)
        const count = sql<number>`count(*)`
        const join = (otherId: string) =>
          and(eq(otherUrls.crawlId, otherId), eq(otherUrls.urlHash, crawlUrls.urlHash))
        const only = async (mainId: string, otherId: string) =>
          (
            await db
              .select({ count })
              .from(crawlUrls)
              .leftJoin(otherUrls, join(otherId))
              .where(
                and(
                  eq(crawlUrls.crawlId, mainId),
                  eq(crawlUrls.scope, 'internal'),
                  compareViewOf(crawlUrls, view),
                  isNull(otherUrls.urlHash),
                ),
              )
          )[0]
        const inBoth = and(
          eq(crawlUrls.crawlId, targetId),
          eq(crawlUrls.scope, 'internal'),
          eq(otherUrls.scope, 'internal'),
        )
        const sides = { target: crawlUrls, base: otherUrls }
        const changed = (change: Parameters<typeof changeCondition>[0]) =>
          sql<number>`sum(case when ${changeCondition(change, sides, pgDiffers, differences, comparison.comparableExtraction)} then 1 else 0 end)`
        const [added, missing, unrequested, compared] = await Promise.all([
          only(targetId, baseId),
          only(baseId, targetId),
          (
            await db
              .select({ count })
              .from(crawlUrls)
              .innerJoin(otherUrls, join(baseId))
              .where(and(inBoth, or(ne(crawlUrls.state, 'done'), ne(otherUrls.state, 'done'))))
          )[0],
          (
            await db
              .select({
                count,
                status: changed('status'),
                title: changed('title'),
                canonical: changed('canonical'),
                robots: changed('robots'),
                gained: changed('gained'),
                lost: changed('lost'),
              })
              .from(crawlUrls)
              .innerJoin(otherUrls, join(baseId))
              .where(
                and(
                  inBoth,
                  eq(crawlUrls.state, 'done'),
                  eq(otherUrls.state, 'done'),
                  compareViewEither(crawlUrls, otherUrls, view),
                ),
              )
          )[0],
        ])
        const pair = await explainedPair(baseId, targetId)
        const reasons = pair
          ? await reasonCounts(pair, { baseId, targetId }, view)
          : { base: {}, target: {} }
        const configured = (side: 'base' | 'target') =>
          CONFIGURATION_REASONS.reduce((sum, reason) => sum + (reasons[side][reason] ?? 0), 0)
        return {
          added: sumOf(added?.count) - configured('target'),
          missing: sumOf(missing?.count) - configured('base'),
          configuration: configured('base') + configured('target'),
          explained: pair !== null,
          reasons,
          unrequested: sumOf(unrequested?.count),
          compared: sumOf(compared?.count),
          status: sumOf(compared?.status),
          title: sumOf(compared?.title),
          canonical: sumOf(compared?.canonical),
          robots: sumOf(compared?.robots),
          gained: sumOf(compared?.gained),
          lost: sumOf(compared?.lost),
        }
      },

      async compareUrls({ limit, offset, ...query }) {
        const comparison = await comparablePair(query.domainId, query.baseId, query.targetId)
        if (!comparison) return []
        const pair =
          query.change === 'added' || query.change === 'missing' || query.change === 'configuration'
            ? await explainedPair(query.baseId, query.targetId)
            : null
        if (query.change === 'configuration') {
          if (!pair) return []
          const list = explanationList(query, pair)
          const rows = await db
            .select({
              urlHash: crawlUrls.urlHash,
              url: crawlUrls.url,
              main: snapshotOf(crawlUrls),
              explanation: explanationColumns,
            })
            .from(crawlComparisonUrls)
            .innerJoin(crawlUrls, list.join)
            .where(list.where)
            .orderBy(asc(crawlUrls.url), asc(crawlUrls.urlHash))
            .limit(limit)
            .offset(offset)
          return rows.map((row) => toUrlComparison(query.change, { ...row, other: null }))
        }
        const plan = comparePlan(query)
        const rows = await db
          .select({
            urlHash: crawlUrls.urlHash,
            url: crawlUrls.url,
            main: snapshotOf(crawlUrls),
            other: snapshotOf(otherUrls),
            explanation: explanationColumns,
          })
          .from(crawlUrls)
          .leftJoin(
            otherUrls,
            and(eq(otherUrls.crawlId, plan.otherCrawlId), eq(otherUrls.urlHash, crawlUrls.urlHash)),
          )
          .leftJoin(
            crawlComparisonUrls,
            pair
              ? and(ofPair(pair), eq(crawlComparisonUrls.urlHash, crawlUrls.urlHash))
              : sql`false`,
          )
          .where(
            compareWhere(
              query,
              crawlUrls,
              otherUrls,
              pgDiffers,
              findingDifferences(query.baseId, query.targetId),
              comparison.comparableExtraction,
              pair ? reasonFilter(query.change, query.reason) : undefined,
            ),
          )
          .orderBy(asc(crawlUrls.url), asc(crawlUrls.urlHash))
          .limit(limit)
          .offset(offset)
        return rows.map(({ explanation, ...row }) =>
          toUrlComparison(query.change, pair ? { ...row, explanation } : row),
        )
      },

      async listCompared(query, limit) {
        const comparison = await comparablePair(query.domainId, query.baseId, query.targetId)
        if (!comparison) return []
        const pair =
          query.change === 'added' || query.change === 'missing' || query.change === 'configuration'
            ? await explainedPair(query.baseId, query.targetId)
            : null
        const columns = { urlHash: crawlUrls.urlHash, url: crawlUrls.url }
        if (query.change === 'configuration') {
          if (!pair) return []
          const list = explanationList(query, pair)
          const listed = db
            .select(columns)
            .from(crawlComparisonUrls)
            .innerJoin(crawlUrls, list.join)
            .where(list.where)
            .orderBy(asc(crawlUrls.url), asc(crawlUrls.urlHash))
          return await (limit === undefined ? listed : listed.limit(limit))
        }
        const plan = comparePlan(query)
        const listed = db
          .select(columns)
          .from(crawlUrls)
          .leftJoin(
            otherUrls,
            and(eq(otherUrls.crawlId, plan.otherCrawlId), eq(otherUrls.urlHash, crawlUrls.urlHash)),
          )
          .leftJoin(
            crawlComparisonUrls,
            pair
              ? and(ofPair(pair), eq(crawlComparisonUrls.urlHash, crawlUrls.urlHash))
              : sql`false`,
          )
          .where(
            compareWhere(
              query,
              crawlUrls,
              otherUrls,
              pgDiffers,
              findingDifferences(query.baseId, query.targetId),
              comparison.comparableExtraction,
              pair ? reasonFilter(query.change, query.reason) : undefined,
            ),
          )
          .orderBy(asc(crawlUrls.url), asc(crawlUrls.urlHash))
        return await (limit === undefined ? listed : listed.limit(limit))
      },

      async countCompared(query) {
        const comparison = await comparablePair(query.domainId, query.baseId, query.targetId)
        if (!comparison) return 0
        const pair =
          query.change === 'added' || query.change === 'missing' || query.change === 'configuration'
            ? await explainedPair(query.baseId, query.targetId)
            : null
        if (query.change === 'configuration') {
          if (!pair) return 0
          const list = explanationList(query, pair)
          const [row] = await db
            .select({ count: sql<number>`count(*)` })
            .from(crawlComparisonUrls)
            .innerJoin(crawlUrls, list.join)
            .where(list.where)
          return sumOf(row?.count)
        }
        const plan = comparePlan(query)
        const base = db
          .select({ count: sql<number>`count(*)` })
          .from(crawlUrls)
          .leftJoin(
            otherUrls,
            and(eq(otherUrls.crawlId, plan.otherCrawlId), eq(otherUrls.urlHash, crawlUrls.urlHash)),
          )
        const where = compareWhere(
          query,
          crawlUrls,
          otherUrls,
          pgDiffers,
          findingDifferences(query.baseId, query.targetId),
          comparison.comparableExtraction,
          pair ? reasonFilter(query.change, query.reason) : undefined,
        )
        const [row] = pair
          ? await base
              .leftJoin(
                crawlComparisonUrls,
                and(ofPair(pair), eq(crawlComparisonUrls.urlHash, crawlUrls.urlHash)),
              )
              .where(where)
          : await base.where(where)
        return sumOf(row?.count)
      },

      async changeSummary(targetId) {
        const [row] = await db
          .select({ key: crawlChangeSummaries.key, summary: crawlChangeSummaries.summary })
          .from(crawlChangeSummaries)
          .innerJoin(crawls, eq(crawls.ref, crawlChangeSummaries.targetRef))
          .where(eq(crawls.id, targetId))
        return row ?? null
      },

      async saveChangeSummary({ targetId, key, summary, now = new Date() }) {
        return db.transaction(async (tx) => {
          // Shared, as a comparison's claim holds it: a prune of the crawl waits, or goes first.
          const [crawl] = await tx
            .select({ ref: crawls.ref, pruned: crawls.pruned })
            .from(crawls)
            .where(eq(crawls.id, targetId))
            .for('share')
          if (!crawl || crawl.ref === null || crawl.pruned) return false
          const values = { targetRef: crawl.ref, key, summary, computedAt: now }
          await tx
            .insert(crawlChangeSummaries)
            .values(values)
            .onConflictDoUpdate({ target: crawlChangeSummaries.targetRef, set: values })
          return true
        })
      },

      async comparisonHeader({ domainId, baseId, targetId }) {
        const pair = await pairOf(baseId, targetId)
        if (!pair || pair.domainId !== domainId) return null
        return headerOf(pair)
      },

      async requestComparison({ domainId, baseId, targetId, now = new Date() }) {
        if (!(await comparablePair(domainId, baseId, targetId))) return null
        const found = await pairOf(baseId, targetId)
        if (!found) return null
        const pair = { baseRef: found.baseRef, targetRef: found.targetRef }
        const archived = (
          await db
            .select({ archivedAt: domains.archivedAt })
            .from(domains)
            .where(eq(domains.id, domainId))
        )[0]?.archivedAt
        if (archived) return await headerOf(pair)
        const jobId = randomUUID()
        const queued = {
          version: EXPLANATION_VERSION,
          state: 'queued',
          runner: null,
          jobId,
          startedAt: now,
          finishedAt: null,
        }
        // A job of the pair that is still waiting or running: never a second one.
        const activeJob = exists(
          db
            .select({ one: sql`1` })
            .from(jobs)
            .where(
              and(
                eq(jobs.id, crawlComparisons.jobId),
                inArray(jobs.status, ['pending', 'running']),
              ),
            ),
        )
        const idle = or(
          and(
            isNull(crawlComparisons.jobId),
            or(
              ne(crawlComparisons.state, 'running'),
              // A run inside a crawl job that never finished.
              lt(crawlComparisons.startedAt, new Date(now.getTime() - STALE_EXPLANATION_MS)),
            ),
          ),
          and(isNotNull(crawlComparisons.jobId), not(activeJob)),
        )
        await db.transaction(async (tx) => {
          // Retention is checked under a lock on both crawls, which pruning takes too: a pruned
          // crawl never gets a header again.
          const kept = await tx
            .select({ id: crawls.id })
            .from(crawls)
            .where(and(inArray(crawls.id, [baseId, targetId]), eq(crawls.pruned, false)))
            .orderBy(asc(crawls.id))
            .for('share')
          if (kept.length < 2) return
          const created = await tx
            .insert(crawlComparisons)
            .values({ ...pair, ...queued, failures: 0, retryAt: null })
            .onConflictDoNothing()
            .returning({ ref: crawlComparisons.baseRef })
          const renewed =
            created.length > 0
              ? created
              : await tx
                  .update(crawlComparisons)
                  .set(queued)
                  .where(
                    and(
                      ofPair(pair, crawlComparisons),
                      idle,
                      or(
                        ne(crawlComparisons.version, EXPLANATION_VERSION),
                        // Failed: asked for again only once its back-off has passed.
                        and(
                          eq(crawlComparisons.state, 'failed'),
                          or(isNull(crawlComparisons.retryAt), lte(crawlComparisons.retryAt, now)),
                        ),
                        inArray(crawlComparisons.state, ['queued', 'running']),
                      ),
                    ),
                  )
                  .returning({ ref: crawlComparisons.baseRef })
          if (renewed.length === 0) {
            // Failed inside a crawl while the pair's own job still waits: queued for that job.
            await tx
              .update(crawlComparisons)
              .set({ state: 'queued', retryAt: null })
              .where(
                and(
                  ofPair(pair, crawlComparisons),
                  eq(crawlComparisons.state, 'failed'),
                  isNotNull(crawlComparisons.jobId),
                  activeJob,
                ),
              )
          }
          if (renewed.length > 0) {
            await tx.insert(jobs).values({
              id: jobId,
              type: JOB_TYPES.compareExplain,
              payload: JSON.stringify({ baseId, targetId }),
              runAt: now,
              createdAt: now,
              updatedAt: now,
            })
          }
        })
        return await headerOf(pair)
      },

      async explanationStamp(domainId) {
        const [row] = await db
          .select({
            count: sql<number>`count(*)`,
            done: sql<number>`sum(case when ${crawlComparisons.state} = 'done' then 1 else 0 end)`,
            last: max(crawlComparisons.finishedAt),
          })
          .from(crawlComparisons)
          .innerJoin(crawls, eq(crawls.ref, crawlComparisons.targetRef))
          .where(eq(crawls.domainId, domainId))
        return `${sumOf(row?.count)}:${sumOf(row?.done)}:${row?.last?.getTime?.() ?? row?.last ?? ''}`
      },

      async comparisonReasons({ domainId, baseId, targetId, urlHashes }) {
        if (urlHashes.length === 0 || !(await comparablePair(domainId, baseId, targetId))) return []
        const pair = await pairOf(baseId, targetId)
        if (!pair) return []
        const found: { urlHash: string; side: ComparisonSide; reason: string }[] = []
        for (const batch of chunk([...new Set(urlHashes)])) {
          const rows = await db
            .select({
              urlHash: crawlComparisonUrls.urlHash,
              side: crawlComparisonUrls.side,
              reason: crawlComparisonUrls.reason,
            })
            .from(crawlComparisonUrls)
            .where(and(ofPair(pair), inArray(crawlComparisonUrls.urlHash, batch)))
          for (const row of rows) found.push({ ...row, side: row.side as ComparisonSide })
        }
        return found
      },

      comparisonWork: {
        async begin({ baseId, targetId, runner, version, jobId = null, now = new Date() }) {
          return await db.transaction(async (tx) => {
            // Claimed only while both crawls are still retained full results of the pair, checked
            // under a lock on both crawls that pruning takes too.
            const rows = await tx
              .select({
                id: crawls.id,
                ref: crawls.ref,
                pruned: crawls.pruned,
                status: crawls.status,
              })
              .from(crawls)
              .where(inArray(crawls.id, [baseId, targetId]))
              .orderBy(asc(crawls.id))
              .for('share')
            const base = rows.find((row) => row.id === baseId)
            const target = rows.find((row) => row.id === targetId)
            const usable = (row: typeof base) =>
              !!row &&
              row.ref !== null &&
              !row.pruned &&
              (row.status === 'completed' || row.status === 'incomplete')
            if (baseId === targetId || !usable(base) || !usable(target)) return false
            const pair = { baseRef: base!.ref!, targetRef: target!.ref! }
            const values = {
              version,
              state: 'running',
              runner,
              jobId,
              startedAt: now,
              finishedAt: null,
            }
            await tx
              .insert(crawlComparisons)
              .values({ ...pair, ...values, failures: 0, retryAt: null })
              .onConflictDoUpdate({
                target: [crawlComparisons.baseRef, crawlComparisons.targetRef],
                // An attempt with no job of its own (inside a crawl) keeps the pair's queued job.
                set: jobId === null ? withoutJob(values) : values,
              })
            await tx.delete(crawlComparisonUrls).where(ofPair(pair))
            return true
          })
        },

        async oneSided({ baseId, targetId, side, after, limit, undecided }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair) return []
          const [ownId, otherId] = side === 'base' ? [baseId, targetId] : [targetId, baseId]
          const rows = await db
            .select({
              urlHash: crawlUrls.urlHash,
              url: crawlUrls.url,
              seq: crawlUrls.seq,
              source: crawlUrls.source,
              foundFrom: crawlUrls.foundFrom,
              foundKind: crawlUrls.foundKind,
              viaHash: sourceUrls.urlHash,
              viaUrl: sourceUrls.url,
              viaRendered: crawlUrlLinks.rendered,
              viaLinkKind: crawlUrlLinks.kind,
            })
            .from(crawlUrls)
            .leftJoin(
              otherUrls,
              and(eq(otherUrls.crawlId, otherId), eq(otherUrls.urlHash, crawlUrls.urlHash)),
            )
            .leftJoin(
              sourceUrls,
              and(eq(sourceUrls.crawlId, ownId), eq(sourceUrls.seq, crawlUrls.foundFrom)),
            )
            .leftJoin(
              crawlUrlLinks,
              and(
                eq(crawlUrlLinks.crawlRef, side === 'base' ? pair.baseRef : pair.targetRef),
                eq(crawlUrlLinks.source, crawlUrls.foundFrom),
                eq(crawlUrlLinks.target, crawlUrls.seq),
                eq(crawlUrlLinks.kind, crawlUrls.foundKind),
              ),
            )
            .leftJoin(
              crawlComparisonUrls,
              undecided
                ? and(ofPair(pair), eq(crawlComparisonUrls.urlHash, crawlUrls.urlHash))
                : sql`false`,
            )
            .where(
              and(
                eq(crawlUrls.crawlId, ownId),
                eq(crawlUrls.scope, 'internal'),
                isNull(otherUrls.urlHash),
                undecided ? isNull(crawlComparisonUrls.urlHash) : undefined,
                after === null ? undefined : gt(crawlUrls.urlHash, after),
              ),
            )
            .orderBy(asc(crawlUrls.urlHash))
            .limit(limit)
          return rows.map(toOneSidedUrl)
        },

        async present(crawlId, urlHashes) {
          const found: { urlHash: string; url: string; seq: number | null }[] = []
          for (const batch of chunk([...new Set(urlHashes)])) {
            const rows = await db
              .select({ urlHash: crawlUrls.urlHash, url: crawlUrls.url, seq: crawlUrls.seq })
              .from(crawlUrls)
              .where(and(eq(crawlUrls.crawlId, crawlId), inArray(crawlUrls.urlHash, batch)))
            found.push(...rows)
          }
          return found
        },

        async save({ baseId, targetId, runner, rows }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair) throw new ComparisonSupersededError()
          await db.transaction(async (tx) => {
            await assertClaimed(tx, pair, runner)
            for (const batch of chunk(rows, 1000)) {
              await tx
                .insert(crawlComparisonUrls)
                .values(batch.map((row) => comparisonUrlValues(pair.baseRef, pair.targetRef, row)))
                .onConflictDoNothing()
            }
          })
        },

        async inLinks({ baseId, targetId, side, seqs, after, limit }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair || seqs.length === 0) return []
          const ownRef = side === 'base' ? pair.baseRef : pair.targetRef
          const rows = await db
            .select({
              target: crawlUrlLinks.target,
              source: crawlUrlLinks.source,
              kind: crawlUrlLinks.kind,
              rendered: crawlUrlLinks.rendered,
            })
            .from(crawlUrlLinks)
            .where(
              and(
                eq(crawlUrlLinks.crawlRef, ownRef),
                inArray(crawlUrlLinks.target, seqs),
                // A page that names itself (canonical, og:url) says nothing about how it was reached.
                ne(crawlUrlLinks.source, crawlUrlLinks.target),
                after === null
                  ? undefined
                  : or(
                      gt(crawlUrlLinks.target, after.target),
                      and(
                        eq(crawlUrlLinks.target, after.target),
                        gt(crawlUrlLinks.source, after.source),
                      ),
                      and(
                        eq(crawlUrlLinks.target, after.target),
                        eq(crawlUrlLinks.source, after.source),
                        gt(crawlUrlLinks.kind, after.kind),
                      ),
                    ),
              ),
            )
            .orderBy(asc(crawlUrlLinks.target), asc(crawlUrlLinks.source), asc(crawlUrlLinks.kind))
            .limit(limit)
          return rows.map((row) => ({ ...row, rendered: row.rendered === 1 }))
        },

        async counterparts({ baseId, targetId, side, sources, merged }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair || sources.length === 0) return []
          const [ownId, otherId] = side === 'base' ? [baseId, targetId] : [targetId, baseId]
          const found: SourceCounterpart[] = []
          // By index, joined here; 5,000 parameters a lookup, within both dialects' limits.
          for (const batch of chunk([...new Set(sources)], 5000)) {
            const own = await db
              .select({ seq: sourceUrls.seq, ...pageColumns(sourceUrls) })
              .from(sourceUrls)
              .where(and(eq(sourceUrls.crawlId, ownId), inArray(sourceUrls.seq, batch)))
            if (own.length === 0) continue
            const hashes = own.map((row) => row.urlHash)
            // Sources the other crawl reads at another address: not the same page there.
            const moved = new Set<string>()
            if (merged) {
              const rows = await db
                .select({ urlHash: sourceRows.urlHash })
                .from(sourceRows)
                .where(
                  and(
                    ofPair(pair, sourceRows),
                    inArray(sourceRows.urlHash, hashes),
                    isNotNull(sourceRows.intoHash),
                  ),
                )
              for (const row of rows) moved.add(row.urlHash)
            }
            const others = await db
              .select(pageColumns(counterpartUrls))
              .from(counterpartUrls)
              .where(
                and(eq(counterpartUrls.crawlId, otherId), inArray(counterpartUrls.urlHash, hashes)),
              )
            const byHash = new Map(others.map((row) => [row.urlHash, row]))
            for (const row of own) {
              if (row.seq === null) continue
              const ownPage = toStoredPage(row)
              if (!ownPage) continue
              found.push({
                source: row.seq,
                own: ownPage,
                other: moved.has(row.urlHash) ? null : toStoredPage(byHash.get(row.urlHash)),
                identityChanged: moved.has(row.urlHash),
              })
            }
          }
          return found
        },

        async renders({ baseId, targetId, crawlId, urlHashes }) {
          if (urlHashes.length === 0 || (crawlId !== baseId && crawlId !== targetId)) return []
          const found: RenderRow[] = []
          for (const batch of chunk([...new Set(urlHashes)], RENDER_BATCH)) {
            const rows = await db
              .select({
                urlHash: crawlUrlRenders.urlHash,
                status: crawlUrlRenders.status,
                settled: crawlUrlRenders.settled,
                truncated: crawlUrlRenders.truncated,
                data: crawlUrlRenders.data,
              })
              .from(crawlUrlRenders)
              .where(
                and(eq(crawlUrlRenders.crawlId, crawlId), inArray(crawlUrlRenders.urlHash, batch)),
              )
            for (const row of rows)
              found.push({ ...row, settled: Boolean(row.settled) } as RenderRow)
          }
          return found
        },

        async pending({ baseId, targetId, after, limit }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair) return []
          const rows = await db
            .select(explanationColumns)
            .from(crawlComparisonUrls)
            .where(
              and(
                ofPair(pair),
                eq(crawlComparisonUrls.reason, 'pending'),
                after === null ? undefined : gt(crawlComparisonUrls.urlHash, after),
              ),
            )
            .orderBy(asc(crawlComparisonUrls.urlHash))
            .limit(limit)
          return rows.map(toExplainedUrl)
        },

        async merges({ baseId, targetId, side, after, limit }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair) return []
          const rows = await db
            .select(explanationColumns)
            .from(crawlComparisonUrls)
            .where(
              and(
                ofPair(pair),
                eq(crawlComparisonUrls.side, side),
                inArray(crawlComparisonUrls.reason, ['merged', 'split']),
                eq(crawlComparisonUrls.intoPresent, true),
                after === null ? undefined : gt(crawlComparisonUrls.urlHash, after),
              ),
            )
            .orderBy(asc(crawlComparisonUrls.urlHash))
            .limit(limit)
          return rows.map(toExplainedUrl)
        },

        async unseenSources({ baseId, targetId, side, seqs }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair || seqs.length === 0) return []
          const [ownId, otherId] = side === 'base' ? [baseId, targetId] : [targetId, baseId]
          const ownRef = side === 'base' ? pair.baseRef : pair.targetRef
          const rows = await db
            .select({
              target: crawlUrlLinks.target,
              reason: sourceRows.reason,
              detail: sourceRows.detail,
              seq: sql<number>`min(${crawlUrlLinks.source})`,
            })
            .from(crawlUrlLinks)
            .innerJoin(
              sourceUrls,
              and(eq(sourceUrls.crawlId, ownId), eq(sourceUrls.seq, crawlUrlLinks.source)),
            )
            .leftJoin(
              sourceRows,
              and(ofPair(pair, sourceRows), eq(sourceRows.urlHash, sourceUrls.urlHash)),
            )
            .leftJoin(
              counterpartUrls,
              and(
                eq(counterpartUrls.crawlId, otherId),
                eq(counterpartUrls.urlHash, sourceUrls.urlHash),
              ),
            )
            .where(
              and(
                eq(crawlUrlLinks.crawlRef, ownRef),
                inArray(crawlUrlLinks.target, seqs),
                ne(crawlUrlLinks.source, crawlUrlLinks.target),
                isNull(counterpartUrls.urlHash),
              ),
            )
            .groupBy(sql.raw('1, 2, 3'))
          return rows.map((row) => ({
            target: Number(row.target),
            reason: row.reason,
            detail: row.detail,
            seq: Number(row.seq),
          }))
        },

        async resolve({ baseId, targetId, runner, rows }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair) throw new ComparisonSupersededError()
          if (rows.length === 0) return
          await db.transaction(async (tx) => {
            await assertClaimed(tx, pair, runner)
            for (const batch of chunk(rows, 1000)) {
              await tx.delete(crawlComparisonUrls).where(
                and(
                  ofPair(pair),
                  inArray(
                    crawlComparisonUrls.urlHash,
                    batch.map((row) => row.urlHash),
                  ),
                ),
              )
              await tx
                .insert(crawlComparisonUrls)
                .values(batch.map((row) => comparisonUrlValues(pair.baseRef, pair.targetRef, row)))
            }
          })
        },

        async finish({ baseId, targetId, runner, state, retryAt = null, now = new Date() }) {
          const pair = await pairOf(baseId, targetId)
          if (!pair) return false
          const values =
            state === 'done'
              ? { state, finishedAt: now, failures: 0, retryAt: null }
              : state === 'failed'
                ? {
                    state,
                    finishedAt: now,
                    failures: sql`${crawlComparisons.failures} + 1`,
                    retryAt,
                  }
                : // The job that runs it will try again: still to be worked out.
                  { state, runner: null }
          const updated = await db
            .update(crawlComparisons)
            .set(values)
            .where(
              and(
                ofPair(pair, crawlComparisons),
                eq(crawlComparisons.runner, runner),
                eq(crawlComparisons.state, 'running'),
              ),
            )
            .returning({ ref: crawlComparisons.baseRef })
          return updated.length > 0
        },
      },

      async explanationDetails({ domainId, baseId, targetId, rows }) {
        const details: ExplanationDetails = {
          urls: { base: new Map(), target: new Map() },
          links: { base: new Map(), target: new Map() },
        }
        if (rows.length === 0 || !(await comparablePair(domainId, baseId, targetId))) return details
        const pair = await pairOf(baseId, targetId)
        if (!pair) return details
        for (const side of ['base', 'target'] as const) {
          const own = rows.filter((row) => row.side === side)
          const crawlId = side === 'base' ? baseId : targetId
          const ref = side === 'base' ? pair.baseRef : pair.targetRef
          const seqs = [
            ...new Set(own.flatMap((row) => [row.via, row.through]).filter((seq) => seq !== null)),
          ]
          for (const batch of chunk(seqs)) {
            const found = await db
              .select({ seq: crawlUrls.seq, url: crawlUrls.url })
              .from(crawlUrls)
              .where(and(eq(crawlUrls.crawlId, crawlId), inArray(crawlUrls.seq, batch)))
            for (const row of found) if (row.seq !== null) details.urls[side].set(row.seq, row.url)
          }
          // The exact link each reason is about: its stored kind, never another link of the pair.
          const linked = own.filter(
            (row) => row.via !== null && row.seq !== null && row.viaKind !== null,
          )
          if (linked.length === 0) continue
          const links = await db
            .select({
              source: crawlUrlLinks.source,
              target: crawlUrlLinks.target,
              kind: crawlUrlLinks.kind,
              rendered: crawlUrlLinks.rendered,
              text: crawlUrlLinks.text,
              element: crawlUrlLinks.element,
              region: crawlUrlLinks.region,
              snippet: crawlUrlLinks.snippet,
            })
            .from(crawlUrlLinks)
            .where(
              and(
                eq(crawlUrlLinks.crawlRef, ref),
                or(
                  ...linked.map((row) =>
                    and(
                      eq(crawlUrlLinks.source, row.via!),
                      eq(crawlUrlLinks.target, row.seq!),
                      eq(crawlUrlLinks.kind, row.viaKind!),
                    ),
                  ),
                ),
              ),
            )
          for (const row of linked) {
            const first = links.find(
              (link) =>
                link.source === row.via && link.target === row.seq && link.kind === row.viaKind,
            )
            if (!first) continue
            const context = toLinkContext(first)
            details.links[side].set(row.seq!, {
              kind: first.kind,
              rendered: first.rendered === 1,
              ...(context ? { context } : {}),
            })
          }
        }
        return details
      },

      async urlHistory({ domainId, crawlIds, urlHashes }) {
        if (crawlIds.length === 0 || urlHashes.length === 0) return []
        const owned: string[] = []
        const compact: string[] = []
        for (const batch of chunk(crawlIds, HISTORY_BATCH)) {
          const rows = await db
            .select({ id: crawls.id, pruned: crawls.pruned })
            .from(crawls)
            .where(
              and(
                eq(crawls.domainId, domainId),
                eq(crawls.type, 'full'),
                or(eq(crawls.pruned, false), eq(crawls.history, true)),
                inArray(crawls.id, batch),
              ),
            )
          for (const row of rows) (row.pruned ? compact : owned).push(row.id)
        }
        const kept: CrawlUrlTrace[] = []
        for (const ids of chunk(compact, HISTORY_BATCH)) {
          for (const hashes of chunk(urlHashes, HISTORY_BATCH)) {
            for (const row of await db
              .select()
              .from(crawlUrlHistory)
              .where(
                and(
                  inArray(crawlUrlHistory.crawlId, ids),
                  inArray(crawlUrlHistory.urlHash, hashes),
                ),
              )) {
              const trace = historyTrace(row)
              if (trace) kept.push(trace)
            }
          }
        }
        const urls: Parameters<typeof foldTraces>[0] = []
        const issues: Parameters<typeof foldTraces>[1] = []
        const audits: Parameters<typeof foldTraces>[2] = []
        const accepted: NonNullable<Parameters<typeof foldTraces>[3]> = []
        for (const ids of chunk(owned, HISTORY_BATCH)) {
          for (const hashes of chunk(urlHashes, HISTORY_BATCH)) {
            urls.push(
              ...(await db
                .select({
                  crawlId: crawlUrls.crawlId,
                  urlHash: crawlUrls.urlHash,
                  url: crawlUrls.url,
                  ...snapshotOf(crawlUrls),
                })
                .from(crawlUrls)
                .where(
                  and(
                    inArray(crawlUrls.crawlId, ids),
                    eq(crawlUrls.scope, 'internal'),
                    inArray(crawlUrls.urlHash, hashes),
                  ),
                )),
            )
            issues.push(
              ...(
                await db
                  .select({
                    crawlId: crawlUrlIssues.crawlId,
                    urlHash: crawlUrlIssues.urlHash,
                    issue: crawlUrlIssues.issue,
                    details: crawlUrlIssues.details,
                  })
                  .from(crawlUrlIssues)
                  .where(
                    and(
                      inArray(crawlUrlIssues.crawlId, ids),
                      inArray(crawlUrlIssues.urlHash, hashes),
                    ),
                  )
              ).map((row) => ({ crawlId: row.crawlId, ...toCrawlUrlIssue(row) })),
            )
            accepted.push(
              ...(await db
                .select({
                  crawlId: crawlUrlAcceptedIssues.crawlId,
                  urlHash: crawlUrlAcceptedIssues.urlHash,
                  issue: crawlUrlAcceptedIssues.issue,
                  details: crawlUrlAcceptedIssues.details,
                })
                .from(crawlUrlAcceptedIssues)
                .where(
                  and(
                    inArray(crawlUrlAcceptedIssues.crawlId, ids),
                    inArray(crawlUrlAcceptedIssues.urlHash, hashes),
                  ),
                )),
            )
            audits.push(
              ...(
                await db
                  .select()
                  .from(crawlUrlAudit)
                  .where(
                    and(
                      inArray(crawlUrlAudit.crawlId, ids),
                      inArray(crawlUrlAudit.urlHash, hashes),
                    ),
                  )
              ).map((row) => ({ crawlId: row.crawlId, ...toCrawlUrlAudit(row) })),
            )
          }
        }
        return [...foldTraces(urls, issues, audits, accepted), ...kept]
      },
    },

    audit: {
      async config(domainId) {
        return readAuditConfig({
          state: async () =>
            (
              await db
                .select()
                .from(domainAuditConfig)
                .where(eq(domainAuditConfig.domainId, domainId))
            )[0],
          rules: async () =>
            db
              .select()
              .from(auditRules)
              .where(eq(auditRules.domainId, domainId))
              .orderBy(asc(auditRules.createdAt), asc(auditRules.id)),
        })
      },

      async saveRule({ domainId, id, rule }) {
        return changeRules(domainId, (rows, context) =>
          planSaveRule(rows, { domainId, ...(id === undefined ? {} : { id }), rule }, context),
        )
      },

      async setRuleEnabled({ domainId, id, enabled }) {
        return changeRules(domainId, (rows, context) =>
          planSetEnabled(rows, { id, enabled }, context),
        )
      },

      async deleteRule({ domainId, id }) {
        return changeRules(domainId, (rows) => planDeleteRule(rows, { id }))
      },

      async setUrlConfig({ domainId, ...input }) {
        return changeRules(domainId, (rows, context) =>
          planUrlConfig(rows, { domainId, ...input }, context),
        )
      },

      async saveRuleSet({ domainId, ...input }) {
        return changeRules(domainId, (rows, context) =>
          planSaveRuleSet(rows, { domainId, ...input }, context),
        )
      },

      async setRulesEnabled({ domainId, ids, enabled }) {
        return changeRules(domainId, (rows, context) =>
          planSetEnabledMany(rows, { ids, enabled }, context),
        )
      },

      async deleteRules({ domainId, ids }) {
        return changeRules(domainId, (rows) => planDeleteMany(rows, { ids }))
      },

      async setLanguages({ domainId, languages }) {
        return changeRules(domainId, (_rows, context) => planLanguages(languages, context))
      },

      async setThresholds({ domainId, thresholds }) {
        return changeRules(domainId, (_rows, _context, config) =>
          planThresholds(thresholds, thresholdsOf(config)),
        )
      },

      upgradeSemantics: upgradeAuditSemantics,

      async retryRecompute(domainId) {
        await db.transaction(async (tx) => {
          await tx
            .update(domainAuditConfig)
            .set({ recomputeError: null, recomputeErrorVersion: null })
            .where(eq(domainAuditConfig.domainId, domainId))
          await requestRecompute(tx, domainId, new Date())
        })
      },

      async failRecompute({ domainId, version, error }) {
        await db
          .update(domainAuditConfig)
          .set({ recomputeError: truncateError(error), recomputeErrorVersion: version })
          .where(
            and(eq(domainAuditConfig.domainId, domainId), eq(domainAuditConfig.version, version)),
          )
      },

      async clearRecomputeFailure({ domainId, version }) {
        await db
          .update(domainAuditConfig)
          .set({ recomputeError: null, recomputeErrorVersion: null })
          .where(
            and(
              eq(domainAuditConfig.domainId, domainId),
              lte(domainAuditConfig.recomputeErrorVersion, version),
            ),
          )
      },
    },

    botTests: {
      async start({ domainId, requestedBy }) {
        const id = randomUUID(),
          jobId = randomUUID(),
          now = new Date()
        try {
          await db.transaction(async (tx) => {
            await assertNotArchived(tx, domainId)
            await tx.insert(jobs).values({
              id: jobId,
              type: JOB_TYPES.botTest,
              payload: JSON.stringify({ runId: id }),
              runAt: now,
              createdAt: now,
              updatedAt: now,
            })
            await tx
              .insert(botTestRuns)
              .values({ id, jobId, domainId, requestedBy, activeKey: domainId, createdAt: now })
          })
        } catch (error) {
          if (error instanceof DomainArchivedError) throw error
          if (await this.active(domainId)) return null
          throw error
        }
        return this.get(id)
      },
      async get(id) {
        return (await db.select().from(botTestRuns).where(eq(botTestRuns.id, id)))[0] ?? null
      },
      async active(domainId) {
        return (
          (await db.select().from(botTestRuns).where(eq(botTestRuns.activeKey, domainId)))[0] ??
          null
        )
      },
      async list(domainId) {
        return await db
          .select()
          .from(botTestRuns)
          .where(eq(botTestRuns.domainId, domainId))
          .orderBy(desc(botTestRuns.createdAt), desc(botTestRuns.id))
      },
      async markRunning(id) {
        await db
          .update(botTestRuns)
          .set({ status: 'running', startedAt: new Date() })
          .where(
            and(
              eq(botTestRuns.id, id),
              isNotNull(botTestRuns.activeKey),
              isNull(botTestRuns.startedAt),
            ),
          )
      },
      async results(id) {
        const found = await db.select().from(botTestResults).where(eq(botTestResults.runId, id))
        return found.map((row) => ({
          ...row,
          reasons: JSON.parse(row.reasons) as BotTestResult['reasons'],
        }))
      },
      async record(input) {
        await db.transaction(async (tx) => {
          const active = (
            await tx
              .select()
              .from(botTestRuns)
              .where(and(eq(botTestRuns.id, input.runId), isNotNull(botTestRuns.activeKey)))
              .for('update')
          )[0]
          if (!active) return
          await tx
            .insert(botTestResults)
            .values({ ...input, reasons: JSON.stringify(input.reasons) })
            .onConflictDoNothing()
        })
      },
      async finish(id, status) {
        await db.transaction(async (tx) => {
          const current = (
            await tx
              .select()
              .from(botTestRuns)
              .where(and(eq(botTestRuns.id, id), isNotNull(botTestRuns.activeKey)))
              .for('update')
          )[0]
          if (!current) return
          await tx
            .update(botTestRuns)
            .set({ status, activeKey: null, finishedAt: new Date() })
            .where(eq(botTestRuns.id, id))
          const ended = await tx
            .select({ id: botTestRuns.id })
            .from(botTestRuns)
            .where(
              and(
                eq(botTestRuns.domainId, current.domainId),
                isNull(botTestRuns.activeKey),
                ne(botTestRuns.id, id),
              ),
            )
            .orderBy(desc(botTestRuns.finishedAt), desc(botTestRuns.id))
          const old = ended.map((row) => row.id)
          if (old.length) {
            const removed = await tx
              .select({ jobId: botTestRuns.jobId })
              .from(botTestRuns)
              .where(inArray(botTestRuns.id, old))
            await tx.delete(jobs).where(
              inArray(
                jobs.id,
                removed.map((row) => row.jobId),
              ),
            )
            await tx.delete(botTestRuns).where(inArray(botTestRuns.id, old))
          }
        })
      },
    },
    verifications: {
      async start({ domainId, baseCrawlId, urls }) {
        assertVerificationUrls(urls)
        const now = new Date()
        const id = randomUUID()
        const jobId = randomUUID()
        try {
          await db.transaction(async (tx) => {
            await assertNotArchived(tx, domainId)
            await tx.insert(jobs).values(verificationJobValues(id, jobId, now))
            await tx.insert(urlVerifications).values({
              id,
              domainId,
              jobId,
              baseCrawlId,
              activeKey: domainId,
              urlsCount: urls.length,
              createdAt: now,
            })
            await tx.insert(urlVerificationUrls).values(newVerificationUrlRows(id, urls))
          })
        } catch (error) {
          if (error instanceof DomainArchivedError) throw error
          // Lost the race on the unique `active_key`: some other recheck of this domain is active.
          if (await this.active(domainId)) return null
          throw error
        }
        return this.get(id)
      },

      async get(id) {
        const row = (await db.select().from(urlVerifications).where(eq(urlVerifications.id, id)))[0]
        return row ? toVerification(row) : null
      },

      async active(domainId) {
        const row = (
          await db.select().from(urlVerifications).where(eq(urlVerifications.activeKey, domainId))
        )[0]
        return row ? toVerification(row) : null
      },

      async list(domainId, { limit = 20 } = {}) {
        const rows = await db
          .select()
          .from(urlVerifications)
          .where(eq(urlVerifications.domainId, domainId))
          .orderBy(desc(urlVerifications.createdAt), desc(urlVerifications.id))
          .limit(limit)
        return rows.map(toVerification)
      },

      async markRunning(id) {
        const active = and(eq(urlVerifications.id, id), isNotNull(urlVerifications.activeKey))
        await db
          .update(urlVerifications)
          .set({ status: 'running', startedAt: new Date() })
          .where(and(active, isNull(urlVerifications.startedAt)))
        await db.update(urlVerifications).set({ status: 'running' }).where(active)
        const verification = await this.get(id)
        return verification && verification.status === 'running' ? verification : null
      },

      async queued(verificationId, limit) {
        const rows = await db
          .select({
            url: urlVerificationUrls.url,
            urlHash: urlVerificationUrls.urlHash,
            source: urlVerificationUrls.source,
          })
          .from(urlVerificationUrls)
          .where(
            and(
              eq(urlVerificationUrls.verificationId, verificationId),
              eq(urlVerificationUrls.state, 'queued'),
            ),
          )
          .orderBy(asc(urlVerificationUrls.url))
          .limit(limit)
        return rows as NewVerificationUrl[]
      },

      async recordResult({ verificationId, urlHash, answer, auditVersion, outcome }) {
        return db.transaction(async (tx) => {
          // Locked: a cancellation, or the end of the recheck, waits for this write or precedes it.
          const active = (
            await tx
              .select({ id: urlVerifications.id })
              .from(urlVerifications)
              .where(
                and(eq(urlVerifications.id, verificationId), isNotNull(urlVerifications.activeKey)),
              )
              .for('update')
          )[0]
          if (!active) return false
          const written = await tx
            .update(urlVerificationUrls)
            .set({
              ...verificationAnswerColumns(answer, new Date()),
              auditVersion,
              outcome: verificationOutcomeColumn(outcome),
            })
            .where(
              and(
                eq(urlVerificationUrls.verificationId, verificationId),
                eq(urlVerificationUrls.urlHash, urlHash),
              ),
            )
            .returning({ urlHash: urlVerificationUrls.urlHash })
          if (written.length === 0) return false
          const done = (
            await tx
              .select({ count: sql<number>`count(*)` })
              .from(urlVerificationUrls)
              .where(
                and(
                  eq(urlVerificationUrls.verificationId, verificationId),
                  eq(urlVerificationUrls.state, 'done'),
                ),
              )
          )[0]
          await tx
            .update(urlVerifications)
            .set({ urlsDoneCount: Number(done?.count ?? 0) })
            .where(eq(urlVerifications.id, verificationId))
          return true
        })
      },

      async urlsOf(verificationId) {
        const rows = await db
          .select()
          .from(urlVerificationUrls)
          .where(eq(urlVerificationUrls.verificationId, verificationId))
          .orderBy(asc(urlVerificationUrls.url))
        return rows.map(toVerifiedUrl)
      },

      async finish(id, { status, error }) {
        const done = (
          await db
            .select({ count: sql<number>`count(*)` })
            .from(urlVerificationUrls)
            .where(
              and(
                eq(urlVerificationUrls.verificationId, id),
                eq(urlVerificationUrls.state, 'done'),
              ),
            )
        )[0]
        const result = await db
          .update(urlVerifications)
          .set({
            urlsDoneCount: Number(done?.count ?? 0),
            status,
            error: error === undefined ? null : truncateError(error),
            activeKey: null,
            finishedAt: new Date(),
          })
          .where(and(eq(urlVerifications.id, id), isNotNull(urlVerifications.activeKey)))
        return result.count > 0
      },

      async cancel(id) {
        const result = await db
          .update(urlVerifications)
          .set({ status: 'cancelled', activeKey: null, finishedAt: new Date() })
          .where(and(eq(urlVerifications.id, id), isNotNull(urlVerifications.activeKey)))
        return result.count > 0
      },

      async failOrphaned() {
        const orphans = await db
          .select({ id: urlVerifications.id, jobError: jobs.lastError })
          .from(urlVerifications)
          .innerJoin(jobs, eq(urlVerifications.jobId, jobs.id))
          .where(
            and(
              isNotNull(urlVerifications.activeKey),
              inArray(jobs.status, ['failed', 'completed']),
            ),
          )
        let failed = 0
        for (const orphan of orphans) {
          const ended = await this.finish(orphan.id, {
            status: 'failed',
            error: orphan.jobError ?? 'The recheck job ended unexpectedly',
          })
          if (ended) failed++
        }
        return failed
      },

      async latestFor(domainId, urlHashes) {
        const found: VerifiedUrl[] = []
        for (const batch of chunk(urlHashes)) {
          const rows = await db
            .select({ row: urlVerificationUrls })
            .from(urlVerificationUrls)
            .innerJoin(
              urlVerifications,
              eq(urlVerifications.id, urlVerificationUrls.verificationId),
            )
            .where(
              and(
                eq(urlVerifications.domainId, domainId),
                inArray(urlVerificationUrls.urlHash, batch),
                eq(urlVerificationUrls.state, 'done'),
              ),
            )
          for (const { row } of rows) found.push(toVerifiedUrl(row))
        }
        return newestVerifiedPerUrl(found)
      },

      async latestFinishedFor(domainId, urlHash) {
        const rows = await db
          .select({ row: urlVerificationUrls })
          .from(urlVerificationUrls)
          .innerJoin(urlVerifications, eq(urlVerifications.id, urlVerificationUrls.verificationId))
          .where(
            and(
              eq(urlVerifications.domainId, domainId),
              eq(urlVerificationUrls.urlHash, urlHash),
              eq(urlVerificationUrls.state, 'done'),
              isNull(urlVerifications.activeKey),
            ),
          )
          .orderBy(desc(urlVerificationUrls.fetchedAt), desc(urlVerifications.id))
          .limit(1)
        return rows[0] ? toVerifiedUrl(rows[0].row) : null
      },

      async prune({ domainId, keep }) {
        const ended = await db
          .select({ id: urlVerifications.id })
          .from(urlVerifications)
          .where(and(eq(urlVerifications.domainId, domainId), isNull(urlVerifications.activeKey)))
          .orderBy(desc(urlVerifications.createdAt), desc(urlVerifications.id))
        const expired = expiredVerifications(ended, keep)
        if (expired.length === 0) return 0
        await db.transaction(async (tx) => {
          for (const batch of chunk(expired)) {
            await tx
              .delete(urlVerificationUrls)
              .where(inArray(urlVerificationUrls.verificationId, batch))
            await tx.delete(urlVerifications).where(inArray(urlVerifications.id, batch))
          }
        })
        return expired.length
      },
    },

    priorityUrls: {
      async list(domainId) {
        return await db
          .select()
          .from(priorityUrls)
          .where(eq(priorityUrls.domainId, domainId))
          .orderBy(asc(priorityUrls.createdAt), asc(priorityUrls.urlHash))
      },
      async add({ domainId, url }) {
        await db
          .insert(priorityUrls)
          .values(priorityUrlRow(domainId, url, new Date()))
          .onConflictDoNothing()
      },
      async remove({ domainId, urlHash }) {
        await db
          .delete(priorityUrls)
          .where(and(eq(priorityUrls.domainId, domainId), eq(priorityUrls.urlHash, urlHash)))
      },
    },

    crawlSchedules: {
      async list(domainId) {
        const rows = await db
          .select()
          .from(crawlSchedules)
          .where(eq(crawlSchedules.domainId, domainId))
        return rows.map(toCrawlSchedule)
      },
      async save({ domainId, type, ...values }) {
        const updatedAt = new Date()
        await db
          .insert(crawlSchedules)
          .values({ id: randomUUID(), domainId, type, ...values, updatedAt })
          .onConflictDoUpdate({
            target: [crawlSchedules.domainId, crawlSchedules.type],
            set: { ...values, updatedAt },
          })
      },
      async due({ now, limit }) {
        const rows = await db
          .select()
          .from(crawlSchedules)
          .where(
            and(
              eq(crawlSchedules.enabled, true),
              lte(crawlSchedules.nextRunAt, now),
              // An archived domain keeps its schedules but nothing runs for it.
              notExists(
                db
                  .select({ one: sql`1` })
                  .from(domains)
                  .where(
                    and(eq(domains.id, crawlSchedules.domainId), isNotNull(domains.archivedAt)),
                  ),
              ),
            ),
          )
          .orderBy(asc(crawlSchedules.nextRunAt))
          .limit(limit)
        return rows.map(toCrawlSchedule)
      },
      async advance({ id, expectedNextRunAt, nextRunAt, now }) {
        const result = await db
          .update(crawlSchedules)
          .set({ nextRunAt, lastRunAt: now })
          .where(and(eq(crawlSchedules.id, id), eq(crawlSchedules.nextRunAt, expectedNextRunAt)))
        return result.count > 0
      },
      async recordOutcome({ id, outcome }) {
        await db
          .update(crawlSchedules)
          .set({ lastOutcome: outcome })
          .where(eq(crawlSchedules.id, id))
      },
    },

    issueTraffic: {
      async get(crawlId) {
        const [row] = await db
          .select({
            key: schema.searchConsoleIssueTraffic.key,
            summary: schema.searchConsoleIssueTraffic.summary,
          })
          .from(schema.searchConsoleIssueTraffic)
          .where(eq(schema.searchConsoleIssueTraffic.crawlId, crawlId))
        return row ?? null
      },
      async save({
        crawlId,
        domainId,
        analysisToken,
        property,
        snapshotId,
        key,
        summary,
        now = new Date(),
      }) {
        return db.transaction(async (tx) => {
          // The domain row, shared: `searchConsole.write` (a sync publishing a snapshot) and
          // `configure` (another property, unlinking) take it to change anything, so they wait
          // for this, or went first and are seen. The crawl row likewise against a new analysis
          // and a prune.
          await tx
            .select({ id: domains.id })
            .from(domains)
            .where(eq(domains.id, domainId))
            .for('share')
          const [crawl] = await tx
            .select({ pruned: crawls.pruned, analysisToken: crawls.analysisToken })
            .from(crawls)
            .where(eq(crawls.id, crawlId))
            .for('share')
          if (!crawl || crawl.pruned || (crawl.analysisToken ?? null) !== analysisToken) {
            return false
          }
          const [link] = await tx
            .select({ property: searchConsoleLinks.property })
            .from(searchConsoleLinks)
            .where(eq(searchConsoleLinks.domainId, domainId))
          const [newest] = await tx
            .select({ id: searchConsoleSnapshots.id, property: searchConsoleSnapshots.property })
            .from(searchConsoleSnapshots)
            .where(
              and(
                eq(searchConsoleSnapshots.domainId, domainId),
                isNotNull(searchConsoleSnapshots.fetchedAt),
              ),
            )
            .orderBy(
              desc(searchConsoleSnapshots.fetchedAt),
              desc(searchConsoleSnapshots.startedAt),
              desc(searchConsoleSnapshots.id),
            )
            .limit(1)
          // Another property, no link, or a newer snapshot: worked out from what is no longer
          // current, so not stored.
          if (link?.property !== property || newest?.id !== snapshotId) return false
          if (newest.property !== property) return false
          const values = { crawlId, snapshotId, key, summary, computedAt: now }
          await tx
            .insert(schema.searchConsoleIssueTraffic)
            .values(values)
            .onConflictDoUpdate({ target: schema.searchConsoleIssueTraffic.crawlId, set: values })
          return true
        })
      },
    },

    reportLinks: {
      async create(input) {
        await db.insert(schema.reportLinks).values({
          id: input.id,
          domainId: input.domainId,
          tokenHash: input.tokenHash,
          locale: input.locale,
          issueOrder: input.issueOrder ?? 'importance',
          createdBy: input.createdBy,
          createdAt: input.now ?? new Date(),
          expiresAt: input.expiresAt,
        })
        const [link] = await reportLinkRows(eq(schema.reportLinks.id, input.id))
        return link!
      },
      async list(domainId) {
        return reportLinkRows(eq(schema.reportLinks.domainId, domainId))
      },
      async revoke({ domainId, id, now }) {
        const rows = await db
          .update(schema.reportLinks)
          .set({ revokedAt: now })
          .where(
            and(
              eq(schema.reportLinks.id, id),
              eq(schema.reportLinks.domainId, domainId),
              isNull(schema.reportLinks.revokedAt),
            ),
          )
          .returning({ id: schema.reportLinks.id })
        return rows.length > 0
      },
      async open({ tokenHash, now }) {
        const [opened] = await db
          .update(schema.reportLinks)
          .set({ views: sql`${schema.reportLinks.views} + 1`, lastViewedAt: now })
          .where(
            and(
              eq(schema.reportLinks.tokenHash, tokenHash),
              isNull(schema.reportLinks.revokedAt),
              gt(schema.reportLinks.expiresAt, now),
              inArray(
                schema.reportLinks.domainId,
                db
                  .select({ id: schema.domains.id })
                  .from(schema.domains)
                  .where(isNull(schema.domains.archivedAt)),
              ),
            ),
          )
          .returning({ id: schema.reportLinks.id })
        if (!opened) return null
        return (await reportLinkRows(eq(schema.reportLinks.id, opened.id)))[0] ?? null
      },
    },

    incidents: {
      async list(domainId, since) {
        return (await db
          .select()
          .from(siteIncidents)
          .where(
            and(
              eq(siteIncidents.domainId, domainId),
              since
                ? or(
                    isNull(siteIncidents.resolvedAt),
                    gte(siteIncidents.openedAt, since),
                    gte(siteIncidents.resolvedAt, since),
                  )
                : isNull(siteIncidents.resolvedAt),
            ),
          )
          .orderBy(desc(siteIncidents.openedAt))) as SiteIncident[]
      },
      async get(id) {
        const [row] = await db.select().from(siteIncidents).where(eq(siteIncidents.id, id))
        return (row as SiteIncident | undefined) ?? null
      },
      async claim(incidentId, userId, stage) {
        const rows = await db
          .insert(incidentNotices)
          .values({ incidentId, userId, stage, createdAt: new Date() })
          .onConflictDoNothing()
          .returning()
        return rows.length > 0
      },
      async release(incidentId, userId, stage) {
        await db
          .delete(incidentNotices)
          .where(
            and(
              eq(incidentNotices.incidentId, incidentId),
              eq(incidentNotices.userId, userId),
              eq(incidentNotices.stage, stage),
            ),
          )
      },
      async prune(before) {
        await db.delete(siteIncidents).where(lt(siteIncidents.resolvedAt, before))
      },
    },
    crawlFiles: {
      async list(domainId, kinds) {
        const rows = await db
          .select()
          .from(crawlFiles)
          .where(
            and(
              eq(crawlFiles.domainId, domainId),
              kinds ? inArray(crawlFiles.kind, [...kinds]) : undefined,
            ),
          )
        return rows.map(toCrawlFile).sort(byUrl)
      },
      async save(domainId, files) {
        await db.transaction(async (tx) => {
          await recordFiles(tx, domainId, files)
        })
      },
      async prune({ domainId, before, keepKinds }) {
        const result = await db
          .delete(crawlFiles)
          .where(
            and(
              eq(crawlFiles.domainId, domainId),
              lt(crawlFiles.fetchedAt, before),
              keepKinds?.length ? notInArray(crawlFiles.kind, [...keepKinds]) : undefined,
            ),
          )
        return result.count
      },
      async getCheck(domainId) {
        const [row] = await db
          .select()
          .from(crawlFileChecks)
          .where(eq(crawlFileChecks.domainId, domainId))
        return row ? toCrawlFileCheck(row) : null
      },
      async requestCheck({ domainId, now }) {
        const values = { nextCheckAt: now, requestedAt: now }
        await db
          .insert(crawlFileChecks)
          .values({ domainId, ...values })
          .onConflictDoUpdate({ target: crawlFileChecks.domainId, set: values })
      },
      async dueChecks({ now, limit }) {
        return await db
          .select({ id: domains.id, host: domains.host })
          .from(domains)
          .leftJoin(crawlFileChecks, eq(crawlFileChecks.domainId, domains.id))
          .where(
            and(
              isNull(domains.archivedAt),
              or(isNull(crawlFileChecks.domainId), lte(crawlFileChecks.nextCheckAt, now)),
            ),
          )
          .orderBy(asc(domains.createdAt), asc(domains.id))
          .limit(limit)
      },
      async claimCheck({ domainId, now, retryAt }) {
        // A domain never checked has no row yet: its first check is due as of now.
        await db
          .insert(crawlFileChecks)
          .values({ domainId, nextCheckAt: now })
          .onConflictDoNothing()
        const result = await db
          .update(crawlFileChecks)
          .set({ nextCheckAt: retryAt })
          .where(and(eq(crawlFileChecks.domainId, domainId), lte(crawlFileChecks.nextCheckAt, now)))
        return result.count > 0
      },
      async finishCheck({ domainId, outcome, checkedAt, nextCheckAt, files = [] }) {
        await db.transaction(async (tx) => {
          await recordFiles(tx, domainId, files, { outcome, checkedAt, nextCheckAt })
        })
      },
      async deferCheck({ domainId, nextCheckAt }) {
        await db
          .update(crawlFileChecks)
          .set({ nextCheckAt, requestedAt: null })
          .where(eq(crawlFileChecks.domainId, domainId))
      },
    },

    favicons: {
      async get(domainId) {
        const [row] = await db
          .select()
          .from(domainFavicons)
          .where(eq(domainFavicons.domainId, domainId))
        return row ? toDomainFavicon(row) : null
      },
      async versions() {
        const rows = await db
          .select({ domainId: domainFavicons.domainId, hash: domainFavicons.hash })
          .from(domainFavicons)
          .where(isNotNull(domainFavicons.hash))
        return new Map(rows.flatMap((row) => (row.hash ? [[row.domainId, row.hash] as const] : [])))
      },
      async due({ now, limit }) {
        return await db
          .select({ id: domains.id, host: domains.host })
          .from(domains)
          .leftJoin(domainFavicons, eq(domainFavicons.domainId, domains.id))
          .where(
            and(
              isNull(domains.archivedAt),
              or(isNull(domainFavicons.domainId), lte(domainFavicons.nextCheckAt, now)),
            ),
          )
          .orderBy(asc(domains.createdAt), asc(domains.id))
          .limit(limit)
      },
      async save({ domainId, icon, nextCheckAt }) {
        const { domainId: _domainId, ...values } = faviconRow(domainId, icon, nextCheckAt)
        await db
          .insert(domainFavicons)
          .values({ domainId, ...values })
          .onConflictDoUpdate({ target: domainFavicons.domainId, set: values })
      },
      async defer({ domainId, nextCheckAt }) {
        await db
          .insert(domainFavicons)
          .values({ domainId, nextCheckAt })
          .onConflictDoUpdate({ target: domainFavicons.domainId, set: { nextCheckAt } })
      },
    },
  }
}
