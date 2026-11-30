import { describe, expect, it } from 'vitest'
import { MAX_NEAR_PARTNERS, findNearDuplicates, hammingDistance, simhash } from './fingerprint'

/** `findNearDuplicates` as 0.9 wrote it, comparing hexadecimal hashes pair by pair. */
function reference<T extends { simhash: string; group: string | null }>(
  items: readonly T[],
): Map<T, Set<T>> {
  const near = new Map<T, Set<T>>()
  const pair = (item: T, partner: T) => {
    let partners = near.get(item)
    if (!partners) near.set(item, (partners = new Set()))
    if (partners.size < MAX_NEAR_PARTNERS) partners.add(partner)
  }
  const mask = (1n << 9n) - 1n
  for (let band = 0; band < 7; band++) {
    const shift = BigInt(band * 9)
    const buckets = new Map<bigint, T[]>()
    for (const item of items) {
      const key = (BigInt(`0x${item.simhash}`) >> shift) & mask
      const bucket = buckets.get(key)
      if (!bucket) buckets.set(key, [item])
      else if (bucket.length < 2000) bucket.push(item)
    }
    for (const bucket of buckets.values()) {
      for (let i = 0; i < bucket.length; i++) {
        const a = bucket[i]!
        for (let j = i + 1; j < bucket.length; j++) {
          const b = bucket[j]!
          if (a.group !== null && a.group === b.group) continue
          if (hammingDistance(a.simhash, b.simhash) <= 6) {
            pair(a, b)
            pair(b, a)
          }
        }
      }
    }
  }
  return near
}

/** A small deterministic generator, so a failure can be repeated. */
function random(seed: number) {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
}

const hex = (high: number, low: number) =>
  (high >>> 0).toString(16).padStart(8, '0') + (low >>> 0).toString(16).padStart(8, '0')

describe('findNearDuplicates', () => {
  it('finds exactly the partners, in the order, that comparing the hashes pair by pair finds', () => {
    const next = random(7)
    // Templates copied with a few bits changed: buckets fill up past the cap and many items have
    // more near copies than are kept, so the order partners are found in shows.
    const templates = Array.from({ length: 40 }, () => [next(), next()] as const)
    const items = Array.from({ length: 6000 }, (_, i) => {
      const [high, low] = templates[next() % templates.length]!
      let h = high
      let l = low
      for (let flips = next() % 9; flips > 0; flips--) {
        const bit = next() % 64
        if (bit < 32) h ^= 1 << bit
        else l ^= 1 << (bit - 32)
      }
      return { id: i, simhash: hex(h, l), group: i % 11 === 0 ? `group-${i % 3}` : null }
    })
    const found = findNearDuplicates(items)
    const expected = reference(items)
    expect(found.size).toBeGreaterThan(1000)
    expect([...found.values()].some((partners) => partners.size === MAX_NEAR_PARTNERS)).toBe(true)
    expect([...found.keys()].map((item) => item.id)).toEqual(
      [...expected.keys()].map((item) => item.id),
    )
    for (const [item, partners] of expected) {
      expect([...found.get(item)!].map((partner) => partner.id)).toEqual(
        [...partners].map((partner) => partner.id),
      )
    }
  })

  it('pairs near copies of a text and leaves exact copies of one group alone', () => {
    const words = Array.from({ length: 400 }, (_, i) => `word${i % 97}x${i}`)
    const a = { simhash: simhash(words), group: 'a' }
    const b = { simhash: simhash([...words.slice(0, 399), 'changed']), group: 'b' }
    const c = { simhash: a.simhash, group: 'a' }
    const found = findNearDuplicates([a, b, c])
    expect(found.get(a)).toEqual(new Set([b]))
    expect(found.get(b)).toEqual(new Set([a, c]))
    expect(found.get(c)).toEqual(new Set([b]))
  })
})
