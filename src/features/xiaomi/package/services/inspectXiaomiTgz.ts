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
const ANTI_VERSION_BASENAME = 'anti_version.txt'
const MAX_ANTI_VERSION_BYTES = 64
const MAX_SCRIPT_BYTES = 512 * 1024

export interface XiaomiTarInspectionOptions {
  signal?: AbortSignal
  drainAfterEnd?: boolean
}

function decodeSafeText(content: Uint8Array, label: string): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content)
  } catch {
    throw new Error(`${label} 不是有效的 UTF-8 文字`)
  }
  if (/\0|[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
    throw new Error(`${label} 包含不允許的二進位或控制字元`)
  }
  return text
}

function isAntiVersionPath(path: string): boolean {
  const normalized = path.toLowerCase()
  return normalized.endsWith(`/images/${ANTI_VERSION_BASENAME}`)
}

function parseAntiRollbackMetadata(entries: Awaited<ReturnType<TarStreamReader['scan']>>) {
  const candidates = entries.filter((entry) => isAntiVersionPath(entry.path))
  if (candidates.length === 0) return null
  if (candidates.length > 1) throw new Error('TGZ 包含多個 images/anti_version.txt。')
  const entry = candidates[0]
  if (!entry?.content || entry.size > MAX_ANTI_VERSION_BYTES) {
    throw new Error('images/anti_version.txt 過大或無法讀取。')
  }
  const text = decodeSafeText(entry.content, 'images/anti_version.txt').trim()
  if (!/^\d+$/.test(text) || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
    throw new Error('images/anti_version.txt 不是合法的非負整數。')
  }
  const packageVersion = Number(text)
  if (!Number.isSafeInteger(packageVersion) || packageVersion < 0) {
    throw new Error('images/anti_version.txt 超出安全整數範圍。')
  }
  return {
    packageVersion,
    path: entry.path,
    source: 'images/anti_version.txt' as const
  }
}

export async function inspectXiaomiTarStream(
  filename: string,
  tarStream: ReadableStream<Uint8Array>,
  onProgress?: (progress: XiaomiTgzInspectorProgress) => void,
  options: XiaomiTarInspectionOptions = {}
): Promise<XiaomiPackageInspection> {
  const tarReader = new TarStreamReader()
  let entriesScanned = 0
  let uncompressedBytesScanned = 0
  const entries = await tarReader.scan(tarStream, {
    capture(entry) {
      const basename = entry.path.split('/').pop()?.toLowerCase() ?? ''
      if (isAntiVersionPath(entry.path) && entry.size > MAX_ANTI_VERSION_BYTES) {
        throw new Error('images/anti_version.txt 超出 64 bytes 安全上限。')
      }
      if (SCRIPT_NAMES.has(basename) && entry.size > MAX_SCRIPT_BYTES) {
        throw new Error(`${basename} 超過允許的 512 KiB 文字腳本上限`)
      }
      return SCRIPT_NAMES.has(basename) || isAntiVersionPath(entry.path)
    },
    onEntry(entry) {
      entriesScanned += 1
      uncompressedBytesScanned += entry.size
      onProgress?.({
        entriesScanned,
        uncompressedBytesScanned,
        currentPath: entry.path
      })
    },
    signal: options.signal,
    drainAfterEnd: options.drainAfterEnd
  })

  const scripts: XiaomiPackageScript[] = entries.flatMap((entry) => {
    const basename = entry.path.split('/').pop()?.toLowerCase() ?? ''
    if (!entry.content || !SCRIPT_NAMES.has(basename)) return []
    return [
      {
        path: entry.path,
        basename: basename as XiaomiFlashScriptBasename,
        content: decodeSafeText(entry.content, entry.path)
      }
    ]
  })
  const antiRollback = parseAntiRollbackMetadata(entries)

  return {
    filename,
    entries: entries.map((entry) => ({
      path: entry.path,
      size: entry.size,
      type: entry.type
    })),
    scripts,
    antiRollback,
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
