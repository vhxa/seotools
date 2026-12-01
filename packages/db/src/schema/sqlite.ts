import type { SearchConsoleOutcome } from '../search-console'
import {
  real,
  index,
  integer,
  foreignKey,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

const ts = (name: string) => integer(name, { mode: 'timestamp_ms' })
const now = () => new Date()

// --- better-auth ---------------------------------------------------------
export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  /** `admin` or `member`. A new user has what they are given, never more (`@seotools/core/access`). */
  role: text('role').notNull().default('member'),
  /** Set while the account cannot sign in. Its sessions are removed when that happens. */
  disabledAt: ts('disabled_at'),
  /** The last time a password email was asked for, to answer only one in a while. */
  resetRequestedAt: ts('reset_requested_at'),
  createdAt: ts('created_at').notNull().$defaultFn(now),
  updatedAt: ts('updated_at').notNull().$defaultFn(now).$onUpdateFn(now),
})

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: ts('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    updatedAt: ts('updated_at').notNull().$defaultFn(now).$onUpdateFn(now),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('session_user_id_idx').on(t.userId)],
)

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: ts('access_token_expires_at'),
    refreshTokenExpiresAt: ts('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    updatedAt: ts('updated_at').notNull().$defaultFn(now).$onUpdateFn(now),
  },
  (t) => [index('account_user_id_idx').on(t.userId)],
)

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    updatedAt: ts('updated_at').notNull().$defaultFn(now).$onUpdateFn(now),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
)

// --- app -----------------------------------------------------------------
export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    payload: text('payload').notNull().default('{}'),
    status: text('status', { enum: ['pending', 'running', 'completed', 'failed'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    runAt: ts('run_at').notNull().$defaultFn(now),
    lockedAt: ts('locked_at'),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    result: text('result'),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    updatedAt: ts('updated_at').notNull().$defaultFn(now),
  },
  (t) => [
    index('jobs_claim_idx').on(t.status, t.runAt, t.createdAt),
    index('jobs_created_idx').on(t.createdAt),
  ],
)

export const workerHeartbeats = sqliteTable('worker_heartbeats', {
  workerId: text('worker_id').primaryKey(),
  startedAt: ts('started_at').notNull(),
  lastSeenAt: ts('last_seen_at').notNull(),
  build: text('build'),
  outdated: integer('outdated', { mode: 'boolean' }),
})

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  encrypted: integer('encrypted', { mode: 'boolean' }).notNull().default(false),
  updatedAt: ts('updated_at').notNull().$defaultFn(now),
})

export const companies = sqliteTable('companies', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().$defaultFn(now),
})

export const domains = sqliteTable(
  'domains',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    /** Normalized by `normalizeDomain` in @seotools/core: `example.com`, never a URL. */
    host: text('host').notNull().unique(),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    /**
     * Set while the domain is archived: it keeps all its data and stays readable, but nothing
     * automatic runs for it and nothing can start or change.
     */
    archivedAt: ts('archived_at'),
  },
  (t) => [index('domains_company_id_idx').on(t.companyId)],
)

/**
 * The icon of a domain, fetched by the worker from the site itself. A row exists once the domain
 * has been checked: `data` is `null` when the site has no icon. `data` is base64 so the three
 * dialects store it as plain text.
 */
export const domainFavicons = sqliteTable(
  'domain_favicons',
  {
    domainId: text('domain_id')
      .primaryKey()
      .references(() => domains.id, { onDelete: 'cascade' }),
    contentType: text('content_type'),
    data: text('data'),
    /** Changes when the image does: it versions the URL the browser caches the icon under. */
    hash: text('hash'),
    sourceUrl: text('source_url'),
    nextCheckAt: ts('next_check_at').notNull(),
  },
  (t) => [index('domain_favicons_due_idx').on(t.nextCheckAt)],
)

/** One row per domain once its crawl settings have been saved; until then, the defaults apply. */
export const crawlSettings = sqliteTable('crawl_settings', {
  collectVitals: integer('collect_vitals', { mode: 'boolean' }).notNull().default(true),
  domainId: text('domain_id')
    .primaryKey()
    .references(() => domains.id, { onDelete: 'cascade' }),
  renderingMode: text('rendering_mode', { enum: ['http', 'headless'] })
    .notNull()
    .default('http'),
  userAgent: text('user_agent'),
  concurrency: integer('concurrency').notNull(),
  requestsPerSecond: integer('requests_per_second').notNull(),
  timeoutMs: integer('timeout_ms').notNull(),
  maxRetries: integer('max_retries').notNull(),
  /** `null` means no limit. */
  maxUrls: integer('max_urls'),
  /** `null` keeps the results of every crawl. */
  retainCrawls: integer('retain_crawls'),
  /** Days the compact history of crawls whose results were removed is kept. `null`: always. */
  historyDays: integer('history_days').default(30),
  /** JSON array of `OptionalCrawlFile`. `null`: none. */
  optionalFiles: text('optional_files'),
  indexNowKey: text('index_now_key'),
  includePrefixes: text('include_prefixes'),
  excludePrefixes: text('exclude_prefixes'),
  ignoredParameters: text('ignored_parameters'),
  /** JSON array of `Extractor` (custom extraction). `null`: none. */
  extractors: text('extractors'),
  maxDepth: integer('max_depth'),
  renderWaitMs: integer('render_wait_ms').notNull().default(5000),
  renderOmittedHosts: text('render_omitted_hosts'),
  requestSecrets: text('request_secrets'),
  updatedAt: ts('updated_at').notNull().$defaultFn(now),
})

export const crawlSchedules = sqliteTable(
  'crawl_schedules',
  {
    id: text('id').primaryKey(),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['full', 'priority'] }).notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    frequency: text('frequency', { enum: ['hourly', 'daily', 'weekly', 'monthly'] }).notNull(),
    hour: integer('hour').notNull(),
    minute: integer('minute').notNull(),
    dayOfWeek: integer('day_of_week').notNull(),
    dayOfMonth: integer('day_of_month').notNull(),
    timeZone: text('time_zone').notNull(),
    nextRunAt: ts('next_run_at').notNull(),
    lastRunAt: ts('last_run_at'),
    lastOutcome: text('last_outcome', { enum: ['started', 'skipped-active', 'skipped-empty'] }),
    updatedAt: ts('updated_at').notNull().$defaultFn(now),
  },
  (t) => [
    uniqueIndex('crawl_schedules_domain_type_idx').on(t.domainId, t.type),
    index('crawl_schedules_due_idx').on(t.enabled, t.nextRunAt),
  ],
)

export const crawls = sqliteTable(
  'crawls',
  {
    id: text('id').primaryKey(),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['full', 'priority'] }).notNull(),
    status: text('status', {
      enum: ['pending', 'running', 'completed', 'incomplete', 'failed', 'cancelled'],
    })
      .notNull()
      .default('pending'),
    trigger: text('trigger', { enum: ['manual', 'schedule'] }).notNull(),
    jobId: text('job_id').notNull(),
    /** The domain id while the crawl is active, `null` after: unique, so one per domain at most. */
    seedUrls: text('seed_urls'),
    startedBuild: text('started_build'),
    runBuilds: text('run_builds'),
    extractionVersions: text('extraction_versions'),
    capacityMetrics: text('capacity_metrics'),
    siteSlowdown: integer('site_slowdown', { mode: 'boolean' }),
    analysisBuild: text('analysis_build'),
    /**
     * New with every saved analysis of the crawl, even one that stores the same findings: what tells
     * a stored result computed from an earlier analysis (`crawl_change_summaries`) apart.
     */
    analysisToken: text('analysis_token'),
    discoverySettings: text('discovery_settings'),
    ignoredParameters: text('ignored_parameters'),
    activeKey: text('active_key').unique(),
    pagesCount: integer('pages_count').notNull().default(0),
    urlsCount: integer('urls_count').notNull().default(0),
    pairedSummary: text('paired_summary'),
    retryAfterUntil: ts('retry_after_until'),
    secondPass: text('second_pass'),
    admissionDropped: integer('admission_dropped', { mode: 'boolean' }),
    urlsDoneCount: integer('urls_done_count').notNull().default(0),
    externalCount: integer('external_count').notNull().default(0),
    robots: text('robots'),
    /**
     * Pages by the worst type of issue they have, so that what counts as "with issues" can change
     * without analysing again. `null`: the crawl was not analysed (yet).
     */
    pagesWorstIssueCount: integer('pages_worst_issue_count'),
    pagesWorstWarningCount: integer('pages_worst_warning_count'),
    pagesWorstOpportunityCount: integer('pages_worst_opportunity_count'),
    pagesWithIssueCount: integer('pages_with_issue_count'),
    pagesWithWarningCount: integer('pages_with_warning_count'),
    pagesWithOpportunityCount: integer('pages_with_opportunity_count'),
    /** `ISSUE_CATALOG_VERSION` the issues were found with. `null`: not analysed. */
    issueCatalog: text('issue_catalog'),
    /**
     * What the audit looks like in this crawl, by pages. `null`: the crawl was analysed before
     * these existed (or not at all) and they are not made up: see `pagesWithType` for what it has.
     * `pagesAuditedCount` and `pagesExcludedCount` add up to the pages of the crawl; the other three
     * are over every page, excluded or not.
     */
    pagesAuditedCount: integer('pages_audited_count'),
    pagesExcludedCount: integer('pages_excluded_count'),
    pagesIndexableCount: integer('pages_indexable_count'),
    pagesNotIndexableCount: integer('pages_not_indexable_count'),
    pagesUnknownIndexabilityCount: integer('pages_unknown_indexability_count'),
    /**
     * The version of the domain's audit configuration (`domain_audit_config`) the analysis used.
     * `null`: analysed before configuration existed, which is the same as version 0 (no rules).
     */
    auditVersion: integer('audit_version'),
    /** JSON (`AuditSnapshot`): the rules that analysis used, to read and repeat it as it was. */
    auditSnapshot: text('audit_snapshot'),
    /**
     * A small number for the crawl, unique, so that the many rows of its links stay short
     * (`crawl_url_links`). Set when the crawl starts; `null` only before migration 0019.
     */
    ref: integer('ref').unique(),
    /** Its results per URL were replaced by the compact history (`crawl_url_history`). */
    history: integer('history', { mode: 'boolean' }).notNull().default(false),
    /** Whether the results per URL were pruned by the domain's retention setting. */
    pruned: integer('pruned', { mode: 'boolean' }).notNull().default(false),
    rendering: text('rendering'),
    browserWaitMs: integer('browser_wait_ms').notNull().default(0),
    error: text('error'),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('crawls_domain_created_idx').on(t.domainId, t.type, t.createdAt)],
)

/** Every URL of a crawl: the queue of what is left to fetch, and the result of what was. */
export const crawlUrls = sqliteTable(
  'crawl_urls',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    url: text('url').notNull(),
    scope: text('scope', { enum: ['internal', 'external'] }).notNull(),
    state: text('state', { enum: ['queued', 'done', 'skipped'] }).notNull(),
    kind: text('kind', { enum: ['page', 'redirect', 'resource', 'unknown'] })
      .notNull()
      .default('unknown'),
    source: text('source').notNull(),
    depth: integer('depth').notNull(),
    statusCode: integer('status_code'),
    contentType: text('content_type'),
    redirectTo: text('redirect_to'),
    title: text('title'),
    metaRobots: text('meta_robots'),
    xRobotsTag: text('x_robots_tag'),
    canonical: text('canonical'),
    responseTimeMs: integer('response_time_ms'),
    bytes: integer('bytes'),
    error: text('error'),
    /** JSON (`CrawlPageData`): everything extracted that has no column of its own. */
    data: text('data'),
    fetchedAt: ts('fetched_at'),
    secondAttempt: text('second_attempt', { enum: ['queued', 'started', 'answered', 'failed'] }),
    /** Its number in the crawl, in the order it was found: what the rows of links refer to. */
    seq: integer('seq'),
    /**
     * `seq` of the URL whose response it was first found in, and how (`CrawlLinkKind`): how the
     * crawler got to it. `null`: a seed, a crawl file or a priority URL, or found before 0019.
     */
    foundFrom: integer('found_from'),
    foundKind: text('found_kind'),
  },
  (t) => [
    primaryKey({ columns: [t.crawlId, t.urlHash] }),
    uniqueIndex('crawl_urls_seq_idx').on(t.crawlId, t.seq),
    index('crawl_urls_queue_idx').on(t.crawlId, t.state, t.depth),
    index('crawl_urls_view_idx').on(t.crawlId, t.scope, t.kind, t.depth),
    index('crawl_urls_hash_idx').on(t.urlHash),
  ],
)

export const crawlAnswerPairs = sqliteTable(
  'crawl_answer_pairs',
  {
    crawlId: text('crawl_id').notNull(),
    sourceHash: text('source_hash').notNull(),
    detail: text('detail').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.crawlId, t.sourceHash] }),
    foreignKey({
      columns: [t.crawlId, t.sourceHash],
      foreignColumns: [crawlUrls.crawlId, crawlUrls.urlHash],
    }).onDelete('cascade'),
  ],
)

/**
 * Which URL of a crawl links to which, how, and where in the page (`LinkContext`). The URLs are
 * their `seq` in the crawl and the crawl its `ref`, so that the most numerous rows of the database
 * stay small. One row per source, target and kind: the first occurrence in the page.
 */
export const crawlUrlLinks = sqliteTable(
  'crawl_url_links',
  {
    crawlRef: integer('crawl_ref')
      .notNull()
      .references(() => crawls.ref, { onDelete: 'cascade' }),
    source: integer('source').notNull(),
    target: integer('target').notNull(),
    rendered: integer('rendered'),
    kind: text('kind').notNull(),
    /** The anchor text, bounded. */
    text: text('text'),
    /** The element that holds the link, e.g. `a.dropdown-item[role=menuitem]`. */
    element: text('element'),
    /** The landmark it sits in (`LINK_REGIONS`). */
    region: text('region'),
    /** The opening tag, only where the link brings in query parameters the page does not have. */
    snippet: text('snippet'),
  },
  (t) => [
    primaryKey({ columns: [t.crawlRef, t.source, t.target, t.kind] }),
    index('crawl_url_links_target_idx').on(t.crawlRef, t.target),
  ],
)

/**
 * Why the URLs that one crawl of a pair has and the other lacks differ: one row per pair, written by
 * `explainPair` (worker) and read by the comparison and the alerts. Crawls by `ref`, like the links.
 * `version` is `EXPLANATION_VERSION`: rows made with other rules are worked out again, never shown.
 * `runner` is whoever is working it out, so that a run replaced by another cannot mark it done.
 */
export const crawlComparisons = sqliteTable(
  'crawl_comparisons',
  {
    baseRef: integer('base_ref')
      .notNull()
      .references(() => crawls.ref, { onDelete: 'cascade' }),
    targetRef: integer('target_ref')
      .notNull()
      .references(() => crawls.ref, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    /** `queued`, `running`, `done` or `failed`. */
    state: text('state').notNull(),
    runner: text('runner'),
    jobId: text('job_id'),
    startedAt: ts('started_at').notNull(),
    finishedAt: ts('finished_at'),
    /** Failed attempts in a row, and when a failed explanation may be asked for again. */
    failures: integer('failures').notNull().default(0),
    retryAt: ts('retry_at'),
  },
  (t) => [
    primaryKey({ columns: [t.baseRef, t.targetRef] }),
    index('crawl_comparisons_target_idx').on(t.targetRef),
  ],
)

/**
 * What changed since the crawl before (`compareWithPrevious`, exact), stored by the worker for the
 * latest crawl of a domain so pages do not work it out on every request. `key` digests everything
 * the result was computed from (the build, the crawls it read and the pair's explanation): a row
 * whose key differs from the one worked out now is never used.
 */
export const crawlChangeSummaries = sqliteTable('crawl_change_summaries', {
  targetRef: integer('target_ref')
    .primaryKey()
    .references(() => crawls.ref, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  summary: text('summary').notNull(),
  computedAt: ts('computed_at').notNull(),
})

/**
 * One row per URL that one crawl of the pair has and the other does not (`side`: which has it),
 * with its reason (`COMPARISON_REASONS`). `seq`, `via` and `through` are numbers of URLs in the crawl
 * that has it; `into_*` is the address it has in the other crawl when ignored parameters merged or
 * split it.
 */
export const crawlComparisonUrls = sqliteTable(
  'crawl_comparison_urls',
  {
    baseRef: integer('base_ref')
      .notNull()
      .references(() => crawls.ref, { onDelete: 'cascade' }),
    targetRef: integer('target_ref')
      .notNull()
      .references(() => crawls.ref, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    side: text('side').notNull(),
    seq: integer('seq'),
    reason: text('reason').notNull(),
    detail: text('detail'),
    via: integer('via'),
    /** The exact link from `via` the reason is about. */
    viaKind: text('via_kind'),
    viaRendered: integer('via_rendered'),
    through: integer('through'),
    /** In-links of the URL in the crawl that has it. */
    sources: integer('sources').notNull().default(0),
    /** Of them, from URLs the other crawl does not have either (a chain). */
    unseen: integer('unseen').notNull().default(0),
    intoHash: text('into_hash'),
    intoUrl: text('into_url'),
    intoPresent: integer('into_present', { mode: 'boolean' }),
  },
  (t) => [
    primaryKey({ columns: [t.baseRef, t.targetRef, t.urlHash] }),
    index('crawl_comparison_urls_reason_idx').on(t.baseRef, t.targetRef, t.side, t.reason),
    index('crawl_comparison_urls_target_idx').on(t.targetRef),
  ],
)

/**
 * What each URL of the site was in a crawl whose results per URL are no longer kept: its answer,
 * the findings pending and accepted, and its audit state. Enough for the history of a URL, with no
 * links or evidence. Removed after the domain's `history_days`.
 */
export const crawlUrlHistory = sqliteTable(
  'crawl_url_history',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    url: text('url').notNull(),
    state: text('state').notNull(),
    kind: text('kind').notNull(),
    statusCode: integer('status_code'),
    redirectTo: text('redirect_to'),
    title: text('title'),
    canonical: text('canonical'),
    metaRobots: text('meta_robots'),
    xRobotsTag: text('x_robots_tag'),
    error: text('error'),
    depth: integer('depth').notNull(),
    /** JSON array of the issues pending on it. */
    issues: text('issues'),
    /** JSON array of the issues a rule accepted on it. */
    accepted: text('accepted'),
    /** JSON (`CrawlUrlAudit` without its hash). `null`: the crawl was not analysed. */
    audit: text('audit'),
  },
  (t) => [
    primaryKey({ columns: [t.crawlId, t.urlHash] }),
    index('crawl_url_history_hash_idx').on(t.urlHash),
  ],
)

/**
 * The issues each page of a crawl had (`PAGE_ISSUES` in @seotools/core), written when the crawl
 * ends or is analysed again. Only audited URLs have rows: an excluded one has no findings of its own. Removed along with the results per URL of old crawls.
 */
export const crawlUrlIssues = sqliteTable(
  'crawl_url_issues',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    issue: text('issue').notNull(),
    /**
     * What the issue says about the URL, as JSON: an array of strings (what `PAGE_ISSUES` says the
     * issue details, e.g. which headers are missing), or, for a finding with evidence, an object
     * `{ details?, evidence }` (`serializeIssueDetails`).
     */
    details: text('details'),
  },
  (t) => [
    primaryKey({ columns: [t.crawlId, t.urlHash, t.issue] }),
    index('crawl_url_issues_issue_idx').on(t.crawlId, t.issue),
  ],
)

/**
 * Findings a rule accepts: the crawl saw them, and they are not pending, so nothing that reads
 * `crawl_url_issues` counts them. One row per URL, issue and URL whose declaration accepts it, which
 * is the URL itself or, for a finding about another URL, the one that says it is expected: that
 * tells when a rule of one URL acts on the findings of others.
 */
export const crawlUrlAcceptedIssues = sqliteTable(
  'crawl_url_accepted_issues',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    issue: text('issue').notNull(),
    acceptedBy: text('accepted_by').notNull(),
    /** As JSON: `{ acceptance, details?, evidence? }` (`crawlAcceptedRows`). */
    details: text('details').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.crawlId, t.urlHash, t.issue, t.acceptedBy] }),
    index('crawl_url_accepted_issues_issue_idx').on(t.crawlId, t.issue),
    index('crawl_url_accepted_issues_by_idx').on(t.crawlId, t.acceptedBy),
  ],
)

/**
 * The version of a domain's audit configuration, which grows with every change to its rules, and
 * how the recalculation that follows a change is going. A domain without a row is at version 0.
 */
export const domainAuditConfig = sqliteTable('domain_audit_config', {
  domainId: text('domain_id')
    .primaryKey()
    .references(() => domains.id, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(0),
  /** Why the last recalculation gave up, and for which version. `null`: nothing has failed. */
  recomputeError: text('recompute_error'),
  recomputeErrorVersion: integer('recompute_error_version'),
  /**
   * The language directories shared rules look at (`LanguageConfig` in @seotools/core): a JSON array
   * of directories such as `/es`, or `null` for none. They are part of the configuration: changing
   * them moves the version.
   */
  languagePrefixes: text('language_prefixes'),
  /**
   * The figures checks compare with where the domain set its own (`ThresholdOverrides` in
   * @seotools/core), as JSON; `null`: the defaults. Part of the configuration: changing them moves
   * the version.
   */
  thresholds: text('thresholds'),
  /** The domain has pages of its default language without a language directory. */
  languageUnprefixed: integer('language_unprefixed', { mode: 'boolean' }).notNull().default(false),
  updatedAt: ts('updated_at').notNull().$defaultFn(now),
})

/**
 * Rules and exceptions that say which URLs of a domain are audited and which are expected to be
 * indexable (`@seotools/core/crawl/audit`). They hang off the domain, not off a crawl: they outlive
 * every crawl and every pruning of results. An exception for one URL is a rule whose selector is
 * that URL.
 */
export const auditRules = sqliteTable(
  'audit_rules',
  {
    id: text('id').primaryKey(),
    ruleSet: text('rule_set'),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    dimension: text('dimension', {
      enum: [
        'audit',
        'intent',
        'noindex',
        'nofollow',
        'robots',
        'sitemap',
        'canonical',
        'unlinked',
      ],
    }).notNull(),
    /**
     * `exclude` or `include` for `audit`; `indexable` or `not-indexable` for `intent` (`none` and
     * `inherit` only in rules from before semantics 3); `required`, `allowed` or `forbidden` for a
     * condition (`noindex`, `nofollow`, `robots`, `sitemap`).
     */
    value: text('value').notNull(),
    selectorKind: text('selector_kind', { enum: ['url', 'path', 'prefix'] }).notNull(),
    /** The normalized URL, or the path. */
    selector: text('selector').notNull(),
    queryMode: text('query_mode', { enum: ['any', 'exact'] }).notNull(),
    /** The query asked for, without the `?`. Empty is a query too. `null` when it is ignored. */
    queryValue: text('query_value'),
    /** Where a path or prefix rule looks for its path: as it is, or shared between languages. */
    scope: text('scope', { enum: ['literal', 'shared'] })
      .notNull()
      .default('literal'),
    /** Retired with semantics 3 (a `nofollow` condition rule is `allowed`): always `false` in new rules. */
    acceptNofollow: integer('accept_nofollow', { mode: 'boolean' }).notNull().default(false),
    /** Hash of `selectorKey`: two selectors with the same one are the same selector. */
    selectorHash: text('selector_hash').notNull(),
    /** `selector_hash` while the rule is enabled, `null` after: unique per domain and dimension. */
    activeKey: text('active_key'),
    reason: text('reason'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    updatedAt: ts('updated_at').notNull().$defaultFn(now),
  },
  (t) => [
    index('audit_rules_domain_idx').on(t.domainId),
    uniqueIndex('audit_rules_active_idx').on(t.domainId, t.dimension, t.activeKey),
  ],
)

/**
 * What an analysis concluded about each internal URL of a crawl: whether it was audited, what was
 * expected of its indexation, and what the crawl saw. A crawl analysed before this existed has no
 * rows. Removed along with the results per URL of old crawls.
 */
export const crawlUrlAudit = sqliteTable(
  'crawl_url_audit',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    participation: text('participation', { enum: ['audited', 'excluded'] }).notNull(),
    /** The rule that decided it. `null`: the default, or a rule that was deleted since. */
    participationRule: text('participation_rule'),
    intent: text('intent', { enum: ['none', 'indexable', 'not-indexable'] }).notNull(),
    intentRule: text('intent_rule'),
    /** Retired with semantics 3 (the `nofollow` condition is `allowed`): only analyses of semantics 2 have it. */
    acceptNofollow: integer('accept_nofollow', { mode: 'boolean' }).notNull().default(false),
    /**
     * What rules asked of each condition of the URL (`AUDIT_CONDITIONS` in @seotools/core), the rule that
     * did, and what the crawl saw. Only the conditions a rule stated have a value: `null` is the default.
     * An analysis before conditions has none; its accepted `nofollow` is `accept_nofollow` above.
     */
    noindexRequirement: text('noindex_requirement', { enum: ['required', 'allowed', 'forbidden'] }),
    noindexRule: text('noindex_rule'),
    noindexObserved: text('noindex_observed', { enum: ['present', 'absent', 'unknown'] }),
    nofollowRequirement: text('nofollow_requirement', {
      enum: ['required', 'allowed', 'forbidden'],
    }),
    nofollowRule: text('nofollow_rule'),
    nofollowObserved: text('nofollow_observed', { enum: ['present', 'absent', 'unknown'] }),
    robotsRequirement: text('robots_requirement', { enum: ['required', 'allowed', 'forbidden'] }),
    robotsRule: text('robots_rule'),
    robotsObserved: text('robots_observed', { enum: ['present', 'absent', 'unknown'] }),
    sitemapRequirement: text('sitemap_requirement', { enum: ['required', 'allowed', 'forbidden'] }),
    sitemapRule: text('sitemap_rule'),
    sitemapObserved: text('sitemap_observed', { enum: ['present', 'absent', 'unknown'] }),
    /** What the crawl saw, whatever was expected and whether or not it was audited. */
    indexability: text('indexability', {
      enum: ['indexable', 'not-indexable', 'unknown'],
    }).notNull(),
    /** JSON array of `INDEXABILITY_BLOCKERS`. `null` when nothing stands in the way. */
    blockers: text('blockers'),
  },
  (t) => [
    primaryKey({ columns: [t.crawlId, t.urlHash] }),
    index('crawl_url_audit_participation_idx').on(t.crawlId, t.participation),
    index('crawl_url_audit_intent_idx').on(t.crawlId, t.intent),
    index('crawl_url_audit_participation_rule_idx').on(t.crawlId, t.participationRule),
    index('crawl_url_audit_intent_rule_idx').on(t.crawlId, t.intentRule),
  ],
)

/**
 * The hreflang alternates sitemaps declare for each page. A sitemap holds up to 50,000 pages with
 * several alternates each, too much for the JSON of the sitemap's own row.
 */
export const crawlSitemapHreflang = sqliteTable(
  'crawl_sitemap_hreflang',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    pageHash: text('page_hash').notNull(),
    lang: text('lang').notNull(),
    targetHash: text('target_hash').notNull(),
    url: text('url').notNull(),
  },
  (t) => [primaryKey({ columns: [t.crawlId, t.pageHash, t.lang, t.targetHash] })],
)

/** The URLs marked as priority from the panel. They survive crawls, so they hang off the domain. */
export const priorityUrls = sqliteTable(
  'priority_urls',
  {
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    url: text('url').notNull(),
    createdAt: ts('created_at').notNull().$defaultFn(now),
  },
  (t) => [primaryKey({ columns: [t.domainId, t.urlHash] })],
)

/**
 * A recheck of some URLs of a domain, without a crawl: what asked for it, how it is going and what
 * ran it. It hangs off the domain and never changes a crawl. A domain has one active recheck at most.
 */
export const urlVerifications = sqliteTable(
  'url_verifications',
  {
    id: text('id').primaryKey(),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    status: text('status', {
      enum: ['pending', 'running', 'completed', 'failed', 'cancelled'],
    })
      .notNull()
      .default('pending'),
    jobId: text('job_id').notNull(),
    /** The domain id while the recheck is active, `null` after: unique, so one per domain at most. */
    activeKey: text('active_key').unique(),
    /** The full crawl the URLs were picked from. Not a reference: it outlives its results. */
    baseCrawlId: text('base_crawl_id').notNull(),
    urlsCount: integer('urls_count').notNull().default(0),
    urlsDoneCount: integer('urls_done_count').notNull().default(0),
    error: text('error'),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('url_verifications_domain_created_idx').on(t.domainId, t.createdAt)],
)

/**
 * The URLs of a recheck: the queue of what is left to request, and what each one answered and
 * concluded. Removed with the recheck.
 */
export const urlVerificationUrls = sqliteTable(
  'url_verification_urls',
  {
    verificationId: text('verification_id')
      .notNull()
      .references(() => urlVerifications.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    url: text('url').notNull(),
    source: text('source').notNull(),
    state: text('state', { enum: ['queued', 'done'] }).notNull(),
    kind: text('kind', { enum: ['page', 'redirect', 'resource', 'unknown'] })
      .notNull()
      .default('unknown'),
    statusCode: integer('status_code'),
    contentType: text('content_type'),
    redirectTo: text('redirect_to'),
    title: text('title'),
    metaRobots: text('meta_robots'),
    xRobotsTag: text('x_robots_tag'),
    canonical: text('canonical'),
    responseTimeMs: integer('response_time_ms'),
    bytes: integer('bytes'),
    error: text('error'),
    /** The version of the audit configuration `outcome` was concluded under. */
    auditVersion: integer('audit_version'),
    /** JSON (`VerificationOutcome`): what was concluded about the URL. */
    outcome: text('outcome'),
    fetchedAt: ts('fetched_at'),
  },
  (t) => [
    primaryKey({ columns: [t.verificationId, t.urlHash] }),
    index('url_verification_urls_queue_idx').on(t.verificationId, t.state),
    index('url_verification_urls_hash_idx').on(t.urlHash),
  ],
)

/**
 * What a domain's files for crawlers answered the last time they were requested, by a crawl or a
 * refresh. There is no history: each request replaces the row of its URL.
 */
export const crawlFiles = sqliteTable(
  'crawl_files',
  {
    incidentObserved: integer('incident_observed', { mode: 'boolean' }).notNull().default(false),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    url: text('url').notNull(),
    kind: text('kind').notNull(),
    statusCode: integer('status_code'),
    contentType: text('content_type'),
    redirectTo: text('redirect_to'),
    bytes: integer('bytes'),
    /** The file is larger than what was read or kept of it. */
    truncated: integer('truncated', { mode: 'boolean' }).notNull().default(false),
    /** Sitemaps have no body here: they can be huge, and `data` says what matters of them. */
    body: text('body'),
    error: text('error'),
    /** JSON (`CrawlFileData`). */
    data: text('data'),
    via: text('via', { enum: ['crawl', 'refresh'] }).notNull(),
    fetchedAt: ts('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.domainId, t.urlHash] }),
    index('crawl_files_kind_idx').on(t.domainId, t.kind),
  ],
)

/** When a domain's files are next refreshed. A domain without a row is due at once. */
export const crawlFileChecks = sqliteTable(
  'crawl_file_checks',
  {
    domainId: text('domain_id')
      .primaryKey()
      .references(() => domains.id, { onDelete: 'cascade' }),
    nextCheckAt: ts('next_check_at').notNull(),
    /** Someone asked for a refresh and it has not finished yet. */
    requestedAt: ts('requested_at'),
    checkedAt: ts('checked_at'),
    /** How the last refresh went. */
    outcome: text('outcome', { enum: ['ok', 'unreachable', 'tls-error'] }),
  },
  (t) => [index('crawl_file_checks_due_idx').on(t.nextCheckAt)],
)

/**
 * What a member was given: a role on a company or on a domain, exactly one of the two
 * (`AccessGrant` in `@seotools/core/access`). It goes with what it is about.
 */
export const userAccess = sqliteTable(
  'user_access',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    companyId: text('company_id').references(() => companies.id, { onDelete: 'cascade' }),
    domainId: text('domain_id').references(() => domains.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().$defaultFn(now),
  },
  (t) => [
    uniqueIndex('user_access_company_idx').on(t.userId, t.companyId),
    uniqueIndex('user_access_domain_idx').on(t.userId, t.domainId),
  ],
)

/**
 * Links that let someone set a password: an invitation, or a recovery. Only the hash of the token is
 * kept, so reading the database gives nobody a working link. All of a user's go when one is used.
 */
export const userTokens = sqliteTable(
  'user_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: ts('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('user_tokens_user_idx').on(t.userId)],
)

/**
 * Every attempt to send an email, so that a failure can be seen (System → Email). Only that
 * something was sent to someone and what the provider answered: never the subject, the body or a
 * link. Kept for a while and capped (`MAIL_DELIVERIES_KEEP`).
 */
export const mailDeliveries = sqliteTable(
  'mail_deliveries',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    recipient: text('recipient').notNull(),
    status: text('status').notNull(),
    error: text('error'),
    createdAt: ts('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('mail_deliveries_created_idx').on(t.createdAt)],
)

/**
 * What is known about each backup of a SQLite database (Administration → Backups). Only metadata:
 * the copies are files in the `backups` directory next to the database. A row is written when a
 * backup has ended, so a copy never records itself.
 */
export const backups = sqliteTable(
  'backups',
  {
    id: text('id').primaryKey(),
    /** `null` when it failed: no file was left. */
    fileName: text('file_name'),
    size: integer('size'),
    createdAt: ts('created_at').notNull(),
    finishedAt: ts('finished_at').notNull(),
    status: text('status', { enum: ['ok', 'failed'] }).notNull(),
    error: text('error'),
    trigger: text('trigger', { enum: ['scheduled', 'manual'] }).notNull(),
    appVersion: text('app_version').notNull(),
    /** How many migrations the copy has applied, as read from the copy. */
    migrations: integer('migrations'),
  },
  (t) => [
    uniqueIndex('backups_file_name_idx').on(t.fileName),
    index('backups_created_idx').on(t.status, t.createdAt),
  ],
)

/**
 * The alerts a person asked for about a domain. No row, no alerts: nothing is sent to anyone who did
 * not choose it. Access is checked again when sending, never trusted from here.
 */
export const alertSubscriptions = sqliteTable(
  'alert_subscriptions',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    crawlProblem: integer('crawl_problem', { mode: 'boolean' }).notNull().default(false),
    importantFindings: integer('important_findings', { mode: 'boolean' }).notNull().default(false),
    changeSummary: integer('change_summary', { mode: 'boolean' }).notNull().default(false),
    siteFiles: integer('site_files', { mode: 'boolean' }).notNull().default(false),
    siteAvailability: integer('site_availability', { mode: 'boolean' }).notNull().default(false),
    vitalsRegression: integer('vitals_regression', { mode: 'boolean' }).notNull().default(false),
    /** The language of the emails: the one the person used when they saved. */
    locale: text('locale').notNull().default('en'),
    updatedAt: ts('updated_at').notNull().$defaultFn(now),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.domainId] }),
    index('alert_subscriptions_domain_idx').on(t.domainId),
  ],
)

/**
 * An alert of one kind about one crawl that was handed to a person (`crawl.alerts`). The primary key
 * is what makes it at most one per person, per crawl and per kind, however often a job runs again.
 */
export const alertNotices = sqliteTable(
  'alert_notices',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    createdAt: ts('created_at').notNull().$defaultFn(now),
  },
  (t) => [primaryKey({ columns: [t.crawlId, t.userId, t.kind] })],
)

export const crawlVitals = sqliteTable(
  'crawl_vitals',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    formFactor: text('form_factor').notNull(),
    status: text('status').notNull(),
    error: text('error'),
    lcp: real('lcp'),
    inp: real('inp'),
    cls: real('cls'),
    fcp: real('fcp'),
    ttfb: real('ttfb'),
    tbt: real('tbt'),
    collectedAt: ts('collected_at').notNull().$defaultFn(now),
  },
  (t) => [primaryKey({ columns: [t.crawlId, t.formFactor] })],
)

export const crawlUrlVitals = sqliteTable(
  'crawl_url_vitals',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    formFactor: text('form_factor').notNull(),
    urlHash: text('url_hash').notNull(),
    source: text('source').notNull(),
    status: text('status').notNull(),
    error: text('error'),
    lcp: real('lcp'),
    inp: real('inp'),
    cls: real('cls'),
    fcp: real('fcp'),
    ttfb: real('ttfb'),
    tbt: real('tbt'),
    collectedAt: ts('collected_at').notNull().$defaultFn(now),
  },
  (t) => [primaryKey({ columns: [t.crawlId, t.formFactor, t.urlHash, t.source] })],
)

/** Personal preferences belong to the account, independently of domain ownership. */
export const userPreferences = sqliteTable('user_preferences', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  favouriteDomainId: text('favourite_domain_id').references(() => domains.id, {
    onDelete: 'set null',
  }),
  /** The interface language chosen on the account; null follows the browser. */
  locale: text('locale'),
})

export const botTestRuns = sqliteTable('bot_test_runs', {
  id: text('id').primaryKey(),
  domainId: text('domain_id')
    .notNull()
    .references(() => domains.id, { onDelete: 'cascade' }),
  jobId: text('job_id').notNull(),
  requestedBy: text('requested_by').notNull(),
  activeKey: text('active_key').unique(),
  status: text('status', { enum: ['queued', 'running', 'done', 'failed', 'cancelled'] })
    .notNull()
    .default('queued'),
  createdAt: ts('created_at').notNull().$defaultFn(now),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
})
export const botTestResults = sqliteTable(
  'bot_test_results',
  {
    runId: text('run_id')
      .notNull()
      .references(() => botTestRuns.id, { onDelete: 'cascade' }),
    botToken: text('bot_token').notNull(),
    statusCode: integer('status_code'),
    finalUrl: text('final_url'),
    responseTimeMs: integer('response_time_ms'),
    bytes: integer('bytes'),
    errorCode: text('error_code'),
    verdict: text('verdict', { enum: ['same', 'different', 'unknown'] }).notNull(),
    reasons: text('reasons').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.botToken] })],
)

export const siteIncidents = sqliteTable(
  'site_incidents',
  {
    id: text('id').primaryKey(),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    subject: text('subject').notNull(),
    stage: text('stage').notNull(),
    activeKey: text('active_key'),
    openedAt: ts('opened_at').notNull(),
    lastSeenAt: ts('last_seen_at').notNull(),
    resolvedAt: ts('resolved_at'),
    details: text('details').notNull(),
  },
  (t) => [
    uniqueIndex('site_incidents_active_idx').on(t.domainId, t.activeKey),
    index('site_incidents_domain_idx').on(t.domainId, t.openedAt),
  ],
)
export const incidentNotices = sqliteTable(
  'incident_notices',
  {
    incidentId: text('incident_id')
      .notNull()
      .references(() => siteIncidents.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    stage: text('stage').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.incidentId, t.userId, t.stage] })],
)

// Decisions by people persist independently of crawls.
/** Bounded rendering observations, committed and pruned with each URL result. */
export const crawlUrlRenders = sqliteTable(
  'crawl_url_renders',
  {
    crawlId: text('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    status: text('status', { enum: ['rendered', 'failed'] }).notNull(),
    settled: integer('settled', { mode: 'boolean' }).notNull(),
    truncated: integer('truncated', { mode: 'boolean' }),
    finalUrl: text('final_url').notNull(),
    durationMs: integer('duration_ms').notNull(),
    failure: text('failure'),
    data: text('data').notNull(),
  },
  (t) => [primaryKey({ columns: [t.crawlId, t.urlHash] })],
)

/**
 * Links that show a domain's report to someone without an account (`/r/<token>`). Only the hash
 * of the token is kept, like `user_tokens`: reading the database gives nobody a working link. A link
 * stops working when it expires or is revoked; the row stays so the domain's editors see what was
 * shared, and goes with its domain.
 */
export const reportLinks = sqliteTable(
  'report_links',
  {
    id: text('id').primaryKey(),
    domainId: text('domain_id')
      .notNull()
      .references(() => domains.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    /** The language the report is shown in: `en` or `es`. */
    locale: text('locale').notNull(),
    /** The order of its "Fix first" list (`ISSUE_ORDERS`), chosen when it was made. */
    issueOrder: text('issue_order').notNull().default('importance'),
    /** Who made it; `null` once that account is deleted. */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().$defaultFn(now),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    lastViewedAt: ts('last_viewed_at'),
    views: integer('views').notNull().default(0),
  },
  (t) => [
    uniqueIndex('report_links_token_idx').on(t.tokenHash),
    index('report_links_domain_idx').on(t.domainId),
  ],
)

export const searchConsoleLinks = sqliteTable('search_console_links', {
  domainId: text('domain_id')
    .primaryKey()
    .references(() => domains.id, { onDelete: 'cascade' }),
  property: text('property').notNull(),
  budget: integer('budget').notNull().default(200),
  lastAttempt: ts('last_attempt'),
  lastSuccess: ts('last_success'),
  updatedAt: ts('updated_at').notNull(),
  outcome: text('outcome').$type<SearchConsoleOutcome>(),
  runKey: text('run_key'),
  progress: text('progress'),
  inspectionDay: text('inspection_day'),
  inspectionAttempts: integer('inspection_attempts').notNull().default(0),
  quotaDay: text('quota_day'),
  /** Google's date on which it refused `REFUSALS_IN_A_ROW` inspections in a row: none more that day. */
  refusedDay: text('refused_day'),
  /** Inspections Google refused in a row so far, across syncs; reset by an inspection or a stop. */
  refusalStreak: integer('refusal_streak').notNull().default(0),
  lastInspected: integer('last_inspected').notNull().default(0),
})

export const searchConsoleDaily = sqliteTable(
  'search_console_daily',
  {
    domainId: text('domain_id')
      .notNull()
      .references(() => searchConsoleLinks.domainId, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    clicks: real('clicks').notNull(),
    impressions: real('impressions').notNull(),
    ctr: real('ctr').notNull(),
    position: real('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.domainId, t.day] })],
)

export const searchConsoleSnapshots = sqliteTable(
  'search_console_snapshots',
  {
    id: text('id').primaryKey(),
    domainId: text('domain_id')
      .notNull()
      .references(() => searchConsoleLinks.domainId, { onDelete: 'cascade' }),
    property: text('property').notNull(),
    finalDay: text('final_day').notNull(),
    currentStart: text('current_start').notNull(),
    previousStart: text('previous_start').notNull(),
    previousEnd: text('previous_end').notNull(),
    startedAt: ts('started_at').notNull(),
    fetchedAt: ts('fetched_at'),
    currentRows: integer('current_rows').notNull().default(0),
    outside: integer('outside').notNull().default(0),
    truncated: integer('truncated', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('search_console_snapshots_domain_idx').on(t.domainId, t.fetchedAt)],
)

export const searchConsolePages = sqliteTable(
  'search_console_pages',
  {
    snapshotId: text('snapshot_id')
      .notNull()
      .references(() => searchConsoleSnapshots.id, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    baseHash: text('base_hash').notNull(),
    url: text('url').notNull(),
    clicks: real('clicks').notNull(),
    impressions: real('impressions').notNull(),
    ctr: real('ctr').notNull(),
    position: real('position').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.snapshotId, t.urlHash] }),
    index('search_console_pages_base_idx').on(t.snapshotId, t.baseHash),
    index('search_console_pages_traffic_idx').on(t.snapshotId, t.clicks, t.impressions, t.urlHash),
  ],
)

export const searchConsoleInspections = sqliteTable(
  'search_console_inspections',
  {
    domainId: text('domain_id')
      .notNull()
      .references(() => searchConsoleLinks.domainId, { onDelete: 'cascade' }),
    urlHash: text('url_hash').notNull(),
    baseHash: text('base_hash').notNull(),
    url: text('url').notNull(),
    inspectedAt: ts('inspected_at').notNull(),
    result: text('result').notNull(),
    /** Google's HTTP status when it refused to inspect this URL (the result is then empty). */
    refusedStatus: integer('refused_status'),
  },
  (t) => [
    primaryKey({ columns: [t.domainId, t.urlHash] }),
    index('search_console_inspections_base_idx').on(t.domainId, t.baseHash),
  ],
)

/**
 * Search Console traffic of each issue of a crawl (`issueTraffic`, `@seotools/db`): the clicks
 * and impressions of the newest complete snapshot, added up over the distinct URLs that have the
 * issue pending, matched to the crawl with Search Console's URL identity. Worked out once (the
 * worker, after an analysis or a sync) and read by pages while its key still matches: a shared
 * report never works it out.
 */
export const searchConsoleIssueTraffic = sqliteTable('search_console_issue_traffic', {
  crawlId: text('crawl_id')
    .primaryKey()
    .references(() => crawls.id, { onDelete: 'cascade' }),
  /**
   * The snapshot it was worked out from: it goes with it (a newer snapshot, another property or
   * none), so a row never outlives the data it adds up.
   */
  snapshotId: text('snapshot_id')
    .notNull()
    .references(() => searchConsoleSnapshots.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  summary: text('summary').notNull(),
  computedAt: ts('computed_at').notNull(),
})
