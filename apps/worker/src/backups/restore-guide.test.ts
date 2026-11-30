import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import BetterSqlite3 from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * The restore commands of docs/backups.md, taken from the guide itself so that the two cannot
 * drift. Each block runs whole, as pasted into a terminal (no `set -e` outside its own), by a
 * stand-in `docker` that logs the call and runs the script it is given with `sh`, in a directory
 * that takes the place of `/data`. In the image `sh` is dash: dash is used wherever it is
 * installed, besides `/bin/sh` (dash on the CI's Ubuntu). No Docker is needed.
 */
const GUIDE = fileURLToPath(new URL('../../../../docs/backups.md', import.meta.url))
const BACKUP_NAME = 'seotools-20260101-031500.db'

const BLOCKS = [...readFileSync(GUIDE, 'utf8').matchAll(/```bash\n(.*?)```/gs)]
  .map((match) => match[1]!)
  // The restore blocks are the ones that work inside /data.
  .filter((block) => block.includes('cd /data'))
  .map((block) => block.replace('<volume>', 'seotools-data').replace('<image>', 'seotools'))

const [FROM_VOLUME, DOWNLOADED, PLAIN_DOCKER] = BLOCKS as [string, string, string]
const CASES = [
  { name: 'from a backup on the volume', block: FROM_VOLUME, onVolume: true, compose: true },
  { name: 'from a downloaded file', block: DOWNLOADED, onVolume: false, compose: true },
  { name: 'with plain docker', block: PLAIN_DOCKER, onVolume: false, compose: false },
]

const SHELLS = [
  ...new Map(
    ['/bin/dash', '/bin/sh'].filter(existsSync).map((shell) => [realpathSync(shell), shell]),
  ).values(),
]

const FILES = ['seotools.db', 'seotools.db-wal', 'seotools.db-shm', 'seotools.db-journal']

let root: string
/** What the container sees as `/data`. */
let data: string
/** Where the commands are typed. */
let host: string
let bin: string
let calls: string

const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}`)
  chmodSync(path, 0o755)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'seotools-restore-guide-'))
  data = join(root, 'data')
  host = join(root, 'host')
  bin = join(root, 'bin')
  calls = join(root, 'calls')
  for (const directory of [data, host, bin]) mkdirSync(directory)
  script(
    join(bin, 'docker'),
    `if [ "$1" = compose ]; then echo "$2" >> "$STUB_CALLS"; else echo "$1" >> "$STUB_CALLS"; fi
inner=
while [ $# -gt 0 ]; do
  if [ "$1" = -c ]; then inner=$2; break; fi
  shift
done
[ -n "$inner" ] || exit 0
printf '%s\\n' "$inner" | sed "s|cd /data|cd $STUB_DATA|" > "$STUB_ROOT/inner.sh"
exec "$STUB_SHELL" "$STUB_ROOT/inner.sh"
`,
  )
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function run(shell: string, block: string) {
  writeFileSync(calls, '')
  const result = spawnSync(shell, ['-c', block], {
    cwd: host,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STUB_CALLS: calls,
      STUB_DATA: data,
      STUB_ROOT: root,
      STUB_SHELL: shell,
    },
  })
  return {
    code: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: readFileSync(calls, 'utf8').split('\n').filter(Boolean),
  }
}

/** The rows of a database, read from a copy so that reading changes nothing where it is. */
function rowsOf(directory: string, file = 'seotools.db'): string[] {
  const copy = mkdtempSync(join(root, 'read-'))
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const from = join(directory, `${file}${suffix}`)
    if (existsSync(from)) copyFileSync(from, join(copy, `db${suffix}`))
  }
  const database = new BetterSqlite3(join(copy, 'db'))
  try {
    expect(database.pragma('quick_check', { simple: true })).toBe('ok')
    return database.prepare('select label from t order by rowid').pluck().all() as string[]
  } finally {
    database.close()
  }
}

/**
 * Leaves in `data` what a killed app leaves: the database with writes that are still only in its
 * write-ahead log. Written elsewhere and copied while the connection is open, since closing it
 * would move them into the database.
 */
function crashAfterWriting(label: string) {
  const work = mkdtempSync(join(root, 'app-'))
  const file = join(work, 'seotools.db')
  if (existsSync(join(data, 'seotools.db'))) copyFileSync(join(data, 'seotools.db'), file)
  const database = new BetterSqlite3(file)
  database.pragma('journal_mode = WAL')
  database.pragma('wal_autocheckpoint = 0')
  database.prepare('insert into t values (?)').run(label)
  for (const suffix of ['', '-wal', '-shm']) {
    copyFileSync(`${file}${suffix}`, join(data, `seotools.db${suffix}`))
  }
  database.close()
}

/** The installation as it was backed up, then written to again and killed. */
function installation(onVolume: boolean) {
  const original = join(root, 'original.db')
  const database = new BetterSqlite3(original)
  database.exec('create table t (label text)')
  const insert = database.prepare('insert into t values (?)')
  database.transaction(() => {
    for (let i = 0; i < 300; i++) insert.run(`before-the-backup-${i}`)
  })()
  database.close()
  copyFileSync(original, join(data, 'seotools.db'))
  const backup = onVolume ? join(data, 'backups', BACKUP_NAME) : join(host, BACKUP_NAME)
  if (onVolume) mkdirSync(join(data, 'backups'))
  copyFileSync(original, backup)
  const expected = rowsOf(root, 'original.db')
  crashAfterWriting('after-the-backup')

  // The premise: the newest write is in the log only, which is what must not stay behind.
  expect(statSync(join(data, 'seotools.db-wal')).size).toBeGreaterThan(0)
  expect(rowsOf(data)).toEqual([...expected, 'after-the-backup'])
  const mainOnly = mkdtempSync(join(root, 'main-only-'))
  copyFileSync(join(data, 'seotools.db'), join(mainOnly, 'seotools.db'))
  expect(rowsOf(mainOnly)).toEqual(expected)
  return { expected, backup }
}

const oldFolders = () =>
  readdirSync(data)
    .filter((name) => name.startsWith('before-restore'))
    .sort()

/** Every file of the database as it is, to show that nothing was touched. */
const snapshot = () =>
  FILES.map((name) =>
    existsSync(join(data, name)) ? readFileSync(join(data, name)).toString('base64') : null,
  )

const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1100))

it('finds the three restore blocks of the guide', () => {
  expect(BLOCKS).toHaveLength(3)
  expect(FROM_VOLUME).toContain(`backup=backups/${BACKUP_NAME}`)
  for (const block of [DOWNLOADED, PLAIN_DOCKER]) expect(block).toContain(`< ${BACKUP_NAME}`)
  expect(PLAIN_DOCKER).toContain('docker run')
  expect(SHELLS.length).toBeGreaterThan(0)
})

describe.each(SHELLS)('the restore commands of the guide, in %s', (shell) => {
  describe.each(CASES)('$name', ({ block, onVolume, compose }) => {
    const done = compose ? ['stop', 'run', 'up'] : ['run']
    const refused = compose ? ['stop', 'run'] : ['run']

    /** Exactly the backup, and nothing of what was there before left beside it. */
    function expectRestored(expected: string[]) {
      for (const name of FILES.slice(1)) expect(existsSync(join(data, name)), name).toBe(false)
      expect(existsSync(join(data, 'restoring.db'))).toBe(false)
      expect(rowsOf(data)).toEqual(expected)
    }

    it('restores exactly the backup, and again over a second crashed database', async () => {
      const { expected, backup } = installation(onVolume)

      const first = run(shell, block)
      expect(first.output).not.toMatch(/exists|still here/)
      expect(first).toMatchObject({ code: 0, calls: done })
      expectRestored(expected)
      const [firstFolder] = oldFolders()
      expect(rowsOf(join(data, firstFolder!))).toEqual([...expected, 'after-the-backup'])

      // The app ran on the restored database and was killed again; the first folder is still there.
      crashAfterWriting('after-the-first-restore')
      await nextSecond()
      const second = run(shell, block)
      expect(second).toMatchObject({ code: 0, calls: done })
      expectRestored(expected)
      const folders = oldFolders()
      expect(folders).toHaveLength(2)
      expect(rowsOf(join(data, folders[0]!))).toEqual([...expected, 'after-the-backup'])
      expect(rowsOf(join(data, folders[1]!))).toEqual([...expected, 'after-the-first-restore'])
      // The backup itself is only read.
      expect(statSync(backup).size).toBeGreaterThan(0)
      expect(rowsOf(join(backup, '..'), BACKUP_NAME)).toEqual(expected)
    })

    it('changes nothing and starts nothing when its folder is already there', () => {
      installation(onVolume)
      script(join(bin, 'date'), 'echo 20260101-000000\n')
      mkdirSync(join(data, 'before-restore-20260101-000000'))
      const before = snapshot()

      const result = run(shell, block)

      expect(result.code).not.toBe(0)
      expect(result.calls).toEqual(refused)
      expect(snapshot()).toEqual(before)
      expect(readdirSync(join(data, 'before-restore-20260101-000000'))).toEqual([])
    })

    it('does not put the backup beside a log that would not move', () => {
      installation(onVolume)
      // A `mv` that says it worked and leaves the write-ahead log where it is.
      script(join(bin, 'mv'), '[ "$1" = seotools.db-wal ] && exit 0\nexec /bin/mv "$@"\n')

      const result = run(shell, block)

      expect(result.code).not.toBe(0)
      expect(result.calls).toEqual(refused)
      expect(result.output).toContain('seotools.db-wal is still here')
      expect(existsSync(join(data, 'seotools.db'))).toBe(false)
    })

    it('stops, starting nothing, when a file cannot be moved', () => {
      installation(onVolume)
      script(join(bin, 'mv'), '[ "$1" = seotools.db-wal ] && exit 1\nexec /bin/mv "$@"\n')

      const result = run(shell, block)

      expect(result.code).not.toBe(0)
      expect(result.calls).toEqual(refused)
      expect(existsSync(join(data, 'seotools.db'))).toBe(false)
    })

    it.each([
      ['not a database', 'The file of this backup is not available.'],
      ['empty', ''],
    ])('changes nothing when the backup is %s', (_, content) => {
      const { backup } = installation(onVolume)
      writeFileSync(backup, content)
      const before = snapshot()

      const result = run(shell, block)

      expect(result.code).not.toBe(0)
      expect(result.calls).toEqual(refused)
      expect(result.output).toContain('not a SQLite database')
      expect(snapshot()).toEqual(before)
      expect(oldFolders()).toEqual([])
    })

    it('takes a log away even when the database file is already gone', () => {
      const { expected } = installation(onVolume)
      rmSync(join(data, 'seotools.db'))

      expect(run(shell, block)).toMatchObject({ code: 0, calls: done })

      expectRestored(expected)
    })
  })

  it('stops before anything when the named backup is not on the volume', () => {
    installation(true)
    rmSync(join(data, 'backups', BACKUP_NAME))
    const before = snapshot()

    const result = run(shell, FROM_VOLUME)

    expect(result.code).not.toBe(0)
    expect(result.calls).toEqual(['stop', 'run'])
    expect(snapshot()).toEqual(before)
  })

  it.each([
    ['from a downloaded file', DOWNLOADED, ['stop', 'run', 'up']],
    ['with plain docker', PLAIN_DOCKER, ['run']],
  ])('restores onto an empty volume %s', (_, block, expectedCalls) => {
    const { expected } = installation(false)
    rmSync(data, { recursive: true })
    mkdirSync(data)

    expect(run(shell, block)).toMatchObject({ code: 0, calls: expectedCalls })

    expect(rowsOf(data)).toEqual(expected)
  })
})
