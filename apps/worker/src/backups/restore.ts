import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  chown,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  type FileHandle,
} from 'node:fs/promises'
import { hostname } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { assertKnownMigrations, isUnknownMigrationError } from '@seotools/db'
import BetterSqlite3 from 'better-sqlite3'

/**
 * Puts a backup in the place of a stopped installation's SQLite database (`restore.mjs`,
 * docs/backups.md). The order is what makes it safe:
 *
 * 1. The backup is copied beside the database, privately, and that copy is verified: what is
 *    checked is exactly what is installed.
 * 2. SQLite's exclusive lock on the database is taken. A running seotools holds a lock that stops
 *    it; a connection that holds none (one that has not read yet, or an idle one outside WAL mode)
 *    cannot be seen. So the restore needs the database's folder to itself.
 * 3. The current database is copied, write-ahead log included, into a new folder, and verified.
 * 4. Only then is the database replaced, with one rename. Just before, the database must still be
 *    the same file and nothing beside it may have appeared or changed: that catches some
 *    interference, and not what comes between the last look and the rename.
 *
 * Until the rename, the restore changes nothing the database holds: after any failure, running the
 * command again starts over. The restore itself removes no log the rollback copy does not have. With
 * something else at work in the folder that does not hold: SQLite, closing the restore's own
 * connection to refuse, can still remove a `-wal` that was written to or replaced during the run.
 *
 * The copy of the current database is made in a hidden `.partial` folder, and gets its
 * `before-restore-…` name only once it is whole, checked and on the disk: a folder with that name is
 * never one a killed run left half made.
 *
 * Two restores never run at once (`.seotools-restore.lock` beside the database). Where there is no
 * database, there must be no log of one either, and the backup takes its name with an operation that
 * fails if anything has it by then: on that path, nothing at the database's names is ever removed.
 */

export const RESTORE_USAGE = `Usage: restore.mjs [--new-installation] [--replace-damaged] <backup file | ->

  <backup file>       a file the container can read, such as /data/backups/seotools-….db
  -                   read the backup from standard input
  --new-installation  restore where there is no database yet (a new server, an empty volume)
  --replace-damaged   restore even though the current database cannot be copied intact: its files
                      are then kept as they are

Stop seotools, and every other program that uses the database file, first. The command refuses when
it cannot get SQLite's exclusive lock on the database: a running seotools holds a lock that stops
it, but another program may have the file open and hold none. Nothing else may touch the database
folder while the restore runs. The database that is replaced is kept in a before-restore-<time>
folder.`

export interface RestoreArgs {
  /** A path, or `-` for standard input. */
  source: string
  newInstallation: boolean
  replaceDamaged: boolean
}

/** `null` for `--help`. Throws on anything the command does not take. */
export function parseRestoreArgs(argv: readonly string[]): RestoreArgs | null {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      'new-installation': { type: 'boolean' },
      'replace-damaged': { type: 'boolean' },
      help: { type: 'boolean' },
    },
    allowPositionals: true,
    strict: true,
  })
  if (values.help) return null
  const [source, ...more] = positionals
  if (!source || more.length > 0) throw new Error('Name one backup file, or - for standard input.')
  return {
    source,
    newInstallation: values['new-installation'] ?? false,
    replaceDamaged: values['replace-damaged'] ?? false,
  }
}

/** Something the operator has to act on. The restore replaced nothing. */
export class RestoreRefusedError extends Error {
  override name = 'RestoreRefusedError'
}

/** The database was being replaced when something failed. */
export class RestoreUnfinishedError extends Error {
  override name = 'RestoreUnfinishedError'
  constructor(
    readonly rollback: string | null,
    cause: unknown,
  ) {
    super(describe(cause), { cause })
  }
}

export interface RestoreOptions extends Omit<RestoreArgs, 'source'> {
  /** The database to replace. */
  databaseFile: string
  /** The backup: a file, or a stream (standard input). */
  source: { path: string } | { stream: Readable }
  /** The SQLite migrations of this image: a backup may have no other. */
  migrationsDir: string
  now?: () => Date
  /** How long to wait for a database that something else holds. */
  busyTimeoutMs?: number
  /** Something the operator should know, said whatever becomes of the restore. */
  notice?: (message: string) => void
  /** Where tests make a step fail. */
  steps?: {
    copyCurrent?: (database: BetterSqlite3.Database, destination: string) => Promise<void>
    beforeReplacing?: () => void | Promise<void>
    afterClosing?: () => void | Promise<void>
    replace?: (staged: string, databaseFile: string) => Promise<void>
  }
}

export interface RestoreResult {
  databaseFile: string
  /** Bytes and applied migrations of the database now in place. */
  size: number
  migrations: number
  /**
   * What was there before. `verified`: a complete, checked database. `as-it-was`: its files copied
   * byte for byte, because they could not be read intact. `null`: there was nothing.
   */
  rollback: { directory: string; kind: 'verified' | 'as-it-was' } | null
}

const SIDECARS = ['-wal', '-shm', '-journal'] as const
const PRIVATE_FILE = 0o600
const PRIVATE_DIRECTORY = 0o700
const BUSY_TIMEOUT_MS = 2000
const HEADER = Buffer.from('SQLite format 3\0')

const codeOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
const isDamage = (error: unknown) => /^SQLITE_(CORRUPT|NOTADB)/.test(codeOf(error))
const isInUse = (error: unknown) => /^SQLITE_(BUSY|LOCKED|PROTOCOL)/.test(codeOf(error))

async function find(path: string) {
  try {
    return await stat(path)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  }
}

/** A file as it stands: which one it is, and what its size and last write say it holds. */
interface Seen {
  file: string
  holds: string
}

async function look(path: string): Promise<Seen | null> {
  try {
    const found = await lstat(path, { bigint: true })
    return { file: `${found.dev}:${found.ino}`, holds: `${found.size}:${found.mtimeNs}` }
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  }
}

const lookBeside = (databaseFile: string) =>
  Promise.all(SIDECARS.map((suffix) => look(`${databaseFile}${suffix}`)))

async function sync(path: string) {
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Creates a file only the app's user can read; refuses one that exists. */
async function createPrivate(path: string): Promise<FileHandle> {
  const handle = await open(path, 'wx', PRIVATE_FILE)
  await handle.chmod(PRIVATE_FILE)
  return handle
}

const removeDatabase = async (file: string) => {
  for (const suffix of ['', ...SIDECARS]) await rm(`${file}${suffix}`, { force: true })
}

/** Runs `work` on a connection that is closed afterwards, whatever happens. */
function using<T>(
  file: string,
  options: BetterSqlite3.Options,
  work: (database: BetterSqlite3.Database) => T,
): T {
  const database = new BetterSqlite3(file, { fileMustExist: true, ...options })
  try {
    return work(database)
  } finally {
    database.close()
  }
}

/** Why a database is not whole, or `null`. */
function integrityProblem(database: BetterSqlite3.Database): string | null {
  const rows = database.pragma('quick_check') as { quick_check: string }[]
  return rows.length === 1 && rows[0]!.quick_check === 'ok' ? null : String(rows[0]?.quick_check)
}

/**
 * Turns a copy of ours into one file with no `-wal` beside it, now or when read, then reads it
 * only: it must pass the integrity check.
 */
function sealAndCheck<T>(file: string, read: (database: BetterSqlite3.Database) => T): T {
  using(file, {}, (database) => database.pragma('journal_mode = DELETE'))
  return using(file, { readonly: true }, (database) => {
    const problem = integrityProblem(database)
    if (problem !== null) {
      throw Object.assign(new Error(`integrity check: ${problem}`), { code: 'SQLITE_CORRUPT' })
    }
    return read(database)
  })
}

/** The first 100 bytes, zeros where the file has fewer. */
async function readHeader(file: string) {
  const header = Buffer.alloc(100)
  const handle = await open(file, 'r')
  try {
    await handle.read(header, 0, header.length, 0)
  } finally {
    await handle.close()
  }
  return header
}

const pageSizeOf = (header: Buffer) => {
  const stored = header.readUInt16BE(16)
  return stored === 1 ? 65_536 : stored
}

/**
 * Why SQLite must not open a database, or `null`. When it cannot read the header and there is a log
 * beside the file, opening it fails, and closing still writes that log into the file and deletes it
 * (an emptied file even opens, and the log is gone): all before anything could save them.
 */
async function unsafeToOpen(databaseFile: string): Promise<string | null> {
  const logs = await Promise.all(['-wal', '-journal'].map((s) => find(`${databaseFile}${s}`)))
  if (!logs.some((log) => log && log.size > 0)) return null
  const header = await readHeader(databaseFile)
  const pageSize = pageSizeOf(header)
  const readable =
    header.subarray(0, HEADER.length).equals(HEADER) &&
    pageSize >= 512 &&
    (pageSize & (pageSize - 1)) === 0 &&
    // The write and read versions, and three bytes that are always these.
    [header[18], header[19]].every((version) => version === 1 || version === 2) &&
    header.subarray(21, 24).equals(Buffer.from([64, 32, 32]))
  return readable
    ? null
    : 'its header is not one SQLite can read, and opening it would change the log beside it'
}

/** What the first 100 bytes say of the whole file: SQLite writes its size in pages there. */
async function checkHeader(file: string, size: number) {
  const header = await readHeader(file)
  if (size < header.length || !header.subarray(0, HEADER.length).equals(HEADER)) {
    throw new RestoreRefusedError('This is not a SQLite database.')
  }
  const pageSize = pageSizeOf(header)
  const pages = header.readUInt32BE(28)
  // The page count only counts when the last writer set it (it matches the change counter).
  const counted = pages > 0 && header.readUInt32BE(24) === header.readUInt32BE(92)
  if (pageSize < 512 || size % pageSize !== 0 || (counted && pages * pageSize !== size)) {
    throw new RestoreRefusedError(
      `The backup is cut short or damaged: it has ${size} bytes, which is not what its header says.`,
    )
  }
}

/** A seotools database, whole, and not newer than this image. Returns its migrations. */
async function verifyBackup(file: string, migrationsDir: string): Promise<number> {
  const { size } = await stat(file)
  await checkHeader(file, size)
  try {
    return sealAndCheck(file, (database) => {
      const journal = database
        .prepare("select 1 from sqlite_master where type = 'table' and name = ?")
        .get('__drizzle_migrations')
      const applied = journal
        ? (database.prepare('select hash, created_at from __drizzle_migrations').all() as {
            hash: string
            created_at: number
          }[])
        : []
      if (applied.length === 0) {
        throw new RestoreRefusedError(
          'This SQLite database is not a seotools one: it has no migration history.',
        )
      }
      assertKnownMigrations(migrationsDir, applied)
      return applied.length
    })
  } catch (error) {
    if (error instanceof RestoreRefusedError) throw error
    if (isUnknownMigrationError(error)) {
      throw new RestoreRefusedError(
        'This backup has migrations this image does not know: it was made by a newer version of ' +
          'seotools (or it is not a seotools database). Use an image of that version or a newer one.',
      )
    }
    if (isDamage(error)) {
      throw new RestoreRefusedError(`The backup is damaged: ${describe(error)}`)
    }
    throw error
  }
}

/** Copies the backup into `staged`, a file of ours beside the database, and onto the disk. */
async function stage(source: RestoreOptions['source'], staged: string, databaseFile: string) {
  if ('path' in source) {
    const named = resolve(source.path)
    const found = await find(named)
    if (!found?.isFile()) {
      throw new RestoreRefusedError(
        `There is no file at ${named}. A file on your machine goes in through standard input: ` +
          'restore.mjs - < file.db',
      )
    }
    // Through a link, the write-ahead log is beside the file it points to, not beside the link.
    const path = await realpath(named)
    const database = await find(databaseFile)
    if (database && database.dev === found.dev && database.ino === found.ino) {
      throw new RestoreRefusedError('That is the database itself, not a backup.')
    }
    // Its newest writes would be in the log, and only the file itself is read.
    for (const suffix of ['-wal', '-journal']) {
      if (((await find(`${path}${suffix}`))?.size ?? 0) > 0) {
        throw new RestoreRefusedError(
          `${path} has a ${suffix.slice(1)} file beside it, so it is not complete by itself.`,
        )
      }
    }
    await write(createReadStream(path), staged)
    return
  }
  await write(source.stream, staged)
  if ((await stat(staged)).size === 0) {
    throw new RestoreRefusedError(
      'Nothing arrived on standard input. With docker run add -i; with docker compose run add -T.',
    )
  }
}

/** Writes a new private file with all a stream gives, and makes sure it is on the disk. */
async function write(from: Readable, destination: string) {
  const handle = await createPrivate(destination)
  try {
    await handle.writeFile(from)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * Takes the database for this process alone, and keeps it until the connection closes. In WAL mode
 * an ordinary exclusive transaction only keeps writers out, and the app, idle, writes nothing;
 * the exclusive locking mode cannot be had while any other connection is open.
 */
function lock(databaseFile: string, busyTimeoutMs: number) {
  const database = new BetterSqlite3(databaseFile, { fileMustExist: true, timeout: busyTimeoutMs })
  try {
    database.pragma('locking_mode = EXCLUSIVE')
    database.exec('BEGIN EXCLUSIVE')
    database.exec('COMMIT')
    return database
  } catch (error) {
    database.close()
    if (isInUse(error)) {
      throw new RestoreRefusedError(
        "The database is in use: this command cannot get SQLite's exclusive lock on it. Stop " +
          'seotools (docker compose stop seotools, or stop the container or application) and ' +
          'every other program that uses the file, then run this again.',
      )
    }
    throw error
  }
}

/** Where a rollback copy is made, and the name it gets when it is complete. */
interface RollbackFolder {
  partial: string
  directory: string
}

const UNFINISHED = /^\.before-restore-\d{8}-\d{6}(-\d+)?\.partial$/

/**
 * A folder of this run's own: `before-restore-<UTC time>`, and a number if that is taken. It is made
 * as `.before-restore-<UTC time>.partial`.
 */
async function createRollbackFolder(parent: string, now: Date): Promise<RollbackFolder> {
  const time = now.toISOString().slice(0, 19).replaceAll(/[-:]/g, '').replace('T', '-')
  for (let n = 1; ; n++) {
    const name = `before-restore-${time}${n === 1 ? '' : `-${n}`}`
    const folder = { partial: join(parent, `.${name}.partial`), directory: join(parent, name) }
    if (await find(folder.directory)) continue
    try {
      await mkdir(folder.partial, { mode: PRIVATE_DIRECTORY })
      return folder
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error
    }
  }
}

/**
 * A database reached through a link would be split: the rename replaces the link with a file, and
 * the database it pointed to, with its logs beside it, stays as it was. A dangling link too.
 */
async function refuseLinkedDatabase(databaseFile: string) {
  const found = await lstat(databaseFile).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  })
  if (!found?.isSymbolicLink()) return
  throw new RestoreRefusedError(
    `${databaseFile} is a symbolic link (to ${await readlink(databaseFile)}). A restore would ` +
      'replace the link and leave what it points to. Set DATABASE_URL to the database file itself.',
  )
}

/**
 * What is beside the database must be what was there once it was locked: a log that arrives later
 * would be applied to the backup, or deleted with nothing having kept it. Once SQLite has closed, it
 * may have removed some of them; it adds none and changes none.
 */
async function refuseChangedSidecars(
  databaseFile: string,
  held: (Seen | null)[],
  { closed, kept }: { closed: boolean; kept: string | undefined },
) {
  const now = await lookBeside(databaseFile)
  const changed = SIDECARS.filter((_, i) => {
    const before = held[i]
    const after = now[i]
    if (!after) return !closed && Boolean(before)
    return after.file !== before?.file || after.holds !== before.holds
  })
  if (changed.length === 0) return
  const names = changed.map((suffix) => `${basename(databaseFile)}${suffix}`).join(', ')
  throw intrusion(`${names} appeared or changed beside ${databaseFile} while restoring`, kept)
}

const intrusion = (what: string, kept: string | undefined) =>
  new RestoreRefusedError(
    `${what}: something else is using this folder. Nothing else may touch it while a restore ` +
      'runs. Stop it and run this again.' +
      (kept ? ` The copy of the database made just before is kept in ${kept}.` : ''),
  )

/**
 * The path must still lead to the file this restore is about: after another has taken its place,
 * neither what is replaced nor what was saved would be what the operator thinks. While SQLite has it
 * open, nothing may have written to it either (a copy made over it leaves it the same file); closing
 * is when SQLite itself writes.
 */
async function refuseAnotherDatabase(
  databaseFile: string,
  { identity, opened }: { identity: Seen; opened: Seen | null },
  { closed, kept }: { closed: boolean; kept: string | undefined },
) {
  const now = await look(databaseFile)
  const problem =
    now?.file !== identity.file
      ? 'is no longer the file this restore locked and copied'
      : !closed && now.holds !== opened?.holds
        ? 'was written to while restoring'
        : null
  if (problem) throw intrusion(`${databaseFile} ${problem}`, kept)
}

const STAGE_BYTES = 6

/** The name a restore of `database` gives the copy it stages beside it. */
const stagedName = (database: string) =>
  `.${database}.restore-${randomBytes(STAGE_BYTES).toString('hex')}`

/** Exactly such a name, or what SQLite writes beside one: a name only this command makes. */
function isStagedName(name: string, database: string) {
  const prefix = `.${database}.restore-`
  const generated = new RegExp(`^[0-9a-f]{${STAGE_BYTES * 2}}(-journal|-wal|-shm)?$`)
  return name.startsWith(prefix) && generated.test(name.slice(prefix.length))
}

/**
 * Removes the copies a killed restore left half made. Only for the holder of the restore lock, so
 * none of them is being written. Any other file is someone's, whatever its name starts with.
 */
async function removeAbandonedCopies(parent: string, database: string) {
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (entry.isFile() && isStagedName(entry.name, database)) {
      await rm(join(parent, entry.name), { force: true })
    }
  }
}

const RESTORE_LOCK = '.seotools-restore.lock'

/**
 * Takes the one place for a restore in this directory, and returns how to give it back. A lock that
 * is already there stops the run: it is another restore, or one that was killed, and only a person
 * can tell which.
 */
async function takeRestoreLock(parent: string, now: Date) {
  const path = join(parent, RESTORE_LOCK)
  let handle: FileHandle
  try {
    handle = await createPrivate(path)
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error
    const holder = (await readFile(path, 'utf8').catch(() => '')).trim()
    throw new RestoreRefusedError(
      `There is a restore lock, ${path}${holder ? ` (${holder})` : ''}: another restore is ` +
        'running, or one was killed before it could remove it. Make sure none is running, delete ' +
        `that file and run this again. With Docker Compose: docker compose run --rm --no-deps ` +
        `--entrypoint rm seotools ${path}`,
    )
  }
  const release = () => rm(path, { force: true })
  try {
    await handle.writeFile(
      `started ${now.toISOString()}, process ${process.pid} on ${hostname()}\n`,
    )
  } catch (error) {
    await release()
    throw error
  } finally {
    await handle.close()
  }
  return release
}

const appeared = (databaseFile: string) =>
  new RestoreRefusedError(
    `A database appeared at ${databaseFile} while restoring: something else is using this ` +
      'volume. It was left as it is. Stop it, then run again without --new-installation.',
  )

/**
 * Gives `staged` the name of a database that does not exist. `link` fails if the name is taken, by
 * whatever took it, where a rename would silently replace it.
 */
async function publishNew(staged: string, databaseFile: string) {
  try {
    await link(staged, databaseFile)
  } catch (error) {
    if (codeOf(error) === 'EEXIST') throw appeared(databaseFile)
    throw new RestoreRefusedError(
      `The database could not be put in place without risking another: ${describe(error)}`,
    )
  }
}

/** The database as one verified file, with what is still only in its write-ahead log. */
async function copyDatabaseWhole(
  database: BetterSqlite3.Database,
  destination: string,
  copy: NonNullable<RestoreOptions['steps']>['copyCurrent'],
) {
  await (await createPrivate(destination)).close()
  if (copy) await copy(database, destination)
  else await database.backup(destination, { progress: () => 0x7fffffff })
  sealAndCheck(destination, () => {})
  await sync(destination)
}

/** The files as they are, byte for byte, for a database that cannot be read intact. */
async function copyFilesAsTheyAre(databaseFile: string, directory: string) {
  for (const suffix of ['', ...SIDECARS]) {
    const from = `${databaseFile}${suffix}`
    if (!(await find(from))) continue
    await write(createReadStream(from), join(directory, `${basename(databaseFile)}${suffix}`))
  }
}

export async function restoreDatabase(options: RestoreOptions): Promise<RestoreResult> {
  const databaseFile = resolve(options.databaseFile)
  const parent = dirname(databaseFile)
  if (!(await find(parent))?.isDirectory()) {
    throw new RestoreRefusedError(
      `There is no directory ${parent}. Check the volume and DATABASE_URL.`,
    )
  }
  const release = await takeRestoreLock(parent, new Date())
  try {
    return await restoreUnderLock(options, databaseFile, parent)
  } finally {
    // Left behind only by a killed run. Failing to remove it must not change what is reported.
    await release().catch(() => {})
  }
}

async function restoreUnderLock(
  options: RestoreOptions,
  databaseFile: string,
  parent: string,
): Promise<RestoreResult> {
  const { newInstallation, replaceDamaged, migrationsDir, steps = {} } = options
  const now = options.now ?? (() => new Date())
  await refuseLinkedDatabase(databaseFile)
  const current = await find(databaseFile)
  // The commonest way to restore into the wrong place: an empty volume, or another DATABASE_URL.
  if (!current && !newInstallation) {
    throw new RestoreRefusedError(
      `There is no database at ${databaseFile}. If this is a new installation, run again with ` +
        '--new-installation. Otherwise this is not your installation’s volume or DATABASE_URL.',
    )
  }
  if (current && newInstallation) {
    throw new RestoreRefusedError(
      `There is a database at ${databaseFile}, so this is not a new installation: run again ` +
        'without --new-installation, and it will be kept in a before-restore folder.',
    )
  }
  // A log with no database may hold its last writes, and SQLite would apply it to the backup.
  if (!current) {
    const beside = await lookBeside(databaseFile)
    const orphans = SIDECARS.filter((_, i) => beside[i]).map(
      (suffix) => `${basename(databaseFile)}${suffix}`,
    )
    if (orphans.length > 0) {
      throw new RestoreRefusedError(
        `There is no database at ${databaseFile}, but there are leftover files of an earlier ` +
          `database beside it (${orphans.join(', ')}): move them away first, to another folder, ` +
          'then run this again. Keep them: they may hold the last writes of that database.',
      )
    }
  }
  const owner = current ?? (await stat(parent))
  /** Run as root, what is made belongs to whoever the database belonged to, or the app is locked out. */
  const handOver = async (path: string) => {
    if (process.getuid?.() === 0) await chown(path, owner.uid, owner.gid)
  }

  await removeAbandonedCopies(parent, basename(databaseFile))
  for (const name of await readdir(parent)) {
    if (!UNFINISHED.test(name)) continue
    options.notice?.(
      `${join(parent, name)} is a copy that a stopped restore never finished: it is incomplete, ` +
        'do not restore from it. It is left where it is.',
    )
  }
  const staged = join(parent, stagedName(basename(databaseFile)))
  let live: BetterSqlite3.Database | null = null
  /** The rollback copy while it has not got its name. */
  let making: (RollbackFolder & { kind: 'verified' | 'as-it-was' }) | null = null
  let rollback: RestoreResult['rollback'] = null
  try {
    await stage(options.source, staged, databaseFile)
    const migrations = await verifyBackup(staged, migrationsDir)
    await sync(staged)
    await handOver(staged)
    // Reading a large backup takes a while: what was true before may not be now.
    await refuseLinkedDatabase(databaseFile)
    if (Boolean(await find(databaseFile)) !== Boolean(current)) {
      if (!current) throw appeared(databaseFile)
      throw new RestoreRefusedError(
        `The database at ${databaseFile} disappeared while the backup was being read: ` +
          'something else is using this volume. Stop it and run this again.',
      )
    }

    /** Why the current database cannot be copied intact. */
    let damage: string | null = null
    /** Which file the database is, from before it is locked and copied. */
    const identity = current ? await look(databaseFile) : null
    if (current) damage = await unsafeToOpen(databaseFile)
    if (current && damage === null) {
      try {
        live = lock(databaseFile, options.busyTimeoutMs ?? BUSY_TIMEOUT_MS)
      } catch (error) {
        if (!isDamage(error)) throw error
        damage = describe(error)
      }
    }
    // What is beside the database now that SQLite has opened it: it is what gets saved. Where
    // there is no database there was nothing, and nothing may have arrived.
    const held = current ? await lookBeside(databaseFile) : SIDECARS.map(() => null)
    const opened = current ? await look(databaseFile) : null
    if (live) {
      const folder = await createRollbackFolder(parent, now())
      try {
        const copy = join(folder.partial, basename(databaseFile))
        await copyDatabaseWhole(live, copy, steps.copyCurrent)
        making = { ...folder, kind: 'verified' }
      } catch (error) {
        await rm(folder.partial, { recursive: true, force: true })
        if (!isDamage(error)) {
          throw new RestoreRefusedError(
            `The current database could not be copied first: ${describe(error)}`,
          )
        }
        damage = describe(error)
      }
    }
    if (damage !== null && !replaceDamaged) {
      throw new RestoreRefusedError(
        `The current database could not be copied intact (${damage}). If it is damaged and you ` +
          'want to restore all the same, stop seotools and run again with --replace-damaged: its ' +
          'files are then kept as they are in a before-restore folder.',
      )
    }
    // A damaged database: kept as found.
    if (damage !== null) {
      const folder = await createRollbackFolder(parent, now())
      try {
        await copyFilesAsTheyAre(databaseFile, folder.partial)
        making = { ...folder, kind: 'as-it-was' }
      } catch (error) {
        await rm(folder.partial, { recursive: true, force: true })
        throw new RestoreRefusedError(
          `The current files could not be copied first: ${describe(error)}`,
        )
      }
    }
    if (making) {
      const { partial, directory, kind } = making
      for (const name of await readdir(partial)) {
        await sync(join(partial, name))
        await handOver(join(partial, name))
      }
      await sync(partial)
      await handOver(partial)
      // Only now is it a rollback copy, and called one.
      await rename(partial, directory)
      making = null
      await sync(parent)
      rollback = { directory, kind }
    }

    await steps.beforeReplacing?.()
    // Read now: nothing that can fail may follow the swap outside the `try` that says it did.
    const { size } = await stat(staged)
    const kept = rollback?.directory
    /** Nothing has been replaced yet, and nothing is if this throws. */
    const refuseIntrusion = async (closed: boolean) => {
      await refuseLinkedDatabase(databaseFile)
      if (identity) {
        await refuseAnotherDatabase(databaseFile, { identity, opened }, { closed, kept })
      }
      await refuseChangedSidecars(databaseFile, held, { closed, kept })
    }

    // While SQLite still has the database open, then again once it has closed it.
    await refuseIntrusion(false)
    if (live) {
      // As the only connection, closing folds the write-ahead log into the file and removes it.
      live.close()
      live = null
      await steps.afterClosing?.()
      // Immediately before publishing.
      await refuseIntrusion(true)
      if (damage === null && ((await find(`${databaseFile}-wal`))?.size ?? 0) > 0) {
        throw new RestoreRefusedError(
          'SQLite did not fold the write-ahead log into the database: something else has it ' +
            'open, or the disk is full. Stop seotools and run this again.',
        )
      }
    }
    try {
      // An old log must be gone before the new database takes the name, or SQLite would apply it.
      // Where there was no database, nothing is removed: whatever is there is someone else's.
      if (current) {
        for (const suffix of SIDECARS) await rm(`${databaseFile}${suffix}`, { force: true })
      }
      if (steps.replace) await steps.replace(staged, databaseFile)
      else if (current) await rename(staged, databaseFile)
      else await publishNew(staged, databaseFile)
      await sync(parent)
    } catch (error) {
      if (error instanceof RestoreRefusedError) throw error
      throw new RestoreUnfinishedError(rollback?.directory ?? null, error)
    }
    return { databaseFile, size, migrations, rollback }
  } finally {
    // Tidying up never changes what is reported: a failure here must not read as "nothing was
    // replaced" after the database has been.
    try {
      live?.close()
    } catch {
      // The process ends and the lock with it.
    }
    // Gone already when it took the database's name.
    await removeDatabase(staged).catch(() => {})
    // A copy that failed before it got its name.
    if (making) await rm(making.partial, { recursive: true, force: true }).catch(() => {})
  }
}
