import type { FastbootTransport } from '@/core/transports/FastbootTransport'
import {
  createNotCalculatedIntegrityEvidence,
  type RomIntegrityEvidence
} from '@/core/download/RomIntegrity'

export class XiaomiFlashRuntimeSession {
  private sourceFile: File | null = null
  private extractedFiles = new Map<string, File>()
  private integrityEvidence: RomIntegrityEvidence = createNotCalculatedIntegrityEvidence()
  private readonly transport: FastbootTransport

  constructor(transport: FastbootTransport) {
    this.transport = transport
  }

  setSourceFile(file: File): void {
    this.sourceFile = file
    this.extractedFiles.clear()
    this.integrityEvidence = createNotCalculatedIntegrityEvidence()
  }

  getSourceFile(): File | null {
    return this.sourceFile
  }

  setIntegrityEvidence(evidence: RomIntegrityEvidence): void {
    this.integrityEvidence = { ...evidence }
  }

  getIntegrityEvidence(): RomIntegrityEvidence {
    return { ...this.integrityEvidence }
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
    this.integrityEvidence = createNotCalculatedIntegrityEvidence()
  }
}
