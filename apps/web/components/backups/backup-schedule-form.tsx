'use client'

import {
  BACKUP_FREQUENCIES,
  BACKUP_KEEP,
  type BackupFrequency,
  type BackupSchedule,
} from '@seotools/core/backups'
import { useFormatter, useTranslations } from 'next-intl'
import { useState } from 'react'
import { saveBackupScheduleAction } from '@/app/(protected)/system/backups/actions'
import { NumericSlider } from '@/components/numeric-slider'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useFormActionState } from '@/hooks/use-form-action-state'
import { formatBytes } from '@/lib/format'

export function BackupScheduleForm({
  schedule,
  databaseBytes,
}: {
  schedule: BackupSchedule
  /** `null` when the size of the database could not be read: no estimate then. */
  databaseBytes: number | null
}) {
  const t = useTranslations('Backups.schedule')
  const format = useFormatter()
  const [frequency, setFrequency] = useState<BackupFrequency>(schedule.frequency)
  const [keep, setKeep] = useState(schedule.keep)
  const [state, submit, pending] = useFormActionState(saveBackupScheduleAction, {})
  const frequencies = BACKUP_FREQUENCIES.map((value) => ({
    value,
    label: t(`frequencies.${value}`),
  }))

  return (
    <form onSubmit={submit} className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <Label htmlFor="backup-frequency" className="min-h-6">
            {t('frequency')}
          </Label>
          <Select
            name="frequency"
            items={frequencies}
            value={frequency}
            onValueChange={(value) => value !== null && setFrequency(value as BackupFrequency)}
          >
            <SelectTrigger id="backup-frequency" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {frequencies.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <NumericSlider
          name="keep"
          label={t('keep')}
          value={keep}
          min={BACKUP_KEEP.min}
          max={BACKUP_KEEP.max}
          onChange={(value) => setKeep(value!)}
        />
      </div>
      <div className="grid gap-1 text-sm text-muted-foreground">
        <p>{frequency === 'off' ? t('offHint') : t('keepHint')}</p>
        {databaseBytes !== null && (
          <p>{t('space', { count: keep, size: formatBytes(format, databaseBytes * keep) })}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {t('save')}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {pending ? t('saving') : state.saved ? t('saved') : null}
        </p>
        {state.error && (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        )}
      </div>
    </form>
  )
}
