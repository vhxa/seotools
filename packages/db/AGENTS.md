# Database — Agent Guide

Drizzle schemas, migrations and repositories for SQLite and PostgreSQL, plus the first-admin creation. Repo-wide rules are in the root `AGENTS.md`. Before changing findings, rules, comparison, crawl history, the pages table or exports, read `packages/core/src/crawl/AGENTS.md`.

## Structure

```
packages/db/         # Database layer: Drizzle schemas, migrations and repositories for SQLite and PostgreSQL
```

## Main third-party packages

| Package                      | Used in    | Description                                                |
| ---------------------------- | ---------- | ---------------------------------------------------------- |
| `drizzle-orm`, `drizzle-kit` | db         | Query layer and migration generation for both dialects     |
| `better-sqlite3`, `postgres` | db, worker | Database drivers (`better-sqlite3` is the only native one) |

## PostgreSQL for development

```bash
# PostgreSQL: start a database, then set DATABASE_URL in .env
docker run -d --name seotools-pg -v seotools-pg-data:/var/lib/postgresql/data -e POSTGRES_PASSWORD=test -e POSTGRES_DB=seotools -p 5432:5432 postgres:17
# DATABASE_URL=postgres://postgres:test@localhost:5432/seotools
```

## Schemas and migrations

```bash
pnpm --filter @seotools/db generate --name <what_changed>   # generates sqlite + pg together
pnpm db:check                                               # migration files are consistent
```

Schemas exist once per dialect (`packages/db/src/schema/{sqlite,pg}.ts`): change both, with the same tables and columns (`copySqliteToPostgres` derives what it copies from the schemas and refuses if they differ). Never edit generated migrations by hand.

Check the migration journal at startup and while workers run. A running worker that sees unknown migration history stops claiming jobs on either dialect. Administration reads the same check without blocking pages.

## Database contract (SQLite, PostgreSQL)

`packages/db/src/test/contract.ts` defines the behaviour every dialect must provide (jobs queue, heartbeats, settings, companies and domains, crawls, audit rules, first admin) and runs once per dialect.

- SQLite always runs, on an in-memory database (`createTestDatabase()` from `@seotools/db/test`).
- PostgreSQL is **skipped** unless you provide a database. CI runs it against a real service.

```bash
TEST_POSTGRES_URL=postgres://postgres:test@localhost:5432/seotools \
pnpm test
```

These tests **wipe the tables** of the database they point to. Use a throwaway database, never your dev data. Each dialect's `reset` (`sqlite.test.ts`, `postgres.test.ts`) lists the tables by hand: add every new table to both. They run while other test files do, so any other PostgreSQL test creates a database of its own on that server (`createScratchDatabase`, `@seotools/db/test`).

A change to the database layer is not done until the contract passes on both dialects.

## Companies and domains lifecycle

- `db.users` refuses to leave no administrator who is active and can sign in.
- An **archived** domain (`domains.archived_at`) keeps all data and stays readable but nothing starts, runs or changes for it: `crawls.start`, `verifications.start` and `botTests.start` throw `DomainArchivedError` inside their transaction, `withArchiveGuard` (`packages/db/src/archive.ts`, applied by `createDatabase`) refuses settings, schedules, priority URLs, rules, languages and crawl file refresh requests, archiving cancels the active crawl, recheck and bot access test, and every periodic loop skips it in its `due` query. A new periodic loop must exclude archived domains the same way, a new repository method that changes a domain's settings goes in `withArchiveGuard`, and a new server action that changes a domain starts with `if (domain.archivedAt) return …` (`archivedMessage()`). Personal preferences may reference a domain with `ON DELETE SET NULL`; lifecycle tests check cascade-owned data separately. Every table with data owned by a domain must cascade from `domains` (directly or through `crawls`/`url_verifications`/`bot_test_runs`): `test/lifecycle.ts` derives them from the schema and proves no row survives a delete.

Who may do what with companies and domains in the UI is in `apps/web/AGENTS.md`.

## Retention and compaction

`search_console_issue_traffic` (`issueTraffic`, `issue-traffic.ts`) holds the Search Console traffic of a crawl's issues: one row per crawl, cascading from the crawl and from the snapshot it was worked out from, so a newer snapshot, another property or unlinking deletes it. `issueTraffic.save` writes only if, in its transaction (PostgreSQL: the domain and crawl rows `for share`, which `searchConsole.write`, `configure` and `saveAnalysis` take to change them), the crawl's analysis, the linked property and the newest published snapshot are still its inputs; it is read only while its key (the crawl's `analysisToken` and ignored parameters, the snapshot and its property) matches: anything else is missing, never stale figures.

`crawl_vitals` keeps origin trends and crawl-level collection state after pruning; `crawl_url_vitals` is pruned with per-URL results. Both cascade from crawls.

Retention of crawl results and compaction of SQLite are described in `packages/core/src/crawl/AGENTS.md` (History and comparison).

Pruning and claiming a comparison pair are serialized on the crawl rows: on PostgreSQL, `comparisonWork.begin` and `requestComparison` hold both crawls `for share` while they check retention, and `prune` first takes its crawl `for no key update` (never `for update`: the foreign-key checks of a run that is saving would deadlock), then deletes the comparison header before its rows.

## Raw SQL

- Use Drizzle's operators, which parameterize values. Migration compatibility checks use fixed, read-only journal and table-existence queries. SQLite's `compact()` runs fixed pragmas and `VACUUM` through the driver. The SQLite-to-PostgreSQL copy runs `ANALYZE` on the quoted table names from the checked schema. The only other raw `sql` in `@seotools/db` is `select 1`, `max()` for the next crawl `ref`, `count(*)`, the `row_number() over (partition by domain)` of `crawls.portfolio`, the attempt decrement in `jobs.release`, the view count increment of `reportLinks.open`, the null-safe comparisons (`sqliteDiffers`/`pgDiffers`) the indexed distinct-source reference counts and their kind-group `case` expression (grouped by the fixed select ordinal `2`), and the `sum(case …)` of `compareCounts`, the `case` of `renderStateSql` (text `like` matches of the two JSON flags, which `JSON.stringify` writes without spaces, grouped by select ordinals 1 and 2), the URL search (`like … escape '!'`) of `crawlUrlWhere` / `compareSearch` / `crawlLinkWhere` and the `is null` ordering of `crawlUrlOrder` (`mapping.ts`), and in `comparisonWork.counterparts` what a linking page was in the other crawl (`like` matches of `notRequested` and `truncated`; the renders of linking pages, on both sides, are read as raw `data` text by `comparisonWork.renders` in groups of `RENDER_BATCH` and parsed in JavaScript by `renderEvidence`, never cast in SQL), the `case` on `side` that joins each stored reason to its own crawl, and the correlated subquery of `linksFrom` that reads each link's target by its number (`crawl_urls_seq_idx`). They interpolate Drizzle columns; the only user text in them, the search, is a bound parameter with `%`, `_` and `!` escaped.
