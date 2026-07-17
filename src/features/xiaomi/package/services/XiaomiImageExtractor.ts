import { GzipStreamReader } from '../archive/GzipStreamReader'
import type { TarEntrySink } from '../archive/TarStreamReader'
import { TarStreamReader } from '../archive/TarStreamReader'
import type { XiaomiPackageInspection } from '../types'
import type { XiaomiFlashPlan } from '../../flash-plan/types'
import { ExtractedFileFlashImageSource, type FlashImageSource } from './FlashImageSource'

export interface XiaomiExtractionFileHandle {
  createWritable(): Promise<TarEntrySink>
  getFile(): Promise<File>
}

export interface XiaomiExtractionDirectoryHandle {
  getDirectoryHandle(
    name: string,
    options: { create: boolean }
  ): Promise<XiaomiExtractionDirectoryHandle>
  getFileHandle(name: string, options: { create: boolean }): Promise<XiaomiExtractionFileHandle>
  removeEntry?(name: string, options?: { recursive?: boolean }): Promise<void>
}

export interface XiaomiImageExtractionProgress {
  filesExtracted: number
  totalFiles: number
  bytesExtracted: number
  currentPath: string | null
}

export interface XiaomiImageExtractionResult {
  files: Map<string, File>
  sources: Map<string, FlashImageSource>
  extractedAt: string
  cleanup(): Promise<void>
}

export class XiaomiImageExtractionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XiaomiImageExtractionError'
  }
}

function resolveArchiveReferences(
  inspection: XiaomiPackageInspection,
  plan: XiaomiFlashPlan
): Map<string, { reference: string; size: number }> {
  const scriptDirectory = plan.sourceScript.includes('/')
    ? plan.sourceScript.slice(0, plan.sourceScript.lastIndexOf('/'))
    : ''
  const resolved = new Map<string, { reference: string; size: number }>()

  for (const reference of plan.referencedFiles) {
    const candidates = [scriptDirectory ? `${scriptDirectory}/${reference}` : reference, reference]
    const inventoryEntry = candidates
      .map((candidate) =>
        inspection.entries.find((entry) => entry.type === 'file' && entry.path === candidate)
      )
      .find((entry) => entry !== undefined)
    if (!inventoryEntry) {
      throw new XiaomiImageExtractionError(`TGZ 缺少腳本引用的映像：${reference}`)
    }
    if ([...resolved.values()].some((item) => item.reference === reference)) {
      throw new XiaomiImageExtractionError(`腳本包含重複的映像路徑：${reference}`)
    }
    resolved.set(inventoryEntry.path, { reference, size: inventoryEntry.size })
  }
  return resolved
}

async function createFileHandle(
  root: XiaomiExtractionDirectoryHandle,
  path: string
): Promise<{
  handle: XiaomiExtractionFileHandle
  cleanup: () => Promise<void>
}> {
  const parts = path.split('/')
  const filename = parts.pop()
  if (!filename) throw new XiaomiImageExtractionError(`映像路徑不正確：${path}`)
  let directory = root
  for (const part of parts) {
    directory = await directory.getDirectoryHandle(part, { create: true })
  }
  const handle = await directory.getFileHandle(filename, { create: true })
  return {
    handle,
    cleanup: () => directory.removeEntry?.(filename).catch(() => undefined) ?? Promise.resolve()
  }
}

export class XiaomiImageExtractor {
  async extract(
    source: File,
    inspection: XiaomiPackageInspection,
    plan: XiaomiFlashPlan,
    directory: XiaomiExtractionDirectoryHandle,
    options: {
      signal?: AbortSignal
      onProgress?: (progress: XiaomiImageExtractionProgress) => void
    } = {}
  ): Promise<XiaomiImageExtractionResult> {
    const tarStream = new GzipStreamReader().decompress(source.stream())
    return this.extractTarStream(tarStream, inspection, plan, directory, options)
  }

  async extractTarStream(
    tarStream: ReadableStream<Uint8Array>,
    inspection: XiaomiPackageInspection,
    plan: XiaomiFlashPlan,
    directory: XiaomiExtractionDirectoryHandle,
    options: {
      signal?: AbortSignal
      onProgress?: (progress: XiaomiImageExtractionProgress) => void
    } = {}
  ): Promise<XiaomiImageExtractionResult> {
    const resolved = resolveArchiveReferences(inspection, plan)
    const handles = new Map<
      string,
      {
        handle: XiaomiExtractionFileHandle
        cleanup: () => Promise<void>
        expectedSize: number
        bytesWritten: number
      }
    >()
    let filesExtracted = 0
    let bytesExtracted = 0
    let currentPath: string | null = null

    await new TarStreamReader()
      .scan(tarStream, {
        signal: options.signal,
        async openSink(entry) {
          const target = resolved.get(entry.path)
          if (!target) return null
          if (entry.size !== target.size) {
            throw new XiaomiImageExtractionError(
              `TGZ inventory 大小與 TAR entry 不符：${entry.path}`
            )
          }
          currentPath = target.reference
          const created = await createFileHandle(directory, target.reference)
          const tracked = { ...created, expectedSize: target.size, bytesWritten: 0 }
          handles.set(target.reference, tracked)
          const writable = await created.handle.createWritable()
          return {
            async write(chunk) {
              await writable.write(chunk)
              tracked.bytesWritten += chunk.byteLength
              bytesExtracted += chunk.byteLength
              options.onProgress?.({
                filesExtracted,
                totalFiles: resolved.size,
                bytesExtracted,
                currentPath
              })
            },
            close: () => writable.close(),
            abort: () => writable.abort()
          }
        },
        onEntry(entry) {
          const target = resolved.get(entry.path)
          if (!target) return
          filesExtracted += 1
          options.onProgress?.({
            filesExtracted,
            totalFiles: resolved.size,
            bytesExtracted,
            currentPath: target.reference
          })
        }
      })
      .catch(async (error: unknown) => {
        await Promise.all([...handles.values()].map((item) => item.cleanup()))
        throw error
      })

    if (handles.size !== resolved.size) {
      throw new XiaomiImageExtractionError('TGZ 提取未包含所有腳本引用的映像。')
    }

    const files = new Map<string, File>()
    const sources = new Map<string, FlashImageSource>()
    for (const [reference, tracked] of handles) {
      if (tracked.bytesWritten !== tracked.expectedSize) {
        await Promise.all([...handles.values()].map((item) => item.cleanup()))
        throw new XiaomiImageExtractionError(`提取映像遭截斷：${reference}`)
      }
      const file = await tracked.handle.getFile()
      if (file.size !== tracked.expectedSize) {
        await Promise.all([...handles.values()].map((item) => item.cleanup()))
        throw new XiaomiImageExtractionError(`提取映像大小不符：${reference}`)
      }
      files.set(reference, file)
      sources.set(
        reference,
        new ExtractedFileFlashImageSource({
          archivePath: reference,
          filename: file.name,
          size: tracked.expectedSize,
          getFile: () => tracked.handle.getFile(),
          cleanup: tracked.cleanup
        })
      )
    }
    return {
      files,
      sources,
      extractedAt: new Date().toISOString(),
      cleanup: async () => {
        await Promise.all([...sources.values()].map((source) => source.cleanup()))
      }
    }
  }
}
