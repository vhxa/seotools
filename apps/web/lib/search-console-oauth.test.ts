import { beforeEach, expect, it, vi } from 'vitest'

const { requireAdmin, callback } = vi.hoisted(() => ({ requireAdmin: vi.fn(), callback: vi.fn() }))
vi.mock('@/lib/session', () => ({ requireAdmin }))
vi.mock('@/lib/env', () => ({ getEnv: () => ({ BETTER_AUTH_URL: 'https://tools.example.test' }) }))
vi.mock('@/lib/search-console', () => ({
  searchConsoleSettings: () => ({ callback }),
  googleCallbackUri: () => 'https://tools.example.test/api/integrations/google/callback',
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { GET } from '@/app/api/integrations/google/callback/route'

const request = new Request(
  'https://tools.example.test/api/integrations/google/callback?state=test&code=fixture',
)
beforeEach(() => {
  requireAdmin.mockReset()
  callback.mockReset()
})

it.each(['anonymous', 'member'])(
  'never exchanges a code when the %s request fails authorization',
  async (role) => {
    requireAdmin.mockRejectedValue(new Error(role === 'member' ? '/no-access' : '/login'))
    await expect(GET(request)).rejects.toThrow(role === 'member' ? '/no-access' : '/login')
    expect(callback).not.toHaveBeenCalled()
  },
)

it('binds exchange to the administrator’s session, then redirects without the code', async () => {
  requireAdmin.mockResolvedValue({ session: { id: 'session' }, user: { id: 'admin' } })
  callback.mockResolvedValue('connected')
  const response = await GET(request)
  expect(requireAdmin).toHaveBeenCalledWith('no-access')
  expect(callback).toHaveBeenCalledWith(
    new URLSearchParams('state=test&code=fixture'),
    'https://tools.example.test/api/integrations/google/callback',
    'session',
    'admin',
  )
  expect(response.headers.get('Location')).toBe(
    'https://tools.example.test/system/integrations?google=connected',
  )
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
})
