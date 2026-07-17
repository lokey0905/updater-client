import RomArchiveProcessingWorker from '../workers/romArchiveProcessing.worker.ts?worker'

import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'
import {
  browserRomIntegrityEvidenceService,
  type RomArchiveIntegrityEvidence
} from '@/core/download/RomIntegrityEvidenceService'

import type { XiaomiFlashPlan, XiaomiScriptPolicyMode } from '../../flash-plan/types'
import type { XiaomiPackageInspection, XiaomiTgzInspectorProgress } from '../types'

export type RomArchiveProcessingPhase = 'hashing' | 'scanning' | 'parsing'

export interface RomArchiveProcessingProgress extends XiaomiTgzInspectorProgress {
  phase: RomArchiveProcessingPhase
  compressedBytesRead: number
  totalCompressedBytes: number
  percent: number
}

export interface RomArchiveProcessingResult {
  inspection: XiaomiPackageInspection
  plans: XiaomiFlashPlan[]
  integrity: RomIntegrityEvidence
  archiveInspectionHash: string
  scriptHashes: Record<string, string>
  inspectorVersion: string
  parserVersion: string
  integrityEvidence: RomArchiveIntegrityEvidence
}

interface WorkerArchiveProcessingResult extends Omit<
  RomArchiveProcessingResult,
  'integrityEvidence'
> {
  firstMegabyteSha256: string
  lastMegabyteSha256: string
}

interface WorkerRequest {
  file: File
  expectedMd5: string | null
  checksumReferenceSource: string | null
  expectedSizeBytes: number | null
  expectedSizeText: string | null
  calculateSha256: boolean
  policyMode: XiaomiScriptPolicyMode
  catalogCodename: string | null
}

type WorkerResponse =
  | { type: 'progress'; progress: RomArchiveProcessingProgress }
  | { type: 'success'; result: WorkerArchiveProcessingResult }
  | { type: 'error'; message: string }

export class RomArchiveProcessingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RomArchiveProcessingError'
  }
}

export class RomArchiveProcessingPipeline {
  process(
    file: File,
    options: {
      expectedMd5?: string | null
      checksumReferenceSource?: string | null
      expectedSizeBytes?: number | null
      expectedSizeText?: string | null
      calculateSha256?: boolean
      policyMode: XiaomiScriptPolicyMode
      catalogCodename?: string | null
      signal?: AbortSignal
      onProgress?: (progress: RomArchiveProcessingProgress) => void
    }
  ): Promise<RomArchiveProcessingResult> {
    return new Promise((resolve, reject) => {
      const worker = new RomArchiveProcessingWorker()
      let settled = false

      const cleanup = () => {
        worker.terminate()
        options.signal?.removeEventListener('abort', abort)
      }
      const finish = (callback: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        callback()
      }
      const abort = () => finish(() => reject(new DOMException('Aborted', 'AbortError')))

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const response = event.data
        if (response.type === 'progress') {
          options.onProgress?.(response.progress)
          return
        }
        if (response.type === 'success') {
          const workerResult = response.result
          const integrityEvidence = browserRomIntegrityEvidenceService.create(
            file,
            workerResult.integrity,
            {
              archiveInspectionHash: workerResult.archiveInspectionHash,
              scriptHashes: workerResult.scriptHashes,
              firstMegabyteSha256: workerResult.firstMegabyteSha256,
              lastMegabyteSha256: workerResult.lastMegabyteSha256
            }
          )
          finish(() =>
            resolve({
              inspection: workerResult.inspection,
              plans: workerResult.plans,
              integrity: workerResult.integrity,
              archiveInspectionHash: workerResult.archiveInspectionHash,
              scriptHashes: workerResult.scriptHashes,
              inspectorVersion: workerResult.inspectorVersion,
              parserVersion: workerResult.parserVersion,
              integrityEvidence
            })
          )
        } else finish(() => reject(new RomArchiveProcessingError(response.message)))
      }
      worker.onerror = (event) => {
        finish(() =>
          reject(
            new RomArchiveProcessingError(event.message || 'ROM archive processing worker 失敗')
          )
        )
      }

      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) abort()
      else {
        worker.postMessage({
          file,
          expectedMd5: options.expectedMd5 ?? null,
          checksumReferenceSource: options.checksumReferenceSource ?? null,
          expectedSizeBytes: options.expectedSizeBytes ?? null,
          expectedSizeText: options.expectedSizeText ?? null,
          calculateSha256: options.calculateSha256 ?? true,
          policyMode: options.policyMode,
          catalogCodename: options.catalogCodename ?? null
        } satisfies WorkerRequest)
      }
    })
  }
}
