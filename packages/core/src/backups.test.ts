import { describe, expect, it } from 'vitest'
import {
  BACKUP_FAILURES,
  DEFAULT_BACKUP_SCHEDULE,
  MAX_BACKUP_ERROR_LENGTH,
  backupDue,
  backupError,
  backupFileName,
  backupWarning,
  isBackupFileName,
  isBackupPartialName,
  parseBackupError,
  parseBackupSchedule,
  requiredBackupSpace,
  type BackupFrequency,
} from './backups'

const HOUR = 60 * 60_000
const now = new Date('2026-06-15T12:00:00Z')
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR)

describe('the schedule', () => {
  it('is every day, keeping 3, until an administrator saves another', () => {
    expect(DEFAULT_BACKUP_SCHEDULE).toEqual({ frequency: 'daily', keep: 3 })
    expect(parseBackupSchedule(null)).toEqual({ schedule: DEFAULT_BACKUP_SCHEDULE, valid: true })
    expect(parseBackupSchedule('{"frequency":"weekly","keep":10}')).toEqual({
      schedule: { frequency: 'weekly', keep: 10 },
      valid: true,
    })
  })

  it('says when a stored value cannot be read, so that nothing is deleted by it', () => {
    for (const stored of [
      'nonsense',
      '{}',
      '{"frequency":"hourly","keep":3}',
      '{"frequency":"daily","keep":0}',
      '{"frequency":"daily","keep":31}',
    ]) {
      expect(parseBackupSchedule(stored), stored).toEqual({
        schedule: DEFAULT_BACKUP_SCHEDULE,
        valid: false,
      })
    }
  })
})

describe('backupDue', () => {
  const due = (
    frequency: BackupFrequency,
    success: number | null,
    failure: number | null = null,
  ) =>
    backupDue({
      frequency,
      lastSuccessAt: success === null ? null : ago(success),
      lastFailureAt: failure === null ? null : ago(failure),
      now,
    })

  it('is never due when off', () => {
    expect(due('off', null)).toBe(false)
    expect(due('off', 10_000)).toBe(false)
  })

  it('is due at once when none has ever succeeded', () => {
    expect(due('daily', null)).toBe(true)
    expect(due('weekly', null)).toBe(true)
  })

  it('is due once the last success is as old as the interval', () => {
    expect(due('daily', 23.99)).toBe(false)
    expect(due('daily', 24)).toBe(true)
    expect(due('weekly', 24 * 7 - 0.01)).toBe(false)
    expect(due('weekly', 24 * 7)).toBe(true)
  })

  it('waits six hours after a failure before trying again', () => {
    expect(due('daily', null, 0)).toBe(false)
    expect(due('daily', 30, 5.99)).toBe(false)
    expect(due('daily', 30, 6)).toBe(true)
    expect(due('daily', null, 7)).toBe(true)
  })

  it('does not wait for a failure older than the last success', () => {
    // Failed 3 h ago, then succeeded: a weekly-to-daily change must not be held back by it.
    expect(
      backupDue({ frequency: 'daily', lastSuccessAt: ago(25), lastFailureAt: ago(26), now }),
    ).toBe(true)
  })
})

describe('backupWarning', () => {
  const warning = (input: {
    frequency?: BackupFrequency
    success?: number
    failure?: number
    since?: number
  }) =>
    backupWarning({
      frequency: input.frequency ?? 'daily',
      lastSuccessAt: input.success === undefined ? null : ago(input.success),
      lastFailure:
        input.failure === undefined ? null : { at: ago(input.failure), error: 'disk is full' },
      expectedSince: input.since === undefined ? null : ago(input.since),
      now,
    })

  it('is silent when off, whatever happened', () => {
    expect(warning({ frequency: 'off', failure: 1, since: 1000 })).toBeNull()
  })

  it('reports a failure newer than the last success, with its reason', () => {
    expect(warning({ success: 30, failure: 2 })).toEqual({
      kind: 'last-failed',
      at: ago(2),
      error: 'disk is full',
    })
    expect(warning({ failure: 2 })).toMatchObject({ kind: 'last-failed' })
    expect(warning({ success: 1, failure: 2 })).toBeNull()
  })

  it('reports no success within twice the interval', () => {
    expect(warning({ success: 48 })).toBeNull()
    expect(warning({ success: 48.1 })).toEqual({
      kind: 'overdue',
      days: 2,
      lastSuccessAt: ago(48.1),
    })
    expect(warning({ frequency: 'weekly', success: 24 * 13 })).toBeNull()
    expect(warning({ frequency: 'weekly', success: 24 * 15 })).toMatchObject({ days: 14 })
  })

  it('counts from when backups started to be expected: a new installation is not warned', () => {
    expect(warning({})).toBeNull()
    expect(warning({ since: 1 })).toBeNull()
    expect(warning({ since: 49 })).toEqual({ kind: 'overdue', days: 2, lastSuccessAt: null })
    // Turned on again an hour ago: the old success says nothing about the schedule yet.
    expect(warning({ success: 500, since: 1 })).toBeNull()
  })
})

describe('file names', () => {
  it('are the UTC second the backup started', () => {
    expect(backupFileName(new Date('2026-03-01T09:05:07.999+02:00'))).toBe(
      'seotools-20260301-070507.db',
    )
  })

  it('are the only ones recognised', () => {
    expect(isBackupFileName('seotools-20260301-070507.db')).toBe(true)
    for (const name of ['seotools.db', 'seotools-20260301-070507.db-wal', 'a/seotools-1.db']) {
      expect(isBackupFileName(name), name).toBe(false)
    }
  })

  it('tell the unfinished copies seotools leaves from anything else', () => {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      expect(isBackupPartialName(`seotools-20260301-070507.db.partial${suffix}`)).toBe(true)
    }
    for (const name of ['seotools-20260301-070507.db', 'seotools.db.partial', 'x.partial']) {
      expect(isBackupPartialName(name), name).toBe(false)
    }
  })
})

describe('space and errors', () => {
  it('asks for a fifth more than the database, plus 100 MB', () => {
    expect(requiredBackupSpace(1_000_000_000)).toBe(1_200_000_000 + 100 * 1024 * 1024)
  })

  it('records one bounded line', () => {
    expect(backupError(new Error('disk\nI/O\terror'))).toBe('disk I/O error')
    expect(backupError('x'.repeat(2000))).toHaveLength(MAX_BACKUP_ERROR_LENGTH)
    expect(backupError('  ')).toBe('unknown error')
  })

  it('reads back the reasons seotools names itself', () => {
    expect(parseBackupError(BACKUP_FAILURES.noSpace)).toEqual({ reason: 'noSpace', detail: '' })
    expect(parseBackupError(`${BACKUP_FAILURES.integrity}: row 3 missing`)).toEqual({
      reason: 'integrity',
      detail: 'row 3 missing',
    })
    expect(parseBackupError('database disk image is malformed')).toEqual({
      reason: null,
      detail: 'database disk image is malformed',
    })
  })
})
