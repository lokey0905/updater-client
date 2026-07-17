import type { FastbootTransport } from '@/core/transports/FastbootTransport'
import {
  createNotCalculatedIntegrityEvidence,
  type RomIntegrityEvidence
} from '@/core/download/RomIntegrity'
import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'
import type { FlashImageSource } from '../../package/services/FlashImageSource'

function isArchiveIntegrityEvidence(
  evidence: RomIntegrityEvidence
): evidence is RomArchiveIntegrityEvidence {
  return (
    'fileToken' in evidence && 'archiveInspectionHash' in evidence && 'scriptHashes' in evidence
  )
}

export class XiaomiFlashRuntimeSession {
  private sourceFile: File | null = null
  private extractedFiles = new Map<string, File>()
  private imageSources = new Map<string, FlashImageSource>()
  private integrityEvidence: RomIntegrityEvidence = createNotCalculatedIntegrityEvidence()
  private archiveIntegrityEvidence: RomArchiveIntegrityEvidence | null = null
  private transport: FastbootTransport | null

  constructor(transport: FastbootTransport | null = null) {
    this.transport = transport
  }

  setSourceFile(file: File): void {
    this.sourceFile = file
    this.extractedFiles.clear()
    void Promise.all([...this.imageSources.values()].map((source) => source.cleanup()))
    this.imageSources.clear()
    this.integrityEvidence = createNotCalculatedIntegrityEvidence()
    this.archiveIntegrityEvidence = null
  }

  getSourceFile(): File | null {
    return this.sourceFile
  }

  setIntegrityEvidence(evidence: RomIntegrityEvidence): void {
    this.integrityEvidence = { ...evidence }
    this.archiveIntegrityEvidence = isArchiveIntegrityEvidence(evidence)
      ? { ...evidence, scriptHashes: { ...evidence.scriptHashes } }
      : null
  }

  getIntegrityEvidence(): RomIntegrityEvidence {
    return { ...this.integrityEvidence }
  }

  getArchiveIntegrityEvidence(): RomArchiveIntegrityEvidence | null {
    return this.archiveIntegrityEvidence
      ? {
          ...this.archiveIntegrityEvidence,
          scriptHashes: { ...this.archiveIntegrityEvidence.scriptHashes }
        }
      : null
  }

  setExtractedFiles(files: Map<string, File>): void {
    this.extractedFiles = new Map(files)
  }

  getExtractedFiles(): ReadonlyMap<string, File> {
    return this.extractedFiles
  }

  setImageSources(sources: Map<string, FlashImageSource>): void {
    void Promise.all([...this.imageSources.values()].map((source) => source.cleanup()))
    this.imageSources = new Map(sources)
  }

  getImageSources(): ReadonlyMap<string, FlashImageSource> {
    return this.imageSources
  }

  getTransport(): FastbootTransport {
    if (!this.transport) throw new Error('Fastboot transport 尚未由使用者手勢建立。')
    return this.transport
  }

  hasTransport(): boolean {
    return this.transport !== null
  }

  setTransport(transport: FastbootTransport): void {
    if (this.transport?.isConnected()) {
      throw new Error('已有連線中的 Fastboot transport，不能替換。')
    }
    this.transport = transport
  }

  clearTransport(): void {
    if (this.transport?.isConnected()) {
      throw new Error('請先中斷 Fastboot transport。')
    }
    this.transport = null
  }

  reset(): void {
    this.sourceFile = null
    this.extractedFiles.clear()
    void Promise.all([...this.imageSources.values()].map((source) => source.cleanup()))
    this.imageSources.clear()
    this.integrityEvidence = createNotCalculatedIntegrityEvidence()
    this.archiveIntegrityEvidence = null
  }
}
