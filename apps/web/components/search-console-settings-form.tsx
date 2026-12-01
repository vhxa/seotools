'use client'

import { useFormatter, useTranslations } from 'next-intl'
import { useActionState, useState } from 'react'
import {
  listSearchConsolePropertiesAction,
  saveSearchConsolePropertyAction,
  type SearchConsolePropertyState,
} from '@/app/(protected)/domains/[host]/search-console-actions'
import { useCanEdit } from '@/components/domain-access'
import { NumericSlider } from '@/components/numeric-slider'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { useFormActionState } from '@/hooks/use-form-action-state'

/**
 * The settings form. Its fields are keyed on the saved link, so they show the current settings
 * after every save, while what a save answered lives outside them: a save that changed the link
 * (or found it changed by another editor) still shows its message.
 */
export function SearchConsoleSettingsForm({
  host,
  property,
  budget,
  connected,
  archived,
}: {
  host: string
  property: string | null
  budget: number
  connected: boolean
  archived: boolean
}) {
  const t = useTranslations('SearchConsole')
  const canEdit = useCanEdit() && !archived
  const [choice, load, loading] = useActionState<SearchConsolePropertyState, FormData>(
    () => listSearchConsolePropertiesAction(host),
    {},
  )
  const [save, submit, saving] = useFormActionState(
    saveSearchConsolePropertyAction.bind(null, host),
    {},
  )
  const options = new Set([...(property ? [property] : []), ...(choice.properties ?? [])])
  return (
    <div className="grid gap-4">
      {canEdit && connected && (
        <form action={load} className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="outline" disabled={loading}>
            {loading ? t('loadingProperties') : t('loadProperties')}
          </Button>
          {choice.result && (
            <p className="text-sm" role="status">
              {t(`states.${choice.result}`)}
            </p>
          )}
          {choice.properties?.length === 0 && (
            <p className="text-sm" role="status">
              {t('noProperties')}
            </p>
          )}
        </form>
      )}
      <form className="grid gap-4" onSubmit={submit}>
        {/* What this form showed: a save applies only while the link is still exactly that. */}
        <input type="hidden" name="expectedProperty" value={property ?? ''} />
        <input type="hidden" name="expectedBudget" value={budget} />
        <SettingsFields
          key={`${property ?? ''}:${budget}`}
          property={property}
          budget={budget}
          options={options}
          canEdit={canEdit}
        />
        {canEdit && (options.size > 0 || save.result) && (
          <div className="flex flex-wrap items-center gap-2">
            {options.size > 0 && (
              <Button type="submit" disabled={saving}>
                {t('saveProperty')}
              </Button>
            )}
            {save.result && (
              <p className="text-sm" role="status">
                {t(`states.${save.result}`)}
              </p>
            )}
          </div>
        )}
      </form>
    </div>
  )
}

/** The property and budget fields, starting from the saved link each time it changes. */
function SettingsFields({
  property,
  budget,
  options,
  canEdit,
}: {
  property: string | null
  budget: number
  options: Set<string>
  canEdit: boolean
}) {
  const t = useTranslations('SearchConsole')
  const format = useFormatter()
  const [selection, select] = useState(property ?? '')
  const [limit, setLimit] = useState(budget)
  return (
    <>
      <div className="grid gap-2">
        <Label htmlFor="gsc-property">{t('property')}</Label>
        <select
          className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:border-ring disabled:opacity-70"
          id="gsc-property"
          name="property"
          value={selection}
          onChange={(event) => select(event.target.value)}
          disabled={!canEdit || options.size === 0}
          aria-describedby={selection.includes('://') ? 'gsc-prefix' : undefined}
        >
          <option value="">{t('noProperty')}</option>
          {[...options].map((value) => (
            <option key={value} value={value}>
              {value.startsWith('sc-domain:') ? value : t('prefixOption', { prefix: value })}
            </option>
          ))}
        </select>
        {selection.includes('://') && (
          <p id="gsc-prefix" className="text-xs break-all text-muted-foreground">
            {t('prefixOption', { prefix: selection })}
          </p>
        )}
      </div>
      <NumericSlider
        name="budget"
        label={t('inspectionBudget')}
        value={limit}
        onChange={(next) => setLimit(next ?? 0)}
        min={0}
        max={2000}
        display={(n) => (n === 0 ? t('off') : format.number(n))}
        disabled={!canEdit || !selection}
      />
      <p className="text-sm text-muted-foreground">{t('inspectionBudgetHelp')}</p>
      {/* Removing a property keeps the slider disabled, while still submitting its value. */}
      {!selection && canEdit && <input type="hidden" name="budget" value={limit} />}
    </>
  )
}
