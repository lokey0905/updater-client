export const XIAOMI_FLASH_SCRIPT_BASENAMES = [
  'flash_all.bat',
  'flash_all_except_storage.bat',
  'flash_all_lock.bat',
  'flash_all.sh',
  'flash_all_except_storage.sh',
  'flash_all_lock.sh'
] as const

export type XiaomiFlashScriptBasename = (typeof XIAOMI_FLASH_SCRIPT_BASENAMES)[number]

export interface XiaomiPackageInventoryEntry {
  path: string
  size: number
  type: 'file' | 'directory'
}

export interface XiaomiPackageScript {
  path: string
  basename: XiaomiFlashScriptBasename
  content: string
}

export interface XiaomiPackageAntiRollbackMetadata {
  packageVersion: number
  path: string
  source: 'images/anti_version.txt'
}

export interface XiaomiPackageInspection {
  filename: string
  entries: XiaomiPackageInventoryEntry[]
  scripts: XiaomiPackageScript[]
  antiRollback: XiaomiPackageAntiRollbackMetadata | null
  totalUncompressedBytes: number
  inspectedAt: string
}

export interface XiaomiTgzInspectorProgress {
  entriesScanned: number
  uncompressedBytesScanned: number
  currentPath: string | null
}
