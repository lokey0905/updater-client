import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { featureFlags } from '@/config/features'
import { BrowserFileHashService } from '@/core/download/BrowserFileHashService'
import type { FileHashService } from '@/core/download/FileHashService'
import { getRomIntegrityStatus } from '@/core/download/RomIntegrity'
import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'
import { browserRomIntegrityEvidenceService } from '@/core/download/RomIntegrityEvidenceService'

import type { XiaomiFlashPlan, XiaomiFlashPlanMode } from '../../flash-plan/types'
import { createArchiveCacheKey, RomAnalysisCacheService } from '../cache/RomAnalysisCache'
import { checkXiaomiRomFileSize } from '../../flash-session/services/XiaomiRomFileSizePolicy'
import {
  RomArchiveProcessingError,
  RomArchiveProcessingPipeline,
  type RomArchiveProcessingProgress
} from '../services/RomArchiveProcessingPipeline'
import type { XiaomiPackageInspection, XiaomiTgzInspectorProgress } from '../types'

export type XiaomiPackageInspectionStatus = 'idle' | 'inspecting' | 'ready' | 'error'
export type XiaomiArchiveUiStatus = 'idle' | 'scanning' | 'inventory-ready' | 'failed'
export type XiaomiScriptsUiStatus = 'idle' | 'parsing' | 'loaded-from-cache' | 'parsed' | 'failed'
export type XiaomiPlanUiStatus = 'idle' | 'provisional-preview' | 'preflight-required' | 'blocked'

export function createXiaomiPackageInspectionStore(
  pipeline: RomArchiveProcessingPipeline,
  storeId = 'xiaomi-package-inspection',
  cache = new RomAnalysisCacheService(),
  hashService: FileHashService = new BrowserFileHashService()
) {
  return defineStore(storeId, () => {
    const status = ref<XiaomiPackageInspectionStatus>('idle')
    const progress = ref<XiaomiTgzInspectorProgress>({
      entriesScanned: 0,
      uncompressedBytesScanned: 0,
      currentPath: null
    })
    const processingProgress = ref<RomArchiveProcessingProgress | null>(null)
    const integrity = ref<RomArchiveIntegrityEvidence | null>(null)
    const archiveStatus = ref<XiaomiArchiveUiStatus>('idle')
    const scriptsStatus = ref<XiaomiScriptsUiStatus>('idle')
    const planStatus = ref<XiaomiPlanUiStatus>('idle')
    const inspection = ref<XiaomiPackageInspection | null>(null)
    const plans = ref<XiaomiFlashPlan[]>([])
    const selectedMode = ref<XiaomiFlashPlanMode | null>(null)
    const archiveInspectionHash = ref<string | null>(null)
    const scriptHashes = ref<Record<string, string>>({})
    const errorMessage = ref<string | null>(null)
    let activeController: AbortController | null = null

    const selectedPlan = computed(
      () => plans.value.find((plan) => plan.mode === selectedMode.value) ?? null
    )

    async function inspect(
      file: File,
      options: {
        expectedMd5?: string | null
        checksumReferenceSource?: string | null
        expectedSizeBytes?: number | null
        expectedSizeText?: string | null
        catalogCodename?: string | null
      } = {}
    ): Promise<void> {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      status.value = 'inspecting'
      archiveStatus.value = 'scanning'
      scriptsStatus.value = 'parsing'
      planStatus.value = 'provisional-preview'
      inspection.value = null
      integrity.value = null
      plans.value = []
      selectedMode.value = null
      archiveInspectionHash.value = null
      scriptHashes.value = {}
      errorMessage.value = null
      processingProgress.value = null
      progress.value = {
        entriesScanned: 0,
        uncompressedBytesScanned: 0,
        currentPath: null
      }

      try {
        const provisional = await cache.getProvisional(file)
        if (activeController !== controller) return
        if (provisional) {
          inspection.value = provisional.inspection
          plans.value = provisional.plans
          archiveInspectionHash.value = provisional.archiveInspectionHash
          scriptHashes.value = provisional.scriptHashes
          archiveStatus.value = 'inventory-ready'
          scriptsStatus.value = 'loaded-from-cache'
          planStatus.value = 'provisional-preview'

          const hashes = await hashService.calculate(file, {
            calculateSha256: true,
            signal: controller.signal,
            onProgress(value) {
              if (activeController !== controller) return
              processingProgress.value = {
                phase: 'hashing',
                compressedBytesRead: value.bytesRead,
                totalCompressedBytes: value.totalBytes,
                percent: value.percent,
                entriesScanned: provisional.inspection.entries.length,
                uncompressedBytesScanned: provisional.inspection.totalUncompressedBytes,
                currentPath: null
              }
            }
          })
          if (activeController !== controller) return
          const cached = await cache.getArchive(createArchiveCacheKey(hashes.md5, file.size))
          const cacheMatches =
            cached !== null &&
            cached.calculatedMd5 === hashes.md5 &&
            (cached.calculatedSha256 === null || cached.calculatedSha256 === hashes.sha256)
          if (cacheMatches) {
            const integrityBase = {
              status: getRomIntegrityStatus(options.expectedMd5 ?? null, hashes.md5),
              calculatedMd5: hashes.md5,
              calculatedSha256: hashes.sha256,
              checksumReferenceSource: options.checksumReferenceSource ?? null,
              fileSizeBytes: file.size,
              sizeCheckPassed:
                options.expectedSizeBytes !== undefined && options.expectedSizeBytes !== null
                  ? options.expectedSizeBytes === file.size
                  : checkXiaomiRomFileSize(file.size, options.expectedSizeText ?? null).passed
            } as const
            integrity.value = await browserRomIntegrityEvidenceService.createForCachedArchive(
              file,
              integrityBase,
              {
                archiveInspectionHash: cached.archiveInspectionHash,
                scriptHashes: cached.scriptHashes
              }
            )
            inspection.value = cached.inspection
            plans.value = cached.plans
            archiveInspectionHash.value = cached.archiveInspectionHash
            scriptHashes.value = cached.scriptHashes
            archiveStatus.value = 'inventory-ready'
            scriptsStatus.value = 'loaded-from-cache'
            planStatus.value =
              integrityBase.status !== 'trusted-mismatch' &&
              cached.plans.some((plan) => plan.executable)
                ? 'preflight-required'
                : 'blocked'
            status.value = 'ready'
            return
          }
          await cache.discardProvisional(file)
          inspection.value = null
          plans.value = []
          archiveInspectionHash.value = null
          scriptHashes.value = {}
          archiveStatus.value = 'scanning'
          scriptsStatus.value = 'parsing'
        }

        const result = await pipeline.process(file, {
          expectedMd5: options.expectedMd5 ?? null,
          checksumReferenceSource: options.checksumReferenceSource ?? null,
          expectedSizeBytes: options.expectedSizeBytes ?? null,
          expectedSizeText: options.expectedSizeText ?? null,
          calculateSha256: true,
          policyMode: featureFlags.miflashCompatibility ? 'miflash-compatibility' : 'strict',
          catalogCodename: options.catalogCodename ?? null,
          signal: controller.signal,
          onProgress(value) {
            if (activeController !== controller) return
            processingProgress.value = value
            progress.value = {
              entriesScanned: value.entriesScanned,
              uncompressedBytesScanned: value.uncompressedBytesScanned,
              currentPath: value.currentPath
            }
          }
        })
        if (activeController !== controller) return
        if (provisional && provisional.calculatedMd5 !== result.integrity.calculatedMd5) {
          await cache.discardProvisional(file)
        }
        inspection.value = result.inspection
        integrity.value = result.integrityEvidence
        plans.value = result.plans
        archiveInspectionHash.value = result.archiveInspectionHash
        scriptHashes.value = result.scriptHashes
        archiveStatus.value = 'inventory-ready'
        scriptsStatus.value = 'parsed'
        planStatus.value = result.plans.some((plan) => plan.executable)
          ? 'preflight-required'
          : 'blocked'
        status.value = 'ready'
        if (result.integrity.calculatedMd5) {
          await cache.putArchive(file, {
            calculatedMd5: result.integrity.calculatedMd5,
            calculatedSha256: result.integrity.calculatedSha256,
            archiveInspectionHash: result.archiveInspectionHash,
            inspection: result.inspection,
            plans: result.plans,
            scriptHashes: result.scriptHashes,
            inspectedAt: result.inspection.inspectedAt
          })
        }
      } catch (error: unknown) {
        if (
          activeController !== controller ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return
        }
        status.value = 'error'
        archiveStatus.value = 'failed'
        scriptsStatus.value = 'failed'
        planStatus.value = 'blocked'
        errorMessage.value =
          error instanceof RomArchiveProcessingError
            ? error.message
            : 'TGZ 掃描失敗，無法安全建立刷寫計畫。'
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    function selectMode(mode: XiaomiFlashPlanMode): void {
      selectedMode.value = plans.value.some((plan) => plan.mode === mode && plan.executable)
        ? mode
        : null
    }

    function cancel(): void {
      activeController?.abort()
      activeController = null
      if (status.value === 'inspecting') status.value = 'idle'
    }

    function reset(): void {
      cancel()
      status.value = 'idle'
      archiveStatus.value = 'idle'
      scriptsStatus.value = 'idle'
      planStatus.value = 'idle'
      processingProgress.value = null
      integrity.value = null
      inspection.value = null
      plans.value = []
      selectedMode.value = null
      archiveInspectionHash.value = null
      scriptHashes.value = {}
      errorMessage.value = null
    }

    async function clearAnalysisCache(): Promise<void> {
      await cache.clear()
    }

    return {
      status,
      progress,
      processingProgress,
      integrity,
      archiveStatus,
      scriptsStatus,
      planStatus,
      inspection,
      plans,
      selectedMode,
      selectedPlan,
      archiveInspectionHash,
      scriptHashes,
      errorMessage,
      inspect,
      selectMode,
      cancel,
      reset,
      clearAnalysisCache
    }
  })
}

export const useXiaomiPackageInspectionStore = createXiaomiPackageInspectionStore(
  new RomArchiveProcessingPipeline()
)
