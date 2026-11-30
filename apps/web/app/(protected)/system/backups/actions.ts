'use server'

import { backupScheduleSchema } from '@seotools/core'
import { deleteBackupFile, saveBackupSchedule } from '@seotools/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { ManageState } from '@/app/(protected)/system/companies/actions'
import { getBackupLocation } from '@/lib/backups'
import { getDb } from '@/lib/db'
import { requireAdmin } from '@/lib/session'

export type BackupScheduleState = { saved?: boolean; error?: string }

/** The page and the warning on Status. */
function revalidate() {
  revalidatePath('/system/backups')
  revalidatePath('/system')
}

/** Asks the worker for a backup now. Asking again while one waits or runs adds nothing. */
export async function createBackupAction(): Promise<void> {
  await requireAdmin()
  if (!getBackupLocation()) return
  await (await getDb()).backups.request('manual')
  revalidate()
}

export async function saveBackupScheduleAction(
  _previous: BackupScheduleState,
  formData: FormData,
): Promise<BackupScheduleState> {
  await requireAdmin()
  const t = await getTranslations('Backups.schedule')
  const keep = formData.get('keep')
  const values = backupScheduleSchema.safeParse({
    frequency: formData.get('frequency'),
    keep: typeof keep === 'string' && /^\d+$/.test(keep) ? Number(keep) : NaN,
  })
  if (!values.success || !getBackupLocation()) return { error: t('invalid') }
  await saveBackupSchedule(await getDb(), values.data, new Date())
  revalidate()
  return { saved: true }
}

/** Deletes a backup's file and then its record: a file that cannot be deleted keeps its record. */
export async function deleteBackupAction(
  _previous: ManageState,
  formData: FormData,
): Promise<ManageState> {
  await requireAdmin()
  const t = await getTranslations('Backups.delete')
  const location = getBackupLocation()
  if (!location) return { error: t('failed') }
  const db = await getDb()
  const backup = await db.backups.get(String(formData.get('id') ?? ''))
  if (backup) {
    try {
      if (backup.fileName !== null) await deleteBackupFile(location.directory, backup.fileName)
    } catch (error) {
      console.error('Could not delete a backup file', error)
      return { error: t('failed') }
    }
    await db.backups.remove(backup.id)
  }
  revalidate()
  return { done: true }
}
