import {
  BACKUP_FAILURES,
  JOB_LOCK_EXPIRED_ERROR,
  backupCreatePayload,
  backupError,
} from '@seotools/core'
import { readBackupSchedule, type BackupLocation, type Database } from '@seotools/db'
import {
  createBackup,
  pruneBackups,
  pruneFailedBackups,
  type CreateBackupOptions,
} from '../backups/create'
import { JobInterruptedError, PermanentJobError, type JobHandler } from '../types'

export function createBackupHandler(
  options: {
    db: Database
    /** `null` on PostgreSQL, where seotools makes no backups. */
    location: BackupLocation | null
    appVersion: string
    paused: boolean
  } & Pick<CreateBackupOptions, 'now' | 'statfs' | 'copy'>,
): JobHandler {
  const { db, location, appVersion, paused, now, statfs, copy } = options

  const run: JobHandler = async (job, ctx) => {
    const { trigger } = backupCreatePayload.parse(job.payload)
    if (!location) throw new PermanentJobError('Backups are only made of SQLite databases')

    // The attempt before this one never ended: its worker was killed. (A shutdown hands the job
    // back without spending the attempt.) Any other error of the queue is not claimed to be that.
    if (job.attempts > 1 && job.lastError === JOB_LOCK_EXPIRED_ERROR) {
      const at = now?.() ?? new Date()
      await db.backups.add({
        fileName: null,
        size: null,
        createdAt: at,
        finishedAt: at,
        status: 'failed',
        error: BACKUP_FAILURES.interrupted,
        trigger,
        appVersion,
        migrations: null,
      })
    }
    // Queued by a schedule that has since been turned off or paused (a staging copy of the data).
    if (trigger === 'scheduled') {
      const { schedule } = await readBackupSchedule(db)
      if (paused || schedule.frequency === 'off') return { skipped: true }
    }

    const backup = await createBackup({
      db,
      location,
      trigger,
      appVersion,
      log: ctx.log,
      signal: ctx.signal,
      now,
      statfs,
      copy,
    })
    // After failures too, so that old records are forgotten even if no backup ever works.
    await pruneFailedBackups(db, now?.()).catch((err) =>
      ctx.log.error({ err }, 'could not forget old failed backups'),
    )

    // Recorded already, with its reason.
    if (backup.status === 'failed') throw new PermanentJobError(backup.error ?? 'backup failed')
    // Old copies are only ever deleted once a newer one exists: a failed run deletes none.
    await pruneBackups({ db, location, log: ctx.log, newest: backup.id }).catch((err) =>
      ctx.log.error({ err }, 'could not prune old backups'),
    )
    return { backup: backup.fileName, size: backup.size }
  }

  return async (job, ctx) => {
    try {
      return await run(job, ctx)
    } catch (error) {
      if (ctx.signal.aborted) throw new JobInterruptedError()
      if (error instanceof PermanentJobError) throw error
      // The queue never retries a backup: the schedule decides when to try again.
      throw new PermanentJobError(backupError(error))
    }
  }
}
