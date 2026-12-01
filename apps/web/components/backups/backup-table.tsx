import { DownloadIcon } from 'lucide-react'
import { getFormatter, getTranslations } from 'next-intl/server'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { ListedBackup } from '@/lib/backups'
import { formatBytes } from '@/lib/format'
import { cn } from '@/lib/utils'
import { describeBackupError } from './backup-error'
import { DeleteBackupButton } from './delete-backup-button'

export async function BackupTable({
  backups,
  replacedId,
}: {
  backups: ListedBackup[]
  /** The backup the schedule counts from, if scheduled backups are on. */
  replacedId: string | null
}) {
  const [t, format] = await Promise.all([getTranslations('Backups'), getFormatter()])
  const state = (backup: ListedBackup) =>
    backup.status === 'failed' ? 'failed' : backup.file === 'present' ? 'ok' : backup.file!
  // On a phone the trigger and the version go under the date, so that nothing is cut off.
  const wide = 'hidden md:table-cell'

  return (
    <div className="min-w-0 rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('columns.date')}</TableHead>
            <TableHead className="text-right">{t('columns.size')}</TableHead>
            <TableHead className={wide}>{t('columns.trigger')}</TableHead>
            <TableHead>{t('columns.status')}</TableHead>
            <TableHead className={wide}>{t('columns.version')}</TableHead>
            <TableHead>
              <span className="sr-only">{t('columns.actions')}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {backups.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={6}
                className="py-6 text-center whitespace-normal text-muted-foreground"
              >
                {t('empty')}
              </TableCell>
            </TableRow>
          )}
          {backups.map((backup) => {
            const when = format.dateTime(backup.createdAt, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })
            const status = state(backup)
            return (
              <TableRow key={backup.id} data-backup={status}>
                <TableCell className="align-top whitespace-normal">
                  <time dateTime={backup.createdAt.toISOString()}>{when}</time>
                  <span className="block text-xs text-muted-foreground md:hidden">
                    {t(`triggers.${backup.trigger}`)} · {backup.appVersion}
                  </span>
                </TableCell>
                <TableCell className="text-right align-top tabular-nums">
                  {backup.size === null ? '—' : formatBytes(format, backup.size)}
                </TableCell>
                <TableCell className={cn(wide, 'align-top')}>
                  {t(`triggers.${backup.trigger}`)}
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  <Badge
                    variant={
                      status === 'ok'
                        ? 'secondary'
                        : status === 'failed'
                          ? 'destructive'
                          : 'outline'
                    }
                  >
                    {t(`states.${status}`)}
                  </Badge>
                  {backup.error && (
                    <p className="mt-1 max-w-80 text-xs break-words text-muted-foreground">
                      {describeBackupError(t, backup.error)}
                    </p>
                  )}
                </TableCell>
                <TableCell className={cn(wide, 'align-top tabular-nums')}>
                  {backup.appVersion}
                </TableCell>
                <TableCell className="align-top">
                  <div className="flex justify-end gap-1">
                    {status === 'ok' && (
                      // A plain link: `next/link` would fetch the whole file before it is asked for.
                      <a
                        href={`/system/backups/${backup.id}/download`}
                        download
                        className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }))}
                        aria-label={t('download', { when })}
                        title={t('download', { when })}
                      >
                        <DownloadIcon />
                      </a>
                    )}
                    <DeleteBackupButton
                      id={backup.id}
                      when={when}
                      file={status === 'ok' ? 'deleted' : status === 'changed' ? 'kept' : 'none'}
                      fileName={backup.fileName}
                      replaced={backup.id === replacedId}
                    />
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
