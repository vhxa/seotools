import { PAGE_ISSUE_IDS } from '@seotools/core/crawl/issues'
import { describe, expect, it } from 'vitest'
import {
  orderIssueCounts,
  parseIssueOrder,
  rankIssueCounts,
  sharedIncomparable,
  summariseIssues,
  zeroFindingState,
} from './pages-issues'

describe('rankIssueCounts', () => {
  it('puts the most important first, then the worst type, then the most widespread', () => {
    expect(
      rankIssueCounts([
        { issue: 'title-too-long', pages: 40 },
        { issue: 'no-response', pages: 2 },
        { issue: 'nofollow', pages: 90 },
        { issue: 'noindex', pages: 1 },
        { issue: 'title-too-short', pages: 50 },
      ]).map((row) => row.issue),
    ).toEqual(['no-response', 'noindex', 'nofollow', 'title-too-short', 'title-too-long'])
  })

  it('breaks ties by id so the order does not change between renders', () => {
    expect(
      rankIssueCounts([
        { issue: 'title-too-short', pages: 5 },
        { issue: 'title-too-long', pages: 5 },
      ]).map((row) => row.issue),
    ).toEqual(['title-too-long', 'title-too-short'])
  })

  it('ignores issues the code does not define any more', () => {
    expect(
      rankIssueCounts([
        { issue: 'retired-check', pages: 9 },
        { issue: 'no-response', pages: 1 },
      ]),
    ).toEqual([{ issue: 'no-response', pages: 1 }])
  })
})

describe('orderIssueCounts', () => {
  const counts = [
    { issue: 'title-too-long', pages: 40 },
    { issue: 'no-response', pages: 2 },
    { issue: 'nofollow', pages: 90 },
    { issue: 'noindex', pages: 2 },
    { issue: 'title-too-short', pages: 40 },
    { issue: 'retired-check', pages: 500 },
  ]

  it('orders by importance exactly as the Issues page always did', () => {
    expect(orderIssueCounts(counts, 'importance')).toEqual(rankIssueCounts(counts))
  })

  it('orders by pages affected, then importance and type, then id', () => {
    expect(orderIssueCounts(counts, 'pages').map((row) => row.issue)).toEqual([
      'nofollow',
      // 40 each, both low-importance opportunities of the same type: the id decides.
      'title-too-long',
      'title-too-short',
      // 2 each: the more important first.
      'no-response',
      'noindex',
    ])
  })

  it('gives the same order whatever order the counts come in', () => {
    for (const order of ['importance', 'pages'] as const) {
      const once = orderIssueCounts(counts, order)
      expect(orderIssueCounts([...counts].reverse(), order)).toEqual(once)
      expect(
        orderIssueCounts(
          [2, 5, 0, 4, 1, 3].map((i) => counts[i]!),
          order,
        ),
      ).toEqual(once)
    }
  })

  it('keeps each row as given, with its own fields', () => {
    const rows = orderIssueCounts([{ issue: 'noindex', pages: 3, secondary: 4 }], 'pages')
    expect(rows).toEqual([{ issue: 'noindex', pages: 3, secondary: 4 }])
  })

  it('reads anything but a known order as the default', () => {
    expect(parseIssueOrder('pages')).toBe('pages')
    expect(parseIssueOrder('importance')).toBe('importance')
    for (const value of [undefined, '', 'clicks', 'PAGES', ['pages']]) {
      expect(parseIssueOrder(value)).toBe('importance')
    }
  })

  it('orders by clicks only with Search Console traffic to order by', () => {
    expect(parseIssueOrder('clicks', { clicks: true })).toBe('clicks')
    expect(parseIssueOrder('clicks', { clicks: false })).toBe('importance')
  })

  it('orders by clicks of the affected URLs, then importance and type, then pages, then id', () => {
    const traffic = new Map([
      ['title-too-short', { clicks: 50, covered: 1 }],
      ['nofollow', { clicks: 50, covered: 3 }],
      ['title-too-long', { clicks: 7, covered: 1 }],
      // Not measured: none of its URLs is covered. It goes after every measured issue, never
      // as if it had 0 clicks, whatever its (zero) figures say.
      ['no-response', { clicks: 0, covered: 0 }],
      // Clicks of an issue the counts do not have change nothing.
      ['retired-check', { clicks: 999, covered: 1 }],
    ])
    expect(orderIssueCounts(counts, 'clicks', traffic).map((row) => row.issue)).toEqual([
      // 50 each: the more important first.
      'nofollow',
      'title-too-short',
      'title-too-long',
      // Not measured (absent or nothing covered): by importance, then pages.
      'no-response',
      'noindex',
    ])
    // A measured issue with 0 clicks goes before one that is not measured at all.
    expect(
      orderIssueCounts(
        counts,
        'clicks',
        new Map([
          ['title-too-long', { clicks: 0, covered: 2 }],
          ['no-response', { clicks: 0, covered: 0 }],
        ]),
      ).map((row) => row.issue)[0],
    ).toBe('title-too-long')
    // Without traffic every issue has none: the importance order.
    expect(orderIssueCounts(counts, 'clicks').map((row) => row.issue)).toEqual(
      orderIssueCounts(counts, 'importance').map((row) => row.issue),
    )
    // Deterministic whatever order the counts come in.
    expect(orderIssueCounts([...counts].reverse(), 'clicks', traffic)).toEqual(
      orderIssueCounts(counts, 'clicks', traffic),
    )
  })
})

describe('summariseIssues', () => {
  const summary = summariseIssues(
    [
      { issue: 'title-too-long', pages: 40 },
      { issue: 'title-missing', pages: 2 },
      { issue: 'canonical-missing', pages: 7 },
      { issue: 'noindex', pages: 3 },
      { issue: 'retired-check', pages: 9 },
    ],
    [
      // Fewer URLs than rows: one URL can have several issues of a category.
      { category: 'title', pages: 41 },
      { category: 'canonicals', pages: 7 },
      { category: 'directives', pages: 3 },
    ],
  )
  const category = (id: string) =>
    summary.flatMap((group) => group.categories).find((row) => row.id === id)

  it('lists every issue, in order, even if nothing has it', () => {
    const listed = summary.flatMap((group) =>
      group.categories.flatMap((row) => row.issues.map((issue) => issue.issue)),
    )
    expect([...listed].sort()).toEqual([...PAGE_ISSUE_IDS].sort())
    expect(category('title')?.issues.slice(0, 2)).toEqual([
      { issue: 'title-missing', pages: 2 },
      { issue: 'title-outside-head', pages: 0 },
    ])
  })

  it('counts the URLs of a category, not the sum of its rows', () => {
    expect(category('title')?.total).toBe(41)
    expect(category('canonicals')?.total).toBe(7)
    expect(category('html')?.total).toBe(0)
  })

  it('takes the colour of a category from the worst type it actually found', () => {
    expect(category('directives')?.worst).toBe('issue')
    expect(category('title')?.worst).toBe('warning')
    // Canonicals has issues in the catalog, but only a warning was found.
    expect(category('canonicals')?.worst).toBe('warning')
    expect(category('html')?.worst).toBeNull()
  })
})

describe('zeroFindingState', () => {
  it('does not interpret absent indexing evidence as a passed check', () => {
    expect(zeroFindingState('indexed-not-in-sitemap')).toBe('unavailable')
  })
  it('does not claim exhaustive applicability from a zero count', () => {
    for (const issue of PAGE_ISSUE_IDS.filter((id) => id !== 'indexed-not-in-sitemap')) {
      expect(zeroFindingState(issue)).toBe('noFindings')
    }
  })
})

describe('sharedIncomparable', () => {
  it('is the one reason every row shares when none can be compared', () => {
    expect(sharedIncomparable([['a'], ['a'], ['a']])).toEqual(['a'])
    expect(sharedIncomparable([[], []])).toEqual([])
  })

  it('leaves the labels on the rows when only some cannot be compared', () => {
    expect(sharedIncomparable([['a'], null, ['a']])).toBeNull()
  })

  it('never merges rows with different reasons', () => {
    expect(sharedIncomparable([['a'], ['b']])).toBeNull()
    expect(sharedIncomparable([['a'], ['a', 'b']])).toBeNull()
  })

  it('has nothing to say without rows', () => {
    expect(sharedIncomparable([])).toBeNull()
  })
})
