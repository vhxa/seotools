import { parseBackupError, type BackupFailure } from '@seotools/core/backups'

/**
 * A recorded error as it is shown: the reasons seotools names are translated, and what SQLite or the
 * system said is shown as it said it.
 */
export function describeBackupError(
  t: (key: `failures.${BackupFailure}`) => string,
  error: string,
): string {
  const { reason, detail } = parseBackupError(error)
  if (!reason) return detail
  return detail ? `${t(`failures.${reason}`)} (${detail})` : t(`failures.${reason}`)
}
