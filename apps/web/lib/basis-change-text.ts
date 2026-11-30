import type { getTranslations } from 'next-intl/server'
import type { BasisChange } from './dashboard'

/** A translator of the `Dashboard` namespace, from the server or from `useTranslations`. */
type DashboardTranslator = Awaited<ReturnType<typeof getTranslations<'Dashboard'>>>

/**
 * The words for what changed between two crawls (`Dashboard.basis`), the same in the trend chart,
 * the tiles and the report. `t` translates the `Dashboard` namespace; `list` joins names the way
 * the locale does. Pure, so server and client code share it.
 */
export function describeBasisChange(
  change: BasisChange,
  t: DashboardTranslator,
  list: (items: string[]) => string,
): string {
  switch (change.kind) {
    case 'rendering':
      return t(`basis.rendering.${change.to}`)
    case 'ignoredAdded':
    case 'ignoredRemoved':
      return t(`basis.${change.kind}`, {
        count: change.parameters.length,
        parameters: list(change.parameters.slice(0, 4)),
        more: Math.max(0, change.parameters.length - 4),
      })
    case 'settings':
      return t('basis.settings', {
        settings: list(change.settings.map((setting) => t(`basis.setting.${setting}`))),
      })
    case 'extractionVersion':
      return t('basis.extractionVersion')
    case 'catalog':
      return t('basis.catalog')
    case 'rules':
      return t('basis.rules')
  }
}
