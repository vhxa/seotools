import { backupWarning, type BackupWarning } from '@seotools/core'
import {
  backupFileState,
  backupLocation,
  readBackupSchedule,
  readBackupsExpectedSince,
  scheduledBackups,
  type Backup,
  type BackupFileState,
  type BackupLocation,
  type Database,
} from '@seotools/db'
import { getEnv } from './env'

/** What Administration shows of the backups (`/system/backups` and the Status page). */

/** `null` when this installation makes no backups (PostgreSQL). */
export function getBackupLocation(): BackupLocation | null {
  const env = getEnv()
  return backupLocation(env.DATABASE_URL, env.DATABASE_DIALECT)
}

/** How many failed attempts the list shows: older ones add nothing. */
const SHOWN_FAILURES = 10

export interface ListedBackup extends Backup {
  /** What is on disk now; `null` for a failed attempt, which left no file. */
  file: BackupFileState | null
}

/** Every successful backup and the latest failed attempts, newest first. */
export async function listBackups(db: Database, location: BackupLocation): Promise<ListedBackup[]> {
  const [successful, failed] = await Promise.all([
    db.backups.successful(),
    db.backups.failed(SHOWN_FAILURES),
  ])
  const listed = await Promise.all(
    [...successful, ...failed].map(async (backup) => ({
      ...backup,
      file: backup.status === 'ok' ? await backupFileState(location.directory, backup) : null,
    })),
  )
  return listed.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
}

/**
 * The warning about scheduled backups, if there is one. Nothing while automation is paused (none are
 * expected then) or where seotools makes no backups.
 */
export async function loadBackupWarning(
  db: Database,
  options: { location: BackupLocation | null; paused: boolean; now: Date },
): Promise<BackupWarning | null> {
  const { location, paused, now } = options
  if (!location || paused) return null
  const [{ schedule }, { lastSuccess, lastFailure }, expectedSince] = await Promise.all([
    readBackupSchedule(db),
    scheduledBackups(db, now),
    readBackupsExpectedSince(db),
  ])
  return backupWarning({
    frequency: schedule.frequency,
    lastSuccessAt: lastSuccess?.createdAt ?? null,
    lastFailure: lastFailure ? { at: lastFailure.createdAt, error: lastFailure.error } : null,
    expectedSince,
    now,
  })
}
