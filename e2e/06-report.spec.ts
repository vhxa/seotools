import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { createDatabase } from '@seotools/db'
import { publishSearchConsoleSnapshot } from '@seotools/db/test'
import { ADMIN, ADMIN_STATE, DATABASE_URL, HOST, VIEWER, VIEWER_STATE } from './support/env'

const domain = `/domains/${HOST}`
/** Opt-in: a folder to save screenshots of what this spec looks at (`E2E_SCREENS=<dir>`). */
const SCREENS = process.env.E2E_SCREENS

async function screen(page: Page, name: string) {
  if (!SCREENS) return
  mkdirSync(SCREENS, { recursive: true })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: join(SCREENS, `${name}-${width}.png`), fullPage: true })
  }
  await page.setViewportSize({ width: 1280, height: 720 })
}

/** What a shared report must never show: the app, its people or the company. */
async function expectNothingOfTheApp(html: string) {
  expect(html).not.toContain(ADMIN.name)
  expect(html).not.toContain(ADMIN.email)
  expect(html).not.toContain(VIEWER.name)
  expect(html).not.toContain('Acme')
  // None of the app's copy is sent along (the client message catalogs).
  expect(html).not.toContain('Sign out')
  expect(html).not.toContain('Cerrar sesión')
  expect(html).not.toMatch(/href="\/(domains|system|account|login)/)
  expect(html).not.toContain('data-slot="sidebar"')
}

test.describe('the report, as an editor', () => {
  test.use({ storageState: ADMIN_STATE })

  test('the Issues page orders by pages affected on request, keeping importance by default', async ({
    page,
  }) => {
    await page.goto(`${domain}/issues`)
    const order = page.getByLabel('Order')
    await expect(order).toHaveValue('importance')
    await expect(page.getByRole('region', { name: /^High importance/ })).toBeVisible()
    await order.selectOption('pages')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page).toHaveURL(/order=pages/)
    const byPages = page.getByRole('region', { name: 'By pages affected' })
    await expect(byPages).toBeVisible()
    await expect(page.getByRole('region', { name: /^High importance/ })).toHaveCount(0)
    await expect(byPages.getByRole('link').first()).toBeVisible()
    await screen(page, 'issues-order')

    // The seed has a complete Search Console snapshot: the clicks order and figures appear.
    await page.getByLabel('Order').selectOption('clicks')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page).toHaveURL(/order=clicks/)
    const byClicks = page.getByRole('region', { name: 'By Search Console clicks' })
    await expect(byClicks).toBeVisible()
    await expect(
      page.getByText('Clicks and impressions from Google Search Console', { exact: false }),
    ).toBeVisible()
    await expect(byClicks.getByText(/\d+ clicks? · \d+ impressions?/).first()).toBeVisible()
    await screen(page, 'issues-clicks')
  })

  test('shows the latest full crawl, prints without the app around it', async ({ page }) => {
    await page.goto(domain)
    await page.locator('[data-slot=sidebar]').getByRole('link', { name: 'Report' }).click()
    await expect(page).toHaveURL(`${domain}/report`)
    await expect(page.getByRole('heading', { name: `SEO report: ${HOST}`, level: 1 })).toBeVisible()
    const summary = page.getByRole('region', { name: 'Summary' })
    await expect(summary.getByText('Pages crawled')).toBeVisible()
    // Its list waits for the analysis to follow the rule an earlier spec saved (no worker runs).
    await expect(page.getByRole('region', { name: 'Fix first' })).toBeVisible()
    await expect(page.getByRole('region', { name: /^Changes since/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible()
    // Search Console: the domain's own pages and, in the app, the whole property labelled as such.
    const google = page.getByRole('region', { name: 'Google Search Console' })
    await expect(google.getByText(`Pages of ${HOST}`, { exact: true })).toBeVisible()
    await expect(
      google.getByText(`Whole property sc-domain:${HOST} · includes other subdomains`),
    ).toBeVisible()
    await screen(page, 'report')

    await page.emulateMedia({ media: 'print', colorScheme: 'dark' })
    await expect(page.locator('[data-slot=sidebar]').first()).toBeHidden()
    await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden()
    await expect(page.getByRole('region', { name: 'Shared links' })).toBeHidden()
    // Light even when the screen is dark.
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    expect(background).toMatch(/rgb\(255, 255, 255\)|oklch\(1 0 0\)/)
    if (SCREENS) {
      await page.setViewportSize({ width: 794, height: 1123 })
      await page.screenshot({ path: join(SCREENS, 'report-print.png'), fullPage: true })
    }
    const pdf = await page.pdf({ format: 'A4', printBackground: true })
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
    if (SCREENS) {
      const { writeFileSync } = await import('node:fs')
      writeFileSync(join(SCREENS, 'report.pdf'), pdf)
    }
    await page.emulateMedia({ media: 'screen', colorScheme: 'light' })
  })

  test('shares a link that works without an account until it is revoked', async ({
    page,
    browser,
  }) => {
    await page.goto(`${domain}/report`)
    const links = page.getByRole('region', { name: 'Shared links' })
    await links.getByRole('button', { name: 'Create link' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Expires after').selectOption('7')
    await dialog.getByLabel('Language').selectOption('es')
    await screen(page, 'share-dialog')
    await dialog.getByRole('button', { name: 'Create link' }).click()
    const field = dialog.getByLabel('Report link')
    await expect(field).toHaveValue(/\/r\/[A-Za-z0-9_-]{43}$/)
    const url = await field.inputValue()
    await screen(page, 'share-created')
    // Printed while the dialog shows the link: the paper has the report, never the link.
    await page.emulateMedia({ media: 'print' })
    await expect(field).toBeHidden()
    await expect(dialog).toBeHidden()
    // The modal leaves the page aria-hidden, so it is found by its markup, not its role.
    await expect(page.locator('h1', { hasText: `SEO report: ${HOST}` })).toBeVisible()
    await page.emulateMedia({ media: 'screen' })
    await expect(field).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    // The list never shows the link again, only a label.
    const row = links.getByRole('row').nth(1)
    await expect(row).toContainText('Active')
    await expect(row).toContainText('Spanish')
    await expect(row).toContainText(`by ${ADMIN.name}`)
    expect(await links.innerHTML()).not.toContain(url.split('/r/')[1]!)
    await screen(page, 'share-list')

    // Someone without an account opens it.
    const visitor = await browser.newContext({ storageState: undefined, locale: 'en-US' })
    const shared = await visitor.newPage()
    const response = await shared.goto(url)
    expect(response?.status()).toBe(200)
    const headers = await response!.allHeaders()
    expect(headers['x-robots-tag']).toBe('noindex, nofollow, noarchive')
    expect(headers['referrer-policy']).toBe('no-referrer')
    expect(headers['cache-control']).toContain('private')
    expect(headers['cache-control']).toContain('no-store')
    expect(headers['content-security-policy']).toMatch(/'nonce-[^']+'/)
    expect(headers['x-frame-options']).toBe('DENY')
    await expect(shared).toHaveURL(url)
    // In the link's language, whatever the browser's.
    await expect(
      shared.getByRole('heading', { name: `Informe SEO: ${HOST}`, level: 1 }),
    ).toBeVisible()
    await expect(shared.getByRole('region', { name: 'Corregir primero' })).toBeVisible()
    // The domain's own pages in Search Console; never the property or its totals.
    await expect(
      shared
        .getByRole('region', { name: 'Google Search Console' })
        .getByText(`Páginas de ${HOST}`, { exact: true }),
    ).toBeVisible()
    expect(await shared.content()).not.toContain('sc-domain')
    expect(await shared.content()).not.toContain('Toda la propiedad')
    await expect(shared.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
    await expect(shared.locator('meta[name="robots"]')).toHaveAttribute('content', /nofollow/)
    await expect(shared.getByRole('link')).toHaveCount(0)
    await expectNothingOfTheApp(await shared.content())
    await screen(shared, 'public-es')

    // The view was counted.
    await page.reload()
    await expect(links.getByRole('row').nth(1)).not.toContainText('last: Never')

    // Revoked: the same page as any link that does not work.
    await links.getByRole('row').nth(1).getByRole('button', { name: 'Revoke' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
    await expect(links.getByRole('row').nth(1)).toContainText('Revoked')
    const revoked = await shared.goto(url)
    expect(revoked?.status()).toBe(404)
    expect((await revoked!.allHeaders())['x-robots-tag']).toBe('noindex, nofollow, noarchive')
    await expect(
      shared.getByRole('heading', { name: 'This report link is no longer available' }),
    ).toBeVisible()
    const revokedText = await shared.locator('main').innerText()
    await expectNothingOfTheApp(await shared.content())
    expect(await shared.content()).not.toContain(HOST)
    await screen(shared, 'unavailable')

    const unknown = await shared.goto(`/r/${'A'.repeat(43)}`)
    expect(unknown?.status()).toBe(404)
    expect(await shared.locator('main').innerText()).toBe(revokedText)
    // Only `/r/<token>` is public: anything else under it asks to sign in.
    await shared.goto('/r/a/b')
    await expect(shared).toHaveURL(/\/login/)
    await shared.goto('/r')
    await expect(shared).toHaveURL(/\/login/)
    const malformed = await shared.goto('/r/not-a-token')
    expect(malformed?.status()).toBe(404)
    expect(await shared.locator('main').innerText()).toBe(revokedText)
    // A token that cannot be percent-decoded: the same page and headers, never a bare 500.
    for (const path of ['/r/%', '/r/%zz']) {
      const bad = await shared.goto(path)
      expect(bad?.status(), path).toBe(404)
      const badHeaders = await bad!.allHeaders()
      expect(badHeaders['x-robots-tag'], path).toBe('noindex, nofollow, noarchive')
      expect(badHeaders['referrer-policy'], path).toBe('no-referrer')
      expect(badHeaders['cache-control'], path).toContain('no-store')
      expect(badHeaders['content-security-policy'], path).toMatch(/'nonce-[^']+'/)
      expect(await shared.locator('main').innerText()).toBe(revokedText)
    }
    await visitor.close()
  })

  test('an English link reads in English', async ({ page, browser }) => {
    await page.goto(`${domain}/report`)
    await page.getByRole('button', { name: 'Create link' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Language').selectOption('en')
    await dialog.getByRole('button', { name: 'Create link' }).click()
    const url = await dialog.getByLabel('Report link').inputValue()
    const visitor = await browser.newContext({ storageState: undefined, locale: 'es-ES' })
    const shared = await visitor.newPage()
    await shared.goto(url)
    await expect(
      shared.getByRole('heading', { name: `SEO report: ${HOST}`, level: 1 }),
    ).toBeVisible()
    await screen(shared, 'public-en')
    await visitor.close()
  })
})

test.describe('the report, as a viewer', () => {
  test.use({ storageState: VIEWER_STATE })

  test('reads and prints it, and is offered no link to share', async ({ page }) => {
    await page.goto(`${domain}/report`)
    await expect(page.getByRole('heading', { name: `SEO report: ${HOST}`, level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create link' })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Shared links' })).toHaveCount(0)
    await screen(page, 'report-viewer')
  })
})

test.describe('Search Console figures with a URL-prefix property', () => {
  test.use({ storageState: ADMIN_STATE })

  // Last in the file: it relinks the seed domain to a property that covers only `/products/`.
  test('an issue none of whose URLs the property covers is not measured, never 0', async ({
    page,
  }) => {
    const db = await createDatabase({ url: DATABASE_URL, dialect: 'sqlite' })
    try {
      const domainRow = await db.domains.findByHost(HOST)
      if (!domainRow) throw new Error('the seed domain is missing')
      await publishSearchConsoleSnapshot(
        db,
        domainRow.id,
        [{ url: `https://${HOST}/products/widget`, clicks: 3, impressions: 30 }],
        { id: 'e2e-prefix', property: `https://${HOST}/products/` },
      )
    } finally {
      await db.close()
    }
    await page.goto(`${domain}/issues?order=clicks`)
    const byClicks = page.getByRole('region', { name: 'By Search Console clicks' })
    await expect(byClicks).toBeVisible()
    // `/missing` (client error 4xx) is outside `/products/`: not measured.
    await expect(byClicks.getByText('Not measured by Search Console').first()).toBeVisible()
    expect(await byClicks.textContent()).toMatch(/Not measured by Search Console/)
    await expect(
      page.getByText(`the sum over the pages of ${HOST} that Search Console covers`, {
        exact: false,
      }),
    ).toBeVisible()
    // Measured issues come first: the first row is not the unmeasured one.
    const rows = byClicks.getByRole('listitem')
    await expect(rows.first()).not.toContainText('Not measured by Search Console')
    await screen(page, 'issues-prefix')
  })
})
