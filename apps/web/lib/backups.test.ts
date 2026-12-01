import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveBackupSchedule, type BackupLocation, type NewBackup } from '@seotools/db'
import { createTestDatabase, type Database } from '@seotools/db/test'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listBackups, loadBackupWarning } from './backups'

const now = new Date('2026-06-15T12:00:00Z')
const ago = (hours: number) => new Date(now.getTime() - hours * 60 * 60_000)

let db: Database
let root: string
let location: BackupLocation

beforeEach(async () => {
  db = await createTestDatabase()
  root = mkdtempSync(join(tmpdir(), 'seotools-list-'))
  location = { databaseFile: join(root, 'seotools.db'), directory: join(root, 'backups') }
  mkdirSync(location.directory)
})
afterEach(async () => {
  await db.close()
  rmSync(root, { recursive: true, force: true })
})

let made = 0
const record = (hours: number, overrides: Partial<NewBackup> = {}) =>
  db.backups.add({
    fileName: `seotools-20260101-${100000 + made++}.db`,
    size: 4,
    createdAt: ago(hours),
    finishedAt: ago(hours),
    status: 'ok',
    error: null,
    trigger: 'scheduled',
    appVersion: '0.11.0',
    migrations: 46,
    ...overrides,
  })
const failure = (hours: number, trigger: 'scheduled' | 'manual' = 'scheduled') =>
  record(hours, {
    status: 'failed',
    fileName: null,
    size: null,
    migrations: null,
    error: 'not enough free disk space',
    trigger,
  })

describe('listBackups', () => {
  it('lists successful and failed ones together, with what is on disk', async () => {
    const present = await record(3)
    writeFileSync(join(location.directory, present.fileName!), '1234')
    const missing = await record(1)
    const failed = await failure(2)
    expect((await listBackups(db, location)).map(({ id, file }) => ({ id, file }))).toEqual([
      { id: missing.id, file: 'missing' },
      { id: failed.id, file: null },
      { id: present.id, file: 'present' },
    ])
  })

  it('shows only the latest failures, and every successful one', async () => {
    for (let i = 0; i < 12; i++) await record(100 + i)
    for (let i = 0; i < 25; i++) await failure(i)
    const listed = await listBackups(db, location)
    expect(listed.filter((backup) => backup.status === 'failed')).toHaveLength(10)
    expect(listed.filter((backup) => backup.status === 'ok')).toHaveLength(12)
  })
})

describe('the warning on Status', () => {
  const warning = (options: { paused?: boolean; location?: null } = {}) =>
    loadBackupWarning(db, {
      location: options.location === null ? null : location,
      paused: options.paused ?? false,
      now,
    })

  it('says nothing of a new installation', async () => {
    expect(await warning()).toBeNull()
  })

  it('reports that the last scheduled backup failed', async () => {
    await record(30)
    await failure(2)
    expect(await warning()).toEqual({
      kind: 'last-failed',
      at: ago(2),
      error: 'not enough free disk space',
    })
  })

  it('is about scheduled backups: one made by hand neither raises nor clears it', async () => {
    await record(1)
    await failure(0.5, 'manual')
    expect(await warning()).toBeNull()
    await failure(0.2)
    await record(0.1, { trigger: 'manual' })
    expect(await warning()).toMatchObject({ kind: 'last-failed' })
  })

  it('reports no success within twice the interval', async () => {
    await record(49)
    expect(await warning()).toMatchObject({ kind: 'overdue', days: 2 })
    await saveBackupSchedule(db, { frequency: 'weekly', keep: 3 }, ago(100))
    expect(await warning()).toBeNull()
  })

  it('says nothing when off, paused, or on PostgreSQL', async () => {
    await failure(1)
    expect(await warning({ paused: true })).toBeNull()
    expect(await warning({ location: null })).toBeNull()
    await saveBackupSchedule(db, { frequency: 'off', keep: 3 }, now)
    expect(await warning()).toBeNull()
  })
})
