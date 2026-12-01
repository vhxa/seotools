import { getTranslations } from 'next-intl/server'
import { CopyValueButton } from '@/components/copy-value-button'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { googleCallbackUri, searchConsoleSettings } from '@/lib/search-console'
import {
  connectSearchConsoleAction,
  disconnectSearchConsoleAction,
  saveSearchConsoleClientAction,
} from './actions'

const results = [
  'connected',
  'invalid-state',
  'access-denied',
  'exchange-failed',
  'missing-refresh-token',
  'missing-scope',
  'invalid-response',
  'client-rejected',
  'invalid',
  'saved',
  'saved-revoke-failed',
  'conflict',
  'disconnected',
  'revoke-failed',
] as const

export async function SearchConsoleCard({ result }: { result?: string }) {
  const t = await getTranslations('SearchConsole')
  const message = results.find((key) => key === result)
  const status = await (await searchConsoleSettings()).status()
  const redirectUri = googleCallbackUri()
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>
          {t('adminDescription')}{' '}
          <a
            className="underline"
            href="https://github.com/vhxa/seotools/blob/main/docs/search-console.md"
          >
            {t('guide')}
          </a>
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm">
          {status.state === 'connected'
            ? t('connectedAs', { email: status.email ?? '' })
            : status.state === 'reconnect' || status.state === 'client-rejected'
              ? t(`states.${status.state}`)
              : status.unreadable
                ? t('unreadable')
                : status.clientId
                  ? t('states.not-connected')
                  : t('notConfigured')}
        </p>
        {message && (
          <p className="text-sm" role="status">
            {t(`oauth.${message}`)}
          </p>
        )}
        <div className="grid gap-2">
          <p id="gsc-redirect-label" className="text-sm font-medium">
            {t('redirectUri')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code
              aria-labelledby="gsc-redirect-label"
              className="min-w-0 flex-1 rounded-md border px-3 py-2 text-xs break-all"
            >
              {redirectUri}
            </code>
            <CopyValueButton value={redirectUri} label={t('copy')} copied={t('copied')} />
          </div>
        </div>
        <form action={saveSearchConsoleClientAction} className="grid gap-3">
          <div className="grid gap-2">
            <Label htmlFor="gsc-client">{t('clientId')}</Label>
            <Input
              key={status.clientId}
              id="gsc-client"
              name="clientId"
              defaultValue={status.clientId}
              maxLength={512}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="gsc-secret">{t('clientSecret')}</Label>
            <Input
              id="gsc-secret"
              name="clientSecret"
              type="password"
              autoComplete="new-password"
              maxLength={512}
              placeholder={status.clientId ? t('secretSaved') : undefined}
              required={!status.clientId}
            />
          </div>
          <Button className="justify-self-start" type="submit">
            {t('saveClient')}
          </Button>
        </form>
        {status.clientId && (
          <div className="flex flex-wrap gap-2">
            {status.state !== 'connected' && (
              <form action={connectSearchConsoleAction}>
                <Button type="submit">{t('connect')}</Button>
              </form>
            )}
            {status.email && (
              <form action={disconnectSearchConsoleAction}>
                <Button type="submit" variant="outline">
                  {t('disconnect')}
                </Button>
              </form>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
