import { lstat, statfs, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isBackupFileName } from '@seotools/core'
import { detectDialect, sqlitePathFromUrl } from './dialect'
import type { Backup, Dialect } from './types'

/**
 * Where the backups of a database are and what is on disk there. Only SQLite has any: a PostgreSQL
 * database lives elsewhere and is backed up there (docs/backups.md). The web app and the worker
 * share the volume, so both can read it.
 */
export interface BackupLocation {
  databaseFile: string
  /** `backups`, next to the database file (`/data/backups` in the image). */
  directory: string
}

/** `null` when this installation makes no backups: PostgreSQL, or a database kept in memory. */
export function backupLocation(url: string, dialect?: Dialect): BackupLocation | null {
  if (detectDialect(url, dialect) !== 'sqlite') return null
  const path = sqlitePathFromUrl(url)
  if (path === '' || path === ':memory:') return null
  // Relative paths are relative to the working directory, as the database driver reads them.
  const databaseFile = resolve(/* turbopackIgnore: true */ path)
  return { databaseFile, directory: join(dirname(databaseFile), 'backups') }
}

/** The path of a backup file, only for a name a backup can have: nothing else is ever touched. */
export const backupPath = (directory: string, fileName: string): string | null =>
  isBackupFileName(fileName) ? join(directory, fileName) : null

const isMissing = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

async function sizeOf(path: string): Promise<number | null> {
  try {
    return (await lstat(path)).size
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

/** Bytes of the database file and its write-ahead log; `null` when the database file is not there. */
export async function databaseBytes(location: BackupLocation): Promise<number | null> {
  const main = await sizeOf(location.databaseFile)
  if (main === null) return null
  return main + ((await sizeOf(`${location.databaseFile}-wal`)) ?? 0)
}

export type StatFs = (path: string) => Promise<{ bsize: number; bavail: number }>

/**
 * Bytes this process may still write on the disk of the backups. Before the first backup there is no
 * directory, and the database's own is on the same disk. `null` when the system does not say.
 */
export async function freeBackupBytes(
  location: BackupLocation,
  stat: StatFs = statfs,
): Promise<number | null> {
  for (const path of [location.directory, dirname(location.databaseFile)]) {
    try {
      const { bsize, bavail } = await stat(path)
      return bsize * bavail
    } catch (error) {
      if (!isMissing(error)) return null
    }
  }
  return null
}

/**
 * - `present`: a file of the recorded size is there.
 * - `missing`: there is no such file (deleted outside seotools, or a restored database).
 * - `changed`: something else is there under that name, so it is not the copy that was verified.
 */
export type BackupFileState = 'present' | 'missing' | 'changed'

export async function backupFileState(
  directory: string,
  backup: Pick<Backup, 'fileName' | 'size'>,
): Promise<BackupFileState> {
  const path = backup.fileName === null ? null : backupPath(directory, backup.fileName)
  if (!path) return 'missing'
  try {
    const found = await lstat(path)
    return found.isFile() && found.size === backup.size ? 'present' : 'changed'
  } catch (error) {
    if (isMissing(error)) return 'missing'
    throw error
  }
}

/**
 * Deletes the file of a recorded backup. `false` when the name is not one a backup can have: nothing
 * is deleted. A file that is already gone is fine; anything else that stops the deletion throws.
 */
export async function deleteBackupFile(directory: string, fileName: string): Promise<boolean> {
  const path = backupPath(directory, fileName)
  if (!path) return false
  try {
    await unlink(path)
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  return true
}
