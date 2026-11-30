import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKUP_SCHEDULE_KEY } from '@seotools/core'
import { backupLocation, createDatabase, readBackupSchedule, type NewBackup } from '@seotools/db'
import type { Database } from '@seotools/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackupAction, deleteBackupAction, saveBackupScheduleAction } from './actions'
import { GET } from './[id]/download/route'

const mocks = vi.hoisted(() => ({
  admin: true,
  databaseUrl: '',
  db: null as unknown,
}))
vi.mock('@/lib/session', () => ({
  // What `requireAdmin` does to anyone else: the page does not exist.
  requireAdmin: async () => {
    if (!mocks.admin) throw new Error('not-found')
  },
}))
vi.mock('@/lib/db', () => ({ getDb: async () => mocks.db }))
vi.mock('@/lib/env', () => ({ getEnv: () => ({ DATABASE_URL: mocks.databaseUrl }) }))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }))

const NAME = 'seotools-20260301-100000.db'
const CONTENT = 'the whole database'

let root: string
let directory: string
let db: Database

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'seotools-web-backups-'))
  mocks.admin = true
  mocks.databaseUrl = `file:${join(root, 'seotools.db')}`
  directory = backupLocation(mocks.databaseUrl)!.directory
  db = await createDatabase({ url: mocks.databaseUrl })
  await db.migrate()
  mocks.db = db
  mkdirSync(directory)
})
afterEach(async () => {
  await db.close()
  rmSync(root, { recursive: true, force: true })
})

const record = (overrides: Partial<NewBackup> = {}) =>
  db.backups.add({
    fileName: NAME,
    size: CONTENT.length,
    createdAt: new Date('2026-03-01T10:00:00Z'),
    finishedAt: new Date('2026-03-01T10:00:01Z'),
    status: 'ok',
    error: null,
    trigger: 'manual',
    appVersion: '0.11.0',
    migrations: 46,
    ...overrides,
  })

const download = (id: string) =>
  GET(new Request('http://localhost/'), { params: Promise.resolve({ id }) })

const form = (values: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries(values)) data.set(name, value)
  return data
}

describe('downloading a backup', () => {
  beforeEach(() => writeFileSync(join(directory, NAME), CONTENT))

  it('sends the file as an attachment that nothing keeps', async () => {
    const response = await download((await record()).id)
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'application/octet-stream',
      'content-length': String(CONTENT.length),
      'content-disposition': `attachment; filename="${NAME}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    expect(await response.text()).toBe(CONTENT)
  })

  // Large enough that most of it is still unread when the file changes.
  const LARGE = 4 * 1024 * 1024
  it.each([
    ['cut short', (path: string) => truncateSync(path, LARGE / 2)],
    ['grown', (path: string) => appendFileSync(path, 'more')],
  ])('breaks off the download of a file %s while it is sent', async (_, change) => {
    writeFileSync(join(directory, NAME), Buffer.alloc(LARGE, 1))
    const response = await download((await record({ size: LARGE })).id)
    expect(response.status).toBe(200)
    change(join(directory, NAME))
    await expect(response.arrayBuffer()).rejects.toThrow('changed while it was being sent')
  })

  it('sends a large file whole', async () => {
    writeFileSync(join(directory, NAME), Buffer.alloc(LARGE, 1))
    const response = await download((await record({ size: LARGE })).id)
    expect((await response.arrayBuffer()).byteLength).toBe(LARGE)
  })

  it('is for administrators only', async () => {
    const { id } = await record()
    mocks.admin = false
    await expect(download(id)).rejects.toThrow('not-found')
  })

  const refused = async (id: string) => {
    const response = await download(id)
    expect(response.status).toBe(404)
    expect(response.headers.get('content-disposition')).toBeNull()
    expect(await response.text()).toBe('unavailable')
  }

  it('refuses an id it has no record of, whatever it looks like', async () => {
    await record()
    for (const id of ['nothing', NAME, '../seotools.db', '..%2Fseotools.db']) await refused(id)
  })

  it('refuses a record whose file is missing', async () => {
    const { id } = await record()
    rmSync(join(directory, NAME))
    await refused(id)
  })

  it('refuses a file that is no longer the copy it recorded', async () => {
    const { id } = await record()
    writeFileSync(join(directory, NAME), 'something else, of another length')
    await refused(id)
  })

  it('refuses a recorded name that is not a backup name', async () => {
    // The database file itself, outside the directory, with its real size.
    writeFileSync(join(root, 'outside'), CONTENT)
    const { id } = await record({ fileName: '../outside' })
    await refused(id)
  })

  it('never follows a link', async () => {
    const { id } = await record()
    writeFileSync(join(root, 'outside'), CONTENT)
    rmSync(join(directory, NAME))
    symlinkSync(join(root, 'outside'), join(directory, NAME))
    await refused(id)
  })

  it('refuses a failed attempt', async () => {
    const { id } = await record({ status: 'failed', fileName: null, size: null, error: 'no' })
    await refused(id)
  })

  it('has nothing to send on PostgreSQL', async () => {
    const { id } = await record()
    mocks.databaseUrl = 'postgres://user:secret@localhost:5432/seotools'
    await refused(id)
  })
})

describe('the actions', () => {
  it('are for administrators only', async () => {
    const { id } = await record()
    writeFileSync(join(directory, NAME), CONTENT)
    mocks.admin = false
    await expect(createBackupAction()).rejects.toThrow('not-found')
    await expect(
      saveBackupScheduleAction({}, form({ frequency: 'off', keep: '3' })),
    ).rejects.toThrow('not-found')
    await expect(deleteBackupAction({}, form({ id }))).rejects.toThrow('not-found')
    expect(await db.backups.active()).toBeNull()
    expect(await db.backups.get(id)).not.toBeNull()
    expect(existsSync(join(directory, NAME))).toBe(true)
  })

  it('asks for one backup, once however often the button is pressed', async () => {
    await createBackupAction()
    await createBackupAction()
    expect(await db.backups.active()).toEqual({ status: 'pending', trigger: 'manual' })
    expect(await db.jobs.list({ limit: 10 })).toHaveLength(1)
  })

  it('queue and save nothing on PostgreSQL', async () => {
    mocks.databaseUrl = 'postgres://user:secret@localhost:5432/seotools'
    await createBackupAction()
    expect(await db.jobs.list({ limit: 10 })).toEqual([])
    expect(await saveBackupScheduleAction({}, form({ frequency: 'off', keep: '3' }))).toEqual({
      error: 'invalid',
    })
    expect(await db.settings.get(BACKUP_SCHEDULE_KEY)).toBeNull()
    expect(await deleteBackupAction({}, form({ id: 'x' }))).toEqual({ error: 'failed' })
  })

  it('save a schedule, and refuse one outside its limits', async () => {
    expect(await saveBackupScheduleAction({}, form({ frequency: 'weekly', keep: '30' }))).toEqual({
      saved: true,
    })
    for (const values of [
      { frequency: 'weekly', keep: '31' },
      { frequency: 'weekly', keep: '0' },
      { frequency: 'weekly', keep: '3.5' },
      { frequency: 'weekly', keep: '' },
      { frequency: 'hourly', keep: '3' },
    ]) {
      expect(await saveBackupScheduleAction({}, form(values)), JSON.stringify(values)).toEqual({
        error: 'invalid',
      })
    }
    expect((await readBackupSchedule(db)).schedule).toEqual({ frequency: 'weekly', keep: 30 })
  })

  it('delete the file and the record', async () => {
    const { id } = await record()
    writeFileSync(join(directory, NAME), CONTENT)
    writeFileSync(join(directory, 'another'), 'x')
    expect(await deleteBackupAction({}, form({ id }))).toEqual({ done: true })
    expect(existsSync(join(directory, NAME))).toBe(false)
    expect(existsSync(join(directory, 'another'))).toBe(true)
    expect(await db.backups.get(id)).toBeNull()
    // Asked again (a second tab): nothing to do.
    expect(await deleteBackupAction({}, form({ id }))).toEqual({ done: true })
  })

  it.each([
    ['another file', (path: string) => writeFileSync(path, 'something else, of another length')],
    ['a directory', (path: string) => mkdirSync(path)],
    [
      'a link',
      (path: string) => {
        writeFileSync(join(root, 'target'), CONTENT)
        symlinkSync(join(root, 'target'), path)
      },
    ],
  ])('delete only the record when %s is under the name now', async (_, put) => {
    const { id } = await record()
    const path = join(directory, NAME)
    put(path)
    const before = lstatSync(path)

    expect(await deleteBackupAction({}, form({ id }))).toEqual({ done: true })

    expect(await db.backups.get(id)).toBeNull()
    // What pruning would leave alone is left alone here too.
    expect(lstatSync(path)).toMatchObject({ ino: before.ino, size: before.size })
  })

  it('delete the record of a file that is already gone', async () => {
    const { id } = await record()
    expect(await deleteBackupAction({}, form({ id }))).toEqual({ done: true })
    expect(await db.backups.get(id)).toBeNull()
  })

  // Root may unlink from a directory that is read-only, so there is nothing to prove as root.
  it.skipIf(process.getuid?.() === 0)(
    'keep the record of a file that cannot be deleted',
    async () => {
      const { id } = await record()
      writeFileSync(join(directory, NAME), CONTENT)
      vi.spyOn(console, 'error').mockImplementation(() => {})
      chmodSync(directory, 0o500)
      try {
        expect(await deleteBackupAction({}, form({ id }))).toEqual({ error: 'failed' })
      } finally {
        chmodSync(directory, 0o700)
      }
      expect(await db.backups.get(id)).not.toBeNull()
      expect(existsSync(join(directory, NAME))).toBe(true)
    },
  )
})
