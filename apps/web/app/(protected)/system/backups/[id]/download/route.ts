import { getTranslations } from 'next-intl/server'
import { backupDownload } from '@/lib/backup-download'
import { getBackupLocation } from '@/lib/backups'
import { getDb } from '@/lib/db'
import { requireAdmin } from '@/lib/session'

export const dynamic = 'force-dynamic'

/** The file of one backup. It holds every password hash and encrypted secret: administrators only. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireAdmin()
  const { id } = await params
  const response = await backupDownload(await getDb(), getBackupLocation(), id)
  if (response) return response
  const t = await getTranslations('Backups')
  return new Response(t('unavailable'), {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
