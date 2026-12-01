import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createLogger } from '@seotools/core'
import {
  backupLocation,
  createCompany,
  createDatabase,
  migrationsDirFor,
  tablesInCopyOrder,
} from '@seotools/db'
import BetterSqlite3 from 'better-sqlite3'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createBackup } from './create'
import {
  RestoreRefusedError,
  RestoreUnfinishedError,
  parseRestoreArgs,
  restoreDatabase,
  type RestoreOptions,
} from './restore'

const driver = createRequire(import.meta.url).resolve('better-sqlite3')
const migrationsDir = migrationsDirFor('sqlite')()
const SIDECARS = ['-wal', '-shm', '-journal']

/**
 * For tests that start the restore as a process of its own, which loads Node and compiles its
 * sources with tsx first: under half a second here, several times that on a loaded CI runner, so
 * the default 5 s is not a limit they are about. What only needs the arguments runs in-process.
 */
const STARTS_A_PROCESS = { timeout: 30_000 }

/**
 * One installation, made once: a database as it was when it was backed up (a real backup of the
 * worker), and that database with a later write that is only in its write-ahead log, as a killed
 * app leaves it.
 */
let template: string
beforeAll(async () => {
  template = mkdtempSync(join(tmpdir(), 'seotools-restore-template-'))
  const url = `file:${join(template, 'seotools.db')}`
  const db = await createDatabase({ url })
  await db.migrate()
  const created = await createCompany(db, { name: 'At the backup', domain: 'example.com' })
  if (!created.ok) throw new Error('setup failed')
  // Enough pages that a part of the file can be cut off or damaged.
  sql(join(template, 'seotools.db'), (database) => {
    const insert = database.prepare(
      'insert into settings (key, value, encrypted, updated_at) values (?, ?, 0, 0)',
    )
    database.transaction(() => {
      for (let i = 0; i < 400; i++) insert.run(`filler.${i}`, 'x'.repeat(900))
    })()
  })
  const backup = await createBackup({
    db,
    location: backupLocation(url)!,
    trigger: 'manual',
    appVersion: '0.11.0',
    log: createLogger('test', 'silent'),
  })
  copyFileSync(join(template, 'backups', backup.fileName!), join(template, 'backup.db'))
  await db.close()

  // Written after the backup, and the process killed: the write stays in the log.
  const killed = spawnSync(process.execPath, [
    '-e',
    `const D = require(${JSON.stringify(driver)})
     const db = new D(${JSON.stringify(join(template, 'seotools.db'))})
     db.pragma('journal_mode = WAL'); db.pragma('wal_autocheckpoint = 0')
     db.prepare("insert into settings (key, value, encrypted, updated_at) values ('after.backup', 'only in the log', 0, 0)").run()
     process.kill(process.pid, 'SIGKILL')`,
  ])
  expect(killed.signal).toBe('SIGKILL')
  // A migrated database and a real backup of it, through two child processes.
}, 60_000)
afterAll(() => rmSync(template, { recursive: true, force: true }))

let root: string
let data: string
let databaseFile: string
let backupFile: string
const running: ChildProcess[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'seotools-restore-'))
  data = join(root, 'data')
  mkdirSync(data)
  databaseFile = join(data, 'seotools.db')
  for (const suffix of ['', '-wal', '-shm']) {
    copyFileSync(join(template, `seotools.db${suffix}`), `${databaseFile}${suffix}`)
  }
  backupFile = join(root, 'backup.db')
  copyFileSync(join(template, 'backup.db'), backupFile)
})
afterEach(() => {
  for (const child of running.splice(0)) child.kill('SIGKILL')
  chmodSync(data, 0o700)
  rmSync(root, { recursive: true, force: true })
})

function sql<T>(file: string, work: (database: BetterSqlite3.Database) => T): T {
  const database = new BetterSqlite3(file)
  try {
    return work(database)
  } finally {
    database.close()
  }
}

/** Every table of a database as stored, read from a copy so that reading changes nothing. */
function contents(file: string): Record<string, string[]> {
  const copy = mkdtempSync(join(root, 'read-'))
  for (const suffix of ['', ...SIDECARS]) {
    if (existsSync(`${file}${suffix}`)) copyFileSync(`${file}${suffix}`, join(copy, `db${suffix}`))
  }
  return sql(join(copy, 'db'), (database) => {
    expect(database.pragma('quick_check', { simple: true })).toBe('ok')
    return Object.fromEntries(
      tablesInCopyOrder().map(({ name }) => [
        name,
        database
          .prepare(`select * from "${name}"`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    )
  })
}

const hasLaterWrite = (file: string) =>
  contents(file).settings!.some((row) => row.includes('after.backup'))

const rollbackFolders = () =>
  readdirSync(data)
    .filter((name) => name.startsWith('before-restore-'))
    .sort()
/** Anything in the data directory that is not the database, its sidecars or a rollback. */
const strays = () =>
  readdirSync(data).filter(
    (name) =>
      !name.startsWith('before-restore-') &&
      name !== 'backups' &&
      !['', ...SIDECARS].some((suffix) => name === `seotools.db${suffix}`),
  )

const restore = (overrides: Partial<RestoreOptions> = {}) =>
  restoreDatabase({
    databaseFile,
    source: { path: backupFile },
    newInstallation: false,
    replaceDamaged: false,
    migrationsDir,
    busyTimeoutMs: 300,
    ...overrides,
  })

const modeOf = (path: string) => statSync(path).mode & 0o777

/** The database holds what it held, no rollback was made and nothing was left behind. */
async function expectUntouched(
  attempt: Promise<unknown>,
  message: RegExp,
  { keeps = 0 }: { keeps?: number } = {},
) {
  const before = contents(databaseFile)
  expect(hasLaterWrite(databaseFile)).toBe(true)
  await expect(attempt).rejects.toThrow(message)
  expect(contents(databaseFile)).toEqual(before)
  expect(rollbackFolders()).toHaveLength(keeps)
  expect(strays()).toEqual([])
}

/** Whatever failed, running the command again restores, and keeps what was there. */
async function expectRetryWorks(folders = 1) {
  const result = await restore()
  expect(contents(databaseFile)).toEqual(contents(backupFile))
  expect(rollbackFolders()).toHaveLength(folders)
  expect(hasLaterWrite(join(result.rollback!.directory, 'seotools.db'))).toBe(true)
}

describe('a restore', () => {
  it('puts exactly the backup in place, and keeps the whole database it replaced', async () => {
    // The premise: the newest write is in the log only.
    const mainOnly = join(root, 'main-only.db')
    copyFileSync(databaseFile, mainOnly)
    expect(hasLaterWrite(mainOnly)).toBe(false)
    const replaced = contents(databaseFile)
    expect(hasLaterWrite(databaseFile)).toBe(true)
    const sourceBytes = readFileSync(backupFile)

    const result = await restore({ now: () => new Date('2026-03-01T09:05:07.9Z') })

    const folder = join(data, 'before-restore-20260301-090507')
    expect(result).toEqual({
      databaseFile,
      size: statSync(backupFile).size,
      migrations: expect.any(Number),
      rollback: { directory: folder, kind: 'verified' },
    })
    expect(contents(databaseFile)).toEqual(contents(backupFile))
    expect(hasLaterWrite(databaseFile)).toBe(false)
    for (const suffix of SIDECARS)
      expect(existsSync(`${databaseFile}${suffix}`), suffix).toBe(false)
    // The rollback: one complete file, with what was only in the log.
    expect(readdirSync(folder)).toEqual(['seotools.db'])
    expect(contents(join(folder, 'seotools.db'))).toEqual(replaced)
    // All of it for the app's user alone.
    expect(modeOf(folder)).toBe(0o700)
    expect(modeOf(join(folder, 'seotools.db'))).toBe(0o600)
    expect(modeOf(databaseFile)).toBe(0o600)
    expect(strays()).toEqual([])
    // The backup itself is only read.
    expect(readFileSync(backupFile).equals(sourceBytes)).toBe(true)
    expect(existsSync(`${backupFile}-wal`)).toBe(false)
  })

  it('leaves a database the app opens as its own', async () => {
    await restore()
    const db = await createDatabase({ url: `file:${databaseFile}` })
    try {
      await db.checkMigrations()
      await db.migrate()
      expect((await db.companies.list()).map((company) => company.name)).toEqual(['At the backup'])
      expect(await db.backups.request('manual')).toBe(true)
    } finally {
      await db.close()
    }
  })

  it('can be run again and again, each time with a folder of its own', async () => {
    const original = contents(databaseFile)
    const now = () => new Date('2026-03-01T09:05:07Z')
    await restore({ now })
    sql(databaseFile, (database) =>
      database.exec("insert into settings values ('between', 'x', 0, 0)"),
    )
    const between = contents(databaseFile)
    // Within the same second.
    await restore({ now })

    expect(rollbackFolders()).toEqual([
      'before-restore-20260301-090507',
      'before-restore-20260301-090507-2',
    ])
    const [first, second] = rollbackFolders()
    expect(contents(join(data, first!, 'seotools.db'))).toEqual(original)
    expect(contents(join(data, second!, 'seotools.db'))).toEqual(between)
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  it('can be undone with the rollback copy it made', async () => {
    const original = contents(databaseFile)
    const { rollback } = await restore()
    await restore({ source: { path: join(rollback!.directory, 'seotools.db') } })
    expect(contents(databaseFile)).toEqual(original)
  })

  it('takes the backup from a stream, as standard input gives it', async () => {
    await restore({ source: { stream: Readable.from([readFileSync(backupFile)]) } })
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  it('takes a backup made by an older version: the app migrates it when it starts', async () => {
    sql(backupFile, (database) =>
      database.exec(
        // By its time: SQLite leaves the `id` of drizzle's table empty.
        'delete from __drizzle_migrations where created_at = (select max(created_at) from __drizzle_migrations)',
      ),
    )
    const all = sql(join(template, 'backup.db'), (database) =>
      Number(database.prepare('select count(*) from __drizzle_migrations').pluck().get()),
    )
    expect((await restore()).migrations).toBe(all - 1)
  })

  it('takes a copy made with the commands of earlier versions, which is in WAL mode', async () => {
    const manual = join(root, 'pre-update.db')
    const source = new BetterSqlite3(join(template, 'backup.db'), { readonly: true })
    await source.backup(manual)
    source.close()
    sql(manual, (database) => database.pragma('journal_mode = WAL'))
    await restore({ source: { path: manual } })
    expect(contents(databaseFile)).toEqual(contents(backupFile))
    expect(sql(databaseFile, (database) => database.pragma('journal_mode', { simple: true }))).toBe(
      'delete',
    )
  })

  it('clears what a killed run left half copied, and only that', async () => {
    const abandoned = ['', '-wal', '-shm', '-journal'].map(
      (suffix) => `.seotools.db.restore-0123456789ab${suffix}`,
    )
    // Names that start like one and are not: someone else's.
    const others = [
      '.seotools.db.restore-my-archive',
      '.seotools.db.restore-0123456789ab.old',
      '.seotools.db.restore-0123456789ab-backup',
      '.seotools.db.restore-0123456789a',
      '.seotools.db.restore-0123456789abc',
      // Capitals. Not the abandoned name's, which macOS would take for the same file.
      '.seotools.db.restore-FEDCBA987654',
      '.seotools.db.restore-',
      '.seotoolsXdb.restore-0123456789ab',
      '.other.db.restore-0123456789ab',
      'seotools.db.restore-0123456789ab',
      'notes.txt',
    ]
    for (const name of [...abandoned, ...others]) writeFileSync(join(data, name), 'content')
    // A directory is never one, however it is named.
    mkdirSync(join(data, '.seotools.db.restore-ffffffffffff'))

    await restore()

    expect(strays().sort()).toEqual([...others, '.seotools.db.restore-ffffffffffff'].sort())
    for (const name of others) expect(readFileSync(join(data, name), 'utf8'), name).toBe('content')
  })

  it('keeps an archive beside a database whose name a pattern could mistake', async () => {
    // `DATABASE_URL` may name any file: its characters are only text.
    const custom = join(data, 'live')
    for (const suffix of ['', '-wal', '-shm']) {
      renameSync(`${databaseFile}${suffix}`, `${custom}${suffix}`)
    }
    writeFileSync(join(data, '.live.restore-my-archive'), 'mine')
    writeFileSync(join(data, '.live.restore-0123456789ab'), 'half')
    await restore({ databaseFile: custom })
    expect(readFileSync(join(data, '.live.restore-my-archive'), 'utf8')).toBe('mine')
    expect(existsSync(join(data, '.live.restore-0123456789ab'))).toBe(false)
    expect(contents(custom)).toEqual(contents(backupFile))
  })

  it('removes nothing while another restore holds the lock', async () => {
    const half = join(data, '.seotools.db.restore-0123456789ab')
    writeFileSync(half, 'being written by the other')
    writeFileSync(join(data, '.seotools-restore.lock'), 'started now\n')
    await expect(restore()).rejects.toThrow(/restore lock/)
    expect(existsSync(half)).toBe(true)
  })
})

describe('a backup that cannot be trusted is refused before anything is touched', () => {
  const damaged: [string, (path: string) => void, RegExp][] = [
    ['empty', (path) => writeFileSync(path, ''), /not a SQLite database/],
    [
      'an error page saved as the download',
      (path) => writeFileSync(path, 'The file of this backup is not available.'),
      /not a SQLite database/,
    ],
    [
      'exactly the 15 bytes of the header’s name',
      (path) => writeFileSync(path, 'SQLite format 3'),
      /not a SQLite database/,
    ],
    [
      'the 16 bytes of the header’s name',
      (path) => writeFileSync(path, 'SQLite format 3\0'),
      /not a SQLite database/,
    ],
    ['cut at the header', (path) => truncateSync(path, 100), /cut short or damaged/],
    ['cut between two pages', (path) => truncateSync(path, 4096 * 20), /cut short or damaged/],
    [
      'cut in the middle of a page',
      (path) => truncateSync(path, statSync(path).size - 100),
      /cut short or damaged/,
    ],
    [
      'of the right size with a page overwritten',
      (path) => {
        const handle = openSync(path, 'r+')
        writeSync(handle, Buffer.alloc(4096, 0xab), 0, 4096, statSync(path).size - 4096 * 3)
        closeSync(handle)
      },
      /damaged|integrity/,
    ],
  ]
  it.each(damaged)('%s', async (_, damage, message) => {
    damage(backupFile)
    await expectUntouched(restore(), message)
  })

  it('a SQLite database that is not seotools’', async () => {
    rmSync(backupFile)
    sql(backupFile, (database) => database.exec('create table notes (text)'))
    await expectUntouched(restore(), /not a seotools one/)
  })

  it('a SQLite database with the migrations of something else', async () => {
    rmSync(backupFile)
    sql(backupFile, (database) =>
      database.exec(
        "create table __drizzle_migrations (id integer primary key, hash text, created_at numeric); insert into __drizzle_migrations values (1, 'another-app', 1)",
      ),
    )
    await expectUntouched(restore(), /migrations this image does not know/)
  })

  it('an empty migration history', async () => {
    sql(backupFile, (database) => database.exec('delete from __drizzle_migrations'))
    await expectUntouched(restore(), /no migration history/)
  })

  it('a backup made by a newer version', async () => {
    sql(backupFile, (database) =>
      database.exec(
        "insert into __drizzle_migrations (hash, created_at) values ('from-the-future', 9999999999999)",
      ),
    )
    await expectUntouched(restore(), /made by a newer version.*Use an image of that version/)
  })

  it('a file with a write-ahead log beside it, which is not complete by itself', async () => {
    writeFileSync(`${backupFile}-wal`, 'newer writes')
    await expectUntouched(restore(), /has a wal file beside it/)
  })

  /** The backup with one more row that is committed, and only in its write-ahead log. */
  const withRowOnlyInItsLog = () => {
    const written = spawnSync(process.execPath, [
      '-e',
      `const D = require(${JSON.stringify(driver)})
       const db = new D(${JSON.stringify(backupFile)})
       db.pragma('journal_mode = WAL'); db.pragma('wal_autocheckpoint = 0')
       db.prepare("insert into settings (key, value, encrypted, updated_at) values ('only.in.its.log', 'x', 0, 0)").run()
       process.kill(process.pid, 'SIGKILL')`,
    ])
    expect(written.signal).toBe('SIGKILL')
    expect(statSync(`${backupFile}-wal`).size).toBeGreaterThan(0)
  }

  it.each([
    ['a link to it', (alias: string) => symlinkSync(backupFile, alias)],
    [
      'a link to a link, through a linked directory',
      (alias: string) => {
        symlinkSync(root, join(root, 'elsewhere'))
        symlinkSync(join(root, 'elsewhere', 'backup.db'), `${alias}.first`)
        symlinkSync(`${alias}.first`, alias)
      },
    ],
  ])('a file with a log beside it, reached through %s', async (_, link) => {
    withRowOnlyInItsLog()
    const aliases = join(root, 'aliases')
    mkdirSync(aliases)
    const alias = join(aliases, 'alias.db')
    link(alias)
    // The premise: nothing beside the alias says there is a log.
    expect(existsSync(`${alias}-wal`)).toBe(false)

    await expectUntouched(
      restore({ source: { path: alias } }),
      /backup\.db has a wal file beside it/,
    )
  })

  it('takes a link to a complete backup', async () => {
    const alias = join(root, 'alias.db')
    symlinkSync(backupFile, alias)
    await restore({ source: { path: alias } })
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  it('no file, a directory, or the database itself', async () => {
    await expectUntouched(restore({ source: { path: join(root, 'nothing.db') } }), /no file at/)
    await expectUntouched(restore({ source: { path: root } }), /no file at/)
    await expectUntouched(restore({ source: { path: databaseFile } }), /the database itself/)
  })

  it('nothing on standard input', async () => {
    await expectUntouched(
      restore({ source: { stream: Readable.from([]) } }),
      /Nothing arrived on standard input.*-i.*-T/,
    )
  })

  it('a stream that breaks off', async () => {
    const stream = Readable.from(
      (async function* () {
        yield readFileSync(backupFile).subarray(0, 8192)
        throw new Error('connection lost')
      })(),
    )
    await expectUntouched(restore({ source: { stream } }), /connection lost/)
    await expectRetryWorks()
  })
})

describe('a database that is in use', () => {
  /** Another process with the database open: it read once, and now sits idle like the app. */
  async function openElsewhere(then = '') {
    const child = spawn(process.execPath, [
      '-e',
      `const D = require(${JSON.stringify(driver)})
       const db = new D(${JSON.stringify(databaseFile)})
       db.pragma('journal_mode = WAL')
       db.prepare('select count(*) from settings').get()
       ${then}
       console.log('open')
       setInterval(() => {}, 1000)`,
    ])
    running.push(child)
    await new Promise((resolve, reject) => {
      child.stdout!.once('data', resolve)
      child.once('exit', () => reject(new Error('the other process ended')))
    })
    return child
  }
  const stop = async (child: ChildProcess) => {
    const gone = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGKILL')
    await gone
  }

  it('is refused even when whoever has it open is doing nothing', async () => {
    const app = await openElsewhere()
    await expectUntouched(
      restore(),
      /database is in use: seotools, or another program that has it open in WAL mode.*every other program/,
    )
    await stop(app)
    await expectRetryWorks()
  })

  it('is refused while something is writing to it', async () => {
    const app = await openElsewhere("db.exec('begin immediate')")
    await expectUntouched(restore(), /database is in use/)
    await stop(app)
    await expectRetryWorks()
  })

  it('is held for as long as the restore runs', async () => {
    let seen: string | undefined
    await restore({
      steps: {
        beforeReplacing: () => {
          const other = spawnSync(process.execPath, [
            '-e',
            `const D = require(${JSON.stringify(driver)})
             try { new D(${JSON.stringify(databaseFile)}, { timeout: 100 }).prepare('select count(*) from settings').get(); console.log('got in') }
             catch (error) { console.log(error.code) }`,
          ])
          seen = String(other.stdout).trim()
        },
      },
    })
    expect(seen).toBe('SQLITE_BUSY')
  })
})

describe('a failure on the way', () => {
  it('while copying the current database leaves it alone, and no half copy', async () => {
    const copyCurrent = async (_: unknown, destination: string) => {
      writeFileSync(destination, 'half a copy')
      throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' })
    }
    await expectUntouched(
      restore({ steps: { copyCurrent } }),
      /current database could not be copied first: database or disk is full/,
    )
    await expectRetryWorks()
  })

  it('does not go on with a copy of the current database that fails its check', async () => {
    const copyCurrent = async (_: unknown, destination: string) => {
      writeFileSync(destination, 'not a database at all, whatever the copy says')
    }
    await expectUntouched(restore({ steps: { copyCurrent } }), /could not be copied intact/)
  })

  it('with the copies made, before replacing, leaves the database alone', async () => {
    await expectUntouched(
      restore({
        steps: {
          beforeReplacing: () => {
            throw new Error('interrupted')
          },
        },
      }),
      /interrupted/,
      // The rollback copy, whole, stays.
      { keeps: 1 },
    )
    expect(hasLaterWrite(join(data, rollbackFolders()[0]!, 'seotools.db'))).toBe(true)
    await expectRetryWorks(2)
  })

  it('after the new database has taken the name is never reported as nothing replaced', async () => {
    const error = await restore({
      steps: {
        replace: async (staged, target) => {
          renameSync(staged, target)
          throw new Error('the directory could not be synced')
        },
      },
    }).then(
      () => null,
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(RestoreUnfinishedError)
    expect(contents(databaseFile)).toEqual(contents(backupFile))
    expect(hasLaterWrite(join((error as RestoreUnfinishedError).rollback!, 'seotools.db'))).toBe(
      true,
    )
  })

  it('while replacing says so, and has lost nothing', async () => {
    const before = contents(databaseFile)
    const attempt = restore({
      steps: {
        replace: async () => {
          throw new Error('input/output error')
        },
      },
    })
    const error = await attempt.then(
      () => null,
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(RestoreUnfinishedError)
    const { rollback } = error as RestoreUnfinishedError
    expect(contents(join(rollback!, 'seotools.db'))).toEqual(before)
    // The log was folded into the file before it was removed: the file alone has every write.
    expect(contents(databaseFile)).toEqual(before)
    expect(strays()).toEqual([])
    await expectRetryWorks(2)
  })
})

describe('a database path that is a symbolic link', () => {
  /** The database moved elsewhere, with its log, and a link left in its place. */
  function behindALink() {
    const real = join(root, 'real')
    mkdirSync(real)
    for (const suffix of ['', '-wal', '-shm']) {
      renameSync(`${databaseFile}${suffix}`, join(real, `app.db${suffix}`))
    }
    symlinkSync(join(real, 'app.db'), databaseFile)
    return join(real, 'app.db')
  }

  it('is refused: neither the link nor the database behind it changes', async () => {
    const target = behindALink()
    const before = contents(target)
    expect(hasLaterWrite(target)).toBe(true)

    await expect(restore()).rejects.toThrow(
      /seotools\.db is a symbolic link \(to .*app\.db\).*database file itself/,
    )

    expect(lstatSync(databaseFile).isSymbolicLink()).toBe(true)
    expect(contents(target)).toEqual(before)
    expect(readdirSync(data)).toEqual(['seotools.db'])
  })

  it.each([false, true])(
    'is refused when it points nowhere (new installation: %s)',
    async (newInstallation) => {
      rmSync(data, { recursive: true })
      mkdirSync(data)
      const target = join(root, 'nowhere', 'app.db')
      symlinkSync(target, databaseFile)

      await expect(restore({ newInstallation })).rejects.toThrow(/is a symbolic link/)

      expect(lstatSync(databaseFile).isSymbolicLink()).toBe(true)
      expect(existsSync(target)).toBe(false)
      expect(readdirSync(data)).toEqual(['seotools.db'])
    },
  )

  it.each(['while the backup streams in', 'just before replacing'])(
    'is refused when it becomes one %s',
    async (when) => {
      const bytes = readFileSync(backupFile)
      let target = ''
      const during = Readable.from(
        (async function* () {
          yield bytes.subarray(0, 8192)
          target = behindALink()
          yield bytes.subarray(8192)
        })(),
      )
      const attempt =
        when === 'just before replacing'
          ? restore({
              steps: {
                beforeReplacing: () => {
                  // The locked database stays open; only its name becomes a link.
                  renameSync(databaseFile, join(root, 'moved.db'))
                  target = join(root, 'moved.db')
                  symlinkSync(target, databaseFile)
                },
              },
            })
          : restore({ source: { stream: during } })

      await expect(attempt).rejects.toThrow(/is a symbolic link/)

      expect(lstatSync(databaseFile).isSymbolicLink()).toBe(true)
      expect(existsSync(target)).toBe(true)
    },
  )
})

describe('a restore killed while it saves the current database', STARTS_A_PROCESS, () => {
  const module = pathToFileURL(fileURLToPath(new URL('./restore.ts', import.meta.url))).href
  /** The real restore in a process of its own, SIGKILLed halfway through the rollback copy. */
  const killedWhileCopying = () =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `import { writeFileSync } from 'node:fs'
         import { restoreDatabase } from ${JSON.stringify(module)}
         await restoreDatabase({
           databaseFile: ${JSON.stringify(databaseFile)},
           source: { path: ${JSON.stringify(backupFile)} },
           newInstallation: false,
           replaceDamaged: false,
           migrationsDir: ${JSON.stringify(migrationsDir)},
           steps: { copyCurrent: async (_, destination) => {
             writeFileSync(destination, 'half a copy')
             process.kill(process.pid, 'SIGKILL')
           } },
         })`,
      ],
      { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8' },
    )

  it('leaves no folder that looks like a rollback copy, and the next run says what is left', async () => {
    const before = contents(databaseFile)

    expect(killedWhileCopying().signal).toBe('SIGKILL')

    expect(contents(databaseFile)).toEqual(before)
    expect(rollbackFolders()).toEqual([])
    const partial = readdirSync(data).filter((name) => name.endsWith('.partial'))
    expect(partial).toEqual([expect.stringMatching(/^\.before-restore-\d{8}-\d{6}\.partial$/)])
    expect(modeOf(join(data, partial[0]!))).toBe(0o700)

    // Its lock stops the next run, which says how to remove it.
    const lockFile = join(data, '.seotools-restore.lock')
    await expect(restore()).rejects.toThrow(new RegExp(`--entrypoint rm seotools ${lockFile}$`))
    rmSync(lockFile)

    const notices: string[] = []
    const result = await restore({ notice: (message) => notices.push(message) })

    expect(notices).toEqual([
      expect.stringMatching(new RegExp(`${partial[0]} is a copy .* never finished.*incomplete`)),
    ])
    expect(readFileSync(join(data, partial[0]!, 'seotools.db'), 'utf8')).toBe('half a copy')
    expect(hasLaterWrite(join(result.rollback!.directory, 'seotools.db'))).toBe(true)
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  it('gives the copy its name only once it is whole', async () => {
    let during: string[] = []
    const result = await restore({
      now: () => new Date('2026-03-01T09:05:07Z'),
      steps: {
        copyCurrent: async (database, destination) => {
          during = readdirSync(data).filter((name) => name.includes('before-restore'))
          await database.backup(destination)
        },
      },
    })
    expect(during).toEqual(['.before-restore-20260301-090507.partial'])
    expect(rollbackFolders()).toEqual(['before-restore-20260301-090507'])
    expect(result.rollback!.directory).toBe(join(data, 'before-restore-20260301-090507'))
    expect(strays()).toEqual([])
  })

  it('never takes the name of a folder that is there, finished or not', async () => {
    mkdirSync(join(data, 'before-restore-20260301-090507'))
    mkdirSync(join(data, '.before-restore-20260301-090507-2.partial'))
    const result = await restore({ now: () => new Date('2026-03-01T09:05:07Z') })
    expect(result.rollback!.directory).toBe(join(data, 'before-restore-20260301-090507-3'))
    expect(readdirSync(join(data, 'before-restore-20260301-090507'))).toEqual([])
    expect(readdirSync(join(data, '.before-restore-20260301-090507-2.partial'))).toEqual([])
  })
})

describe('where there is no database', () => {
  const empty = () => {
    rmSync(data, { recursive: true })
    mkdirSync(data)
  }

  it('is refused unless asked for: an empty volume or another DATABASE_URL looks like this', async () => {
    empty()
    await expect(restore()).rejects.toThrow(/no database at.*--new-installation.*volume/s)
    expect(readdirSync(data)).toEqual([])
    await expect(restore({ databaseFile: join(root, 'no', 'such.db') })).rejects.toThrow(
      /no directory/,
    )
  })

  it('is restored for a new installation', async () => {
    empty()
    expect((await restore({ newInstallation: true })).rollback).toBeNull()
    expect(readdirSync(data)).toEqual(['seotools.db'])
    expect(modeOf(databaseFile)).toBe(0o600)
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  it('is not what --new-installation is for when there is one', async () => {
    await expectUntouched(restore({ newInstallation: true }), /not a new installation/)
  })

  const orphan = Buffer.from('the last writes of a database that is gone')

  it.each(SIDECARS)(
    'is refused beside an orphan %s, before the backup is read, and it is left alone',
    async (suffix) => {
      empty()
      writeFileSync(`${databaseFile}${suffix}`, orphan)
      const stream = Readable.from([readFileSync(backupFile)])

      await expect(restore({ newInstallation: true, source: { stream } })).rejects.toThrow(
        new RegExp(
          `leftover files of an earlier database.*\\(seotools\\.db${suffix}\\).*move them away first`,
          's',
        ),
      )

      expect(stream.readableDidRead).toBe(false)
      expect(readdirSync(data)).toEqual([`seotools.db${suffix}`])
      expect(readFileSync(`${databaseFile}${suffix}`).equals(orphan)).toBe(true)
    },
  )

  it('is refused beside a link where a log would be, even one that points nowhere', async () => {
    empty()
    symlinkSync(join(root, 'nowhere'), `${databaseFile}-wal`)
    await expect(restore({ newInstallation: true })).rejects.toThrow(/move them away first/)
    expect(lstatSync(`${databaseFile}-wal`).isSymbolicLink()).toBe(true)
  })

  it('is restored once the leftover files are moved away', async () => {
    rmSync(databaseFile)
    await expect(restore({ newInstallation: true })).rejects.toThrow(/-wal, seotools\.db-shm/)
    for (const suffix of ['-wal', '-shm']) {
      renameSync(`${databaseFile}${suffix}`, join(root, `moved${suffix}`))
    }
    expect((await restore({ newInstallation: true })).rollback).toBeNull()
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })
})

describe('something else on the volume while restoring', () => {
  const emptyVolume = () => {
    rmSync(data, { recursive: true })
    mkdirSync(data)
  }
  /** A populated database, as a started app would leave: its newest write only in the log. */
  const appears = () => {
    for (const suffix of ['', '-wal', '-shm']) {
      copyFileSync(join(template, `seotools.db${suffix}`), `${databaseFile}${suffix}`)
    }
  }
  const files = () =>
    Object.fromEntries(
      ['', ...SIDECARS].map((suffix) => [
        suffix,
        existsSync(`${databaseFile}${suffix}`)
          ? readFileSync(`${databaseFile}${suffix}`).toString('base64')
          : null,
      ]),
    )

  it('a database that appears while the backup streams in is refused, and both are left', async () => {
    emptyVolume()
    const bytes = readFileSync(backupFile)
    let intruder: ReturnType<typeof files> | undefined
    const slow = Readable.from(
      (async function* () {
        yield bytes.subarray(0, 8192)
        await new Promise((resolve) => setTimeout(resolve, 100))
        appears()
        intruder = files()
        await new Promise((resolve) => setTimeout(resolve, 100))
        yield bytes.subarray(8192)
      })(),
    )

    await expect(restore({ source: { stream: slow }, newInstallation: true })).rejects.toThrow(
      /A database appeared.*left as it is/,
    )

    expect(files()).toEqual(intruder)
    expect(hasLaterWrite(databaseFile)).toBe(true)
    expect(readFileSync(backupFile).equals(bytes)).toBe(true)
    expect(readdirSync(data).sort()).toEqual(['seotools.db', 'seotools.db-shm', 'seotools.db-wal'])
  })

  it('cannot be overwritten even if it appears at the last moment', async () => {
    emptyVolume()
    let intruder: ReturnType<typeof files> | undefined
    await expect(
      restore({
        newInstallation: true,
        steps: {
          beforeReplacing: () => {
            appears()
            intruder = files()
          },
        },
      }),
    ).rejects.toThrow(RestoreRefusedError)
    // Neither the database nor the log beside it was touched.
    expect(files()).toEqual(intruder)
    expect(rollbackFolders()).toEqual([])
    expect(strays()).toEqual([])
  })

  it('cannot be overwritten even if only its file arrives, after the last look', async () => {
    emptyVolume()
    const intruder = readFileSync(join(template, 'seotools.db'))
    await expect(
      restore({
        newInstallation: true,
        steps: { beforeReplacing: () => writeFileSync(databaseFile, intruder) },
      }),
    ).rejects.toThrow(/A database appeared.*left as it is/)
    expect(readFileSync(databaseFile).equals(intruder)).toBe(true)
    expect(readdirSync(data)).toEqual(['seotools.db'])
  })

  it('a log that arrives while the backup streams in is not published beside it', async () => {
    emptyVolume()
    const bytes = readFileSync(backupFile)
    const log = readFileSync(join(template, 'seotools.db-wal'))
    const stream = Readable.from(
      (async function* () {
        yield bytes.subarray(0, 8192)
        writeFileSync(`${databaseFile}-wal`, log)
        yield bytes.subarray(8192)
      })(),
    )
    await expect(restore({ source: { stream }, newInstallation: true })).rejects.toThrow(
      /seotools\.db-wal appeared or changed/,
    )
    expect(readdirSync(data)).toEqual(['seotools.db-wal'])
    expect(readFileSync(`${databaseFile}-wal`).equals(log)).toBe(true)
  })

  it('a database that disappears while the backup streams in stops the restore', async () => {
    const bytes = readFileSync(backupFile)
    const stream = Readable.from(
      (async function* () {
        yield bytes.subarray(0, 8192)
        for (const suffix of ['', '-wal', '-shm']) rmSync(`${databaseFile}${suffix}`)
        yield bytes.subarray(8192)
      })(),
    )
    await expect(restore({ source: { stream } })).rejects.toThrow(/disappeared while/)
    expect(readdirSync(data)).toEqual([])
  })

  it('another restore cannot run at the same time', async () => {
    let second: unknown
    await restore({
      steps: {
        beforeReplacing: async () => {
          second = await restore().then(
            () => 'restored',
            (error: unknown) => error,
          )
        },
      },
    })
    expect(second).toBeInstanceOf(RestoreRefusedError)
    expect(String(second)).toMatch(/restore lock.*started .* process \d+.*delete that file/)
    // The one that ran made the only folder, and gave the lock back.
    expect(rollbackFolders()).toHaveLength(1)
    expect(strays()).toEqual([])
  })

  it('the lock of a killed restore stops the next one until a person removes it', async () => {
    const lockFile = join(data, '.seotools-restore.lock')
    writeFileSync(lockFile, 'started 2026-03-01T09:00:00.000Z, process 7 on gone\n')
    const before = contents(databaseFile)

    await expect(restore()).rejects.toThrow(
      /\.seotools-restore\.lock \(started 2026-03-01.*one was killed.*delete that file/,
    )

    // Never ignored, never removed for them.
    expect(readFileSync(lockFile, 'utf8')).toContain('process 7 on gone')
    expect(contents(databaseFile)).toEqual(before)
    expect(rollbackFolders()).toEqual([])
    rmSync(lockFile)
    await expectRetryWorks()
  })

  it('gives the lock back after a refusal', async () => {
    writeFileSync(backupFile, 'nonsense')
    await expect(restore()).rejects.toThrow(/not a SQLite database/)
    expect(strays()).toEqual([])
  })
})

describe('files that change beside the database during the swap', () => {
  /** A write-ahead log that SQLite would apply to the backup: rows written after it was made. */
  const laterLog = () => readFileSync(join(template, 'seotools.db-wal'))
  const changed = (name: string) =>
    new RegExp(`seotools\\.db${name} appeared or changed beside .* while restoring.*something else`)
  const wal = () => `${databaseFile}-wal`

  it('a log that appears where there was no database is never published beside the backup', async () => {
    rmSync(data, { recursive: true })
    mkdirSync(data)

    await expect(
      restore({
        newInstallation: true,
        steps: { beforeReplacing: () => writeFileSync(wal(), laterLog()) },
      }),
    ).rejects.toThrow(changed('-wal'))

    expect(existsSync(databaseFile)).toBe(false)
    expect(readFileSync(wal()).equals(laterLog())).toBe(true)
    expect(readdirSync(data)).toEqual(['seotools.db-wal'])
  })

  /** The current database as one file with no log, as a copy made by hand can be left. */
  const asOneFile = () => {
    sql(databaseFile, (database) => database.pragma('journal_mode = DELETE'))
    for (const suffix of SIDECARS) expect(existsSync(`${databaseFile}${suffix}`)).toBe(false)
  }

  it.each(['-wal', '-journal', '-shm'])(
    'a %s that appears beside the database stops the restore, and is not deleted',
    async (suffix) => {
      asOneFile()
      const bytes = readFileSync(databaseFile)
      const arrived = Buffer.from('written by someone else')

      await expect(
        restore({
          steps: { beforeReplacing: () => writeFileSync(`${databaseFile}${suffix}`, arrived) },
        }),
      ).rejects.toThrow(changed(suffix))

      expect(readFileSync(databaseFile).equals(bytes)).toBe(true)
      expect(readFileSync(`${databaseFile}${suffix}`).equals(arrived)).toBe(true)
    },
  )

  it.each<[string, () => void]>([
    ['is written to', () => appendFileSync(wal(), Buffer.alloc(32, 1))],
    [
      'is another file',
      () => {
        writeFileSync(`${wal()}.new`, laterLog())
        renameSync(`${wal()}.new`, wal())
      },
    ],
    ['is gone', () => rmSync(wal())],
  ])('stops when the log SQLite has open %s, and replaces nothing', async (_, change) => {
    const before = contents(databaseFile)
    const inode = statSync(databaseFile).ino

    const attempt = restore({ steps: { beforeReplacing: change } })

    await expect(attempt).rejects.toThrow(changed('-wal'))
    await expect(attempt).rejects.toThrow(/copy of the database made just before is kept in /)
    expect(statSync(databaseFile).ino).toBe(inode)
    expect(contents(join(data, rollbackFolders()[0]!, 'seotools.db'))).toEqual(before)
    expect(contents(databaseFile)).not.toEqual(contents(backupFile))
  })

  it.each(['-wal', '-journal'])(
    'looks again once SQLite has closed: a %s that arrives then stops it too',
    async (suffix) => {
      const arrived = Buffer.from('written by someone else')
      const before = contents(databaseFile)

      await expect(
        restore({
          steps: { afterClosing: () => writeFileSync(`${databaseFile}${suffix}`, arrived) },
        }),
      ).rejects.toThrow(suffix === '-wal' ? /write-ahead log|appeared or changed/ : changed(suffix))

      expect(readFileSync(`${databaseFile}${suffix}`).equals(arrived)).toBe(true)
      rmSync(`${databaseFile}${suffix}`)
      expect(contents(databaseFile)).toEqual(before)
    },
  )

  it('an empty log that arrives once SQLite has closed is not taken for its own', async () => {
    await expect(
      restore({ steps: { afterClosing: () => writeFileSync(wal(), '') } }),
    ).rejects.toThrow(changed('-wal'))
    expect(hasLaterWrite(databaseFile)).toBe(true)
  })

  it('a log that appears beside a damaged database is not deleted unsaved', async () => {
    for (const suffix of ['-wal', '-shm']) rmSync(`${databaseFile}${suffix}`)
    writeFileSync(databaseFile, Buffer.alloc(8192, 0xcd))

    await expect(
      restore({
        replaceDamaged: true,
        steps: { beforeReplacing: () => writeFileSync(wal(), laterLog()) },
      }),
    ).rejects.toThrow(changed('-wal'))

    expect(readFileSync(databaseFile).equals(Buffer.alloc(8192, 0xcd))).toBe(true)
    expect(readFileSync(wal()).equals(laterLog())).toBe(true)
  })
})

describe('a database that is swapped for another during the restore', () => {
  const notTheOne =
    /seotools\.db is no longer the file this restore locked and copied.*something else/
  /** The database is moved away, and another one, whole and different, takes its path. */
  const swap = () => {
    renameSync(databaseFile, join(root, 'aside.db'))
    copyFileSync(backupFile, join(root, 'other.db'))
    sql(join(root, 'other.db'), (database) =>
      database.exec("delete from settings where key like 'filler.%'; vacuum"),
    )
    renameSync(join(root, 'other.db'), databaseFile)
    return readFileSync(databaseFile)
  }

  it.each(['while its copy is made', 'once its copy is saved', 'once SQLite has closed it'])(
    'is not replaced when that happens %s',
    async (when) => {
      let other = Buffer.alloc(0)
      let original = Buffer.alloc(0)
      const happen = () => {
        original = readFileSync(databaseFile)
        other = swap()
      }
      const steps: RestoreOptions['steps'] =
        when === 'while its copy is made'
          ? {
              copyCurrent: async (database, destination) => {
                await database.backup(destination)
                happen()
              },
            }
          : when === 'once its copy is saved'
            ? { beforeReplacing: happen }
            : { afterClosing: happen }

      const attempt = restore({ steps })

      await expect(attempt).rejects.toThrow(notTheOne)
      await expect(attempt).rejects.toThrow(/copy of the database made just before is kept in /)
      // Neither the one that arrived nor the one that was moved away is touched.
      expect(readFileSync(databaseFile).equals(other)).toBe(true)
      expect(readFileSync(join(root, 'aside.db')).equals(original)).toBe(true)
      expect(strays()).toEqual([])
    },
  )

  it('is not replaced when it is only taken away', async () => {
    await expect(
      restore({
        steps: { beforeReplacing: () => renameSync(databaseFile, join(root, 'aside.db')) },
      }),
    ).rejects.toThrow(notTheOne)
    expect(existsSync(databaseFile)).toBe(false)
  })

  it('is noticed for a damaged one too, which no connection holds', async () => {
    for (const suffix of ['-wal', '-shm']) rmSync(`${databaseFile}${suffix}`)
    writeFileSync(databaseFile, Buffer.alloc(8192, 0xcd))
    let other = Buffer.alloc(0)

    await expect(
      restore({ replaceDamaged: true, steps: { beforeReplacing: () => void (other = swap()) } }),
    ).rejects.toThrow(notTheOne)

    expect(readFileSync(databaseFile).equals(other)).toBe(true)
  })

  it('is noticed when it is written over, which leaves it the same file', async () => {
    sql(databaseFile, (database) => database.pragma('journal_mode = DELETE'))
    const inode = statSync(databaseFile).ino
    const bytes = readFileSync(backupFile).subarray(0, 8192)

    await expect(
      restore({ steps: { beforeReplacing: () => writeFileSync(databaseFile, bytes) } }),
    ).rejects.toThrow(/seotools\.db was written to while restoring.*something else/)

    expect(statSync(databaseFile).ino).toBe(inode)
    expect(readFileSync(databaseFile).equals(bytes)).toBe(true)
  })
})

describe('a current database that is damaged', () => {
  const damage: [string, () => void][] = [
    [
      'a page overwritten',
      () => {
        rmSync(`${databaseFile}-wal`)
        rmSync(`${databaseFile}-shm`)
        const handle = openSync(databaseFile, 'r+')
        writeSync(handle, Buffer.alloc(4096, 0xab), 0, 4096, statSync(databaseFile).size - 4096 * 3)
        closeSync(handle)
      },
    ],
    [
      'not a database any more',
      () => {
        rmSync(`${databaseFile}-wal`)
        rmSync(`${databaseFile}-shm`)
        writeFileSync(databaseFile, Buffer.alloc(8192, 0xcd))
      },
    ],
  ]

  it.each(damage)('with %s is not replaced unless asked to', async (_, apply) => {
    apply()
    const bytes = readFileSync(databaseFile)
    await expect(restore()).rejects.toThrow(/could not be copied intact.*--replace-damaged/s)
    expect(readFileSync(databaseFile).equals(bytes)).toBe(true)
    expect(rollbackFolders()).toEqual([])
    expect(strays()).toEqual([])
  })

  it.each(damage)('with %s is kept byte for byte when asked to', async (_, apply) => {
    apply()
    const bytes = readFileSync(databaseFile)
    const result = await restore({ replaceDamaged: true })
    expect(result.rollback?.kind).toBe('as-it-was')
    expect(readFileSync(join(result.rollback!.directory, 'seotools.db')).equals(bytes)).toBe(true)
    expect(modeOf(result.rollback!.directory)).toBe(0o700)
    expect(modeOf(join(result.rollback!.directory, 'seotools.db'))).toBe(0o600)
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  /**
   * A header SQLite cannot read, with the log a killed app left. Opening such a file, SQLite fails
   * and, closing, still writes the log into it and deletes the log.
   */
  const overwrite = (offset: number, bytes: number[]) => () => {
    const handle = openSync(databaseFile, 'r+')
    writeSync(handle, Buffer.from(bytes), 0, bytes.length, offset)
    closeSync(handle)
  }
  const unreadable: [string, () => void][] = [
    ['a header with another start', overwrite(0, [1, 2, 3, 4])],
    ['an impossible page size in its header', overwrite(16, [0, 3])],
    ['a page size too small in its header', overwrite(16, [1, 0])],
    ['an unknown write version in its header', overwrite(18, [9])],
    ['an unknown read version in its header', overwrite(19, [9])],
    ['other payload fractions in its header', overwrite(21, [1, 1, 1])],
    ['nothing in it at all', () => truncateSync(databaseFile, 0)],
  ]
  const asFound = () =>
    ['', '-wal', '-journal'].map((suffix) =>
      existsSync(`${databaseFile}${suffix}`) ? readFileSync(`${databaseFile}${suffix}`) : null,
    )

  it.each(unreadable)('with %s, and a log beside it, is not even opened', async (_, apply) => {
    apply()
    const before = asFound()
    expect(before[1]!.length).toBeGreaterThan(0)

    await expect(restore()).rejects.toThrow(/could not be copied intact.*--replace-damaged/s)
    // Refused, so everything is as it was, byte for byte.
    expect(asFound()).toEqual(before)

    const result = await restore({ replaceDamaged: true })
    expect(result.rollback?.kind).toBe('as-it-was')
    for (const [i, suffix] of ['', '-wal'].entries()) {
      const kept = readFileSync(join(result.rollback!.directory, `seotools.db${suffix}`))
      expect(kept.equals(before[i]!)).toBe(true)
    }
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  it('with an unreadable header keeps a rollback journal beside it too', async () => {
    for (const suffix of ['-wal', '-shm']) rmSync(`${databaseFile}${suffix}`)
    overwrite(0, [1, 2, 3, 4])()
    writeFileSync(`${databaseFile}-journal`, Buffer.alloc(4096, 0x11))
    const before = asFound()

    await expect(restore()).rejects.toThrow(/could not be copied intact/)

    expect(asFound()).toEqual(before)
  })

  it('does not make --replace-damaged skip the whole copy of one that is fine', async () => {
    expect((await restore({ replaceDamaged: true })).rollback?.kind).toBe('verified')
  })
})

describe('restore.mjs', STARTS_A_PROCESS, () => {
  const cli = fileURLToPath(new URL('../restore.ts', import.meta.url))
  const worker = fileURLToPath(new URL('../..', import.meta.url))

  /** The command with nothing but a database address, as in a one-off container. */
  const run = (
    args: string[],
    options: { url?: string; dialect?: string; input?: Buffer } = {},
  ) => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
      cwd: worker,
      input: options.input ?? Buffer.alloc(0),
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: options.url ?? `file:${databaseFile}`,
        DATABASE_DIALECT: options.dialect,
      },
      encoding: 'utf8',
      timeout: 60_000,
    })
    return { code: result.status, out: result.stdout, err: result.stderr }
  }

  it('restores from a file, and says where the replaced database is', () => {
    mkdirSync(join(data, '.before-restore-20200101-000000.partial'))
    const result = run([backupFile])
    expect(result.err).toBe('')
    expect(result.code).toBe(0)
    const [folder] = rollbackFolders()
    expect(result.out).toContain(`Restored ${databaseFile} from ${backupFile}`)
    expect(result.out).toContain(join(data, folder!, 'seotools.db'))
    expect(result.out).toMatch(/Note: .*20200101-000000\.partial .*incomplete/)
    expect(result.out).toContain('Start seotools again.')
    expect(result.out).toMatch(
      new RegExp(`delete \\S*${folder} and no other.*earlier before-restore folder may hold`),
    )
    expect(contents(databaseFile)).toEqual(contents(backupFile))
    expect(modeOf(join(data, folder!))).toBe(0o700)
  })

  it('restores from standard input, where only DATABASE_DIALECT says what the address is', () => {
    // A bare path, which the app takes with its dialect: both must reach the command.
    const result = run(['-'], {
      input: readFileSync(backupFile),
      url: databaseFile,
      dialect: 'sqlite',
    })
    expect(result.code).toBe(0)
    expect(result.out).toContain('from standard input')
    expect(contents(databaseFile)).toEqual(contents(backupFile))
  })

  it('exits 1 on a refusal, saying nothing was replaced', async () => {
    const before = contents(databaseFile)
    const result = run(['-'], { input: Buffer.from('SQLite format 3') })
    expect(result.code).toBe(1)
    expect(result.err).toContain('This is not a SQLite database.')
    expect(result.err).toContain('Nothing was replaced: the database is as it was.')
    expect(contents(databaseFile)).toEqual(before)
    expect(rollbackFolders()).toEqual([])
    expect(strays()).toEqual([])
  })

  it('does nothing for PostgreSQL', () => {
    const result = run([backupFile], { url: 'postgres://u:secret@db:5432/seotools' })
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/PostgreSQL.*pg_restore/)
    expect(result.err + result.out).not.toContain('secret@')
    expect(rollbackFolders()).toEqual([])
  })

  it('explains itself', () => {
    expect(run(['--help'])).toMatchObject({ code: 0, out: expect.stringContaining('Usage:') })
  })

  it('exits 2 on what it does not take, with its usage', () => {
    expect(run(['--force', backupFile])).toMatchObject({
      code: 2,
      err: expect.stringContaining('Usage:'),
    })
    expect(rollbackFolders()).toEqual([])
  })

  it('reads its arguments', () => {
    expect(parseRestoreArgs(['-'])).toEqual({
      source: '-',
      newInstallation: false,
      replaceDamaged: false,
    })
    expect(parseRestoreArgs(['--new-installation', '--replace-damaged', '/b.db'])).toEqual({
      source: '/b.db',
      newInstallation: true,
      replaceDamaged: true,
    })
    expect(parseRestoreArgs(['--help'])).toBeNull()
    for (const args of [[], ['a.db', 'b.db'], ['--force', 'a.db'], ['--new-installation']]) {
      expect(() => parseRestoreArgs(args), args.join(' ')).toThrow()
    }
  })
})
