import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import config from '../../tsdown.config'
import { RESTORE_USAGE, parseRestoreArgs } from './restore'

/** That docs/backups.md shows the commands exactly as they work, so the two cannot drift. */
const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8')

const BLOCKS = [...read('docs/backups.md').matchAll(/```bash\n(.*?)```/gs)]
  .map((match) => match[1]!.trimEnd())
  .filter((block) => block.includes('restore.mjs'))

const BACKUP = 'seotools-20260101-031500.db'
const FROM_CONTAINER = [
  `  -e "$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" | grep '^DATABASE_URL=')" \\`,
  `  $(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" | sed -n 's/^DATABASE_DIALECT=/-e DATABASE_DIALECT=/p') \\`,
  `  --entrypoint node "$(docker inspect --format '{{.Image}}' "$container")" \\`,
]
const compose = (options: string, args: string, stop = true) =>
  [
    ...(stop ? ['docker compose stop seotools &&'] : []),
    `docker compose run --rm --no-deps ${options}--entrypoint node seotools \\`,
    `  /app/worker/dist/restore.mjs ${args} &&`,
    'docker compose up -d seotools',
  ].join('\n')
const plain = (options: string, args: string) =>
  [
    'container=NAME-OF-THE-CONTAINER &&',
    'docker stop "$container" &&',
    `docker run --rm ${options}--volumes-from "$container" \\`,
    ...FROM_CONTAINER,
    `  /app/worker/dist/restore.mjs ${args} &&`,
    'docker start "$container"',
  ].join('\n')

describe('the restore commands of the guide', () => {
  it('are exactly these', () => {
    expect(BLOCKS).toEqual([
      compose('', `/data/backups/${BACKUP}`),
      compose('-T ', `- < ${BACKUP}`),
      compose('-T ', `--new-installation - < ${BACKUP}`, false),
      plain('', `/data/backups/${BACKUP}`),
      plain('-i ', `- < ${BACKUP}`),
    ])
  })

  it('give the command arguments it takes', () => {
    const given = BLOCKS.map((block) => {
      const line = block.split('\n').find((text) => text.includes('restore.mjs'))!
      const words = line.split('restore.mjs ')[1]!.split(/ (?:<|&&)/)[0]!
      return parseRestoreArgs(words.split(' '))
    })
    expect(given.map((args) => args!.source)).toEqual([
      `/data/backups/${BACKUP}`,
      '-',
      '-',
      `/data/backups/${BACKUP}`,
      '-',
    ])
    expect(given.map((args) => args!.newInstallation)).toEqual([false, false, true, false, false])
  })

  it('never name a volume: what is restored comes from the installation’s own container', () => {
    for (const block of BLOCKS) {
      expect(block).not.toMatch(/(^|\s)(-v|--volume|--mount)[\s=]/)
    }
  })

  /** The shells an operator may paste the commands into, of those installed. */
  const shells = ['/bin/sh', '/bin/dash', '/bin/bash', '/bin/zsh'].filter(existsSync)

  it.each(shells)(
    'give the one-off container the database settings of the application’s, in %s',
    (shell) => {
      const bin = mkdtempSync(join(tmpdir(), 'seotools-docker-stub-'))
      // A `docker` that answers `inspect` and writes down what `run` was given.
      writeFileSync(
        join(bin, 'docker'),
        `#!/bin/sh
case "$1 $3" in
  inspect\\ *Config.Env*) cat "$STUB/env" ;;
  inspect\\ *Image*) echo sha256:abc ;;
  run*) printf '%s\\n' "$@" > "$STUB/run" ;;
esac
`,
      )
      chmodSync(join(bin, 'docker'), 0o755)
      writeFileSync(join(bin, BACKUP), '')
      /** What `docker run` receives from each plain-Docker block, for a container's environment. */
      const given = (environment: string[]) =>
        BLOCKS.filter((block) => block.includes('--volumes-from')).map((block) => {
          writeFileSync(join(bin, 'env'), `${environment.join('\n')}\n`)
          const result = spawnSync(shell, ['-c', block], {
            cwd: bin,
            env: { PATH: `${bin}:${process.env.PATH}`, STUB: bin },
            encoding: 'utf8',
          })
          expect(result.stderr).toBe('')
          const words = readFileSync(join(bin, 'run'), 'utf8').split('\n')
          return words.filter((_, i) => words[i - 1] === '-e')
        })
      try {
        const url = 'DATABASE_URL=/data/custom/app.db'
        const secret = 'BETTER_AUTH_SECRET=not-for-the-restore'
        for (const settings of given(['PATH=/usr/bin', secret, url, 'DATABASE_DIALECT=sqlite'])) {
          expect(settings).toEqual([url, 'DATABASE_DIALECT=sqlite'])
        }
        // Not set: nothing is added, not even an empty `-e`, which docker refuses.
        for (const settings of given(['PATH=/usr/bin', secret, url])) {
          expect(settings).toEqual([url])
        }
      } finally {
        rmSync(bin, { recursive: true, force: true })
      }
    },
  )

  it('start the app only when what came before worked', () => {
    for (const block of BLOCKS) {
      const lines = block.split('\n')
      for (const line of lines.slice(0, -1)) expect(line).toMatch(/(&&|\\)$/)
      expect(lines.at(-1)).toMatch(/^docker (compose up -d seotools|start "\$container")$/)
    }
  })

  it('run a file the image has', () => {
    expect((config as { entry: Record<string, string> }).entry.restore).toBe('src/restore.ts')
    expect(read('Dockerfile')).toContain('/out/worker ./worker')
    expect(read('Dockerfile')).toContain('WORKDIR /app')
  })

  it('delete one rollback folder by its name, never every one', () => {
    const guide = read('docs/backups.md')
    const deletions = [...guide.matchAll(/rm -r[f]? [^\n`']+/g)].map((match) => match[0])
    expect(deletions).toHaveLength(2)
    for (const deletion of deletions) {
      expect(deletion).toBe('rm -r /data/before-restore-20260101-031500')
    }
    expect(guide).not.toMatch(/rm [^\n]*\*/)
    expect(guide.replaceAll(/\s+/g, ' ')).toMatch(
      /earlier folder may hold the only copy of your data from before the incident/,
    )
  })

  it('say how to clear up after a killed restore', () => {
    const guide = read('docs/backups.md')
    expect(guide).toContain(
      'docker compose run --rm --no-deps --entrypoint rm seotools /data/.seotools-restore.lock',
    )
    expect(guide.replaceAll(/\s+/g, ' ')).toMatch(
      /\.before-restore-<date>-<time>\.partial.*It is incomplete: do not restore from it/,
    )
  })

  it('say exactly what is checked, and that the restore needs the folder to itself', () => {
    const flat = (text: string) => text.replaceAll('**', '').replaceAll(/\s+/g, ' ')
    const unreleased = read('CHANGELOG.md').split('\n## [Unreleased]\n')[1]!.split('\n## [')[0]!
    for (const [where, text] of [
      ['the guide', read('docs/backups.md')],
      ['the CHANGELOG', unreleased],
      ['the usage of the command', RESTORE_USAGE],
    ] as const) {
      for (const claim of [
        /refuses when it cannot get SQLite's exclusive lock on the database/i,
        /a running seotools holds a lock that stops it/i,
        /stop (seotools,? and )?every other program that uses the (database )?file/i,
        /nothing else may touch the database folder while the restore runs/i,
      ]) {
        expect(flat(text), where).toMatch(claim)
      }
      // A connection that holds no lock is not seen, in WAL mode or any other.
      expect(flat(text), where).not.toMatch(/anything( else)? in WAL mode|refuses while/i)
    }
    expect(flat(read('docs/backups.md'))).toMatch(/checks catch some interference, not all of it/)
    expect(flat(read('docs/backups.md'))).toMatch(
      /may not be lockable at all, so the command cannot tell whether anything is using it/,
    )
  })

  it('explain every option the command has', () => {
    const guide = read('docs/backups.md')
    for (const option of RESTORE_USAGE.match(/--[a-z-]+/g)!) expect(guide).toContain(option)
  })
})
