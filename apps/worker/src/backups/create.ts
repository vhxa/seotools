import { chmod, lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BACKUP_FAILED_MAX_AGE_MS,
  BACKUP_FAILURES,
  BACKUP_PARTIAL_SUFFIX,
  backupError,
  backupFileName,
  isBackupPartialName,
  requiredBackupSpace,
  type BackupTrigger,
  type Logger,
} from '@seotools/core'
import {
  backupFileState,
  databaseBytes,
  deleteBackupFile,
  freeBackupBytes,
  readBackupSchedule,
  type Backup,
  type BackupLocation,
  type Database,
  type StatFs,
} from '@seotools/db'
import { copyDatabase, type CopyDatabase } from './copy'

/** Backups hold password hashes and encrypted secrets: only the user of the app may read them. */
const DIRECTORY_MODE = 0o700
const FILE_MODE = 0o600

export interface CreateBackupOptions {
  db: Database
  location: BackupLocation
  trigger: BackupTrigger
  appVersion: string
  log: Logger
  signal?: AbortSignal
  now?: () => Date
  statfs?: StatFs
  copy?: CopyDatabase
}

async function prepareDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: DIRECTORY_MODE })
  // `mkdir` leaves an existing directory as it was, and the umask may narrow a new one.
  await chmod(directory, DIRECTORY_MODE)
}

/**
 * Removes the unfinished copies a killed worker left behind. Only one backup runs at a time, so
 * none of them is being written; their names are ones only seotools gives.
 */
async function removeLeftovers(directory: string, log: Logger) {
  for (const name of await readdir(directory)) {
    if (!isBackupPartialName(name)) continue
    await rm(join(directory, name), { force: true })
    log.warn({ file: name }, 'removed an unfinished backup')
  }
}

async function exists(path: string) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** The name of the second the backup started, or the first after it that nothing has. */
async function unusedFileName(db: Database, directory: string, startedAt: Date) {
  const recorded = new Set((await db.backups.successful()).map((backup) => backup.fileName))
  for (let second = 0; ; second++) {
    const name = backupFileName(new Date(startedAt.getTime() + second * 1000))
    if (!recorded.has(name) && !(await exists(join(directory, name)))) return name
  }
}

/** Never fills the disk: refuses before writing anything when the copy might not fit. */
async function assertSpace(location: BackupLocation, statfs: StatFs | undefined) {
  const bytes = await databaseBytes(location)
  if (bytes === null) throw new Error('the database file was not found')
  const free = await freeBackupBytes(location, statfs)
  if (free === null) throw new Error('the free disk space could not be read')
  if (free < requiredBackupSpace(bytes)) throw new Error(BACKUP_FAILURES.noSpace)
}

/** Makes sure what was written, or renamed, is on the disk and not only in memory. */
async function sync(path: string) {
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function discard(partial: string, log: Logger) {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    await rm(`${partial}${suffix}`, { force: true }).catch((err) =>
      log.error({ err }, 'could not remove an unfinished backup'),
    )
  }
}

/**
 * Makes one backup and records how it went. A copy gets its name only once it is verified and on
 * the disk, so every `seotools-*.db` file is a whole one. Returns the record, `ok` or `failed`;
 * throws only when `signal` interrupted it, or when nothing could be recorded.
 */
export async function createBackup(options: CreateBackupOptions): Promise<Backup> {
  const { db, location, trigger, appVersion, log, signal } = options
  const now = options.now ?? (() => new Date())
  const copy = options.copy ?? copyDatabase
  const startedAt = now()
  let partial: string | null = null
  /** A file given its final name that is not recorded yet. */
  let unrecorded: string | null = null

  try {
    await prepareDirectory(location.directory)
    await removeLeftovers(location.directory, log)
    await assertSpace(location, options.statfs)
    const fileName = await unusedFileName(db, location.directory, startedAt)
    const final = join(location.directory, fileName)
    partial = `${final}${BACKUP_PARTIAL_SUFFIX}`
    // Created here, so that it is never readable by others, not even while it is written.
    await (await open(partial, 'wx', FILE_MODE)).close()

    const { migrations } = await copy({
      source: location.databaseFile,
      destination: partial,
      signal,
    })
    await chmod(partial, FILE_MODE)
    await sync(partial)
    signal?.throwIfAborted()
    await rename(partial, final)
    unrecorded = final
    await sync(location.directory)
    const { size } = await stat(final)
    const backup = await db.backups.add({
      fileName,
      size,
      createdAt: startedAt,
      finishedAt: now(),
      status: 'ok',
      error: null,
      trigger,
      appVersion,
      migrations,
    })
    unrecorded = null
    log.info({ file: fileName, size, migrations }, 'database backed up')
    return backup
  } catch (error) {
    if (partial) await discard(partial, log)
    // A copy nobody has a record of would never be listed or pruned.
    if (unrecorded) {
      await rm(unrecorded, { force: true }).catch((err) =>
        log.error({ err }, 'could not remove a backup that could not be recorded'),
      )
    }
    signal?.throwIfAborted()
    log.error({ err: error }, 'backup failed')
    return db.backups.add({
      fileName: null,
      size: null,
      createdAt: startedAt,
      finishedAt: now(),
      status: 'failed',
      error: backupError(error),
      trigger,
      appVersion,
      migrations: null,
    })
  }
}

/** Failed attempts are only records: the old ones are forgotten. */
export const pruneFailedBackups = (db: Database, now = new Date()) =>
  db.backups.pruneFailed(new Date(now.getTime() - BACKUP_FAILED_MAX_AGE_MS))

/**
 * After a successful backup, keeps the newest successful ones the schedule asks for and deletes the
 * older ones. It only ever deletes the file of a recorded backup that is still the one recorded
 * (name and size): nothing else in the directory is touched. A record whose file is gone does not
 * count towards what is kept, so it cannot push out a real copy.
 */
export async function pruneBackups(options: {
  db: Database
  location: BackupLocation
  log: Logger
  /** The backup just made: kept whatever its date says. */
  newest: string
}) {
  const { db, location, log, newest } = options
  const { schedule, valid } = await readBackupSchedule(db)
  if (!valid) {
    log.warn('the saved backup schedule cannot be read: no old backups are deleted')
    return
  }
  const successful = await db.backups.successful()
  successful.sort((a, b) => Number(b.id === newest) - Number(a.id === newest))
  let kept = 0
  for (const backup of successful) {
    try {
      const state = await backupFileState(location.directory, backup)
      if (kept < schedule.keep) {
        if (state === 'present') kept++
        continue
      }
      // Something else under that name is not ours to delete; its record says it changed.
      if (state === 'changed') continue
      if (state === 'present') {
        await deleteBackupFile(location.directory, backup.fileName!)
        log.info({ file: backup.fileName }, 'deleted an old backup')
      }
      await db.backups.remove(backup.id)
    } catch (err) {
      log.error({ err, file: backup.fileName }, 'could not delete an old backup')
    }
  }
}
