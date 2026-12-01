import { crawlUrlHash, normalizeCrawlUrl, stripIgnoredParameters } from './crawl/url'

/** Google dates are calendar dates in Pacific time. Arithmetic on the date alone uses UTC. */
export function googleDay(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const part = (type: 'year' | 'month' | 'day') => parts.find((value) => value.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function googleDayOffset(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function googleMonthOffset(day: string, months: number) {
  const date = new Date(`${day}T00:00:00Z`)
  const dayOfMonth = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + months)
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(dayOfMonth, end))
  return date.toISOString().slice(0, 10)
}

/** The crawler's internal identity, including only the parameters that specific crawl ignored. */
export function searchConsoleCrawlUrl(url: string, host: string, ignored: readonly string[]) {
  const normalized = normalizeCrawlUrl(url)
  return normalized === null ? null : stripIgnoredParameters(normalized, ignored, host)
}

/** Bounded lookup for a drawer. Exact equality with the crawl identity is still tested after. */
export function searchConsoleBaseHash(url: string) {
  const normalized = normalizeCrawlUrl(url)
  return normalized === null ? null : crawlUrlHash(normalized.split('?')[0]!)
}
