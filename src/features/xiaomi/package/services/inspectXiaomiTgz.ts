import { GzipStreamReader } from '../archive/GzipStreamReader'
import { TarStreamReader } from '../archive/TarStreamReader'
import {
  XIAOMI_FLASH_SCRIPT_BASENAMES,
  type XiaomiFlashScriptBasename,
  type XiaomiPackageInspection,
  type XiaomiPackageScript,
  type XiaomiTgzInspectorProgress
} from '../types'

const SCRIPT_NAMES = new Set<string>(XIAOMI_FLASH_SCRIPT_BASENAMES)

export async function inspectXiaomiTarStream(
  filename: string,
  tarStream: ReadableStream<Uint8Array>,
  onProgress?: (progress: XiaomiTgzInspectorProgress) => void
): Promise<XiaomiPackageInspection> {
  const tarReader = new TarStreamReader()
  let entriesScanned = 0
  let uncompressedBytesScanned = 0
  const entries = await tarReader.scan(tarStream, {
    capture(entry) {
      const basename = entry.path.split('/').pop()?.toLowerCase() ?? ''
      return SCRIPT_NAMES.has(basename)
    },
    onEntry(entry) {
      entriesScanned += 1
      uncompressedBytesScanned += entry.size
      onProgress?.({
        entriesScanned,
        uncompressedBytesScanned,
        currentPath: entry.path
      })
    }
  })

  const scripts: XiaomiPackageScript[] = entries.flatMap((entry) => {
    const basename = entry.path.split('/').pop()?.toLowerCase() ?? ''
    if (!entry.content || !SCRIPT_NAMES.has(basename)) return []
    return [
      {
        path: entry.path,
        basename: basename as XiaomiFlashScriptBasename,
        content: new TextDecoder().decode(entry.content)
      }
    ]
  })

  return {
    filename,
    entries: entries.map((entry) => ({
      path: entry.path,
      size: entry.size,
      type: entry.type
    })),
    scripts,
    totalUncompressedBytes: uncompressedBytesScanned,
    inspectedAt: new Date().toISOString()
  }
}

export async function inspectXiaomiTgzFile(
  file: File,
  onProgress?: (progress: XiaomiTgzInspectorProgress) => void
): Promise<XiaomiPackageInspection> {
  const tarStream = new GzipStreamReader().decompress(file.stream())
  return inspectXiaomiTarStream(file.name, tarStream, onProgress)
}
