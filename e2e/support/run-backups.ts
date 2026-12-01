import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JOB_TYPES, createLogger } from '@seotools/core'
import { backupLocation, createDatabase } from '@seotools/db'
import { createBackupHandler } from '../../apps/worker/src/handlers/backup-create'
import { createRunner } from '../../apps/worker/src/runner'
import { DATABASE_URL } from './env'

/**
 * Runs the queued backup, once, with the worker's own runner and handler. The suite has no worker:
 * a whole one would also take the jobs other specs leave waiting, and some of those request sites.
 */
process.env.MIGRATIONS_DIR = resolve(
  fileURLToPath(new URL('../../packages/db/migrations', import.meta.url)),
)
const db = await createDatabase({ url: DATABASE_URL, dialect: 'sqlite' })
try {
  const runner = createRunner({
    db,
    handlers: {
      [JOB_TYPES.backupCreate]: createBackupHandler({
        db,
        location: backupLocation(DATABASE_URL),
        appVersion: 'e2e',
        paused: false,
      }),
    },
    workerId: 'e2e-backups',
    log: createLogger('e2e', 'silent'),
    getMailer: async () => null,
    concurrency: 1,
    pollIntervalMs: 100,
    lockTimeoutMs: 60_000,
    types: [JOB_TYPES.backupCreate],
  })
  if ((await runner.tick()) !== 1) throw new Error('no backup was queued')
  await runner.idle()
} finally {
  await db.close()
}
