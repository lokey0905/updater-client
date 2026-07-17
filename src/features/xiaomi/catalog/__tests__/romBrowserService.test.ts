import { describe, expect, it } from 'vitest'

import {
  filterXiaomiRoms,
  getDefaultXiaomiRegion,
  getXiaomiOsFilters,
  getXiaomiReleaseChannel,
  getXiaomiReleaseChannelFilters,
  getXiaomiRegionTabs
} from '../services/romBrowserService'
import type { XiaomiFastbootRom } from '../types'

function rom(
  id: string,
  region: XiaomiFastbootRom['region'],
  regionCode: string,
  operatingSystem: XiaomiFastbootRom['operatingSystem'],
  branch: XiaomiFastbootRom['branch'] = 'Stable'
): XiaomiFastbootRom {
  return {
    id,
    codename: 'sea',
    deviceName: `Device ${region}`,
    operatingSystem,
    branch,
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

  it('classifies Stable as formal and beta or weekly branches as development', () => {
    expect(getXiaomiReleaseChannel(rom('stable', 'Taiwan', 'TW', 'MIUI', 'Stable'))).toBe('stable')
    expect(getXiaomiReleaseChannel(rom('weekly', 'Taiwan', 'TW', 'MIUI', 'Weekly'))).toBe(
      'development'
    )
    expect(getXiaomiReleaseChannel(rom('stable-beta', 'Taiwan', 'TW', 'MIUI', 'Stable Beta'))).toBe(
      'development'
    )
    expect(getXiaomiReleaseChannel(rom('unknown', 'Taiwan', 'TW', 'MIUI', 'Unknown'))).toBe(
      'unknown'
    )
  })

  it('builds local formal and development filters with counts', () => {
    const mixed = [
      rom('stable', 'Taiwan', 'TW', 'MIUI', 'Stable'),
      rom('weekly', 'Taiwan', 'TW', 'MIUI', 'Weekly'),
      rom('public-beta', 'Taiwan', 'TW', 'MIUI', 'Public Beta')
    ]

    expect(getXiaomiReleaseChannelFilters(mixed, 'TW', 'miui')).toEqual([
      { value: 'all', label: '全部', count: 3 },
      { value: 'stable', label: '正式版', count: 1 },
      { value: 'development', label: '開發版', count: 2 }
    ])
    expect(filterXiaomiRoms(mixed, 'TW', 'miui', 'development').map((item) => item.id)).toEqual([
      'weekly',
      'public-beta'
    ])
  })
})
