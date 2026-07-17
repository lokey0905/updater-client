import type { DownloadProgress } from './DownloadProgress'
import type { RomIntegrityStatus } from './RomIntegrity'

export interface DownloadRequest {
  filename: string
  url: string
  expectedMd5: string | null
  checksumReferenceSource: string | null
  resumable?: boolean
  /** Defer hashing to the single-pass archive processing pipeline. */
  deferIntegrity?: boolean
}

export interface DownloadResult {
  filename: string
  bytesWritten: number
  integrityStatus: RomIntegrityStatus
  calculatedMd5: string | null
  calculatedSha256: string | null
  checksumReferenceSource: string | null
}

export interface DownloadedFile extends DownloadResult {
  file: File
}

export interface DownloadOptions {
  signal?: AbortSignal
  onProgress?: (progress: DownloadProgress) => void
}

export interface DownloadService {
  download(request: DownloadRequest, options?: DownloadOptions): Promise<DownloadedFile>
  pause?(): void
  resume?(): void
  acknowledgeSlowWarning?(): void
}
