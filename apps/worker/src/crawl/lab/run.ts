import { createLogger, type CrawlSettings, type NewAuditRule } from '@seotools/core'
import { createCompany } from '@seotools/db'
import { createScratchDatabase, type StoredTable } from '@seotools/db/test'
import { runCrawl, type CrawlEngineOptions } from '../engine'
import { UNPACED } from '../test-site'
import type { LabDeclaration } from './declaration'
import { serveLab } from './server'

export interface LabCrawlOptions {
  site: LabDeclaration
  concurrency: number
  /** Crawls on a new database of this PostgreSQL server instead of SQLite. */
  postgresUrl?: string
  settings?: Partial<CrawlSettings>
  rules?: NewAuditRule[]
  renderService?: CrawlEngineOptions['renderService']
}

/** One full crawl of a lab site, served anew, into a new database: everything it stored. */
export async function crawlLab(options: LabCrawlOptions): Promise<StoredTable[]> {
  const scratch = await createScratchDatabase(options.postgresUrl)
  try {
    const { db } = scratch
    const created = await createCompany(db, { name: 'Lab', domain: 'example.com' })
    if (!created.ok) throw new Error('setup failed')
    const domainId = created.domain.id
    await db.crawls.saveSettings(domainId, {
      ...(await db.crawls.settings(domainId)),
      requestsPerSecond: UNPACED,
      concurrency: options.concurrency,
      retainCrawls: null,
      ...options.settings,
    })
    for (const rule of options.rules ?? []) await db.audit.saveRule({ domainId, rule })
    const server = await serveLab(options.site)
    try {
      const crawl = (await db.crawls.start({ domainId, type: 'full', trigger: 'manual' }))!
      await runCrawl(crawl.id, {
        db,
        log: createLogger('lab', 'silent'),
        createFetcher: server.createFetcher,
        signal: new AbortController().signal,
        retryBaseMs: 1,
        secondPassWaitMs: 0,
        renderService: options.renderService,
      })
    } finally {
      await server.close()
    }
    return await scratch.readTables()
  } finally {
    await scratch.dispose()
  }
}
