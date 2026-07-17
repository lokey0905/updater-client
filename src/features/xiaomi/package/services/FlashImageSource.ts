export interface FlashImageSource {
  readonly archivePath: string
  readonly filename: string
  readonly size: number
  readonly contentFingerprint?: string

  openFile(): Promise<File>
  openBlob(): Promise<Blob>
  cleanup(): Promise<void>
}

export class ExtractedFileFlashImageSource implements FlashImageSource {
  readonly archivePath: string
  readonly filename: string
  readonly size: number
  readonly contentFingerprint?: string

  private readonly getFile: () => Promise<File>
  private readonly cleanupFile: () => Promise<void>

  constructor(options: {
    archivePath: string
    filename: string
    size: number
    contentFingerprint?: string
    getFile: () => Promise<File>
    cleanup?: () => Promise<void>
  }) {
    this.archivePath = options.archivePath
    this.filename = options.filename
    this.size = options.size
    this.contentFingerprint = options.contentFingerprint
    this.getFile = options.getFile
    this.cleanupFile = options.cleanup ?? (() => Promise.resolve())
  }

  async openFile(): Promise<File> {
    const file = await this.getFile()
    if (file.size !== this.size) {
      throw new Error(
        `提取映像大小不符：${this.archivePath}（預期 ${this.size}，實際 ${file.size}）。`
      )
    }
    return file
  }

  async openBlob(): Promise<Blob> {
    return this.openFile()
  }

  cleanup(): Promise<void> {
    return this.cleanupFile()
  }
}
