import { crawlUrlHash } from '@seotools/core'
import { createDatabase, inviteUser, redeemUserToken } from '@seotools/db'
import { expect, test } from './support/test'
import { ADMIN_STATE, DATABASE_URL, HOST, OTHER_HOST } from './support/env'
import { signIn } from './support/helpers'

const domain = `/domains/${HOST}`
test.use({ storageState: ADMIN_STATE })

test('shows final Search Console data, crawl checks and the URL drawer', async ({ page }) => {
  await page.goto(`${domain}/search-console`)
  await expect(page.getByRole('heading', { name: 'Google Search Console', level: 1 })).toBeVisible()
  await expect(page.getByText('28 days to 2026-03-19', { exact: false })).toBeVisible()
  await expect(
    page.getByRole('heading', {
      name: `Whole property sc-domain:${HOST} · includes other subdomains`,
      level: 2,
    }),
  ).toBeVisible()
  await expect(
    page.getByText('leave out page rows from other hosts (2). The totals and the daily chart', {
      exact: false,
    }),
  ).toBeVisible()
  await expect(page.locator('#risk').getByText('Redirect')).toBeVisible()
  await expect(
    page.locator('#canonical').getByText(`Google selected https://${HOST}/`),
  ).toBeVisible()
  await expect(
    page.locator('#not-indexed').getByText('Discovered - currently not indexed'),
  ).toBeVisible()
  await expect(page.locator('#missing').getByText('Not found in this crawl')).toBeVisible()
  await expect(page.locator('#orphan').getByRole('link', { name: '/orphan-search' })).toBeVisible()
  await page.locator('#canonical').getByRole('link', { name: '/about' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Google Search Console' })).toBeVisible()
  await expect(dialog.getByText('Submitted and indexed')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/urls\\?url=${crawlUrlHash(`https://${HOST}/about`)}`))
  await page.goto(`/domains/${OTHER_HOST}/search-console`)
  await expect(page.getByText('No property linked', { exact: true })).toBeVisible()
})

test('an editor can configure Search Console but cannot call the admin callback', async ({
  browser,
}) => {
  const editor = {
    name: 'Ed Search',
    email: 'ed-search@acme.test',
    password: 'a-long-editor-password',
  }
  const db = await createDatabase({ url: DATABASE_URL, dialect: 'sqlite' })
  try {
    const grant = await db.domains.findByHost(HOST)
    if (!grant) throw new Error('the seed domain is missing')
    const invite = await inviteUser(db, {
      name: editor.name,
      email: editor.email,
      role: 'member',
      grants: [{ role: 'editor', domainId: grant.id, companyId: null }],
    })
    if (
      !invite.ok ||
      !(await redeemUserToken(db, { token: invite.token, password: editor.password }))
    ) {
      throw new Error('could not create fixture editor')
    }
  } finally {
    await db.close()
  }
  const context = await browser.newContext({ storageState: undefined })
  try {
    const page = await context.newPage()
    await signIn(page, editor)
    await page.goto(`${domain}/settings/search-console`)
    await expect(page.getByLabel('Search Console property')).toHaveValue(`sc-domain:${HOST}`)
    await expect(page.getByLabel('Search Console property')).toBeEnabled()
    await expect(page.getByRole('slider')).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Load eligible properties' })).toBeVisible()
    const saveButton = page.getByRole('button', { name: 'Save Search Console settings' })
    await expect(saveButton).toBeVisible()

    // A budget change says it was saved, and the form keeps the saved budget.
    const slider = page.getByRole('slider')
    await expect(slider).toHaveValue('200')
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(slider).toHaveValue('201')
    await saveButton.click()
    await expect(page.getByText('Search Console settings saved.', { exact: true })).toBeVisible()
    await expect(slider).toHaveValue('201')

    // Another editor saves a budget meanwhile: this form's save changes nothing and says so, and
    // the form shows the current settings.
    const other = await createDatabase({ url: DATABASE_URL, dialect: 'sqlite' })
    try {
      const seeded = await other.domains.findByHost(HOST)
      if (!seeded) throw new Error('the seed domain is missing')
      expect(await other.searchConsole.setBudget(seeded.id, `sc-domain:${HOST}`, 150)).toBe('saved')
    } finally {
      await other.close()
    }
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(slider).toHaveValue('202')
    await saveButton.click()
    await expect(
      page.getByText('Nothing was saved: the Search Console settings changed meanwhile.', {
        exact: false,
      }),
    ).toBeVisible()
    await expect(slider).toHaveValue('150')

    const denied = await page.request.get(
      '/api/integrations/google/callback?state=unknown&code=fixture',
      { maxRedirects: 0 },
    )
    expect(denied.status()).toBe(307)
    expect(denied.headers().location).toBe('/no-access')
  } finally {
    await context.close()
  }
})
