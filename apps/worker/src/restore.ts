import { basename, join } from 'node:path'
import { EnvError, parseRestoreEnv } from '@seotools/core'
import { backupLocation, detectDialect, migrationsDirFor } from '@seotools/db'
import {
  RESTORE_USAGE,
  RestoreRefusedError,
  RestoreUnfinishedError,
  parseRestoreArgs,
  restoreDatabase,
} from './backups/restore'

/**
 * Puts a backup in the place of the SQLite database of a stopped installation, from its command
 * line (docs/backups.md). It needs only the volume and `DATABASE_URL` (with `DATABASE_DIALECT`
 * where the address alone does not say):
 *
 *   node worker/dist/restore.mjs /data/backups/seotools-20260101-031500.db
 *   node worker/dist/restore.mjs - < downloaded.db
 *
 * What it does and why that order, in `backups/restore.ts`.
 */
const args = (() => {
  try {
    return parseRestoreArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    console.error(RESTORE_USAGE)
    process.exit(2)
  }
})()
if (!args) {
  console.log(RESTORE_USAGE)
  process.exit(0)
}

// What this makes holds password hashes and secrets: for the app's user alone.
process.umask(0o077)

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

try {
  const env = parseRestoreEnv()
  if (detectDialect(env.DATABASE_URL, env.DATABASE_DIALECT) !== 'sqlite') {
    throw new RestoreRefusedError(
      'This installation uses PostgreSQL: seotools makes no backups of it and cannot restore ' +
        'one. Restore your dump with pg_restore (docs/backups.md).',
    )
  }
  const location = backupLocation(env.DATABASE_URL, env.DATABASE_DIALECT)
  if (!location) throw new RestoreRefusedError('DATABASE_URL names no database file.')
  if (args.source === '-' && process.stdin.isTTY) {
    throw new RestoreRefusedError('Nothing is on standard input: add < file.db')
  }
  const source = args.source === '-' ? { stream: process.stdin } : { path: args.source }
  console.log(`Restoring into ${location.databaseFile}. Checking the backup first…`)
  const result = await restoreDatabase({
    ...args,
    source,
    notice: (message) => console.log(`Note: ${message}`),
    databaseFile: location.databaseFile,
    migrationsDir: migrationsDirFor('sqlite')(),
  })
  const from = args.source === '-' ? 'standard input' : args.source
  console.log(
    `Restored ${result.databaseFile} from ${from} (${megabytes(result.size)}, ` +
      `${result.migrations} migrations).`,
  )
  if (!result.rollback) console.log('There was no database here before.')
  else if (result.rollback.kind === 'verified') {
    console.log(
      'The database it replaced is kept, whole and checked, at ' +
        join(result.rollback.directory, basename(result.databaseFile)),
    )
  } else {
    console.log(
      `The database it replaced could not be read intact. Its files are kept as they were in ` +
        result.rollback.directory,
    )
  }
  if (result.rollback) {
    console.log(
      `Once you are sure, delete ${result.rollback.directory} and no other: it holds password ` +
        'hashes and encrypted secrets, and an earlier before-restore folder may hold the only ' +
        'copy of your data from before an incident.',
    )
  }
  console.log('Start seotools again.')
} catch (error) {
  if (error instanceof RestoreUnfinishedError) {
    console.error(`The restore did not finish: ${error.message}`)
    console.error('Do not start seotools. Run the same command again.')
    if (error.rollback) console.error(`The previous database is kept in ${error.rollback}`)
  } else {
    console.error(
      error instanceof EnvError || error instanceof RestoreRefusedError
        ? error.message
        : `The restore failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    // Not "as it was": a refusal may be that something else changed it.
    console.error('This restore replaced nothing.')
  }
  process.exit(1)
}
