import { BACKUP_JOB_ID, JOB_TYPES, MAX_BACKUP_ERROR_LENGTH } from '@seotools/core'
import { describe, expect, it } from 'vitest'
import type { Database, NewBackup } from '../types'

const at = (iso: string) => new Date(iso)

const ok = (iso: string, overrides: Partial<NewBackup> = {}): NewBackup => ({
  fileName: `seotools-${iso.replace(/\D/g, '').slice(0, 14)}.db`,
  size: 1024,
  createdAt: at(iso),
  finishedAt: at(iso),
  status: 'ok',
  error: null,
  trigger: 'scheduled',
  appVersion: '0.11.0',
  migrations: 46,
  ...overrides,
})

const failed = (iso: string, overrides: Partial<NewBackup> = {}): NewBackup =>
  ok(iso, {
    fileName: null,
    size: null,
    migrations: null,
    status: 'failed',
    error: 'not enough free disk space',
    ...overrides,
  })

export function describeBackups(getDb: () => Database) {
  describe('backups', () => {
    it('keeps what is recorded of each backup, a size of more than 4 GB included', async () => {
      const db = getDb()
      const added = await db.backups.add(ok('2026-03-01T10:00:00Z', { size: 5_000_000_000 }))
      expect(await db.backups.get(added.id)).toEqual(added)
      expect(added).toEqual({
        id: added.id,
        ...ok('2026-03-01T10:00:00Z', { size: 5_000_000_000 }),
      })
      expect(await db.backups.get('nothing')).toBeNull()
    })

    it('bounds a recorded error', async () => {
      const added = await getDb().backups.add(
        failed('2026-03-01T10:00:00Z', { error: 'x'.repeat(5000) }),
      )
      expect(added.error).toHaveLength(MAX_BACKUP_ERROR_LENGTH)
    })

    it('lists the successful ones and the newest failed ones, newest first', async () => {
      const db = getDb()
      const first = await db.backups.add(ok('2026-03-01T10:00:00Z'))
      const second = await db.backups.add(ok('2026-03-02T10:00:00Z'))
      // Failed attempts have no file name, and there may be any number of them.
      const broken = await db.backups.add(failed('2026-03-03T10:00:00Z'))
      const again = await db.backups.add(failed('2026-03-04T10:00:00Z'))
      expect((await db.backups.successful()).map((b) => b.id)).toEqual([second.id, first.id])
      expect((await db.backups.failed(10)).map((b) => b.id)).toEqual([again.id, broken.id])
      expect((await db.backups.failed(1)).map((b) => b.id)).toEqual([again.id])
    })

    it('refuses two records of one file', async () => {
      const db = getDb()
      await db.backups.add(ok('2026-03-01T10:00:00Z'))
      await expect(db.backups.add(ok('2026-03-01T10:00:00Z'))).rejects.toThrow()
    })

    it('finds the latest by status and trigger, leaving out ones dated in the future', async () => {
      const db = getDb()
      const scheduled = await db.backups.add(ok('2026-03-01T10:00:00Z'))
      const manual = await db.backups.add(ok('2026-03-02T10:00:00Z', { trigger: 'manual' }))
      const ahead = await db.backups.add(ok('2027-01-01T10:00:00Z'))
      const notAfter = at('2026-03-05T00:00:00Z')
      expect((await db.backups.latest({ status: 'ok' }))?.id).toBe(ahead.id)
      expect((await db.backups.latest({ status: 'ok', notAfter }))?.id).toBe(manual.id)
      expect((await db.backups.latest({ status: 'ok', trigger: 'scheduled', notAfter }))?.id).toBe(
        scheduled.id,
      )
      expect(await db.backups.latest({ status: 'failed' })).toBeNull()
    })

    it('forgets one backup, and failed attempts older than a date', async () => {
      const db = getDb()
      const old = await db.backups.add(ok('2026-01-01T10:00:00Z'))
      await db.backups.add(failed('2026-01-02T10:00:00Z'))
      const recent = await db.backups.add(failed('2026-03-02T10:00:00Z'))
      expect(await db.backups.pruneFailed(at('2026-02-01T00:00:00Z'))).toBe(1)
      expect((await db.backups.failed(10)).map((b) => b.id)).toEqual([recent.id])
      expect((await db.backups.successful()).map((b) => b.id)).toEqual([old.id])
      expect(await db.backups.remove(old.id)).toBe(true)
      expect(await db.backups.remove(old.id)).toBe(false)
      expect(await db.backups.successful()).toEqual([])
    })

    it('queues one backup at a time, and another once it has finished', async () => {
      const db = getDb()
      expect(await db.backups.active()).toBeNull()
      expect(await db.backups.request('manual')).toBe(true)
      expect(await db.backups.active()).toEqual({ status: 'pending', trigger: 'manual' })
      // Asked again while it waits, by anyone: nothing changes.
      expect(await db.backups.request('scheduled')).toBe(false)
      expect(await db.backups.active()).toEqual({ status: 'pending', trigger: 'manual' })

      const [job] = await db.jobs.claim({ workerId: 'w', limit: 5 })
      expect(job).toMatchObject({
        id: BACKUP_JOB_ID,
        type: JOB_TYPES.backupCreate,
        payload: { trigger: 'manual' },
        attempts: 1,
      })
      expect(await db.backups.request('manual')).toBe(false)
      expect(await db.backups.active()).toEqual({ status: 'running', trigger: 'manual' })

      await db.jobs.fail({ id: job!.id, workerId: 'w', error: 'no room' })
      expect(await db.backups.active()).toBeNull()
      expect(await db.backups.request('scheduled')).toBe(true)
      const [next] = await db.jobs.claim({ workerId: 'w', limit: 5 })
      // A new job: nothing is left of the one before.
      expect(next).toMatchObject({
        attempts: 1,
        lastError: null,
        payload: { trigger: 'scheduled' },
      })
      await db.jobs.complete({ id: next!.id, workerId: 'w', result: { done: true } })
      expect(await db.backups.request('manual')).toBe(true)
      expect((await db.jobs.get(BACKUP_JOB_ID))?.result).toBeNull()
      expect((await db.jobs.list({ limit: 10 })).length).toBe(1)
    })

    it('queues exactly one of several requests made at once', async () => {
      const db = getDb()
      const results = await Promise.all(
        Array.from({ length: 6 }, () => db.backups.request('manual')),
      )
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(await db.jobs.list({ limit: 10 })).toHaveLength(1)
    })
  })
}
