import { describe, expect, it } from 'vitest'

import { normalizeDeviceSearchText, searchXiaomiDevices } from '../services/deviceSearchService'
import type { XiaomiDeviceIndexEntry } from '../types'

function entry(
  codename: string,
  displayName: string,
  aliases = [displayName]
): XiaomiDeviceIndexEntry {
  return {
    codename,
    displayName,
    aliases,
    normalizedSearchText: normalizeDeviceSearchText(
      `${codename} ${displayName} ${aliases.join(' ')}`
    )
  }
}

const entries = [
  entry('sea', 'Redmi Note 12S'),
  entry('seagull', 'Example Device'),
  entry('air', 'Redmi 13R 5G / 13C 5G / POCO M6 5G', ['Redmi 13R 5G', '13C 5G', 'POCO M6 5G']),
  entry('emerald', 'POCO M6 Pro 5G / Redmi Note 13 Pro 4G', [
    'POCO M6 Pro 5G',
    'Redmi Note 13 Pro 4G'
  ]),
  entry('aristotle', 'Xiaomi 13T')
]

describe('searchXiaomiDevices', () => {
  it('applies the required exact and prefix score levels', () => {
    expect(searchXiaomiDevices(entries, 'sea')[0]).toMatchObject({
      entry: { codename: 'sea' },
      score: 1000
    })
    expect(searchXiaomiDevices(entries, 'seag')[0]).toMatchObject({
      entry: { codename: 'seagull' },
      score: 900
    })
    expect(searchXiaomiDevices(entries, 'Xiaomi 13T')[0]).toMatchObject({
      entry: { codename: 'aristotle' },
      score: 800
    })
    expect(searchXiaomiDevices(entries, 'POCO M6 Pro')[0]).toMatchObject({
      entry: { codename: 'emerald' },
      score: 700
    })
  })

  it('matches all tokens regardless of order', () => {
    expect(searchXiaomiDevices(entries, '12S Redmi')[0]).toMatchObject({
      entry: { codename: 'sea' },
      score: 600
    })
  })

  it('uses partial containment as the lowest positive score', () => {
    expect(searchXiaomiDevices(entries, 'unmatched 13T')[0]).toMatchObject({
      entry: { codename: 'aristotle' },
      score: 500
    })
  })

  it('returns no more than 12 suggestions', () => {
    const manyEntries = Array.from({ length: 20 }, (_, index) =>
      entry(`device${index}`, `Redmi Device ${index}`)
    )
    expect(searchXiaomiDevices(manyEntries, 'Redmi')).toHaveLength(12)
  })
})
