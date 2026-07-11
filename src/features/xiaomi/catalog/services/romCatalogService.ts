import type { XiaomiFastbootRom } from '../types'

function normalizeKeyPart(value: string | null): string {
  return (value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
}

export function createXiaomiRomId(rom: Omit<XiaomiFastbootRom, 'id'>): string {
  return [
    rom.operatingSystem,
    rom.codename,
    rom.deviceName,
    rom.version,
    rom.branch,
    rom.releaseDate
  ]
    .map(normalizeKeyPart)
    .map((part) => encodeURIComponent(part))
    .join(':')
}

function createDeduplicationKey(rom: XiaomiFastbootRom): string {
  return [rom.operatingSystem, rom.deviceName, rom.version, rom.branch, rom.releaseDate]
    .map(normalizeKeyPart)
    .join('\u0000')
}

export function compareXiaomiRoms(first: XiaomiFastbootRom, second: XiaomiFastbootRom): number {
  if (first.releaseDate && !second.releaseDate) return -1
  if (!first.releaseDate && second.releaseDate) return 1

  if (first.releaseDate && second.releaseDate && first.releaseDate !== second.releaseDate) {
    return second.releaseDate.localeCompare(first.releaseDate)
  }

  const versionComparison = second.version.localeCompare(first.version, undefined, {
    numeric: true,
    sensitivity: 'base'
  })
  if (versionComparison !== 0) return versionComparison

  return first.deviceName.localeCompare(second.deviceName, undefined, {
    sensitivity: 'base'
  })
}

export function mergeXiaomiFastbootRoms(
  ...collections: XiaomiFastbootRom[][]
): XiaomiFastbootRom[] {
  const uniqueRoms = new Map<string, XiaomiFastbootRom>()

  for (const rom of collections.flat()) {
    const key = createDeduplicationKey(rom)
    if (!uniqueRoms.has(key)) uniqueRoms.set(key, rom)
  }

  return [...uniqueRoms.values()].sort(compareXiaomiRoms)
}
