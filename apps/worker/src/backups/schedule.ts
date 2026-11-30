import { backupDue, type Logger } from '@seotools/core'
import {
  expectBackups,
  readBackupSchedule,
  scheduledBackups,
  type BackupLocation,
  type Database,
} from '@seotools/db'

/**
 * Queues the scheduled backup when one is due. Nothing on PostgreSQL (`location` is `null`) or while
 * automation is paused; a backup made by hand needs neither.
 */
export async function runBackupSchedule(options: {
  db: Database
  location: BackupLocation | null
  paused: boolean
  log: Logger
  now?: Date
}) {
  const { db, location, paused, log } = options
  if (!location || paused) return
  const now = options.now ?? new Date()
  const { schedule } = await readBackupSchedule(db)
  if (schedule.frequency === 'off') return
  await expectBackups(db, now)
  const { lastSuccess, lastFailure } = await scheduledBackups(db, now)
  const due = backupDue({
    frequency: schedule.frequency,
    lastSuccessAt: lastSuccess?.createdAt ?? null,
    lastFailureAt: lastFailure?.createdAt ?? null,
    now,
  })
  if (due && (await db.backups.request('scheduled'))) log.info('scheduled backup queued')
}
