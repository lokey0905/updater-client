import { describe, expect, it } from 'vitest'

import { InvalidXiaomiCodenameError, normalizeXiaomiCodename } from '../utils/codename'

describe('normalizeXiaomiCodename', () => {
  it.each([
    [' sea ', 'sea'],
    ['SUNSTONE', 'sunstone'],
    ['emerald_r', 'emerald_r'],
    ['agate_tw_global', 'agate_tw_global']
  ])('normalizes %s', (input, expected) => {
    expect(normalizeXiaomiCodename(input)).toBe(expected)
  })

  it.each(['', '../sea', 'sea/../../', 'https://example.com', 'SEA TW', 'sea?test=1'])(
    'rejects %s',
    (input) => {
      expect(() => normalizeXiaomiCodename(input)).toThrow(InvalidXiaomiCodenameError)
    }
  )
})
