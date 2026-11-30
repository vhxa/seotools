import { getTranslations } from 'next-intl/server'

/**
 * What every shared report link that does not work shows, whatever the reason: no link into the
 * app, nothing about the domain.
 */
export default async function ReportUnavailable() {
  const t = await getTranslations('Report.unavailable')
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-4 text-center">
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{t('description')}</p>
    </main>
  )
}
