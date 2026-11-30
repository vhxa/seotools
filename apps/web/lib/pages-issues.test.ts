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
