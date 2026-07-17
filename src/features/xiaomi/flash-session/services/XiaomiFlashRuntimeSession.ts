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
  private readonly transport: FastbootTransport

  constructor(transport: FastbootTransport) {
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
    return this.transport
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
