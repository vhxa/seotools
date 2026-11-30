import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BACKUP_FAILURES,
  BACKUP_JOB_ID,
  BACKUP_SCHEDULE_KEY,
  JOB_TYPES,
  createLogger,
  createSettings,
  decryptString,
  requiredBackupSpace,
  type Job,
} from '@seotools/core'
import {
  backupLocation,
  createCompany,
  createDatabase,
  createFirstAdmin,
  databaseBytes,
  readBackupSchedule,
  readBackupsExpectedSince,
  saveBackupSchedule,
  tablesInCopyOrder,
  type BackupLocation,
  type Database,
  type NewBackup,
} from '@seotools/db'
import BetterSqlite3 from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBackupHandler } from '../handlers/backup-create'
import { createRunner } from '../runner'
import { JobInterruptedError, PermanentJobError, type HandlerContext } from '../types'
import { copyCommand, copyDatabase, type CopyDatabase } from './copy'
import { createBackup, pruneBackups } from './create'
import { runBackupSchedule } from './schedule'

const log = createLogger('test', 'silent')
const SECRET = 'a-settings-secret-a-settings-secret-123'

let root: string
let location: BackupLocation
let db: Database

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'seotools-backup-'))
  const url = `file:${join(root, 'seotools.db')}`
  location = backupLocation(url)!
  db = await createDatabase({ url })
  await db.migrate()
})
afterEach(async () => {
  await db.close()
  rmSync(root, { recursive: true, force: true })
})

const files = () => (existsSync(location.directory) ? readdirSync(location.directory).sort() : [])
const modeOf = (path: string) => statSync(path).mode & 0o777

const backUp = (overrides: Partial<Parameters<typeof createBackup>[0]> = {}) =>
  createBackup({
    db,
    location,
    trigger: 'manual',
    appVersion: '0.11.0',
    log,
    ...overrides,
  })

function sql<T>(file: string, work: (database: BetterSqlite3.Database) => T): T {
  const database = new BetterSqlite3(file)
  try {
    return work(database)
  } finally {
    database.close()
  }
}

const journalOf = (file: string) =>
  sql(file, (database) =>
    database.prepare('select hash, created_at from __drizzle_migrations order by id').all(),
  )

/** Every table as stored, in a stable order. */
const contents = (file: string) =>
  sql(file, (database) =>
    Object.fromEntries(
      tablesInCopyOrder().map(({ name }) => [
        name,
        database
          .prepare(`select * from "${name}"`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    ),
  )

describe('createBackup', () => {
  it('makes one verified file, private to the user of the app, and records it', async () => {
    const startedAt = new Date('2026-03-01T09:05:07.500Z')
    const backup = await backUp({ now: () => startedAt, trigger: 'scheduled' })

    expect(backup).toMatchObject({
      status: 'ok',
      error: null,
      trigger: 'scheduled',
      appVersion: '0.11.0',
      fileName: 'seotools-20260301-090507.db',
      createdAt: startedAt,
    })
    const file = join(location.directory, backup.fileName!)
    expect(files()).toEqual([backup.fileName])
    expect(backup.size).toBe(statSync(file).size)
    expect(modeOf(location.directory)).toBe(0o700)
    expect(modeOf(file)).toBe(0o600)
    // The journal of the source, entry by entry.
    expect(journalOf(file)).toEqual(journalOf(location.databaseFile))
    expect(backup.migrations).toBe(journalOf(location.databaseFile).length)
    expect(await db.backups.successful()).toEqual([backup])
    // One self-contained file: reading it leaves nothing beside it.
    sql(file, (database) => {
      expect(database.pragma('journal_mode', { simple: true })).toBe('delete')
      expect(database.pragma('quick_check', { simple: true })).toBe('ok')
    })
    expect(files()).toEqual([backup.fileName])
  })

  it('narrows a backups directory that others could read', async () => {
    mkdirSync(location.directory)
    chmodSync(location.directory, 0o755)
    await backUp()
    expect(modeOf(location.directory)).toBe(0o700)
  })

  it('is consistent while another connection keeps writing, and still ends', async () => {
    // Enough pages that a copy made a few at a time would be restarted by every commit.
    sql(location.databaseFile, (database) => {
      database.exec(
        'create table filler (data blob); create table pairs (n integer); create table total (pairs integer); insert into total values (0)',
      )
      const insert = database.prepare('insert into filler values (randomblob(4000))')
      database.transaction(() => {
        for (let i = 0; i < 12_000; i++) insert.run()
      })()
    })
    const writer = new BetterSqlite3(location.databaseFile)
    writer.pragma('busy_timeout = 5000')
    const insert = writer.prepare('insert into pairs values (?)')
    const count = writer.prepare('update total set pairs = pairs + 1')
    let written = 0
    // Two rows and their count, all or nothing: a copy that mixed two moments would show it.
    const writePair = writer.transaction(() => {
      insert.run(written)
      insert.run(written)
      count.run()
    })
    let writing = true
    const write = () => {
      if (!writing) return
      writePair()
      written++
      setTimeout(write, 2)
    }
    write()
    try {
      let atStart = 0
      let atEnd = 0
      const copy: CopyDatabase = async (request) => {
        atStart = written
        const result = await copyDatabase({ ...request, timeoutMs: 30_000 })
        atEnd = written
        return result
      }
      const backup = await backUp({ copy })
      expect(backup).toMatchObject({ status: 'ok' })
      // The writer went on while the copy was being made.
      expect(atEnd).toBeGreaterThan(atStart)

      sql(join(location.directory, backup.fileName!), (database) => {
        expect(database.pragma('quick_check', { simple: true })).toBe('ok')
        const rows = (query: string) => Number(database.prepare(query).pluck().get())
        const pairs = rows('select pairs from total')
        expect(rows('select count(*) from pairs')).toBe(pairs * 2)
        expect(pairs).toBeGreaterThanOrEqual(atStart)
        expect(pairs).toBeLessThanOrEqual(written)
        expect(rows('select count(*) from filler')).toBe(12_000)
      })
    } finally {
      writing = false
      writer.close()
    }
  }, 60_000)

  it('gives the file its name only once the copy is verified', async () => {
    let during: { names: string[]; mode: number } | undefined
    const copy: CopyDatabase = async (request) => {
      const result = await copyDatabase(request)
      during = { names: files(), mode: modeOf(request.destination) }
      return result
    }
    const backup = await backUp({ copy })
    expect(during).toEqual({ names: [`${backup.fileName}.partial`], mode: 0o600 })
    expect(files()).toEqual([backup.fileName])
  })

  it('never writes over a file that is there', async () => {
    const startedAt = new Date('2026-03-01T09:05:07Z')
    mkdirSync(location.directory)
    writeFileSync(join(location.directory, 'seotools-20260301-090507.db'), 'not ours')
    const first = await backUp({ now: () => startedAt })
    const second = await backUp({ now: () => startedAt })
    expect(first.fileName).toBe('seotools-20260301-090508.db')
    expect(second.fileName).toBe('seotools-20260301-090509.db')
    expect(readFileSync(join(location.directory, 'seotools-20260301-090507.db'), 'utf8')).toBe(
      'not ours',
    )
  })

  it('refuses before writing anything when the copy might not fit', async () => {
    const needed = requiredBackupSpace((await databaseBytes(location))!)
    let copied = false
    const copy: CopyDatabase = async () => {
      copied = true
      return { migrations: 1 }
    }
    const backup = await backUp({ copy, statfs: async () => ({ bsize: 1, bavail: needed - 1 }) })
    expect(backup).toMatchObject({
      status: 'failed',
      error: BACKUP_FAILURES.noSpace,
      fileName: null,
      size: null,
      migrations: null,
    })
    expect(copied).toBe(false)
    expect(files()).toEqual([])
  })

  it('goes ahead with exactly the space it asks for, and refuses to guess it', async () => {
    const statfs = async () => ({
      bsize: 1,
      bavail: requiredBackupSpace((await databaseBytes(location))!),
    })
    expect(await backUp({ statfs })).toMatchObject({ status: 'ok' })
    const unknown = async () => {
      throw new Error('not supported')
    }
    expect(await backUp({ statfs: unknown })).toMatchObject({
      status: 'failed',
      error: 'the free disk space could not be read',
    })
  })

  it('leaves no file when the copy fails', async () => {
    const copy: CopyDatabase = async ({ destination }) => {
      writeFileSync(destination, 'half a copy')
      writeFileSync(`${destination}-journal`, 'x')
      throw new Error('disk\nI/O error')
    }
    const backup = await backUp({ copy })
    expect(backup).toMatchObject({ status: 'failed', error: 'disk I/O error' })
    expect(files()).toEqual([])
    expect(await db.backups.successful()).toEqual([])
    expect(await db.backups.failed(5)).toEqual([backup])
  })

  it('leaves no file it cannot record', async () => {
    let calls = 0
    const failing: Database = {
      ...db,
      backups: {
        ...db.backups,
        add: async (backup: NewBackup) => {
          if (++calls === 1) throw new Error('database is locked')
          return db.backups.add(backup)
        },
      },
    }
    expect(await backUp({ db: failing })).toMatchObject({
      status: 'failed',
      error: 'database is locked',
    })
    expect(files()).toEqual([])
  })

  it('fails a copy that does not pass the integrity check, with the real verification', async () => {
    // Every page is readable, but a row breaks what the table says of its column.
    sql(location.databaseFile, (database) => {
      database.exec('create table broken (a integer); insert into broken values (null)')
      database.unsafeMode(true)
      database.pragma('writable_schema = ON')
      database
        .prepare("update sqlite_master set sql = ? where name = 'broken'")
        .run('CREATE TABLE broken (a integer not null)')
    })
    const backup = await backUp()
    expect(backup.status).toBe('failed')
    expect(backup.error).toBe(`${BACKUP_FAILURES.integrity}: NULL value in broken.a`)
    expect(files()).toEqual([])
  })

  it('fails a database whose pages are damaged', async () => {
    sql(location.databaseFile, (database) => {
      database.exec('create table damaged (data text)')
      const insert = database.prepare('insert into damaged values (?)')
      for (let i = 0; i < 500; i++) insert.run('x'.repeat(1000))
      database.pragma('wal_checkpoint(TRUNCATE)')
    })
    await db.close()
    // The last page of the file belongs to that table.
    const size = statSync(location.databaseFile).size
    const handle = openSync(location.databaseFile, 'r+')
    writeSync(handle, Buffer.alloc(4096, 0xab), 0, 4096, size - 4096)
    closeSync(handle)
    db = await createDatabase({ url: `file:${location.databaseFile}` })

    const backup = await backUp()
    expect(backup.status).toBe('failed')
    expect(backup.error).toMatch(/integrity check|malformed/)
    expect(files()).toEqual([])
  })

  it('fails a copy with no migration history: it could not be told apart from any file', async () => {
    const other = join(root, 'other')
    mkdirSync(other)
    sql(join(other, 'seotools.db'), (database) => database.exec('create table jobs (id text)'))
    const backup = await backUp({ location: backupLocation(`file:${other}/seotools.db`)! })
    expect(backup).toMatchObject({ status: 'failed', error: BACKUP_FAILURES.noHistory })
    expect(readdirSync(join(other, 'backups'))).toEqual([])
  })

  it('records why, when the backups directory cannot be made', async () => {
    writeFileSync(location.directory, 'a file where the directory goes')
    const backup = await backUp()
    expect(backup.status).toBe('failed')
    expect(backup.error).toMatch(/EEXIST|ENOTDIR/)
  })

  it('removes the unfinished copies a killed worker left, and nothing else', async () => {
    mkdirSync(location.directory)
    const keep = ['notes.txt', 'seotools.db.partial', 'seotools-20200101-000000.db']
    const leftovers = [
      'seotools-20200101-000001.db.partial',
      'seotools-20200101-000001.db.partial-journal',
    ]
    for (const name of [...keep, ...leftovers]) writeFileSync(join(location.directory, name), 'x')
    const backup = await backUp()
    expect(files()).toEqual([...keep, backup.fileName].sort())
  })

  it('is stopped at once by a shutdown, leaving no file and no record', async () => {
    const abort = new AbortController()
    const copy: CopyDatabase = async (request) => {
      const running = copyDatabase(request)
      abort.abort()
      return running
    }
    await expect(backUp({ copy, signal: abort.signal })).rejects.toThrow()
    expect(files()).toEqual([])
    expect(await db.backups.failed(5)).toEqual([])
    expect(await db.backups.successful()).toEqual([])
  })

  it('gives up on a copy that takes too long', async () => {
    const copy: CopyDatabase = (request) => copyDatabase({ ...request, timeoutMs: 1 })
    expect(await backUp({ copy })).toMatchObject({
      status: 'failed',
      error: BACKUP_FAILURES.timeout,
    })
    expect(files()).toEqual([])
  })
})

describe('the copy of a worker that was killed outright', () => {
  /**
   * A stand-in for the worker: it starts the copy as `copyDatabase` does and then SIGKILLs itself,
   * which gives it no chance to stop anything.
   */
  const KILLED_WORKER = `
    const { spawn } = require('node:child_process')
    const { statSync, writeSync } = require('node:fs')
    const [command, destination, when] = process.argv.slice(1)
    const { args, stdio } = JSON.parse(command)
    const child = spawn(process.execPath, args, { stdio })
    writeSync(1, String(child.pid))
    const started = Date.now()
    while (when === 'while-copying' && statSync(destination).size === 0) {
      if (Date.now() - started > 20000) process.exit(1)
    }
    process.kill(process.pid, 'SIGKILL')
  `
  const isRunning = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it.each(['at-once', 'while-copying'])(
    'ends by itself and removes its unfinished file (the worker dies %s)',
    async (when) => {
      sql(location.databaseFile, (database) => {
        database.exec('create table filler (data blob)')
        const insert = database.prepare('insert into filler values (randomblob(4000))')
        database.transaction(() => {
          for (let i = 0; i < 12_000; i++) insert.run()
        })()
      })
      const destination = join(root, 'orphan.db')
      writeFileSync(destination, '')

      const worker = spawnSync(
        process.execPath,
        [
          '-e',
          KILLED_WORKER,
          JSON.stringify(copyCommand(location.databaseFile, destination)),
          destination,
          when,
        ],
        // The copy has pipes of its own: only the stand-in's output is waited for.
        { encoding: 'utf8', timeout: 30_000 },
      )
      expect(worker.signal).toBe('SIGKILL')
      const copy = Number(worker.stdout)
      expect(copy).toBeGreaterThan(0)

      const until = Date.now() + 20_000
      while (isRunning(copy) && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(isRunning(copy)).toBe(false)
      // Left to run to the end, it would have left the whole copy there.
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        expect(existsSync(`${destination}${suffix}`), suffix).toBe(false)
      }
      sql(location.databaseFile, (database) => {
        expect(database.prepare('select count(*) from filler').pluck().get()).toBe(12_000)
      })
    },
    60_000,
  )
})

describe('restoring a backup', () => {
  it('opens as the database, with everything that was in it', async () => {
    await createFirstAdmin(db, {
      name: 'Ada',
      email: 'ada@acme.test',
      password: 'correct horse battery',
    })
    const created = await createCompany(db, { name: 'Acme', domain: 'example.com' })
    if (!created.ok) throw new Error('setup failed')
    await createSettings(db.settings, SECRET).setJson(
      'mail.secret',
      { key: 'smtp-password' },
      { encrypted: true },
    )
    await db.priorityUrls.add({ domainId: created.domain.id, url: 'https://example.com/a' })
    await db.crawls.start({ domainId: created.domain.id, type: 'full', trigger: 'manual' })
    const earlier = await backUp()
    // As the worker does it: the backup runs as its job, which is in the database it copies.
    await db.backups.request('manual')
    await db.jobs.claim({ workerId: 'w', limit: 1, types: [JOB_TYPES.backupCreate] })
    const before = contents(location.databaseFile)

    const backup = await backUp()
    expect(backup.status).toBe('ok')

    // docs/backups.md: the backup takes the place of the database file, in a directory of its own.
    const restored = join(root, 'restored')
    mkdirSync(restored)
    const file = join(restored, 'seotools.db')
    copyFileSync(join(location.directory, backup.fileName!), file)

    // Everything is what it was when it was copied, but for the job that made the copy.
    const expected = {
      ...before,
      jobs: before.jobs!.filter((row) => JSON.parse(row).id !== BACKUP_JOB_ID),
    }
    expect(contents(file)).toEqual(expected)
    expect(expected.jobs!.length).toBeGreaterThan(0)

    const copy = await createDatabase({ url: `file:${file}` })
    try {
      await copy.checkMigrations()
      await copy.migrate()
      expect(await copy.companies.list()).toEqual(await db.companies.list())
      expect(await copy.users.list()).toEqual(await db.users.list())
      expect((await copy.admin.findByEmail('ada@acme.test'))?.passwordHash).toBeTruthy()
      expect(await copy.priorityUrls.list(created.domain.id)).toHaveLength(1)
      expect(await copy.crawls.list(created.domain.id)).toHaveLength(1)
      // Saved secrets are read with the same key.
      const secret = (await copy.settings.get('mail.secret'))!
      expect(secret.encrypted).toBe(true)
      expect(JSON.parse(decryptString(secret.value, SECRET))).toEqual({ key: 'smtp-password' })
      // It lists the backups made before it, never itself: restoring cannot delete its own source.
      expect((await copy.backups.successful()).map((row) => row.fileName)).toEqual([
        earlier.fileName,
      ])
      expect(await copy.backups.active()).toBeNull()
      // And it works as an installation: another backup can be asked for.
      expect(await copy.backups.request('manual')).toBe(true)
    } finally {
      await copy.close()
    }
  })
})

describe('pruneBackups', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 2, n, 10))
  async function made(n: number) {
    return backUp({ now: () => day(n) })
  }
  const keep = (value: number) =>
    saveBackupSchedule(db, { frequency: 'daily', keep: value }, new Date())
  const prune = (newest: string) => pruneBackups({ db, location, log, newest })
  const names = async () => (await db.backups.successful()).map((backup) => backup.fileName)

  it('keeps the newest ones and deletes the older files it recorded', async () => {
    await keep(3)
    const all = []
    for (let n = 1; n <= 5; n++) all.push(await made(n))
    await prune(all[4]!.id)
    const left = [all[4]!, all[3]!, all[2]!].map((backup) => backup.fileName)
    expect(await names()).toEqual(left)
    expect(files()).toEqual([...left].sort())
  })

  it('never deletes a file it has no record of', async () => {
    await keep(1)
    await made(1)
    const newest = await made(2)
    const others = [
      'seotools-20200101-000000.db',
      'seotools.db',
      'manual-copy.db',
      'seotools-20260301-100000.db.bak',
    ]
    for (const name of others) writeFileSync(join(location.directory, name), 'mine')
    await prune(newest.id)
    expect(files()).toEqual([...others, newest.fileName].sort())
  })

  it('never follows a recorded name that is not a backup name', async () => {
    await keep(1)
    writeFileSync(join(root, 'victim'), 'x')
    await db.backups.add({
      fileName: '../victim',
      size: 1,
      createdAt: day(1),
      finishedAt: day(1),
      status: 'ok',
      error: null,
      trigger: 'manual',
      appVersion: '0.11.0',
      migrations: 1,
    })
    const newest = await made(2)
    await prune(newest.id)
    expect(existsSync(join(root, 'victim'))).toBe(true)
  })

  it('does not count a backup whose file is gone, so no real copy is pushed out', async () => {
    await keep(2)
    const one = await made(1)
    const two = await made(2)
    const three = await made(3)
    rmSync(join(location.directory, two.fileName!))
    await prune(three.id)
    expect(files()).toEqual([one.fileName, three.fileName].sort())
    // The record of the missing one stays, to say it is missing, while it is among the newest.
    expect(await names()).toEqual([three.fileName, two.fileName, one.fileName])

    const four = await made(4)
    await prune(four.id)
    expect(files()).toEqual([three.fileName, four.fileName].sort())
    expect(await names()).toEqual([four.fileName, three.fileName])
  })

  it('leaves alone a file that is no longer the copy it recorded', async () => {
    await keep(1)
    const one = await made(1)
    writeFileSync(join(location.directory, one.fileName!), 'something else')
    const two = await made(2)
    await prune(two.id)
    expect(files()).toEqual([one.fileName, two.fileName].sort())
    expect(await names()).toEqual([two.fileName, one.fileName])
  })

  it('keeps the one just made even if the clock says it is the oldest', async () => {
    await keep(1)
    await made(20)
    const newest = await made(1)
    await prune(newest.id)
    expect(files()).toEqual([newest.fileName])
  })

  it('deletes nothing when the saved schedule cannot be read', async () => {
    await db.settings.set(BACKUP_SCHEDULE_KEY, '{"keep": "many"}', false)
    const all = []
    for (let n = 1; n <= 5; n++) all.push(await made(n))
    await prune(all[4]!.id)
    expect(files()).toHaveLength(5)
  })
})

describe('the schedule', () => {
  const HOUR = 60 * 60_000
  const start = new Date('2026-06-15T10:00:00Z')
  const at = (hours: number) => new Date(start.getTime() + hours * HOUR)
  const tick = (now: Date, options: { paused?: boolean; location?: null } = {}) =>
    runBackupSchedule({
      db,
      location: options.location === null ? null : location,
      paused: options.paused ?? false,
      log,
      now,
    })
  const queued = async () => (await db.jobs.list({ limit: 10 })).length
  let recorded = 0
  const record = (hours: number, status: 'ok' | 'failed', trigger: 'scheduled' | 'manual') =>
    db.backups.add({
      fileName: status === 'ok' ? `seotools-20260615-${100000 + recorded++}.db` : null,
      size: status === 'ok' ? 1 : null,
      createdAt: at(hours),
      finishedAt: at(hours),
      status,
      error: status === 'ok' ? null : 'no',
      trigger,
      appVersion: '0.11.0',
      migrations: status === 'ok' ? 1 : null,
    })
  /** Takes the queued job and finishes it, as the worker would. */
  async function finishJob() {
    const [job] = await db.jobs.claim({ workerId: 'w', limit: 1 })
    await db.jobs.complete({ id: job!.id, workerId: 'w' })
  }

  it('queues one at once in a new installation, every day by default', async () => {
    await tick(start)
    expect(await db.backups.active()).toEqual({ status: 'pending', trigger: 'scheduled' })
    expect(await readBackupsExpectedSince(db)).toEqual(start)
    await tick(at(1))
    expect(await queued()).toBe(1)
    // Since when they are expected is recorded once.
    expect(await readBackupsExpectedSince(db)).toEqual(start)
  })

  it('queues the next one a day, or a week, after the last scheduled one that worked', async () => {
    await record(0, 'ok', 'scheduled')
    // One made by hand does not move the schedule.
    await record(20, 'ok', 'manual')
    await tick(at(23))
    expect(await queued()).toBe(0)
    await tick(at(24))
    expect(await queued()).toBe(1)
    await finishJob()

    await saveBackupSchedule(db, { frequency: 'weekly', keep: 3 }, at(25))
    await db.jobs.prune({ finishedBefore: at(10_000), failedBefore: at(10_000) })
    await tick(at(24 * 6))
    expect(await queued()).toBe(0)
    await tick(at(24 * 7))
    expect(await queued()).toBe(1)
  })

  it('waits after a failure', async () => {
    await record(0, 'failed', 'scheduled')
    await tick(at(5))
    expect(await queued()).toBe(0)
    await tick(at(6))
    expect(await queued()).toBe(1)
  })

  it('queues nothing when off, while automation is paused, or on PostgreSQL', async () => {
    await tick(start, { paused: true })
    await tick(start, { location: null })
    expect(await queued()).toBe(0)
    expect(await readBackupsExpectedSince(db)).toBeNull()
    await saveBackupSchedule(db, { frequency: 'off', keep: 3 }, start)
    await tick(at(1000))
    expect(await queued()).toBe(0)
  })

  it('is not stopped by a record dated in the future', async () => {
    await record(24 * 365, 'ok', 'scheduled')
    await tick(start)
    expect(await queued()).toBe(1)
  })

  it('keeps the schedule that was saved', async () => {
    await saveBackupSchedule(db, { frequency: 'weekly', keep: 12 }, start)
    expect(await readBackupSchedule(db)).toEqual({
      schedule: { frequency: 'weekly', keep: 12 },
      valid: true,
    })
    expect(await readBackupsExpectedSince(db)).toEqual(start)
    // Another `keep` does not restart the count of how long since one was expected.
    await saveBackupSchedule(db, { frequency: 'weekly', keep: 2 }, at(50))
    expect(await readBackupsExpectedSince(db)).toEqual(start)
  })
})

describe('the backup job', () => {
  const context = (signal = new AbortController().signal): HandlerContext => ({
    log,
    signal,
    getMailer: async () => null,
  })
  const handler = (options: Partial<Parameters<typeof createBackupHandler>[0]> = {}) =>
    createBackupHandler({ db, location, appVersion: '0.11.0', paused: false, ...options })
  const job = (trigger: 'scheduled' | 'manual') =>
    ({ payload: { trigger }, attempts: 1, lastError: null }) as unknown as Job

  it('runs from the queue, once however often it was asked for', async () => {
    await db.backups.request('manual')
    await db.backups.request('manual')
    await db.backups.request('scheduled')
    const runner = createRunner({
      db,
      handlers: { [JOB_TYPES.backupCreate]: handler() },
      workerId: 'w',
      log,
      getMailer: async () => null,
      concurrency: 1,
      pollIntervalMs: 10,
      lockTimeoutMs: 60_000,
      types: [JOB_TYPES.backupCreate],
    })
    expect(await runner.tick()).toBe(1)
    await runner.idle()
    expect(await runner.tick()).toBe(0)
    const [backup, ...others] = await db.backups.successful()
    expect(others).toEqual([])
    expect(files()).toEqual([backup!.fileName])
    expect(await db.jobs.get(BACKUP_JOB_ID)).toMatchObject({
      status: 'completed',
      result: { backup: backup!.fileName, size: backup!.size },
    })
  })

  it('keeps as many as the schedule says', async () => {
    await saveBackupSchedule(db, { frequency: 'daily', keep: 2 }, new Date())
    for (let i = 0; i < 4; i++) await handler()(job('manual'), context())
    expect(files()).toHaveLength(2)
    expect(await db.backups.successful()).toHaveLength(2)
  })

  it('fails the job without retrying it, and deletes no copy, when a backup fails', async () => {
    await saveBackupSchedule(db, { frequency: 'daily', keep: 5 }, new Date())
    for (let i = 0; i < 3; i++) await handler()(job('manual'), context())
    await saveBackupSchedule(db, { frequency: 'daily', keep: 1 }, new Date())
    const full = handler({ statfs: async () => ({ bsize: 1, bavail: 0 }) })
    await expect(full(job('manual'), context())).rejects.toThrow(PermanentJobError)
    expect(files()).toHaveLength(3)
    expect(await db.backups.failed(5)).toHaveLength(1)
  })

  it('forgets failed attempts after 90 days', async () => {
    const old = new Date(Date.now() - 91 * 24 * 60 * 60_000)
    await db.backups.add({
      fileName: null,
      size: null,
      createdAt: old,
      finishedAt: old,
      status: 'failed',
      error: 'x',
      trigger: 'scheduled',
      appVersion: '0.10.0',
      migrations: null,
    })
    await handler()(job('manual'), context())
    expect(await db.backups.failed(5)).toEqual([])
  })

  /** The job as the queue gives it, claimed by a worker. */
  async function claim() {
    const [claimed] = await db.jobs.claim({ workerId: 'w', limit: 1 })
    return claimed!
  }

  it('records the attempt a killed worker never finished, then makes the backup', async () => {
    await db.backups.request('manual')
    await claim()
    // Its lock expires: nobody renewed it.
    await db.jobs.requeueStale({ lockedBefore: new Date(Date.now() + 1000) })
    const again = await claim()
    expect(again.attempts).toBe(2)
    await handler()(again, context())
    expect(await db.backups.failed(5)).toMatchObject([{ error: BACKUP_FAILURES.interrupted }])
    expect(await db.backups.successful()).toHaveLength(1)
  })

  it('claims no killed worker when the queue tries a job again for another reason', async () => {
    await db.backups.request('manual')
    const first = await claim()
    await db.jobs.fail({
      id: first.id,
      workerId: 'w',
      error: 'database is locked',
      retryAt: new Date(0),
    })
    await handler()(await claim(), context())
    expect(await db.backups.failed(5)).toEqual([])
    expect(await db.backups.successful()).toHaveLength(1)
  })

  it('is never retried by the queue, whatever goes wrong', async () => {
    const failing: Database = {
      ...db,
      settings: {
        ...db.settings,
        get: async () => {
          throw new Error('database is locked')
        },
      },
    }
    await expect(handler({ db: failing })(job('scheduled'), context())).rejects.toThrow(
      PermanentJobError,
    )
    expect(await db.backups.failed(5)).toEqual([])
    expect(files()).toEqual([])
  })

  it('does not run a scheduled backup while paused or once turned off', async () => {
    expect(await handler({ paused: true })(job('scheduled'), context())).toEqual({ skipped: true })
    await saveBackupSchedule(db, { frequency: 'off', keep: 3 }, new Date())
    expect(await handler()(job('scheduled'), context())).toEqual({ skipped: true })
    expect(files()).toEqual([])
    // Asked by a person, it runs all the same.
    await handler({ paused: true })(job('manual'), context())
    expect(files()).toHaveLength(1)
  })

  it('makes nothing on PostgreSQL', async () => {
    await expect(handler({ location: null })(job('manual'), context())).rejects.toThrow(
      PermanentJobError,
    )
    expect(files()).toEqual([])
  })

  it('goes back to the queue when the worker shuts down', async () => {
    const abort = new AbortController()
    const copy: CopyDatabase = async (request) => {
      const running = copyDatabase(request)
      abort.abort()
      return running
    }
    await expect(handler({ copy })(job('manual'), context(abort.signal))).rejects.toThrow(
      JobInterruptedError,
    )
    expect(files()).toEqual([])
    expect(await db.backups.failed(5)).toEqual([])
  })
})
