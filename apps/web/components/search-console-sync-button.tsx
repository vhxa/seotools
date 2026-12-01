'use client'

import { useTranslations } from 'next-intl'
import { useActionState } from 'react'
import {
  syncSearchConsoleAction,
  type SearchConsoleActionState,
} from '@/app/(protected)/domains/[host]/search-console-actions'
import { useCanEdit } from '@/components/domain-access'
import { Button } from '@/components/ui/button'

export function SearchConsoleSyncButton({ host, disabled }: { host: string; disabled: boolean }) {
  const t = useTranslations('SearchConsole')
  const canEdit = useCanEdit()
  const [state, action, pending] = useActionState<SearchConsoleActionState, FormData>(
    () => syncSearchConsoleAction(host),
    {},
  )
  if (!canEdit) return null
  return (
    <form action={action} className="grid justify-items-start gap-1">
      <Button type="submit" variant="outline" disabled={disabled || pending}>
        {t('syncNow')}
      </Button>
      <p className="min-h-5 text-xs text-muted-foreground" role="status">
        {state.result ? t(`states.${state.result}`) : null}
      </p>
    </form>
  )
}
