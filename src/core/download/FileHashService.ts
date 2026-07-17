export interface FileHashProgress {
  bytesRead: number
  totalBytes: number
  percent: number
}

export interface FileHashResult {
  md5: string
  sha256: string | null
}

export interface FileHashOptions {
  calculateSha256: boolean
  signal?: AbortSignal
  onProgress?: (progress: FileHashProgress) => void
}

export interface FileHashService {
  calculate(file: File, options: FileHashOptions): Promise<FileHashResult>
}
