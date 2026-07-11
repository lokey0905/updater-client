import { describe, expect, it } from 'vitest'

import { detectXiaomiRomRegion } from '../utils/romRegion'

describe('detectXiaomiRomRegion', () => {
  it.each([
    ['OS2.0.209.0.VHZTWXM', 'TW', 'Taiwan'],
    ['V14.0.9.0.THZMIXM', 'MI', 'Global'],
    ['OS1.0.6.0.UHZEUXM', 'EU', 'EEA']
  ] as const)('detects %s as %s / %s', (version, regionCode, region) => {
    expect(detectXiaomiRomRegion(version, 'Device')).toEqual({
      region,
      regionCode
    })
  })

  it('falls back to deviceName when the version has no known code', () => {
    expect(detectXiaomiRomRegion('1.0', 'Redmi Device India')).toEqual({
      region: 'India',
      regionCode: 'IN'
    })
  })

  it('returns Unknown without inferring from codename', () => {
    expect(detectXiaomiRomRegion('1.0', 'Redmi Device')).toEqual({
      region: 'Unknown',
      regionCode: null
    })
  })
})
