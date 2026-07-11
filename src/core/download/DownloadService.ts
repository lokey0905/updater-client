import type { DownloadProgress } from './DownloadProgress'

export interface DownloadRequest {
  filename: string
  url: string
  expectedMd5: string | null
}

export interface DownloadResult {
  filename: string
  bytesWritten: number
  md5: string
  checksumVerified: boolean
}

export interface DownloadOptions {
  signal?: AbortSignal
  onProgress?: (progress: DownloadProgress) => void
}

export interface DownloadService {
  download(request: DownloadRequest, options?: DownloadOptions): Promise<DownloadResult>
}
