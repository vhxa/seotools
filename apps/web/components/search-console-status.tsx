import { searchConsoleSyncJobId } from '@seotools/core'
import type { SearchConsoleLink } from '@seotools/db'
import { getFormatter, getTranslations } from 'next-intl/server'
import { getDb } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { searchConsoleSettings } from '@/lib/search-console'

export async function searchConsoleStatus(link: SearchConsoleLink | null) {
  const { state } = await (await searchConsoleSettings()).status()
  const paused = getEnv().SEOTOOLS_PAUSE_AUTOMATION
  if (!link || state !== 'connected')
    return { connected: state === 'connected', canSync: false, state, paused }
  const job = await (await getDb()).jobs.get(searchConsoleSyncJobId(link.domainId))
  const busy = job?.status === 'running' || job?.status === 'pending'
  const canSync = !paused && !busy
  return {
    connected: true,
    canSync,
    state:
      busy && !paused
        ? (job.status as 'running' | 'pending')
        : (link.outcome ?? ('waiting' as const)),
    paused,
  }
}

export async function SearchConsoleStatus({
  link,
  status,
}: {
  link: SearchConsoleLink
  status: Awaited<ReturnType<typeof searchConsoleStatus>>
}) {
  const t = await getTranslations('SearchConsole')
  const format = await getFormatter()
  const date = (value: Date | null) =>
    value ? format.dateTime(value, { dateStyle: 'medium', timeStyle: 'short' }) : t('never')
  return (
    <div className="grid gap-1 text-sm text-muted-foreground">
      <p>
        {/* A stop after refusals names Google's date it happened on: "today" would be false once
        Google's day has turned (a page read the next morning, a paused worker). */}
        {status.state === 'inspections-refused' && link.refusedDay
          ? t('inspectionsRefusedOn', { date: link.refusedDay })
          : t(`states.${status.state}`)}
      </p>
      {status.paused && <p>{t('states.paused')}</p>}
      <p>{t('lastSync', { date: date(link.lastSuccess) })}</p>
      <p>{t('lastAttempt', { date: date(link.lastAttempt) })}</p>
      {link.lastAttempt && link.outcome && (
        <p>{t('lastInspected', { count: link.lastInspected })}</p>
      )}
    </div>
  )
}
