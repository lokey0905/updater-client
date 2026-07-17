import type { XiaomiFastbootRom, XiaomiOperatingSystem, XiaomiRomRegion } from '../types'

export type XiaomiRegionFilter = string
export type XiaomiOsFilterValue = 'all' | 'hyperos' | 'miui'
export type XiaomiReleaseChannelFilterValue = 'all' | 'stable' | 'development'

export interface XiaomiRegionTabItem {
  key: XiaomiRegionFilter
  label: string
  count: number
  region: XiaomiRomRegion | null
}

export interface XiaomiOsFilterItem {
  value: XiaomiOsFilterValue
  label: string
  count: number
  operatingSystem: XiaomiOperatingSystem | null
}

export interface XiaomiReleaseChannelFilterItem {
  value: XiaomiReleaseChannelFilterValue
  label: string
  count: number
}

const REGION_ORDER: XiaomiRomRegion[] = [
  'Global',
  'China',
  'EEA',
  'India',
  'Indonesia',
  'Russia',
  'Turkey',
  'Taiwan',
  'Japan',
  'South Korea',
  'Unknown'
]

export function getRomRegionKey(rom: XiaomiFastbootRom): string {
  return rom.regionCode ?? 'unknown'
}

export function getXiaomiRegionTabs(roms: XiaomiFastbootRom[]): XiaomiRegionTabItem[] {
  const grouped = new Map<string, { region: XiaomiRomRegion; count: number }>()
  for (const rom of roms) {
    const key = getRomRegionKey(rom)
    const current = grouped.get(key)
    grouped.set(key, {
      region: rom.region,
      count: (current?.count ?? 0) + 1
    })
  }

  const regionItems = [...grouped.entries()]
    .map(([key, value]) => ({
      key,
      label: value.region === 'Unknown' ? '未知地區' : value.region,
      count: value.count,
      region: value.region
    }))
    .sort(
      (first, second) => REGION_ORDER.indexOf(first.region) - REGION_ORDER.indexOf(second.region)
    )

  return [
    {
      key: 'all',
      label: '全部',
      count: roms.length,
      region: null
    },
    ...regionItems
  ]
}

export function getDefaultXiaomiRegion(tabs: XiaomiRegionTabItem[]): XiaomiRegionFilter {
  return (
    tabs.filter((tab) => tab.key !== 'all').sort((first, second) => second.count - first.count)[0]
      ?.key ?? 'all'
  )
}

export function filterXiaomiRoms(
  roms: XiaomiFastbootRom[],
  region: XiaomiRegionFilter,
  operatingSystem: XiaomiOsFilterValue,
  releaseChannel: XiaomiReleaseChannelFilterValue = 'all'
): XiaomiFastbootRom[] {
  return roms.filter((rom) => {
    const matchesRegion = region === 'all' || getRomRegionKey(rom) === region
    const matchesOperatingSystem =
      operatingSystem === 'all' || rom.operatingSystem.toLowerCase() === operatingSystem
    const channel = getXiaomiReleaseChannel(rom)
    const matchesReleaseChannel = releaseChannel === 'all' || channel === releaseChannel
    return matchesRegion && matchesOperatingSystem && matchesReleaseChannel
  })
}

export function getXiaomiReleaseChannel(
  rom: XiaomiFastbootRom
): Exclude<XiaomiReleaseChannelFilterValue, 'all'> | 'unknown' {
  if (rom.branch === 'Stable') return 'stable'
  if (['Stable Beta', 'Weekly', 'Public Beta'].includes(rom.branch)) return 'development'
  return 'unknown'
}

export function getXiaomiOsFilters(
  roms: XiaomiFastbootRom[],
  region: XiaomiRegionFilter
): XiaomiOsFilterItem[] {
  const regionRoms = filterXiaomiRoms(roms, region, 'all')
  const hyperosCount = regionRoms.filter((rom) => rom.operatingSystem === 'HyperOS').length
  const miuiCount = regionRoms.filter((rom) => rom.operatingSystem === 'MIUI').length

  return [
    {
      value: 'all' as const,
      label: '全部',
      count: regionRoms.length,
      operatingSystem: null
    },
    ...(hyperosCount
      ? [
          {
            value: 'hyperos' as const,
            label: 'HyperOS',
            count: hyperosCount,
            operatingSystem: 'HyperOS' as const
          }
        ]
      : []),
    ...(miuiCount
      ? [
          {
            value: 'miui' as const,
            label: 'MIUI',
            count: miuiCount,
            operatingSystem: 'MIUI' as const
          }
        ]
      : [])
  ]
}

export function getXiaomiReleaseChannelFilters(
  roms: XiaomiFastbootRom[],
  region: XiaomiRegionFilter,
  operatingSystem: XiaomiOsFilterValue
): XiaomiReleaseChannelFilterItem[] {
  const visibleRoms = filterXiaomiRoms(roms, region, operatingSystem)
  const stableCount = visibleRoms.filter((rom) => getXiaomiReleaseChannel(rom) === 'stable').length
  const developmentCount = visibleRoms.filter(
    (rom) => getXiaomiReleaseChannel(rom) === 'development'
  ).length

  return [
    {
      value: 'all',
      label: '全部',
      count: visibleRoms.length
    },
    ...(stableCount
      ? [
          {
            value: 'stable' as const,
            label: '正式版',
            count: stableCount
          }
        ]
      : []),
    ...(developmentCount
      ? [
          {
            value: 'development' as const,
            label: '開發版',
            count: developmentCount
          }
        ]
      : [])
  ]
}
