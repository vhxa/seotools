import { readFileSync } from 'node:fs'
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

  it('claim to detect no more than it can: seotools, and anything in WAL mode', () => {
    const flat = (text: string) => text.replaceAll('**', '').replaceAll(/\s+/g, ' ')
    const unreleased = read('CHANGELOG.md').split('\n## [Unreleased]\n')[1]!.split('\n## [')[0]!
    for (const [where, text] of [
      ['the guide', read('docs/backups.md')],
      ['the CHANGELOG', unreleased],
      ['the usage of the command', RESTORE_USAGE],
    ] as const) {
      expect(flat(text), where).toMatch(/refuses while seotools \(or anything in WAL mode\)/i)
      expect(flat(text), where).not.toMatch(
        /while (anything|something) (else )?(has the database open|is using)/i,
      )
    }
    for (const text of [read('docs/backups.md'), unreleased, RESTORE_USAGE]) {
      expect(flat(text)).toMatch(/stop (seotools, and )?every (other )?program that uses/i)
    }
  })

  it('explain every option the command has', () => {
    const guide = read('docs/backups.md')
    for (const option of RESTORE_USAGE.match(/--[a-z-]+/g)!) expect(guide).toContain(option)
  })
})
