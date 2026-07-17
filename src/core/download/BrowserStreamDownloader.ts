import { DownloadError } from './DownloadError'
import type {
  DownloadOptions,
  DownloadRequest,
  DownloadedFile,
  DownloadService
} from './DownloadService'
import type { DownloadProgress } from './DownloadProgress'
import { BrowserFileHashService } from './BrowserFileHashService'
import type { FileHashService } from './FileHashService'
import { getRomIntegrityStatus, type RomIntegrityEvidence } from './RomIntegrity'
import { SlowThroughputMonitor, type SlowThroughputWarning } from './SlowThroughputPolicy'

export interface DownloadWritableOptions {
  keepExistingData?: boolean
}

export interface DownloadWritable {
  write(chunk: Uint8Array): Promise<void>
  seek?(position: number): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

export interface DownloadFileHandle {
  createWritable(options?: DownloadWritableOptions): Promise<DownloadWritable>
  getFile(): Promise<File>
}

export interface DownloadDestinationProvider {
  ensureReady(): void
  createFile(filename: string): Promise<DownloadFileHandle>
}

interface DownloadSession {
  pauseRequested: boolean
  resumeResolver: (() => void) | null
  cancelReader: (() => Promise<void>) | null
  resumable: boolean
  slowMonitor: SlowThroughputMonitor
}

interface SpeedSample {
  at: number
  bytes: number
}

interface SpeedEstimate {
  speedBytesPerSecond: number | null
  etaSeconds: number | null
}

const SPEED_WINDOW_MS = 5_000

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function progress(
  phase: DownloadProgress['phase'],
  bytesReceived: number,
  totalBytes: number | null,
  estimate: SpeedEstimate = { speedBytesPerSecond: null, etaSeconds: null },
  slowWarning: SlowThroughputWarning | null = null
): DownloadProgress {
  return {
    phase,
    bytesReceived,
    totalBytes,
    percent:
      totalBytes && totalBytes > 0 ? Math.min(100, (bytesReceived / totalBytes) * 100) : null,
    ...estimate,
    slowWarning
  }
}

function parseContentRange(value: string | null): { start: number; total: number | null } | null {
  const match = /^bytes\s+(\d+)-\d+\/(\d+|\*)$/i.exec(value ?? '')
  if (!match?.[1] || !match[2]) return null
  return {
    start: Number(match[1]),
    total: match[2] === '*' ? null : Number(match[2])
  }
}

function readTotalBytes(
  response: Response,
  offset: number,
  previousTotal: number | null
): number | null {
  const contentRange = parseContentRange(response.headers.get('content-range'))
  if (contentRange && contentRange.start !== offset) {
    throw new DownloadError('resume-unsupported', '下載站回傳的續傳位置不正確，請重新下載。')
  }
  if (contentRange?.total && Number.isFinite(contentRange.total)) {
    if (previousTotal !== null && previousTotal !== contentRange.total) {
      throw new DownloadError('resume-unsupported', '下載期間 ROM 檔案大小已變更，請重新下載。')
    }
    return contentRange.total
  }

  if (previousTotal !== null) return previousTotal
  const contentLength = Number(response.headers.get('content-length'))
  return Number.isFinite(contentLength) && contentLength > 0 ? offset + contentLength : null
}

class DownloadSpeedTracker {
  private samples: SpeedSample[] = []

  reset(bytes: number, at: number): void {
    this.samples = [{ at, bytes }]
  }

  update(bytes: number, totalBytes: number | null, at: number): SpeedEstimate {
    this.samples.push({ at, bytes })
    const cutoff = at - SPEED_WINDOW_MS
    while (this.samples.length > 2 && this.samples[1].at < cutoff) this.samples.shift()

    const first = this.samples[0]
    const elapsedMs = at - first.at
    const transferred = bytes - first.bytes
    if (elapsedMs <= 0 || transferred <= 0) {
      return { speedBytesPerSecond: null, etaSeconds: null }
    }

    const speedBytesPerSecond = (transferred * 1_000) / elapsedMs
    const remainingBytes = totalBytes === null ? null : Math.max(0, totalBytes - bytes)
    return {
      speedBytesPerSecond,
      etaSeconds: remainingBytes === null ? null : remainingBytes / speedBytesPerSecond
    }
  }
}

export class BrowserStreamDownloader implements DownloadService {
  private readonly destination: DownloadDestinationProvider
  private readonly fetchImplementation: typeof fetch
  private readonly hashService: FileHashService
  private readonly now: () => number
  private activeSession: DownloadSession | null = null

  constructor(
    destination: DownloadDestinationProvider,
    fetchImplementation: typeof fetch = globalThis.fetch.bind(globalThis),
    hashService: FileHashService = new BrowserFileHashService(),
    now: () => number = Date.now
  ) {
    this.destination = destination
    this.fetchImplementation = fetchImplementation
    this.hashService = hashService
    this.now = now
  }

  pause(): void {
    const session = this.activeSession
    if (!session || !session.resumable) return
    session.pauseRequested = true
    void session.cancelReader?.()
  }

  resume(): void {
    const session = this.activeSession
    if (!session) return
    session.pauseRequested = false
    session.resumeResolver?.()
    session.resumeResolver = null
  }

  acknowledgeSlowWarning(): void {
    this.activeSession?.slowMonitor.acknowledge(this.now())
  }

  async download(request: DownloadRequest, options: DownloadOptions = {}): Promise<DownloadedFile> {
    options.onProgress?.(progress('preparing-destination', 0, null))
    try {
      this.destination.ensureReady()
    } catch (error: unknown) {
      if (error instanceof DownloadError) throw error
      throw new DownloadError('write', '無法使用 ROM 工作目錄。')
    }

    const session: DownloadSession = {
      pauseRequested: false,
      resumeResolver: null,
      cancelReader: null,
      resumable: request.resumable !== false,
      slowMonitor: new SlowThroughputMonitor()
    }
    this.activeSession = session

    const speedTracker = new DownloadSpeedTracker()
    speedTracker.reset(0, this.now())
    let handle: DownloadFileHandle | null = null
    let writable: DownloadWritable | null = null
    let bytesWritten = 0
    let totalBytes: number | null = null
    let lastProgressAt = 0
    const startedAt = this.now()

    try {
      while (true) {
        await this.waitWhilePaused(session, options.signal, options, bytesWritten, totalBytes)
        this.throwIfCancelled(options.signal)
        if (totalBytes !== null && bytesWritten === totalBytes) break

        const response = await this.fetchRange(request.url, bytesWritten, options.signal)
        totalBytes = readTotalBytes(response, bytesWritten, totalBytes)
        const reader = response.body!.getReader()
        session.cancelReader = () => reader.cancel().catch(() => undefined)

        if (!handle) {
          try {
            handle = await this.destination.createFile(request.filename)
          } catch (error: unknown) {
            await reader.cancel().catch(() => undefined)
            if (error instanceof DownloadError) throw error
            throw new DownloadError('write', '無法在 ROM 工作目錄建立 TGZ。')
          }
        }

        writable = await handle.createWritable(
          bytesWritten > 0 ? { keepExistingData: true } : undefined
        )
        speedTracker.reset(bytesWritten, this.now())
        if (bytesWritten > 0) {
          if (!writable.seek) {
            throw new DownloadError('resume-unsupported', '此瀏覽器無法續寫已暫停的 TGZ。')
          }
          await writable.seek(bytesWritten)
        }

        let paused = false
        try {
          while (true) {
            this.throwIfCancelled(options.signal)
            if (session.pauseRequested) {
              await reader.cancel().catch(() => undefined)
              await writable.close()
              writable = null
              paused = true
              options.onProgress?.(progress('paused', bytesWritten, totalBytes))
              break
            }

            const chunk = await reader.read()
            if (chunk.done) {
              if (session.pauseRequested) {
                await writable.close()
                writable = null
                paused = true
                options.onProgress?.(progress('paused', bytesWritten, totalBytes))
              }
              break
            }

            await writable.write(chunk.value)
            bytesWritten += chunk.value.byteLength

            const now = this.now()
            if (now - lastProgressAt >= 100) {
              const estimate = speedTracker.update(bytesWritten, totalBytes, now)
              const slowWarning = session.slowMonitor.update({
                startedAt,
                now,
                bytesReceived: bytesWritten,
                speedBytesPerSecond: estimate.speedBytesPerSecond,
                etaSeconds: estimate.etaSeconds
              })
              options.onProgress?.(
                progress('downloading', bytesWritten, totalBytes, estimate, slowWarning)
              )
              lastProgressAt = now
            }
          }
        } finally {
          session.cancelReader = null
          reader.releaseLock()
        }

        if (paused) continue
        if (totalBytes !== null && bytesWritten !== totalBytes) {
          throw new DownloadError('network', 'ROM 下載在完成前中斷，請重新下載。')
        }
        break
      }

      await writable?.close()
      writable = null
      const file = await handle!.getFile()
      if (request.deferIntegrity) {
        options.onProgress?.(progress('completed', bytesWritten, totalBytes))
        return {
          filename: request.filename,
          bytesWritten,
          integrityStatus: 'not-calculated',
          calculatedMd5: null,
          calculatedSha256: null,
          checksumReferenceSource: request.checksumReferenceSource,
          file
        }
      }
      options.onProgress?.(progress('verifying', 0, file.size))
      const hashes = await this.hashService.calculate(file, {
        // Xiaomi's trusted reference is MD5. SHA-256 is a local audit fingerprint only
        // when no trusted reference exists, so don't make users re-hash 5+ GB needlessly.
        calculateSha256: request.expectedMd5 === null,
        signal: options.signal,
        onProgress(value) {
          options.onProgress?.(progress('verifying', value.bytesRead, value.totalBytes))
        }
      })
      const calculatedMd5 = hashes.md5
      const calculatedSha256 = hashes.sha256
      const integrityStatus = getRomIntegrityStatus(request.expectedMd5, calculatedMd5)
      const integrityEvidence: RomIntegrityEvidence = {
        status: integrityStatus,
        calculatedMd5,
        calculatedSha256,
        checksumReferenceSource: request.checksumReferenceSource,
        fileSizeBytes: bytesWritten,
        sizeCheckPassed: true
      }
      if (integrityStatus === 'trusted-mismatch') {
        throw new DownloadError(
          'checksum',
          'TGZ 的 MD5 與可信參考值不符，檔案已捨棄且不得覆寫此阻擋。',
          integrityEvidence
        )
      }

      options.onProgress?.(progress('completed', bytesWritten, totalBytes))
      return {
        filename: request.filename,
        bytesWritten,
        integrityStatus,
        calculatedMd5,
        calculatedSha256,
        checksumReferenceSource: request.checksumReferenceSource,
        file
      }
    } catch (error: unknown) {
      if (writable) await writable.abort().catch(() => undefined)
      await this.discardPartialFile(handle)
      if (error instanceof DownloadError) throw error
      if (isAbortError(error)) throw new DownloadError('cancelled', '下載已取消。')
      throw new DownloadError('write', '寫入本機 TGZ 時發生錯誤。')
    } finally {
      if (this.activeSession === session) this.activeSession = null
      session.resumeResolver?.()
      session.resumeResolver = null
      session.cancelReader = null
    }
  }

  private async fetchRange(url: string, offset: number, signal?: AbortSignal): Promise<Response> {
    let response: Response
    try {
      response = await this.fetchImplementation(url, {
        credentials: 'omit',
        headers: { Range: `bytes=${offset}-` },
        signal
      })
    } catch (error: unknown) {
      if (isAbortError(error) || signal?.aborted) {
        throw new DownloadError('cancelled', '下載已取消。')
      }
      if (error instanceof TypeError) {
        throw new DownloadError('cors', '此下載站不允許網頁直接讀取 ROM。')
      }
      throw new DownloadError('network', 'ROM 下載連線中斷，請稍後再試。')
    }

    if (!response.ok) {
      throw new DownloadError('http', `ROM 下載站回應 HTTP ${response.status}。`)
    }
    if (offset > 0 && response.status !== 206) {
      await response.body?.cancel().catch(() => undefined)
      throw new DownloadError('resume-unsupported', '此下載站不支援安全續傳，請重新下載。')
    }
    if (!response.body) {
      throw new DownloadError('missing-stream', 'ROM 下載站未提供可讀取的串流。')
    }
    return response
  }

  private throwIfCancelled(signal?: AbortSignal): void {
    if (signal?.aborted) throw new DownloadError('cancelled', '下載已取消。')
  }

  private async waitWhilePaused(
    session: DownloadSession,
    signal: AbortSignal | undefined,
    options: DownloadOptions,
    bytesWritten: number,
    totalBytes: number | null
  ): Promise<void> {
    if (!session.pauseRequested) return
    options.onProgress?.(progress('paused', bytesWritten, totalBytes))

    await new Promise<void>((resolve) => {
      const finish = () => {
        signal?.removeEventListener('abort', finish)
        if (session.resumeResolver === finish) session.resumeResolver = null
        resolve()
      }
      session.resumeResolver = finish
      signal?.addEventListener('abort', finish, { once: true })
      if (!session.pauseRequested || signal?.aborted) finish()
    })
    this.throwIfCancelled(signal)
  }

  private async discardPartialFile(handle: DownloadFileHandle | null): Promise<void> {
    if (!handle) return
    try {
      const cleanup = await handle.createWritable()
      await cleanup.close()
    } catch {
      // The original error is more useful than a best-effort cleanup failure.
    }
  }
}
