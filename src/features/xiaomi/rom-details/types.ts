import type { XiaomiOperatingSystem, XiaomiRomBranch } from '../catalog/types'

export interface XiaomiRomMirror {
  id: string
  hostname: string
  url: string
}

export interface XiaomiFastbootRomDetails {
  codename: string
  deviceName: string
  operatingSystem: XiaomiOperatingSystem
  version: string
  androidVersion: string | null
  branch: XiaomiRomBranch

  filename: string
  sizeText: string | null
  releaseDate: string | null
  md5: string | null

  mirrors: XiaomiRomMirror[]
  changelog: string | null
}
