import { describe, expect, it } from 'vitest'

import {
  filterXiaomiRoms,
  getDefaultXiaomiRegion,
  getXiaomiOsFilters,
  getXiaomiRegionTabs
} from '../services/romBrowserService'
import type { XiaomiFastbootRom } from '../types'

function rom(
  id: string,
  region: XiaomiFastbootRom['region'],
  regionCode: string,
  operatingSystem: XiaomiFastbootRom['operatingSystem']
): XiaomiFastbootRom {
  return {
    id,
    codename: 'sea',
    deviceName: `Device ${region}`,
    operatingSystem,
    branch: 'Stable',
    method: 'Fastboot',
    region,
    regionCode,
    version: id,
    androidVersion: '14',
    sizeText: '5 GB',
    releaseDate: '2026-01-01',
    detailPath: `/miui/sea/${id}/`,
    sourceUrl: 'https://raw.example/sea.md'
  }
}

const roms = [
  rom('global-1', 'Global', 'MI', 'HyperOS'),
  rom('taiwan-1', 'Taiwan', 'TW', 'HyperOS'),
  rom('taiwan-2', 'Taiwan', 'TW', 'HyperOS'),
  rom('taiwan-3', 'Taiwan', 'TW', 'MIUI'),
  rom('eea-1', 'EEA', 'EU', 'MIUI')
]

describe('romBrowserService', () => {
  it('only creates tabs for regions that contain ROMs', () => {
    expect(getXiaomiRegionTabs(roms).map((tab) => tab.key)).toEqual(['all', 'MI', 'EU', 'TW'])
  })

  it('defaults to the region with the most ROMs', () => {
    expect(getDefaultXiaomiRegion(getXiaomiRegionTabs(roms))).toBe('TW')
  })

  it('filters locally by region and operating system', () => {
    expect(filterXiaomiRoms(roms, 'TW', 'miui').map((item) => item.id)).toEqual(['taiwan-3'])
  })

  it('only shows operating systems present in the selected region', () => {
    expect(getXiaomiOsFilters(roms, 'MI').map((filter) => filter.value)).toEqual(['all', 'hyperos'])
  })
})
