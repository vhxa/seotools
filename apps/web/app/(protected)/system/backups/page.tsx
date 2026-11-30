import { BACKUP_GUIDE_URL, WORKER_STALE_AFTER_MS, requiredBackupSpace } from '@seotools/core'
import { databaseBytes, freeBackupBytes, readBackupSchedule, scheduledBackups } from '@seotools/db'
import { PauseIcon, TriangleAlertIcon } from 'lucide-react'
import { getFormatter, getNow, getTranslations } from 'next-intl/server'
import { AutoRefresh } from '@/components/auto-refresh'
import { BackUpNowButton } from '@/components/backups/back-up-now-button'
import { BackupScheduleForm } from '@/components/backups/backup-schedule-form'
import { BackupTable } from '@/components/backups/backup-table'
import { BackupWarningAlert } from '@/components/backups/backup-warning'
import { PostgresBackups } from '@/components/backups/postgres-backups'
import { Stat } from '@/components/stat'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent } from '@/components/ui/card'
import { getBackupLocation, listBackups, loadBackupWarning } from '@/lib/backups'
import { getDb } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { formatBytes } from '@/lib/format'
import { requireAdmin } from '@/lib/session'
import { createBackupAction } from './actions'

export const dynamic = 'force-dynamic'

export async function generateMetadata() {
  const t = await getTranslations('Backups')
  return { title: t('metaTitle') }
}

export default async function BackupsPage() {
  await requireAdmin()
  const [t, format, now] = await Promise.all([getTranslations('Backups'), getFormatter(), getNow()])
  const location = getBackupLocation()
  const header = (description: string) => (
    <header className="grid gap-1">
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{description}</p>
    </header>
  )
  if (!location) {
    return (
      <main className="grid min-w-0 gap-6">
        {header(t('postgres.description'))}
        <PostgresBackups />
      </main>
    )
  }

  const db = await getDb()
  const paused = getEnv().SEOTOOLS_PAUSE_AUTOMATION
  const [backups, { schedule, valid }, active, bytes, free, warning, beat, { lastSuccess }] =
    await Promise.all([
      listBackups(db, location),
      readBackupSchedule(db),
      db.backups.active(),
      databaseBytes(location),
      freeBackupBytes(location),
      loadBackupWarning(db, { location, paused, now }),
      db.heartbeats.latest(),
      scheduledBackups(db, now),
    ])
  const workerAlive =
    beat !== null && now.getTime() - beat.lastSeenAt.getTime() <= WORKER_STALE_AFTER_MS
  const kept = backups.filter((backup) => backup.file === 'present')
  const latest = kept[0]
  const size = (value: number | null) =>
    value === null ? t('unknown') : formatBytes(format, value)
  const short = bytes !== null && free !== null && free < requiredBackupSpace(bytes)

  return (
    <main className="grid min-w-0 gap-6">
      {active && <AutoRefresh />}
      {header(t('description'))}

      {paused && (
        <Alert>
          <PauseIcon />
          <AlertTitle>{t('paused.title')}</AlertTitle>
          <AlertDescription>{t('paused.description')}</AlertDescription>
        </Alert>
      )}
      {!valid && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertDescription>{t('unreadableSchedule')}</AlertDescription>
        </Alert>
      )}
      {warning && <BackupWarningAlert warning={warning} />}

      <section className="grid gap-3" aria-label={t('figures')}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label={t('stats.database')} value={size(bytes)} />
          <Stat
            label={t('stats.latest')}
            value={latest ? format.relativeTime(latest.createdAt, now) : t('stats.none')}
          />
          <Stat
            label={t('stats.kept')}
            value={format.number(kept.length)}
            hint={
              kept.length === 0
                ? null
                : t('stats.keptSize', {
                    size: formatBytes(
                      format,
                      kept.reduce((sum, backup) => sum + (backup.size ?? 0), 0),
                    ),
                  })
            }
          />
          <Stat
            label={t('stats.free')}
            value={size(free)}
            hint={
              bytes === null
                ? null
                : t(short ? 'stats.tooLittle' : 'stats.needed', {
                    size: formatBytes(format, requiredBackupSpace(bytes)),
                  })
            }
          />
        </div>
        <p className="text-sm text-muted-foreground">
          {t('directory')} <code className="font-mono break-all">{location.directory}</code>
        </p>
      </section>

      <section aria-labelledby="schedule" className="grid gap-3">
        <h2 id="schedule" className="text-base font-medium">
          {t('schedule.title')}
        </h2>
        <Card>
          <CardContent>
            <BackupScheduleForm schedule={schedule} databaseBytes={bytes} />
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="copies" className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="copies" className="text-base font-medium">
            {t('list.title')}
          </h2>
          <form action={createBackupAction}>
            <BackUpNowButton busy={active !== null} />
          </form>
        </div>
        <p className="text-sm text-muted-foreground">
          {t('list.description')}{' '}
          <a
            href={BACKUP_GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            {t('list.guide')}
          </a>
        </p>
        {/* Always there, so that nothing moves when a backup is queued or ends. */}
        <p role="status" className="min-h-5 text-sm">
          {active && (workerAlive ? t(`progress.${active.status}`) : t('progress.workerDown'))}
        </p>
        <BackupTable
          backups={backups}
          replacedId={!paused && schedule.frequency !== 'off' ? (lastSuccess?.id ?? null) : null}
        />
      </section>
    </main>
  )
}
