import { mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  backupFileState,
  backupLocation,
  backupPath,
  databaseBytes,
  deleteBackupFile,
  freeBackupBytes,
} from './backup-files'

const NAME = 'seotools-20260301-100000.db'

describe('backupLocation', () => {
  it('is the backups directory next to the database file', () => {
    expect(backupLocation('file:/data/seotools.db')).toEqual({
      databaseFile: '/data/seotools.db',
      directory: '/data/backups',
    })
    expect(backupLocation('file:../../data/seotools.db')).toEqual({
      databaseFile: resolve('../../data/seotools.db'),
      directory: resolve('../../data/backups'),
    })
  })

  it('is nothing for PostgreSQL or a database in memory', () => {
    expect(backupLocation('postgres://u:p@h:5432/db')).toBeNull()
    expect(backupLocation('whatever', 'pg')).toBeNull()
    expect(backupLocation(':memory:')).toBeNull()
  })
})

describe('files', () => {
  let root: string
  let directory: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'seotools-backup-files-'))
    directory = join(root, 'backups')
    mkdirSync(directory)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('measures the database with its write-ahead log', async () => {
    const databaseFile = join(root, 'seotools.db')
    const location = { databaseFile, directory }
    expect(await databaseBytes(location)).toBeNull()
    writeFileSync(databaseFile, 'x'.repeat(100))
    expect(await databaseBytes(location)).toBe(100)
    writeFileSync(`${databaseFile}-wal`, 'x'.repeat(40))
    expect(await databaseBytes(location)).toBe(140)
  })

  it('reads the free space of the disk, before the directory exists too', async () => {
    const location = { databaseFile: join(root, 'seotools.db'), directory: join(root, 'later') }
    expect(await freeBackupBytes(location)).toBeGreaterThan(0)
    expect(
      await freeBackupBytes(location, async () => {
        throw new Error('unsupported')
      }),
    ).toBeNull()
    expect(await freeBackupBytes(location, async () => ({ bsize: 4096, bavail: 10 }))).toBe(40960)
  })

  it('only ever builds a path for a name a backup can have', () => {
    expect(backupPath(directory, NAME)).toBe(join(directory, NAME))
    for (const name of [
      '../seotools.db',
      'seotools.db',
      `../${NAME}`,
      `${NAME}/..`,
      `${NAME}.partial`,
      `${NAME}\n`,
      'seotools-20260301-100000.DB',
    ]) {
      expect(backupPath(directory, name), name).toBeNull()
    }
  })

  it('says whether the recorded copy is still there', async () => {
    const backup = { fileName: NAME, size: 5 }
    expect(await backupFileState(directory, backup)).toBe('missing')
    writeFileSync(join(directory, NAME), '12345')
    expect(await backupFileState(directory, backup)).toBe('present')
    writeFileSync(join(directory, NAME), '123456')
    expect(await backupFileState(directory, backup)).toBe('changed')
    rmSync(join(directory, NAME))
    // A link is not the copy, whatever it points to.
    writeFileSync(join(root, 'other'), '12345')
    symlinkSync(join(root, 'other'), join(directory, NAME))
    expect(await backupFileState(directory, backup)).toBe('changed')
    expect(await backupFileState(directory, { fileName: '../other', size: 5 })).toBe('missing')
    expect(await backupFileState(directory, { fileName: null, size: null })).toBe('missing')
  })

  it('deletes a backup file and nothing else', async () => {
    writeFileSync(join(directory, NAME), 'x')
    writeFileSync(join(root, 'seotools.db'), 'x')
    expect(await deleteBackupFile(directory, '../seotools.db')).toBe(false)
    expect(existsSync(join(root, 'seotools.db'))).toBe(true)
    expect(await deleteBackupFile(directory, NAME)).toBe(true)
    expect(existsSync(join(directory, NAME))).toBe(false)
    // Already gone is as good as deleted.
    expect(await deleteBackupFile(directory, NAME)).toBe(true)
  })
})
