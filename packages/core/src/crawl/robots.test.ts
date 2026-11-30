import { describe, expect, it } from 'vitest'
import { isRobotsAllowed, matchesRobotsPattern, parseRobots, robotsAccess } from './robots'

describe('parseRobots', () => {
  it('groups consecutive user agents and their rules', () => {
    const { groups, sitemaps, issues } = parseRobots(
      [
        'User-agent: a',
        'USER-AGENT: b # comment',
        'Disallow: /private',
        'Allow: /private/ok',
        'Crawl-delay: 2.5',
        '',
        'User-agent: c',
        'Disallow:',
        'Sitemap: https://example.com/s.xml',
      ].join('\r\n'),
    )
    expect(groups).toEqual([
      {
        userAgents: ['a', 'b'],
        rules: [
          { type: 'disallow', path: '/private' },
          { type: 'allow', path: '/private/ok' },
        ],
        crawlDelay: 2.5,
      },
      { userAgents: ['c'], rules: [{ type: 'disallow', path: '' }], crawlDelay: null },
    ])
    expect(sitemaps).toEqual(['https://example.com/s.xml'])
    expect(issues).toEqual([])
  })

  it('starts a new group when a user agent follows rules, with no blank line needed', () => {
    const { groups } = parseRobots('User-agent: a\nDisallow: /x\nUser-agent: b\nDisallow: /y')
    expect(groups.map((group) => group.userAgents)).toEqual([['a'], ['b']])
  })

  it('ignores a byte order mark', () => {
    expect(parseRobots('\ufeffUser-agent: *').groups[0]?.userAgents).toEqual(['*'])
  })

  it('reports what is wrong, with its line', () => {
    const { issues } = parseRobots(
      [
        'Disallow: /orphan',
        'not a directive',
        'User-agent: *',
        'Noindex: /x',
        'Disalow: /typo',
        'Crawl-delay: soon',
        'Sitemap:',
        'Host: example.com',
        'Content-Signal: ai-train=no',
      ].join('\n'),
    )
    expect(issues.map(({ line, type }) => [line, type])).toEqual([
      [1, 'rule-outside-group'],
      [2, 'invalid-line'],
      [4, 'unsupported-directive'],
      [5, 'unknown-directive'],
      [6, 'invalid-line'],
      [7, 'invalid-line'],
    ])
  })
})

describe('matchesRobotsPattern', () => {
  it.each([
    ['/fish', '/fish', true],
    ['/fish', '/fish.html', true],
    ['/fish', '/Fish', false],
    ['/fish/', '/fish', false],
    ['/*.php', '/index.php', true],
    ['/*.php', '/a/b.php?x=1', true],
    ['/*.php$', '/a/b.php', true],
    ['/*.php$', '/a/b.php?x=1', false],
    ['/fish*', '/fish', true],
    ['/', '/anything', true],
    ['/a$', '/a', true],
    ['/a$', '/ab', false],
    ['/a*b*c', '/axxbyyc', true],
    ['/a*b*c', '/axxbyy', false],
  ])('%s against %s is %s', (pattern, path, expected) => {
    expect(matchesRobotsPattern(pattern, path)).toBe(expected)
  })

  it('does not blow up on a pattern made to backtrack', () => {
    const started = Date.now()
    expect(matchesRobotsPattern(`/${'*a'.repeat(5000)}b`, `/${'a'.repeat(5000)}`)).toBe(false)
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('isRobotsAllowed', () => {
  const robots = parseRobots(
    [
      'User-agent: *',
      'Disallow: /private',
      'Allow: /private/public',
      '',
      'User-agent: GoodBot',
      'Disallow:',
      '',
      'User-agent: Tie',
      'Disallow: /a',
      'Allow: /a',
    ].join('\n'),
  )

  it('applies the longest match', () => {
    expect(isRobotsAllowed(robots, 'Other', '/private/x')).toBe(false)
    expect(isRobotsAllowed(robots, 'Other', '/private/public/x')).toBe(true)
    expect(isRobotsAllowed(robots, 'Other', '/open')).toBe(true)
  })

  it('prefers the group naming the user agent, whatever its case, over `*`', () => {
    expect(isRobotsAllowed(robots, 'goodbot', '/private/x')).toBe(true)
  })

  it('lets `allow` win a tie', () => {
    expect(isRobotsAllowed(robots, 'Tie', '/a')).toBe(true)
  })

  it.each(['index.htm', 'index.html', 'index.html$'])(
    'uses the directory fallback for an Allow rule ending in %s',
    (index) => {
      const rules = parseRobots(`User-agent: *\nDisallow: /\nAllow: /café/${index}`)
      expect(isRobotsAllowed(rules, 'Googlebot', '/caf%C3%A9/')).toBe(true)
      expect(isRobotsAllowed(rules, 'Googlebot', '/caf%C3%A9/index.html')).toBe(true)
      expect(isRobotsAllowed(rules, 'Googlebot', '/caf%C3%A9/?page=2')).toBe(false)
      expect(isRobotsAllowed(rules, 'Googlebot', '/caf%C3%A9/other')).toBe(false)
    },
  )

  it('ranks the directory fallback by its own length and only uses it for Allow', () => {
    const stronger = parseRobots('User-agent: *\nDisallow: /café/*$\nAllow: /café/index.html')
    expect(isRobotsAllowed(stronger, 'Googlebot', '/caf%C3%A9/')).toBe(false)
    const disallow = parseRobots('User-agent: *\nDisallow: /café/index.html')
    expect(isRobotsAllowed(disallow, 'Googlebot', '/caf%C3%A9/')).toBe(true)
  })

  it('allows everything when no group applies', () => {
    expect(isRobotsAllowed(parseRobots('User-agent: a\nDisallow: /'), 'b', '/x')).toBe(true)
  })

  it('merges the groups that name the same user agent', () => {
    const merged = parseRobots('User-agent: a\nDisallow: /x\n\nUser-agent: a\nDisallow: /y')
    expect(isRobotsAllowed(merged, 'a', '/x')).toBe(false)
    expect(isRobotsAllowed(merged, 'a', '/y')).toBe(false)
  })
})

describe('robotsAccess', () => {
  it.each([
    ['User-agent: GPTBot\nDisallow: /', 'blocked', 'specific'],
    ['User-agent: GPTBot\nDisallow: /*', 'blocked', 'specific'],
    ['User-agent: gptbot\nDisallow:', 'allowed', 'specific'],
    ['User-agent: GPTBot\nDisallow: /private', 'partial', 'specific'],
    ['User-agent: GPTBot\nDisallow: /\nAllow: /blog', 'partial', 'specific'],
    ['User-agent: *\nDisallow: /', 'blocked', 'wildcard'],
    ['User-agent: *\nAllow: /', 'allowed', 'wildcard'],
    ['User-agent: other\nDisallow: /', 'allowed', 'none'],
    ['', 'allowed', 'none'],
  ])('%j', (text, access, matchedBy) => {
    expect(robotsAccess(parseRobots(text), 'GPTBot')).toMatchObject({ access, matchedBy })
  })

  it('lets a group naming the bot override a blocking `*`', () => {
    const robots = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /')
    expect(robotsAccess(robots, 'GPTBot').access).toBe('allowed')
    expect(robotsAccess(robots, '*').access).toBe('blocked')
  })
})

describe('non-ASCII and escaped rules (Google robots.cc MaybeEscapePattern)', () => {
  it('percent-encodes non-ASCII rule characters as UTF-8 with uppercase hex', () => {
    const robots = parseRobots('User-agent: *\nDisallow: /búsqueda')
    expect(isRobotsAllowed(robots, 'Googlebot', '/b%C3%BAsqueda')).toBe(false)
    expect(isRobotsAllowed(robots, 'Googlebot', '/b%C3%BAsqueda/x?q=1')).toBe(false)
    expect(isRobotsAllowed(robots, 'Googlebot', '/busqueda')).toBe(true)
    expect(matchesRobotsPattern('/日本', '/%E6%97%A5%E6%9C%AC/x')).toBe(true)
  })

  it('uppercases escapes of the rule but compares the path as requested', () => {
    expect(matchesRobotsPattern('/b%c3%basqueda', '/b%C3%BAsqueda')).toBe(true)
    // Like Google's AllowedByRobots, the requested path is not normalized.
    expect(matchesRobotsPattern('/b%C3%BAsqueda', '/b%c3%basqueda')).toBe(false)
    expect(matchesRobotsPattern('/búsqueda', '/b%c3%basqueda')).toBe(false)
    // `%` not followed by two hex digits is left as it is.
    expect(matchesRobotsPattern('/100%zz', '/100%zz')).toBe(true)
  })

  it('keeps wildcards and end anchors around escaped characters', () => {
    const robots = parseRobots(
      'User-agent: *\nDisallow: /búsqueda*privada$\nAllow: /b%c3%basqueda/publica-privada$',
    )
    expect(isRobotsAllowed(robots, 'Googlebot', '/b%C3%BAsqueda-muy-privada')).toBe(false)
    expect(isRobotsAllowed(robots, 'Googlebot', '/b%C3%BAsqueda/publica-privada')).toBe(true)
    expect(isRobotsAllowed(robots, 'Googlebot', '/b%C3%BAsqueda-privada?q=yes')).toBe(true)
  })

  it('compares rule lengths after escaping, so equal escaped rules tie and allow wins', () => {
    const tie = parseRobots('User-agent: *\nDisallow: /b%c3%basqueda\nAllow: /búsqueda')
    expect(isRobotsAllowed(tie, 'Googlebot', '/b%C3%BAsqueda')).toBe(true)
    // `/ñ` is 7 characters once escaped, longer than `/%C3*`.
    const longer = parseRobots('User-agent: *\nAllow: /%C3*\nDisallow: /ñ')
    expect(isRobotsAllowed(longer, 'Googlebot', '/%C3%B1')).toBe(false)
  })
})
