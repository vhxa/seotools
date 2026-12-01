import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { BACKUP_FAILURES, BACKUP_JOB_ID, type BackupFailure } from '@seotools/core'

/**
 * Copies a live SQLite database into an empty file and verifies the copy, in a process of its own.
 *
 * - It copies with SQLite's online backup API, every page in one step. Step by step, SQLite starts
 *   the copy over whenever another connection commits, so during a crawl it would never end. One
 *   step reads one snapshot, write-ahead log included, while the app keeps writing.
 * - That step and the integrity check are synchronous and take as long as the database is big: in
 *   the worker's own process they would stop its heartbeat, and an installation would be reported
 *   unhealthy and restarted. A process can also be killed at once when the worker shuts down.
 * - A worker that is killed outright kills nothing, and outside a container the copy would go on
 *   without it. Its standard input is a pipe nobody writes to, which ends when the worker is gone:
 *   it looks between stages, removes its unfinished file and exits. A stage under way is finished
 *   first.
 */

export interface CopyRequest {
  source: string
  /** An existing empty file: it keeps its permissions. */
  destination: string
  signal?: AbortSignal
  timeoutMs?: number
}

/** What a verified copy says of itself. */
export interface CopyResult {
  migrations: number
}

export type CopyDatabase = (request: CopyRequest) => Promise<CopyResult>

export class CopyFailedError extends Error {
  override name = 'CopyFailedError'
}

/** Long enough for any database this app can hold; only a stuck copy gets here. */
const COPY_TIMEOUT_MS = 2 * 60 * 60_000
const MAX_OUTPUT = 4096

/** CommonJS, run with `node -e`: it needs nothing from the bundle but the driver's path. */
const SCRIPT = `
const [driver, source, destination, jobId] = process.argv.slice(1)
const { rmSync } = require('node:fs')
const Database = require(driver)
const answer = (value) => process.stdout.write(JSON.stringify(value))

// Never written to: it ends when the worker is gone, however it went.
let orphaned = false
const gone = () => {
  orphaned = true
}
process.stdin.on('end', gone).on('error', gone).resume()

function abandonIfOrphaned() {
  if (!orphaned) return
  // Nobody will verify or name this file, and the worker that would clean it up is gone.
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    rmSync(destination + suffix, { force: true })
  }
  process.exit(3)
}

/** Between two stages. Each one is synchronous: the pipe is only read once the loop gets a turn. */
async function stillWanted() {
  await new Promise((resolve) => setTimeout(resolve, 20))
  abandonIfOrphaned()
}

function using(file, options, work) {
  const database = new Database(file, { fileMustExist: true, ...options })
  try {
    return work(database)
  } finally {
    database.close()
  }
}

async function main() {
  await stillWanted()
  const database = new Database(source, { readonly: true, fileMustExist: true, timeout: 30000 })
  try {
    await database.backup(destination, {
      // Called again while the source is busy, for as long as that lasts.
      progress: () => {
        abandonIfOrphaned()
        return 0x7fffffff
      },
    })
  } finally {
    database.close()
  }
  await stillWanted()

  const hasHistory = using(destination, {}, (copy) => {
    // One self-contained file, with no -wal or -shm beside it, now or when it is read.
    copy.pragma('journal_mode = DELETE')
    const history = copy
      .prepare("select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'")
      .get()
    // The copy was taken while its own job ran: a restored database must not think it still does.
    if (history) copy.prepare('delete from jobs where id = ?').run(jobId)
    return history !== undefined
  })
  if (!hasHistory) return answer({ failure: 'noHistory' })
  await stillWanted()

  const verified = using(destination, { readonly: true }, (copy) => {
    const problems = copy.pragma('quick_check')
    if (problems.length !== 1 || problems[0].quick_check !== 'ok') {
      return { failure: 'integrity', detail: String(problems[0]?.quick_check) }
    }
    const { count } = copy.prepare('select count(*) as count from __drizzle_migrations').get()
    return count === 0 ? { failure: 'noHistory' } : { migrations: count }
  })
  await stillWanted()
  answer(verified)
}

main()
  .catch((error) => {
    const code = String(error.code ?? '')
    const failure = /^SQLITE_(CORRUPT|NOTADB)/.test(code)
      ? 'integrity'
      : code === 'SQLITE_FULL'
        ? 'noSpace'
        : null
    answer({ failure, detail: String(error.message ?? error) })
  })
  // The open pipe would keep the process alive.
  .finally(() => process.stdin.destroy())
`

const failureText = (failure: BackupFailure | null, detail: string | undefined) => {
  if (!failure) return detail || 'unknown error'
  return detail ? `${BACKUP_FAILURES[failure]}: ${detail}` : BACKUP_FAILURES[failure]
}

/** How the copy is run with `process.execPath`. Its standard input must be a pipe (see above). */
export function copyCommand(source: string, destination: string) {
  const driver = createRequire(import.meta.url).resolve('better-sqlite3')
  return {
    args: ['--input-type=commonjs', '-e', SCRIPT, '--', driver, source, destination, BACKUP_JOB_ID],
    stdio: ['pipe', 'pipe', 'pipe'] satisfies ('pipe' | 'ignore')[],
  }
}

export const copyDatabase: CopyDatabase = ({
  source,
  destination,
  signal,
  timeoutMs = COPY_TIMEOUT_MS,
}) => {
  const { args, stdio } = copyCommand(source, destination)
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(process.execPath, args, { stdio })
    // Nothing is ever written to it; a child that ended early must not become an unhandled error.
    child.stdin?.on('error', () => {})
    let output = ''
    let errors = ''
    let timedOut = false
    child.stdout?.on('data', (data) => {
      output = (output + data).slice(0, MAX_OUTPUT)
    })
    child.stderr?.on('data', (data) => {
      errors = (errors + data).slice(-MAX_OUTPUT)
    })
    // SIGKILL: a copy in one synchronous step would not notice anything gentler.
    const kill = () => void child.kill('SIGKILL')
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    signal?.addEventListener('abort', kill, { once: true })
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
    }
    child.on('error', (error) => {
      done()
      reject(error)
    })
    // `close`, not `exit`: the process is gone and its output read, so its files can be removed.
    child.on('close', (code, killedBy) => {
      done()
      if (signal?.aborted) return reject(new CopyFailedError(BACKUP_FAILURES.interrupted))
      if (timedOut) return reject(new CopyFailedError(BACKUP_FAILURES.timeout))
      let result: { migrations?: number; failure?: BackupFailure | null; detail?: string } | null =
        null
      try {
        result = JSON.parse(output)
      } catch {
        // No answer: the process was killed or crashed.
      }
      if (code === 0 && typeof result?.migrations === 'number') {
        return resolve({ migrations: result.migrations })
      }
      if (result?.failure !== undefined) {
        return reject(new CopyFailedError(failureText(result.failure, result.detail)))
      }
      const said = errors.trim().split('\n').at(-1)
      reject(
        new CopyFailedError(
          `the copy process ended with ${killedBy ?? `exit code ${code}`}${said ? `: ${said}` : ''}`,
        ),
      )
    })
  })
}
