'use client'

import { DatabaseBackupIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useFormStatus } from 'react-dom'
import { Button } from '@/components/ui/button'

/** The submit button of "back up now": off while one is asked for, waiting or running. */
export function BackUpNowButton({ busy }: { busy: boolean }) {
  const t = useTranslations('Backups')
  const { pending } = useFormStatus()
  return (
    <Button type="submit" disabled={pending || busy} aria-busy={pending || busy}>
      <DatabaseBackupIcon />
      {t('backUpNow')}
    </Button>
  )
}
