'use client'

import { CheckIcon, CopyIcon, Link2Icon } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { useActionState, useState, useTransition } from 'react'
import {
  createReportLinkAction,
  revokeReportLinkAction,
  type CreateReportLinkState,
} from '@/app/(protected)/domains/[host]/report-actions'
import { useCanEdit } from '@/components/domain-access'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

/** A shared link as the list shows it: never its token, which only its maker saw, once. */
export interface ReportLinkRow {
  id: string
  /** The start of its id: tells links apart, says nothing about the token. */
  label: string
  locale: 'en' | 'es'
  /** The order of its "Fix first" list. */
  issueOrder: 'importance' | 'pages' | 'clicks'
  createdBy: string | null
  createdAt: Date
  expiresAt: Date
  lastViewedAt: Date | null
  views: number
  status: 'active' | 'expired' | 'revoked'
}

const NATIVE_SELECT =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30'

/** The links that show this domain's report without an account: make one, see them, revoke one. */
export function ReportLinks({
  host,
  links,
  archived,
  order,
  clicksAvailable,
}: {
  host: string
  links: ReportLinkRow[]
  /** An archived domain gets no new link; its links can still be revoked. */
  archived: boolean
  /** The order the report shows now: what a new link starts with. */
  order: 'importance' | 'pages' | 'clicks'
  /** Whether the domain has Search Console figures to order by. */
  clicksAvailable: boolean
}) {
  const t = useTranslations('Report.share')
  const format = useFormatter()
  const canEdit = useCanEdit()
  const [creating, setCreating] = useState(false)
  // A new form each time the dialog opens, so a link shown once is not shown again.
  const [attempt, setAttempt] = useState(0)
  if (!canEdit) return null
  const date = (value: Date | null) =>
    value ? format.dateTime(value, { dateStyle: 'medium', timeStyle: 'short' }) : t('never')

  return (
    <section aria-labelledby="report-links" className="grid gap-3 print:hidden">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h2 id="report-links" className="text-base font-medium">
            {t('title')}
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t(archived ? 'archived' : 'description')}
          </p>
        </div>
        {!archived && (
          <Button
            variant="outline"
            onClick={() => {
              setAttempt((value) => value + 1)
              setCreating(true)
            }}
          >
            <Link2Icon />
            {t('create')}
          </Button>
        )}
      </div>
      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <Card className="gap-0 border py-0">
          <CardContent className="px-0 [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead>{t('columns.link')}</TableHead>
                  <TableHead>{t('columns.created')}</TableHead>
                  <TableHead>{t('columns.expires')}</TableHead>
                  <TableHead className="text-right">{t('columns.views')}</TableHead>
                  <TableHead>{t('columns.status')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {links.map((link) => (
                  <TableRow key={link.id}>
                    <TableCell>
                      <span className="font-mono">{link.label}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t('linkDetails', {
                          language: t(`locales.${link.locale}`),
                          order: t(`orders.${link.issueOrder}`),
                        })}
                      </span>
                    </TableCell>
                    <TableCell>
                      {date(link.createdAt)}
                      <span className="block text-xs text-muted-foreground">
                        {link.createdBy ? t('by', { name: link.createdBy }) : t('byDeleted')}
                      </span>
                    </TableCell>
                    <TableCell>{date(link.expiresAt)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {format.number(link.views)}
                      <span className="block text-xs text-muted-foreground">
                        {t('lastViewed', { date: date(link.lastViewedAt) })}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge variant={link.status === 'active' ? 'default' : 'secondary'}>
                        {t(`status.${link.status}`)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {link.status === 'active' && <RevokeButton host={host} link={link} />}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Dialog open={creating && !archived} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-lg">
          <CreateLinkForm
            key={attempt}
            host={host}
            order={order}
            clicksAvailable={clicksAvailable}
            onDone={() => setCreating(false)}
          />
        </DialogContent>
      </Dialog>
    </section>
  )
}

function CreateLinkForm({
  host,
  order,
  clicksAvailable,
  onDone,
}: {
  host: string
  order: 'importance' | 'pages' | 'clicks'
  clicksAvailable: boolean
  onDone: () => void
}) {
  const t = useTranslations('Report.share')
  const [state, action, pending] = useActionState<CreateReportLinkState, FormData>(
    createReportLinkAction.bind(null, host),
    {},
  )
  const [copied, setCopied] = useState(false)
  const url = state.path ? `${window.location.origin}${state.path}` : null

  if (url) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t('createdTitle')}</DialogTitle>
          <DialogDescription>{t('createdDescription')}</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            readOnly
            value={url}
            aria-label={t('url')}
            className="font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
            data-testid="report-link-url"
          />
          <Button
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(url)
              setCopied(true)
            }}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? t('copied') : t('copy')}
          </Button>
        </div>
        <DialogFooter>
          <Button onClick={onDone}>{t('done')}</Button>
        </DialogFooter>
      </>
    )
  }

  return (
    <form action={action} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{t('createTitle')}</DialogTitle>
        <DialogDescription>{t('createDescription')}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="report-link-days">{t('expiry')}</Label>
          <select id="report-link-days" name="days" defaultValue="30" className={NATIVE_SELECT}>
            {[7, 30, 90].map((days) => (
              <option key={days} value={days}>
                {t('days', { count: days })}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="report-link-locale">{t('language')}</Label>
          <select id="report-link-locale" name="locale" defaultValue="en" className={NATIVE_SELECT}>
            {(['en', 'es'] as const).map((locale) => (
              <option key={locale} value={locale}>
                {t(`locales.${locale}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="report-link-order">{t('order')}</Label>
        <select id="report-link-order" name="order" defaultValue={order} className={NATIVE_SELECT}>
          {(['importance', 'pages', 'clicks'] as const)
            .filter((value) => value !== 'clicks' || clicksAvailable)
            .map((value) => (
              <option key={value} value={value}>
                {t(`orders.${value}`)}
              </option>
            ))}
        </select>
      </div>
      <p className="text-sm text-muted-foreground">{t('reveals')}</p>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={pending}>
          {t('submit')}
        </Button>
      </DialogFooter>
    </form>
  )
}

function RevokeButton({ host, link }: { host: string; link: ReportLinkRow }) {
  const t = useTranslations('Report.share')
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <Button variant="ghost" size="sm" disabled={pending} onClick={() => setOpen(true)}>
        {t('revoke')}
      </Button>
      {error && (
        <span role="alert" className="block text-xs text-destructive">
          {error}
        </span>
      )}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('revokeTitle', { label: link.label })}</AlertDialogTitle>
            <AlertDialogDescription>{t('revokeDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                startTransition(async () => {
                  const result = await revokeReportLinkAction(host, link.id)
                  setError(result.error ?? null)
                })
              }
            >
              {t('revokeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
