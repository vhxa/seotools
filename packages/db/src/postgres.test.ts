import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { createDatabase } from './client'
import { describeDatabaseContract } from './test/contract'

const url = process.env.TEST_POSTGRES_URL

describeDatabaseContract(
  'postgres',
  async () => {
    const db = await createDatabase({ url: url!, dialect: 'pg' })
    await db.migrate()
    const sql = postgres(url!, { max: 1, onnotice: () => {} })
    return {
      db,
      capacityPeer: () => createDatabase({ url: url!, dialect: 'pg' }),
      deleteUser: async (id: string) => {
        await sql`delete from "user" where id = ${id}`
      },
      legacy: {
        markCapacityUpgrade: async () => {
          await sql.unsafe(
            readFileSync(
              new URL('../migrations/pg/0041_capacity_upgrade.sql', import.meta.url),
              'utf8',
            ),
          )
        },
        failCapacityWrite: async () => {
          await sql`ALTER TABLE crawl_settings ADD CONSTRAINT fail_capacity_write CHECK (requests_per_second <> 3 OR concurrency <> 4)`
          return async () => {
            await sql`ALTER TABLE crawl_settings DROP CONSTRAINT fail_capacity_write`
          }
        },
        urlAcceptedNofollow: async (crawlId: string, urlHash: string) => {
          await sql`update crawl_url_audit set accept_nofollow = true where crawl_id = ${crawlId} and url_hash = ${urlHash}`
        },
        acceptNofollow: async (ruleId: string, accept: boolean) => {
          await sql`update audit_rules set accept_nofollow = ${accept} where id = ${ruleId}`
        },
      },
      sessions: {
        async open() {
          const session = postgres(url!, { max: 1, onnotice: () => {} })
          return {
            query: async (text: string) => [...(await session.unsafe(text))],
            close: () => session.end(),
          }
        },
      },
      countRows: async (table: string) => {
        const [row] = await sql.unsafe(`select count(*)::int as n from "${table}"`)
        return Number(row?.n)
      },
      reset: async () => {
        await sql`truncate table search_console_issue_traffic, search_console_inspections, search_console_pages, search_console_snapshots, search_console_daily, search_console_links, report_links, bot_test_results, bot_test_runs, jobs, backups, incident_notices, site_incidents, alert_notices, alert_subscriptions, mail_deliveries, worker_heartbeats, settings, user_preferences, user_tokens, user_access, "user", crawl_url_audit, crawl_url_accepted_issues, crawl_url_issues, crawl_sitemap_hreflang, crawl_answer_pairs, crawl_change_summaries, crawl_comparison_urls, crawl_comparisons, crawl_url_links, crawl_vitals, crawl_url_vitals, crawl_url_renders, crawl_url_history, crawl_urls, crawls, crawl_schedules, crawl_settings, url_verification_urls, url_verifications, priority_urls, domain_favicons, crawl_files, crawl_file_checks, audit_rules, domain_audit_config, domains, companies cascade`
      },
    }
  },
  { skip: !url },
)
