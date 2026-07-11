export type XiaomiOperatingSystem = 'MIUI' | 'HyperOS'

export type XiaomiRomRegion =
  | 'China'
  | 'Global'
  | 'EEA'
  | 'India'
  | 'Indonesia'
  | 'Russia'
  | 'Turkey'
  | 'Taiwan'
  | 'Japan'
  | 'South Korea'
  | 'Unknown'

export type XiaomiRomBranch = 'Stable' | 'Stable Beta' | 'Weekly' | 'Public Beta' | 'Unknown'

export interface XiaomiFastbootRom {
  id: string

  codename: string
  deviceName: string

  operatingSystem: XiaomiOperatingSystem
  branch: XiaomiRomBranch
  method: 'Fastboot'
  region: XiaomiRomRegion
  regionCode: string | null

  version: string
  androidVersion: string | null

  sizeText: string | null
  releaseDate: string | null

  detailPath: string | null
  sourceUrl: string
}

export interface XiaomiCatalogSourceResult {
  operatingSystem: XiaomiOperatingSystem
  url: string
  status: 'success' | 'not-found' | 'failed'
  recordCount: number
  errorMessage?: string
}

export interface XiaomiRomCatalogResult {
  codename: string
  roms: XiaomiFastbootRom[]

  sources: {
    miui: XiaomiCatalogSourceResult
    hyperos: XiaomiCatalogSourceResult
  }

  fetchedAt: string
}
