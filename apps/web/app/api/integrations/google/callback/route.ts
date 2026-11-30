import { revalidatePath } from 'next/cache'
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { googleCallbackUri, searchConsoleSettings } from '@/lib/search-console'
import { requireAdmin } from '@/lib/session'

export async function GET(request: Request) {
  const session = await requireAdmin('no-access')
  const result = await (
    await searchConsoleSettings()
  ).callback(
    new URL(request.url).searchParams,
    googleCallbackUri(),
    session.session.id,
    session.user.id,
  )
  revalidatePath('/system/integrations')
  const target = new URL('/system/integrations', getEnv().BETTER_AUTH_URL)
  target.searchParams.set('google', result)
  const response = NextResponse.redirect(target)
  response.headers.set('Referrer-Policy', 'no-referrer')
  response.headers.set('Cache-Control', 'no-store')
  return response
}
