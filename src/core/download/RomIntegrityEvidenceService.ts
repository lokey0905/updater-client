import type { RomIntegrityEvidence } from './RomIntegrity'
import {
  ROM_INTEGRITY_EVIDENCE_VERSION,
  XIAOMI_FLASH_PARSER_VERSION,
  XIAOMI_TGZ_INSPECTOR_VERSION
} from '@/features/xiaomi/package/services/archiveProcessingVersions'

const FINGERPRINT_BYTES = 1024 * 1024

export interface RomArchiveIntegrityEvidence extends RomIntegrityEvidence {
  evidenceVersion: number
  fileToken: string
  filename: string
  size: number
  lastModified: number
  archiveInspectionHash: string
  scriptHashes: Record<string, string>
  inspectorVersion: string
  parserVersion: string
  firstMegabyteSha256: string
  lastMegabyteSha256: string
  createdAt: string
}

export type IntegrityEvidenceValidation =
  | { valid: true; fullRevalidationRequired: false }
  | { valid: false; fullRevalidationRequired: true; reason: string }

export class RomIntegrityFileTokenRegistry {
  private readonly tokens = new WeakMap<File, string>()

  getOrCreate(file: File): string {
    const current = this.tokens.get(file)
    if (current) return current
    const token =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    this.tokens.set(file, token)
    return token
  }

  matches(file: File, token: string): boolean {
    return this.tokens.get(file) === token
  }
}

async function sha256Slice(file: File, start: number, end: number): Promise<string> {
  const size = Math.max(0, end - start)
  const bytes = new Uint8Array(size)
  const blob = file.slice(start, end)
  const stream =
    typeof blob.stream === 'function'
      ? blob.stream()
      : new ReadableStream<Uint8Array>({
          start(controller) {
            const reader = new FileReader()
            reader.onload = () => {
              controller.enqueue(new Uint8Array(reader.result as ArrayBuffer))
              controller.close()
            }
            reader.onerror = () => controller.error(reader.error ?? new Error('FileReader failed'))
            reader.readAsArrayBuffer(blob)
          }
        })
  const reader = stream.getReader()
  let offset = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes.set(chunk.value, offset)
      offset += chunk.value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export class RomIntegrityEvidenceService {
  private readonly tokens: RomIntegrityFileTokenRegistry

  constructor(tokens = new RomIntegrityFileTokenRegistry()) {
    this.tokens = tokens
  }

  create(
    file: File,
    base: RomIntegrityEvidence,
    metadata: {
      archiveInspectionHash: string
      scriptHashes: Record<string, string>
      firstMegabyteSha256: string
      lastMegabyteSha256: string
    }
  ): RomArchiveIntegrityEvidence {
    return {
      ...base,
      evidenceVersion: ROM_INTEGRITY_EVIDENCE_VERSION,
      fileToken: this.tokens.getOrCreate(file),
      filename: file.name,
      size: file.size,
      lastModified: file.lastModified,
      archiveInspectionHash: metadata.archiveInspectionHash,
      scriptHashes: { ...metadata.scriptHashes },
      inspectorVersion: XIAOMI_TGZ_INSPECTOR_VERSION,
      parserVersion: XIAOMI_FLASH_PARSER_VERSION,
      firstMegabyteSha256: metadata.firstMegabyteSha256,
      lastMegabyteSha256: metadata.lastMegabyteSha256,
      createdAt: new Date().toISOString()
    }
  }

  async createForCachedArchive(
    file: File,
    base: RomIntegrityEvidence,
    metadata: {
      archiveInspectionHash: string
      scriptHashes: Record<string, string>
    }
  ): Promise<RomArchiveIntegrityEvidence> {
    const firstMegabyteSha256 = await sha256Slice(file, 0, Math.min(file.size, FINGERPRINT_BYTES))
    const lastMegabyteSha256 = await sha256Slice(
      file,
      Math.max(0, file.size - FINGERPRINT_BYTES),
      file.size
    )
    return this.create(file, base, {
      ...metadata,
      firstMegabyteSha256,
      lastMegabyteSha256
    })
  }

  async validate(
    file: File,
    evidence: RomArchiveIntegrityEvidence,
    options: { strict?: boolean; scriptHashes?: Record<string, string> } = {}
  ): Promise<IntegrityEvidenceValidation> {
    if (options.strict) {
      return { valid: false, fullRevalidationRequired: true, reason: 'strict-integrity-policy' }
    }
    if (
      evidence.evidenceVersion !== ROM_INTEGRITY_EVIDENCE_VERSION ||
      evidence.inspectorVersion !== XIAOMI_TGZ_INSPECTOR_VERSION ||
      evidence.parserVersion !== XIAOMI_FLASH_PARSER_VERSION ||
      !this.tokens.matches(file, evidence.fileToken) ||
      evidence.size !== file.size ||
      evidence.lastModified !== file.lastModified
    ) {
      return { valid: false, fullRevalidationRequired: true, reason: 'evidence-invalidated' }
    }
    if (
      options.scriptHashes &&
      JSON.stringify(options.scriptHashes) !== JSON.stringify(evidence.scriptHashes)
    ) {
      return { valid: false, fullRevalidationRequired: true, reason: 'script-hash-changed' }
    }
    if (evidence.status === 'trusted-mismatch') {
      return { valid: false, fullRevalidationRequired: true, reason: 'known-checksum-mismatch' }
    }
    const first = await sha256Slice(file, 0, Math.min(file.size, FINGERPRINT_BYTES))
    const lastStart = Math.max(0, file.size - FINGERPRINT_BYTES)
    const last = await sha256Slice(file, lastStart, file.size)
    if (first !== evidence.firstMegabyteSha256 || last !== evidence.lastMegabyteSha256) {
      return { valid: false, fullRevalidationRequired: true, reason: 'fingerprint-mismatch' }
    }
    return { valid: true, fullRevalidationRequired: false }
  }
}

export const browserRomIntegrityEvidenceService = new RomIntegrityEvidenceService()
