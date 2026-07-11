import type { FastbootTransport } from '@/core/transports/FastbootTransport'

export class XiaomiFlashRuntimeSession {
  private sourceFile: File | null = null
  private extractedFiles = new Map<string, File>()
  private verifiedMd5: string | null = null
  private readonly transport: FastbootTransport

  constructor(transport: FastbootTransport) {
    this.transport = transport
  }

  setSourceFile(file: File): void {
    this.sourceFile = file
    this.extractedFiles.clear()
    this.verifiedMd5 = null
  }

  getSourceFile(): File | null {
    return this.sourceFile
  }

  markMd5Verified(md5: string): void {
    this.verifiedMd5 = md5.toLowerCase()
  }

  isMd5Verified(expectedMd5: string): boolean {
    return this.verifiedMd5 === expectedMd5.toLowerCase()
  }

  setExtractedFiles(files: Map<string, File>): void {
    this.extractedFiles = new Map(files)
  }

  getExtractedFiles(): ReadonlyMap<string, File> {
    return this.extractedFiles
  }

  getTransport(): FastbootTransport {
    return this.transport
  }

  reset(): void {
    this.sourceFile = null
    this.extractedFiles.clear()
    this.verifiedMd5 = null
  }
}
