# Worker — Agent Guide

Job runner and handlers, crawler, crawl scheduler, refreshers and the CLIs. Repo-wide rules are in the root `AGENTS.md`. Before changing findings, rules, comparison, crawl history, the pages table or exports, read `packages/core/src/crawl/AGENTS.md`.

## Structure

```
apps/worker/         # Background job runner + handlers (example.echo, mail.send, access.email, crawl.alerts, crawl.run, audit.recompute, render.check, compare.explain, backup.create), crawler, crawl scheduler, favicon and crawl file refreshers; also the bootstrap CLI (migrations), `recover` and `migrate-db` (SQLite → PostgreSQL copy, `copySqliteToPostgres`)
```

## Main third-party packages

| Package                     | Used in      | Description                                |
| --------------------------- | ------------ | ------------------------------------------ |
| `htmlparser2`               | worker       | HTML and sitemap parsing in the crawler    |
| `turbo`, `vitest`, `tsdown` | root, worker | Task orchestration, tests, worker bundling |

## Tests

- The reliability lab (`src/crawl/lab/`) crawls a declared site over real sockets: what is stored must match the declaration, be identical at concurrency 1 and 4 and on PostgreSQL, and a browser must find the same links. A change to the crawler, the parser or a check keeps it green or changes the declaration on purpose. Never loosen an assertion, or leave a column or JSON path out of the dump (`stored.ts`) that is not a time, a duration, an identifier or the discovery order.
- A test launches a browser only with `launchTestBrowser` and ends with `closeTestBrowsers()` in `afterAll` (`src/render/test-browser.ts`): Puppeteer's own cleanup never runs when a test process is killed. One that runs browsers in Docker calls `removeDockerBrowsersOnceThisProcessEnds` before creating them.
- A test crawl whose pacing no assertion reads sets `requestsPerSecond: UNPACED` (`src/crawl/test-site.ts`): request pacing is real waiting, 3 s for a one-page crawl at the default rate.

## Outbound requests (crawling)

- The crawler **does not obey `robots.txt`, meta robots or `nofollow` when deciding what to fetch**: it must be able to request every URL of the site being audited.
- It **does record** `robots.txt`, meta robots and `X-Robots-Tag`, so that a later feature can report per URL and per bot whether crawling/indexing would be allowed. That data is for the audit, never a reason to skip a request.
- A site is the tracked host and its `www.` variant, over HTTP and HTTPS on default ports. Other subdomains are domains of their own. External URLs are recorded with who links to them and never count as pages; the only ones requested are those `<a>` links point at, once each at the end of a full crawl and only on default ports, to find broken links (`checkExternalLink`).
- Crawl settings are per domain (`DEFAULT_CRAWL_SETTINGS` in `@seotools/core`): User-Agent, 4 simultaneous requests, 5 per second, 30 s timeout, 2 retries, 100,000 URLs (past it, the crawl ends `incomplete`), optional path scope and maximum depth; seeds bypass scope and depth. Request credentials use settings encryption and only accompany requests to the tracked site.
- The shared requester retries 429, 500, 502, 503 and 504, and non-permanent fetch errors, up to the domain's retry limit. Error documents and headers from 429 or 5xx responses supply no discovery links.
- After the main crawl queue drains, freeze the eligible internal failures (429, 5xx or non-permanent fetch errors, excluding guesses). After 60 seconds and any outstanding `Retry-After`, give each URL one paced attempt in queue order. Skip the pass above 2,000 eligible URLs, or stop it when a server asks for a longer `Retry-After` than the requester allows. Keep the first outcome for URLs still waiting. Persist each claim before sending; on resume keep the first failure if the second outcome was interrupted and never send the same retry again. Commit a recovered response and its discoveries and render together.
- Every outbound request goes through `createHttpFetcher` (`apps/worker/src/crawl/fetcher.ts`), which refuses non-public addresses when connecting, unless `CRAWLER_ALLOW_PRIVATE_NETWORKS` is set. Never fetch a user-controlled URL any other way. The update check uses a constant URL (see `apps/web/AGENTS.md`). The Google vitals client (`@seotools/core`, plain fetch) sends page addresses and origin to constant CrUX and PageSpeed Insights hosts only with an administrator-saved key and domain collection enabled; never to a user-controlled host. The Search Console client uses constant Google API hosts only with an administrator’s OAuth connection and a linked property.
- Crawl files (robots.txt, sitemaps, llms.txt and the optional ones) live in `crawl_files`, one row per URL with what the last request answered, written by both full crawls and the daily refresher (`createCrawlFileRefresher`). Add a new kind in `crawlFileRequests` (`@seotools/core`), so both request it; an optional one also goes in `OPTIONAL_CRAWL_FILES`, which gives it a settings switch, a sidebar entry and a page under `crawl-files/[kind]`.
- What these files contain is untrusted: parse it without backtracking regexes, and link a URL taken from one only after `normalizeCrawlUrl`, which refuses `javascript:` and the like.

- Supply served documents to the rendering browser with the same charset selected by `textCharset` for `decodeText`; a Unicode BOM takes precedence over both the header and the meta charset. Send the selected charset in the header and retain the original bytes.

- A rendered crawl never continues on HTML when its browser is unavailable: pause the drain, retain queued URLs and persist its cumulative recovery allowance; shutdown hands the job back. Commit each served result and its render observation in the same transaction.

- During a render, the worker requests resources the page asks for on the site and other public hosts, always through the crawl's `createRequester` and `createHttpFetcher`. They are unpaced (`paced: false`: the domain's requests per second is for the crawl's own URLs, a `Retry-After` pause still holds them) and bounded instead by slots: `RENDER_LIMITS.pageResources` per page and that times the current render slots per crawl. Any request left out for a limit makes the render `truncated`, so the order of parallel answers never changes a finding. The capture window starts at the main frame's own `DOMContentLoaded`, independently of child-frame loading, never at navigation. The browser container has no route out and sends all unintercepted traffic to a dead proxy (no bypass but `<-loopback>`, no non-proxied WebRTC UDP). The worker renders only on a browser instance that passed the isolation check (bound to its DevTools GUID): every unintercepted probe must fail with exactly the dead-proxy error; any other outcome, a timeout, a WebRTC candidate or traffic at the live canaries refuses it. Obey the site's robots.txt for render resources, never for the pages to audit.

- Charge the render's request budget when a resource enters the fetch/cache pipeline and return the reservation on an address-policy refusal. Cache hits have the same cost as a fetched resource. At the request limit, keep eligible requests queued until outstanding reservations settle. Include requests still queued at the browser snapshot when checking the limit. Close the context at the first interception beyond the independent ceiling. Capture DOM, navigation state and elapsed time in one browser snapshot at the end of the domain's window. History API and fragment changes retain the document. Resolve its relative links against its address at capture. A snapshot more than 50 ms late is unsettled, as is one without network quiet through capture. Keep stable response fingerprints and separate diagnostic digests of supplied response metadata, with the volatile headers listed in `fingerprints.ts` excluded.

- On-demand bot access tests request only the tracked homepage and its redirect chain through `createRequester` and `createHttpFetcher`, with the domain’s crawl settings and credentials; only the User-Agent changes.

## Jobs

- Check the migration journal before claiming work, sharing a short cache across all lanes and periodic tasks. A worker that sees an unknown migration stops starting work and reports itself outdated in its heartbeat. Keep the normal lock handling for jobs it already holds.

- Jobs that may outlast `JOB_LOCK_TIMEOUT_MS` are safe: the runner renews the locks of what it is running. Handlers must still be resumable, since a job can be retried after a crash; throw `JobInterruptedError` to hand one back on shutdown without spending an attempt.
- `cwv.collect` runs in its own lane (concurrency 1) after the full crawl analysis is saved; persist each measurement for resume, honour pause/archive/key removal, and reanalyse the same crawl. Field data alone raises performance findings; collection queues `vitals.alerts` after reanalysis when origin field metrics regress to poor.
- Crawls run in their own lane (`crawl.run` and other site-request jobs), so they cannot hold up other jobs. Use the instance capacity settings for the render and crawl lane limits and resize them without interrupting work already running.
- `audit.recompute` jobs (default lane) analyse a domain's latest full crawl again from what it stored, with no requests; they are safe to repeat and to run concurrently. Change rules with `db.audit.*`, which queues the job together with the change.
- `compare.explain` (default lane, no requests) runs `explainPair` for a pair; it is queued only by `db.crawls.requestComparison` (the header row and its job in one transaction, one per pair), from the comparison page and at startup for each domain's latest pair. `crawl.run` explains its own pair right after the analysis, and `crawl.alerts` waits for that explanation within `ANALYSIS_WAIT_MS` only while the pair is queued or running. An explanation claims its pair with a unique token in the same transaction that checks both crawls are retained, and every write checks the claim (`ComparisonSupersededError` ends a run that lost it). A failure keeps one retry record on the pair (`failures`, `retryAt`): `queued` while the job will be retried, `failed` with a 6-hour back-off otherwise; `requestComparison` never queues a second job while the pair's job is pending or running.
- `backup.create` (SQLite only, a lane of its own) is queued only with `db.backups.request`, which keeps it to one job; the queue never retries it. Copy with the online backup API **in one step and in a child process**: a few pages at a time, SQLite restarts the copy whenever another connection commits, so it never ends on a busy database; inside the worker, that step and `quick_check` would stop the heartbeat and the container would be reported unhealthy. The child's stdin stays a pipe: it ends when the worker is gone, which is how a killed worker's copy knows to stop. A backup is recorded after it is copied, so a copy never lists itself and restoring it cannot prune its own source. Delete only files that are recorded and unchanged.
- A domain has one active crawl at most, enforced by the unique `crawls.active_key`. Start crawls with `db.crawls.start`, which creates the crawl and its job together; never enqueue `crawl.run` directly.
- A recheck of some URLs (`url.verify`, `runVerification`) is not a crawl: it has its own tables and one active recheck per domain, never changes a crawl, and is started with `db.verifications.start`, never by enqueueing the job. It runs in the crawl lane, steps aside for a crawl of its domain (`JobDeferredError`), and requests only URLs of the domain plus their `robots.txt`, through `createRequester` and `createHttpFetcher`. It runs only the issues classified `url` and permitted by `canSettleIssue` for the base crawl's stored mode (an HTML-only recheck never settles rendered document findings), in `@seotools/core/crawl/verification` (TypeScript fails until a new issue is classified), with the rest of the site unreadable (`SiteContextError`): an issue that needs other pages, links or sitemaps is `site`, and a recheck never reports it fixed or new, nor compares it with a crawl analysed under other audit rules. What the rules accept among the `url` issues is kept apart in the outcome (`accepted`, absent in older rechecks: say nothing then) and shown as accepted, never as fixed (`compareWithCrawl`'s `nowAccepted`).

## Email and alerts

- **Email and alerts:** every email the worker sends goes through `deliver` (`apps/worker/src/mail`), which records the attempt in `mail_deliveries` (kind, recipient, result, bounded error with secrets, links and tokens taken out by `safeMailError`; never a subject, body or link) and rethrows, so a failure is retried and seen in System → Email; the test send of that page records too.
- Alerts are opt-in per person and domain (`alert_subscriptions`, chosen in `/account`, never implied).
- Only `db.crawls.finish` of a **full** crawl queues `crawl.alerts` (job id from `alertJobId(crawlId)`, so `removeJobsOf` finds it); rules, `audit.recompute`, catalog reanalysis and priority crawls never do. The job re-resolves recipients when it sends (`domainRoleOf`, `disabledAt`, the subscription, an archived domain sends nothing), claims `alert_notices` (primary key: one per person, crawl and kind; released only when sending throws) and sends one email per person with all their kinds. What changed is named only by `classifyFindings` through `compareWithPrevious`: a change a rule or a new catalog explains is `unverified`, never a regression.
- Incident detection runs inside the `crawl_files` write transaction, which queues `incident.alerts`; claim `incident_notices` per incident, person and stage before sending, releasing only on throw. `vitals.alerts` uses `alert_notices` with kind `vitals-regression` and the same recipient checks.
- A new alert kind goes in `ALERT_KINDS`, `alertEmail`, the account form and both message catalogs.

## Recovery

- Recovery without email is a link an administrator generates, or `node worker/dist/recover.mjs <email>` on the installation's command line.

## Periodic loops

- Finished jobs are pruned hourly with the other records (`db.jobs.prune`: completed after 30 days, failed after 90; never pending, running, or the job of an active crawl or recheck). Nothing may read a finished job by id after that: a new feature that needs a job's outcome keeps it in its own table.
- An archived domain stays out of every periodic loop: see "Companies and domains lifecycle" in `packages/db/AGENTS.md`.
