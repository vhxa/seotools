import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from './support/test'
import { ADMIN_STATE, WORK_DIR } from './support/env'

// Signed in once by the first spec: the sign-in endpoint is rate limited.
test.use({ storageState: ADMIN_STATE })

const directory = join(WORK_DIR, 'backups')
const files = () => (existsSync(directory) ? readdirSync(directory) : [])
const runQueuedBackup = () =>
  execFileSync('pnpm', ['exec', 'tsx', 'e2e/support/run-backups.ts'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: process.env,
    stdio: 'pipe',
  })

test('an administrator backs up the database, downloads the copy and deletes it', async ({
  page,
  playwright,
  baseURL,
}) => {
  await page.goto('/system')
  await page.getByRole('link', { name: 'Backups', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Backups', level: 1 })).toBeVisible()
  await expect(page.getByText('No backups yet.')).toBeVisible()

  const backUp = page.getByRole('button', { name: 'Back up now' })
  await backUp.click()
  // Nothing has run it yet, and the page says so. Whether it calls the worker stopped or about to
  // start depends on the heartbeats an earlier spec wrote.
  await expect(
    page.getByText(
      /Waiting for the worker to start the backup|The worker is not running, so the backup is waiting/,
    ),
  ).toBeVisible()
  // It cannot be asked for twice.
  await expect(backUp).toBeDisabled()
  expect(files()).toEqual([])

  runQueuedBackup()

  // The page refreshes by itself while a backup is queued.
  const row = page.locator('tr[data-backup="ok"]')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Verified')
  await expect(row).toContainText('Manually')
  await expect(backUp).toBeEnabled()
  const [name] = files()
  expect(name).toMatch(/^seotools-\d{8}-\d{6}\.db$/)
  const copy = join(directory, name!)
  expect(statSync(directory).mode & 0o777).toBe(0o700)
  expect(statSync(copy).mode & 0o777).toBe(0o600)

  const link = row.getByRole('link', { name: /^Download the backup of/ })
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
  expect(download.suggestedFilename()).toBe(name)
  const downloaded = readFileSync(await download.path())
  expect(downloaded.length).toBe(statSync(copy).size)
  expect(downloaded.equals(readFileSync(copy))).toBe(true)

  const address = (await link.getAttribute('href'))!
  const response = await page.request.get(address, { headers: { 'Accept-Encoding': 'gzip' } })
  expect(response.headers()).toMatchObject({
    'content-type': 'application/octet-stream',
    'content-disposition': `attachment; filename="${name}"`,
    'cache-control': 'no-store',
  })
  expect(response.headers()['content-encoding']).toBeUndefined()
  expect((await response.body()).length).toBe(statSync(copy).size)

  // Without a session there is only the way to sign in.
  const stranger = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  })
  const refused = await stranger.get(address, { maxRedirects: 0 })
  expect(refused.status()).toBe(307)
  expect(refused.headers()['location']).toContain('/login')
  await stranger.dispose()

  await row.getByRole('button', { name: /^Delete the backup of/ }).click()
  await expect(page.getByRole('dialog')).toContainText('This cannot be undone.')
  await page.getByRole('button', { name: 'Delete backup' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('No backups yet.')).toBeVisible()
  expect(files()).toEqual([])
  expect((await page.request.get(address)).status()).toBe(404)
})

test('the backup schedule is saved, and saved again', async ({ page }) => {
  await page.goto('/system/backups')
  const frequency = page.getByRole('combobox', { name: 'Scheduled backups' })
  const keep = page.getByRole('slider', { name: 'Backups to keep' })
  await expect(frequency).toContainText('Every day')
  await expect(keep).toHaveAttribute('aria-valuenow', '3')

  await frequency.click()
  await page.getByRole('option', { name: 'Every week' }).click()
  await keep.press('End')
  const save = page.getByRole('button', { name: 'Save schedule' })
  await save.click()
  await expect(page.getByText('Schedule saved.', { exact: true })).toBeVisible()
  await page.reload()
  await expect(frequency).toContainText('Every week')
  await expect(keep).toHaveAttribute('aria-valuenow', '30')

  await frequency.click()
  await page.getByRole('option', { name: 'Off' }).click()
  await save.click()
  await expect(page.getByText('Schedule saved.', { exact: true })).toBeVisible()
  await save.click()
  await page.reload()
  await expect(frequency).toContainText('Off')
  await expect(keep).toHaveAttribute('aria-valuenow', '30')
})
