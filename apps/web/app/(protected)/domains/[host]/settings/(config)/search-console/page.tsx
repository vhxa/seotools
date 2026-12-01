import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { SearchConsoleSettingsForm } from '@/components/search-console-settings-form'
import { SearchConsoleStatus, searchConsoleStatus } from '@/components/search-console-status'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getDb } from '@/lib/db'
import { requireViewer } from '@/lib/session'
import { requireDomain } from '@/lib/workspace'

export default async function SearchConsoleSettingsPage({
  params,
}: {
  params: Promise<{ host: string }>
}) {
  const { host } = await params
  const { domain } = await requireDomain(host)
  const [viewer, t, db] = await Promise.all([
    requireViewer(),
    getTranslations('SearchConsole'),
    getDb(),
  ])
  const link = await db.searchConsole.link(domain.id)
  const status = await searchConsoleStatus(link)
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>
          {t('domainDescription')}{' '}
          <a
            className="underline"
            href="https://github.com/vhxa/seotools/blob/main/docs/search-console.md"
          >
            {t('guide')}
          </a>
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {!status.connected && (
          <p className="text-sm text-muted-foreground">
            {status.state === 'reconnect' || status.state === 'client-rejected'
              ? t(`states.${status.state}`)
              : t('adminConnect')}{' '}
            {viewer.role === 'admin' && (
              <Link href="/system/integrations" className="underline">
                {t('integrations')}
              </Link>
            )}
          </p>
        )}
        {/* Not keyed on the link: what the last save answered must survive the new values. */}
        <SearchConsoleSettingsForm
          host={host}
          property={link?.property ?? null}
          budget={link?.budget ?? 200}
          connected={status.connected}
          archived={Boolean(domain.archivedAt)}
        />
        {link && <SearchConsoleStatus link={link} status={status} />}
      </CardContent>
    </Card>
  )
}
