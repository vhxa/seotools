import { z } from './zod'
import { RELEASES_REPOSITORY } from './repository'

/**
 * The automatic copies of a SQLite installation (Administration → Backups, docs/backups.md): the
 * schedule, the file names, and when one is due or worth a warning. Pure, so that the web app, the
 * worker and client components share one meaning. PostgreSQL installations make no copies here:
 * their database lives elsewhere.
 */

export const BACKUP_GUIDE_URL = `https://github.com/${RELEASES_REPOSITORY}/blob/main/docs/backups.md`

export const BACKUP_FREQUENCIES = ['off', 'daily', 'weekly'] as const
export type BackupFrequency = (typeof BACKUP_FREQUENCIES)[number]

export const BACKUP_TRIGGERS = ['scheduled', 'manual'] as const
export type BackupTrigger = (typeof BACKUP_TRIGGERS)[number]

export const BACKUP_STATUSES = ['ok', 'failed'] as const
export type BackupStatus = (typeof BACKUP_STATUSES)[number]

/** How many successful backups are kept. */
export const BACKUP_KEEP = { min: 1, max: 30 } as const

export const backupScheduleSchema = z.object({
  frequency: z.enum(BACKUP_FREQUENCIES),
  keep: z.number().int().min(BACKUP_KEEP.min).max(BACKUP_KEEP.max),
})
export type BackupSchedule = z.infer<typeof backupScheduleSchema>

export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = { frequency: 'daily', keep: 3 }

export const BACKUP_SCHEDULE_KEY = 'backups.schedule'
/**
 * Since when scheduled backups have been expected (an ISO date): written when the schedule changes,
 * or by the worker the first time it sees it on. Without it, an installation that has just turned
 * them on would be told that none has succeeded in days.
 */
export const BACKUP_EXPECTED_SINCE_KEY = 'backups.expectedSince'

/**
 * The stored schedule. `valid: false` is a stored value this version cannot read: the default
 * schedule then applies to *making* backups, but nothing may be deleted by its `keep`, which could
 * be far less than what the administrator asked for.
 */
export function parseBackupSchedule(stored: string | null): {
  schedule: BackupSchedule
  valid: boolean
} {
  if (stored === null) return { schedule: DEFAULT_BACKUP_SCHEDULE, valid: true }
  try {
    const parsed = backupScheduleSchema.safeParse(JSON.parse(stored))
    if (parsed.success) return { schedule: parsed.data, valid: true }
  } catch {
    // Not JSON: the same as any other unreadable value.
  }
  return { schedule: DEFAULT_BACKUP_SCHEDULE, valid: false }
}

const DAY_MS = 24 * 60 * 60_000
export const BACKUP_INTERVAL_MS: Record<Exclude<BackupFrequency, 'off'>, number> = {
  daily: DAY_MS,
  weekly: 7 * DAY_MS,
}
/** After a scheduled backup fails, how long before another one is tried. */
export const BACKUP_RETRY_MS = 6 * 60 * 60_000
/** Failed attempts are forgotten after this. */
export const BACKUP_FAILED_MAX_AGE_MS = 90 * DAY_MS
/**
 * A recorded backup dated further than this in the future (the clock was set back) does not count
 * when deciding whether one is due: it would stop backups until the clock caught up.
 */
export const BACKUP_CLOCK_SKEW_MS = 5 * 60_000

/**
 * Whether the worker should queue a scheduled backup now. Due when the last successful scheduled one
 * is older than the interval: no time of day and no time zone. A failure newer than that success
 * waits `BACKUP_RETRY_MS`, so that a full disk is not retried every few seconds.
 */
export function backupDue(input: {
  frequency: BackupFrequency
  lastSuccessAt: Date | null
  lastFailureAt: Date | null
  now: Date
}): boolean {
  const { frequency, lastSuccessAt, lastFailureAt, now } = input
  if (frequency === 'off') return false
  if (lastSuccessAt && now.getTime() - lastSuccessAt.getTime() < BACKUP_INTERVAL_MS[frequency]) {
    return false
  }
  const failedSince = lastFailureAt && (!lastSuccessAt || lastFailureAt > lastSuccessAt)
  return !(failedSince && now.getTime() - lastFailureAt.getTime() < BACKUP_RETRY_MS)
}

export type BackupWarning =
  | { kind: 'last-failed'; at: Date; error: string | null }
  /** No scheduled backup has succeeded in the last `days` days. */
  | { kind: 'overdue'; days: number; lastSuccessAt: Date | null }

/**
 * What Administration → Status warns about while scheduled backups are on: the last scheduled
 * attempt failed, or none has succeeded within twice the interval. Both are about scheduled backups
 * only: one made by hand says nothing about whether the schedule works.
 */
export function backupWarning(input: {
  frequency: BackupFrequency
  lastSuccessAt: Date | null
  lastFailure: { at: Date; error: string | null } | null
  expectedSince: Date | null
  now: Date
}): BackupWarning | null {
  const { frequency, lastSuccessAt, lastFailure, expectedSince, now } = input
  if (frequency === 'off') return null
  if (lastFailure && (!lastSuccessAt || lastFailure.at > lastSuccessAt)) {
    return { kind: 'last-failed', at: lastFailure.at, error: lastFailure.error }
  }
  // Unknown since when they were expected, and none succeeded: there is nothing to claim yet.
  const since = Math.max(lastSuccessAt?.getTime() ?? 0, expectedSince?.getTime() ?? 0)
  const limit = 2 * BACKUP_INTERVAL_MS[frequency]
  if (since === 0 || now.getTime() - since <= limit) return null
  return { kind: 'overdue', days: limit / DAY_MS, lastSuccessAt }
}

// --- Files ----------------------------------------------------------------------------------------

/**
 * The only names a backup file has. Nothing else in the backups directory is ever downloaded or
 * pruned.
 */
const FILE_NAME = /^seotools-\d{8}-\d{6}\.db$/
/** A copy being made, and what SQLite writes next to it. Left behind only by a killed worker. */
const PARTIAL_NAME = /^seotools-\d{8}-\d{6}\.db\.partial(-journal|-wal|-shm)?$/
export const BACKUP_PARTIAL_SUFFIX = '.partial'

export const isBackupFileName = (name: string) => FILE_NAME.test(name)
export const isBackupPartialName = (name: string) => PARTIAL_NAME.test(name)

/** `seotools-<UTC yyyyMMdd-HHmmss>.db` */
export function backupFileName(at: Date): string {
  const [date, time] = at.toISOString().split('T') as [string, string]
  return `seotools-${date.replaceAll('-', '')}-${time.slice(0, 8).replaceAll(':', '')}.db`
}

const MIB = 1024 * 1024
/** Free space a backup needs before it starts: the database and its WAL, with room to spare. */
export const requiredBackupSpace = (databaseBytes: number) =>
  Math.ceil(databaseBytes * 1.2) + 100 * MIB

// --- Why one failed -------------------------------------------------------------------------------

/**
 * The reasons seotools names itself, as they are recorded. Anything else recorded is what SQLite or
 * the system said.
 */
export const BACKUP_FAILURES = {
  noSpace: 'not enough free disk space',
  integrity: 'the copy failed the integrity check',
  noHistory: 'the copy has no migration history',
  interrupted: 'the worker stopped before the backup finished',
  timeout: 'the backup took too long',
} as const
export type BackupFailure = keyof typeof BACKUP_FAILURES

export const MAX_BACKUP_ERROR_LENGTH = 500

/** An error as it is recorded: one line, bounded. */
export function backupError(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error))
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return 'unknown error'
  return text.length > MAX_BACKUP_ERROR_LENGTH
    ? `${text.slice(0, MAX_BACKUP_ERROR_LENGTH - 1)}…`
    : text
}

/** Splits a recorded error into a reason that can be translated and what was said besides. */
export function parseBackupError(error: string): { reason: BackupFailure | null; detail: string } {
  for (const [reason, text] of Object.entries(BACKUP_FAILURES) as [BackupFailure, string][]) {
    if (error === text) return { reason, detail: '' }
    if (error.startsWith(`${text}: `)) return { reason, detail: error.slice(text.length + 2) }
  }
  return { reason: null, detail: error }
}
