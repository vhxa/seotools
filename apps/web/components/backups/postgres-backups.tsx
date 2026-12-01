import { BACKUP_GUIDE_URL } from '@seotools/core'
import { getTranslations } from 'next-intl/server'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'

/** Examples with no address or password of this installation: the variable is the reader's. */
const DUMP = 'pg_dump -Fc --no-owner --file="seotools-$(date -u +%Y%m%d).dump" "$DATABASE_URL"'
const RESTORE = 'pg_restore --no-owner --exit-on-error --dbname="$NEW_DATABASE_URL" seotools.dump'

function Command({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs">
      <code>{children}</code>
    </pre>
  )
}

/** On PostgreSQL the database lives outside the app, and so do its backups. */
export async function PostgresBackups() {
  const t = await getTranslations('Backups.postgres')
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t('dumpTitle')}</CardTitle>
          <CardDescription>{t('dumpDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-4 text-sm">
          <Command>{DUMP}</Command>
          <p>{t('restore')}</p>
          <Command>{RESTORE}</Command>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('platformTitle')}</CardTitle>
          <CardDescription>{t('platformDescription')}</CardDescription>
        </CardHeader>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('keyTitle')}</CardTitle>
          <CardDescription>{t('keyDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          <a
            href={BACKUP_GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(buttonVariants({ variant: 'outline' }))}
          >
            {t('guide')}
          </a>
        </CardContent>
      </Card>
    </>
  )
}
