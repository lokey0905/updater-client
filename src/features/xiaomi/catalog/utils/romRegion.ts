import type { XiaomiRomRegion } from '../types'

export const REGION_CODES: Record<string, XiaomiRomRegion> = {
  CN: 'China',
  MI: 'Global',
  EU: 'EEA',
  IN: 'India',
  ID: 'Indonesia',
  RU: 'Russia',
  TR: 'Turkey',
  TW: 'Taiwan',
  JP: 'Japan',
  KR: 'South Korea'
}

export interface XiaomiRomRegionResult {
  region: XiaomiRomRegion
  regionCode: string | null
}

const DEVICE_NAME_REGIONS: Array<{
  pattern: RegExp
  code: string
}> = [
  { pattern: /\bsouth korea\b/i, code: 'KR' },
  { pattern: /\bindonesia\b/i, code: 'ID' },
  { pattern: /\btaiwan\b/i, code: 'TW' },
  { pattern: /\bturkey\b/i, code: 'TR' },
  { pattern: /\brussia\b/i, code: 'RU' },
  { pattern: /\bindia\b/i, code: 'IN' },
  { pattern: /\bjapan\b/i, code: 'JP' },
  { pattern: /\b(?:eea|europe)\b/i, code: 'EU' },
  { pattern: /\bglobal\b/i, code: 'MI' },
  { pattern: /\bchina\b/i, code: 'CN' },
  { pattern: /\bkorea\b/i, code: 'KR' }
]

export function detectXiaomiRomRegion(version: string, deviceName: string): XiaomiRomRegionResult {
  const versionCode = /([A-Z]{2})XM$/i.exec(version.trim())?.[1]?.toUpperCase()
  if (versionCode && REGION_CODES[versionCode]) {
    return {
      region: REGION_CODES[versionCode],
      regionCode: versionCode
    }
  }

  const nameMatch = DEVICE_NAME_REGIONS.find(({ pattern }) => pattern.test(deviceName))
  if (nameMatch) {
    return {
      region: REGION_CODES[nameMatch.code] ?? 'Unknown',
      regionCode: nameMatch.code
    }
  }

  return {
    region: 'Unknown',
    regionCode: null
  }
}
