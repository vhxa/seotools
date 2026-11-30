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
const Database = require(driver)
const answer = (value) => process.stdout.write(JSON.stringify(value))

function using(file, options, work) {
  const database = new Database(file, { fileMustExist: true, ...options })
  try {
    return work(database)
  } finally {
    database.close()
  }
}

async function main() {
  const database = new Database(source, { readonly: true, fileMustExist: true, timeout: 30000 })
  try {
    await database.backup(destination, { progress: () => 0x7fffffff })
  } finally {
    database.close()
  }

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

  using(destination, { readonly: true }, (copy) => {
    const problems = copy.pragma('quick_check')
    if (problems.length !== 1 || problems[0].quick_check !== 'ok') {
      return answer({ failure: 'integrity', detail: String(problems[0]?.quick_check) })
    }
    const { count } = copy.prepare('select count(*) as count from __drizzle_migrations').get()
    if (count === 0) return answer({ failure: 'noHistory' })
    answer({ migrations: count })
  })
}

main().catch((error) => {
  const code = String(error.code ?? '')
  const failure = /^SQLITE_(CORRUPT|NOTADB)/.test(code)
    ? 'integrity'
    : code === 'SQLITE_FULL'
      ? 'noSpace'
      : null
  answer({ failure, detail: String(error.message ?? error) })
})
`

const failureText = (failure: BackupFailure | null, detail: string | undefined) => {
  if (!failure) return detail || 'unknown error'
  return detail ? `${BACKUP_FAILURES[failure]}: ${detail}` : BACKUP_FAILURES[failure]
}

export const copyDatabase: CopyDatabase = ({
  source,
  destination,
  signal,
  timeoutMs = COPY_TIMEOUT_MS,
}) => {
  const driver = createRequire(import.meta.url).resolve('better-sqlite3')
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(
      process.execPath,
      ['--input-type=commonjs', '-e', SCRIPT, '--', driver, source, destination, BACKUP_JOB_ID],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    let errors = ''
    let timedOut = false
    child.stdout.on('data', (data) => {
      output = (output + data).slice(0, MAX_OUTPUT)
    })
    child.stderr.on('data', (data) => {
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
