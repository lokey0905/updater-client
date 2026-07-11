import { DownloadError } from './DownloadError'
import type {
  DownloadOptions,
  DownloadRequest,
  DownloadResult,
  DownloadService
} from './DownloadService'
import type { DownloadProgress } from './DownloadProgress'

export interface DownloadWritable {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

export interface DownloadFileHandle {
  createWritable(): Promise<DownloadWritable>
}

export interface SaveFilePickerOptions {
  suggestedName: string
  types: Array<{
    description: string
    accept: Record<string, string[]>
  }>
}

export type SaveFilePicker = (options: SaveFilePickerOptions) => Promise<DownloadFileHandle>

export interface StreamingMd5 {
  update(chunk: Uint8Array): void
  digestHex(): string
}

export type StreamingMd5Factory = () => Promise<StreamingMd5>

interface NativeFileHandle {
  createWritable(): Promise<DownloadWritable>
}

interface WindowWithSaveFilePicker extends Window {
  showSaveFilePicker?: (options: SaveFilePickerOptions) => Promise<NativeFileHandle>
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

async function defaultSaveFilePicker(options: SaveFilePickerOptions): Promise<DownloadFileHandle> {
  const browserWindow = window as WindowWithSaveFilePicker
  if (!browserWindow.showSaveFilePicker) {
    throw new DownloadError('unsupported', '此瀏覽器不支援串流儲存，請改用官方下載或選擇本機 TGZ。')
  }
  return browserWindow.showSaveFilePicker.call(browserWindow, options)
}

async function defaultMd5Factory(): Promise<StreamingMd5> {
  const { default: forge } = await import('node-forge')
  const digest = forge.md.md5.create()

  return {
    update(chunk: Uint8Array) {
      const blockSize = 32 * 1024
      for (let offset = 0; offset < chunk.length; offset += blockSize) {
        const block = chunk.subarray(offset, offset + blockSize)
        let binary = ''
        for (const byte of block) binary += String.fromCharCode(byte)
        digest.update(binary, 'raw')
      }
    },
    digestHex() {
      return digest.digest().toHex()
    }
  }
}

function progress(
  phase: DownloadProgress['phase'],
  bytesReceived: number,
  totalBytes: number | null
): DownloadProgress {
  return {
    phase,
    bytesReceived,
    totalBytes,
    percent: totalBytes && totalBytes > 0 ? Math.min(100, (bytesReceived / totalBytes) * 100) : null
  }
}

export class BrowserStreamDownloader implements DownloadService {
  private readonly fetchImplementation: typeof fetch
  private readonly saveFilePicker: SaveFilePicker
  private readonly md5Factory: StreamingMd5Factory

  constructor(
    fetchImplementation: typeof fetch = globalThis.fetch.bind(globalThis),
    saveFilePicker: SaveFilePicker = defaultSaveFilePicker,
    md5Factory: StreamingMd5Factory = defaultMd5Factory
  ) {
    this.fetchImplementation = fetchImplementation
    this.saveFilePicker = saveFilePicker
    this.md5Factory = md5Factory
  }

  async download(request: DownloadRequest, options: DownloadOptions = {}): Promise<DownloadResult> {
    options.onProgress?.(progress('choosing-destination', 0, null))

    let handle: DownloadFileHandle
    try {
      handle = await this.saveFilePicker({
        suggestedName: request.filename,
        types: [
          {
            description: 'Xiaomi Fastboot ROM (TGZ)',
            accept: { 'application/gzip': ['.tgz'] }
          }
        ]
      })
    } catch (error: unknown) {
      if (error instanceof DownloadError) throw error
      if (isAbortError(error)) {
        throw new DownloadError('cancelled', '已取消選擇儲存位置。')
      }
      throw new DownloadError('write', '無法開啟本機儲存位置。')
    }

    let response: Response
    try {
      response = await this.fetchImplementation(request.url, {
        signal: options.signal
      })
    } catch (error: unknown) {
      if (isAbortError(error)) throw new DownloadError('cancelled', '下載已取消。')
      if (error instanceof TypeError) {
        throw new DownloadError('cors', '此下載站不允許網頁直接讀取 ROM。')
      }
      throw new DownloadError('network', 'ROM 下載連線中斷，請稍後再試。')
    }

    if (!response.ok) {
      throw new DownloadError('http', `ROM 下載站回應 HTTP ${response.status}。`)
    }
    if (!response.body) {
      throw new DownloadError('missing-stream', 'ROM 下載站未提供可讀取的串流。')
    }

    const contentLength = Number(response.headers.get('content-length'))
    const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
    const md5 = await this.md5Factory()
    const reader = response.body.getReader()
    let writable: DownloadWritable | null = null
    let bytesWritten = 0
    let lastProgressAt = 0

    try {
      writable = await handle.createWritable()
      while (true) {
        if (options.signal?.aborted) {
          await reader.cancel()
          throw new DownloadError('cancelled', '下載已取消。')
        }

        const chunk = await reader.read()
        if (chunk.done) break
        await writable.write(chunk.value)
        md5.update(chunk.value)
        bytesWritten += chunk.value.byteLength

        const now = Date.now()
        if (now - lastProgressAt >= 100) {
          options.onProgress?.(progress('downloading', bytesWritten, totalBytes))
          lastProgressAt = now
        }
      }

      options.onProgress?.(progress('verifying', bytesWritten, totalBytes))
      const calculatedMd5 = md5.digestHex().toLowerCase()
      const checksumVerified = request.expectedMd5 !== null
      if (request.expectedMd5 && calculatedMd5 !== request.expectedMd5.toLowerCase()) {
        await writable.abort()
        writable = null
        throw new DownloadError('checksum', 'TGZ 的 MD5 與上游資料不符，檔案已捨棄。')
      }

      await writable.close()
      writable = null
      options.onProgress?.(progress('completed', bytesWritten, totalBytes))
      return {
        filename: request.filename,
        bytesWritten,
        md5: calculatedMd5,
        checksumVerified
      }
    } catch (error: unknown) {
      if (writable) await writable.abort().catch(() => undefined)
      if (error instanceof DownloadError) throw error
      if (isAbortError(error)) throw new DownloadError('cancelled', '下載已取消。')
      throw new DownloadError('write', '寫入本機 TGZ 時發生錯誤。')
    } finally {
      reader.releaseLock()
    }
  }
}
