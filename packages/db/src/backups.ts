import {
  BACKUP_CLOCK_SKEW_MS,
  BACKUP_EXPECTED_SINCE_KEY,
  BACKUP_SCHEDULE_KEY,
  parseBackupSchedule,
  type BackupSchedule,
} from '@seotools/core'
import type { Database } from './types'

/** The settings of the backups and what the schedule has done, read the same by web and worker. */

type WithSettings = Pick<Database, 'settings'>

export async function readBackupSchedule(db: WithSettings) {
  return parseBackupSchedule((await db.settings.get(BACKUP_SCHEDULE_KEY))?.value ?? null)
}

/** Saving a different frequency starts counting again how long since a backup was expected. */
export async function saveBackupSchedule(db: WithSettings, schedule: BackupSchedule, now: Date) {
  const { schedule: before } = await readBackupSchedule(db)
  await db.settings.set(BACKUP_SCHEDULE_KEY, JSON.stringify(schedule), false)
  if (before.frequency !== schedule.frequency) {
    await db.settings.set(BACKUP_EXPECTED_SINCE_KEY, now.toISOString(), false)
  }
}

export async function readBackupsExpectedSince(db: WithSettings): Promise<Date | null> {
  const stored = await db.settings.get(BACKUP_EXPECTED_SINCE_KEY)
  const since = stored ? new Date(stored.value) : null
  return since && !Number.isNaN(since.getTime()) ? since : null
}

/** Records since when scheduled backups are expected, if nothing says yet. */
export async function expectBackups(db: WithSettings, now: Date) {
  if (await readBackupsExpectedSince(db)) return
  await db.settings.set(BACKUP_EXPECTED_SINCE_KEY, now.toISOString(), false)
}

/** The last scheduled backup that worked and the last that did not, as the schedule counts them. */
export async function scheduledBackups(db: Pick<Database, 'backups'>, now: Date) {
  const notAfter = new Date(now.getTime() + BACKUP_CLOCK_SKEW_MS)
  const [lastSuccess, lastFailure] = await Promise.all([
    db.backups.latest({ status: 'ok', trigger: 'scheduled', notAfter }),
    db.backups.latest({ status: 'failed', trigger: 'scheduled', notAfter }),
  ])
  return { lastSuccess, lastFailure }
}
