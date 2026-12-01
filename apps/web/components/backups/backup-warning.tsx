import { TriangleAlertIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import type { BackupWarning } from '@seotools/core'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { describeBackupError } from './backup-error'

/** Scheduled backups are on and not working: the same words on Status and on Backups. */
export async function BackupWarningAlert({
  warning,
  link = false,
}: {
  warning: BackupWarning
  /** Whether to link to the Backups page, from anywhere else. */
  link?: boolean
}) {
  const [t, format] = await Promise.all([getTranslations('Backups'), getFormatter()])
  const when = (date: Date) => format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <Alert variant="destructive" data-backup-warning={warning.kind}>
      <TriangleAlertIcon />
      <AlertTitle>
        {warning.kind === 'last-failed'
          ? t('warnings.lastFailed', { when: when(warning.at) })
          : t('warnings.overdue', { days: warning.days })}
      </AlertTitle>
      <AlertDescription>
        {warning.kind === 'last-failed' ? (
          warning.error && <p className="break-words">{describeBackupError(t, warning.error)}</p>
        ) : (
          <p>
            {warning.lastSuccessAt
              ? t('warnings.lastSuccess', { when: when(warning.lastSuccessAt) })
              : t('warnings.never')}
          </p>
        )}
        {link && (
          <p>
            <Link href="/system/backups">{t('warnings.open')}</Link>
          </p>
        )}
      </AlertDescription>
    </Alert>
  )
}
