'use client'

import { Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useState } from 'react'
import { deleteBackupAction } from '@/app/(protected)/system/backups/actions'
import { ActionDialog } from '@/components/companies/action-dialog'
import { Button } from '@/components/ui/button'

export function DeleteBackupButton({
  id,
  when,
  hasFile,
  replaced,
}: {
  id: string
  /** The date of the backup, as the table shows it. */
  when: string
  hasFile: boolean
  /** It is what the schedule counts from: deleting it makes a new one due. */
  replaced: boolean
}) {
  const t = useTranslations('Backups.delete')
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('label', { when })}
        title={t('label', { when })}
        onClick={() => setOpen(true)}
      >
        <Trash2Icon />
      </Button>
      {open && (
        <ActionDialog
          title={t('title')}
          description={
            <div className="grid gap-2">
              <p>{t(hasFile ? 'description' : 'recordOnly', { when })}</p>
              {replaced && <p>{t('replaced')}</p>}
            </div>
          }
          action={deleteBackupAction}
          fields={{ id }}
          submitLabel={t('submit')}
          pendingLabel={t('pending')}
          destructive
          onClose={close}
        />
      )}
    </>
  )
}
