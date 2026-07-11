import { GzipStreamReader } from '../archive/GzipStreamReader'
import type { TarEntrySink } from '../archive/TarStreamReader'
import { TarStreamReader } from '../archive/TarStreamReader'
import type { XiaomiPackageInspection } from '../types'
import type { XiaomiFlashPlan } from '../../flash-plan/types'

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
}

export interface XiaomiImageExtractionProgress {
  filesExtracted: number
  totalFiles: number
  bytesExtracted: number
  currentPath: string | null
}

export interface XiaomiImageExtractionResult {
  files: Map<string, File>
  extractedAt: string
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
): Map<string, string> {
  const scriptDirectory = plan.sourceScript.includes('/')
    ? plan.sourceScript.slice(0, plan.sourceScript.lastIndexOf('/'))
    : ''
  const resolved = new Map<string, string>()

  for (const reference of plan.referencedFiles) {
    const candidates = [scriptDirectory ? `${scriptDirectory}/${reference}` : reference, reference]
    const archivePath = candidates.find((candidate) =>
      inspection.entries.some((entry) => entry.type === 'file' && entry.path === candidate)
    )
    if (!archivePath) {
      throw new XiaomiImageExtractionError(`TGZ 缺少腳本引用的映像：${reference}`)
    }
    if ([...resolved.values()].includes(reference)) {
      throw new XiaomiImageExtractionError(`腳本包含重複的映像路徑：${reference}`)
    }
    resolved.set(archivePath, reference)
  }
  return resolved
}

async function createFileHandle(
  root: XiaomiExtractionDirectoryHandle,
  path: string
): Promise<XiaomiExtractionFileHandle> {
  const parts = path.split('/')
  const filename = parts.pop()
  if (!filename) throw new XiaomiImageExtractionError(`映像路徑不正確：${path}`)
  let directory = root
  for (const part of parts) {
    directory = await directory.getDirectoryHandle(part, { create: true })
  }
  return directory.getFileHandle(filename, { create: true })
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
    const handles = new Map<string, XiaomiExtractionFileHandle>()
    let filesExtracted = 0
    let bytesExtracted = 0
    let currentPath: string | null = null

    await new TarStreamReader().scan(tarStream, {
      signal: options.signal,
      async openSink(entry) {
        const reference = resolved.get(entry.path)
        if (!reference) return null
        currentPath = reference
        const handle = await createFileHandle(directory, reference)
        handles.set(reference, handle)
        const writable = await handle.createWritable()
        return {
          async write(chunk) {
            await writable.write(chunk)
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
        const reference = resolved.get(entry.path)
        if (!reference) return
        filesExtracted += 1
        options.onProgress?.({
          filesExtracted,
          totalFiles: resolved.size,
          bytesExtracted,
          currentPath: reference
        })
      }
    })

    if (handles.size !== resolved.size) {
      throw new XiaomiImageExtractionError('TGZ 提取未包含所有腳本引用的映像。')
    }

    const files = new Map<string, File>()
    for (const [reference, handle] of handles) files.set(reference, await handle.getFile())
    return { files, extractedAt: new Date().toISOString() }
  }
}
