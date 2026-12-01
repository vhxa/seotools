import { cookies, headers } from 'next/headers'
import { getRequestConfig } from 'next-intl/server'
import { LOCALE_COOKIE, LOCALES, resolveRequestLocale, type Locale } from './locale'

/**
 * No locale in the URL: the language saved on the account (kept in a cookie, so there is no extra
 * database query) comes first, then the browser's `Accept-Language`. A server function given a
 * locale of its own (`getTranslations({ locale })`: a shared report, in the language of its link)
 * gets that one.
 */
export default getRequestConfig(async ({ locale: explicit }) => {
  const locale = (LOCALES as readonly string[]).includes(explicit ?? '')
    ? (explicit as Locale)
    : resolveRequestLocale(
        (await cookies()).get(LOCALE_COOKIE)?.value,
        (await headers()).get('accept-language'),
      )
  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
  }
})
