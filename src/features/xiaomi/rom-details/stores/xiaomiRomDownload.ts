import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'

import {
  BrowserFileMd5Verifier,
  type FileMd5Verifier
} from '@/core/download/BrowserFileMd5Verifier'
import { BrowserRomWorkspace, type RomWorkspaceService } from '@/core/download/BrowserRomWorkspace'
import { BrowserStreamDownloader } from '@/core/download/BrowserStreamDownloader'
import { DownloadError } from '@/core/download/DownloadError'
import type { DownloadResult, DownloadService } from '@/core/download/DownloadService'
import { idleDownloadProgress, type DownloadProgress } from '@/core/download/DownloadProgress'
import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'

import type { XiaomiFastbootRomDetails } from '../types'
import {
  BrowserXiaomiStreamingMirrorSelector,
  type MirrorProbeState,
  type StreamingMirrorSelector
} from '../services/XiaomiStreamingMirrorSelector'
import type { XiaomiMirrorProbeResult } from '../services/XiaomiStreamingMirrorSelector'

const XFU_CHECKSUM_REFERENCE_SOURCE = 'XiaomiFirmwareUpdater'

export function createXiaomiRomDownloadStore(
  service: DownloadService,
  storeId = 'xiaomi-rom-download',
  workspace?: RomWorkspaceService,
  fileVerifier: FileMd5Verifier = new BrowserFileMd5Verifier(),
  mirrorSelector: StreamingMirrorSelector = new BrowserXiaomiStreamingMirrorSelector()
) {
  // Keep the injected verifier for factory compatibility. Multi-gigabyte TGZ hashing now
  // belongs to RomArchiveProcessingPipeline so local files aren't read twice.
  void fileVerifier
  return defineStore(storeId, () => {
    const workspaceSnapshot = workspace?.getSnapshot() ?? {
      supported: false,
      directoryName: null
    }
    const progress = ref<DownloadProgress>({ ...idleDownloadProgress })
    const result = ref<DownloadResult | null>(null)
    const errorMessage = ref<string | null>(null)
    const showCorsFallback = ref(false)
    const selectedStreamingHostname = ref<string | null>(null)
    const selectedMirrorResumable = ref(false)
    const attemptedStreamingHostnames = ref<string[]>([])
    const mirrorProbes = ref<XiaomiMirrorProbeResult[]>([])
    const mirrorState = ref<MirrorProbeState>('idle')
    const localFile = shallowRef<File | null>(null)
    const currentDetails = shallowRef<XiaomiFastbootRomDetails | null>(null)
    const workspaceSupported = ref(workspaceSnapshot.supported)
    const workspaceDirectoryName = ref<string | null>(workspaceSnapshot.directoryName)
    const workspaceChoosing = ref(false)
    let activeController: AbortController | null = null
    let activeDownloadPromise: Promise<void> | null = null
    const excludedStreamingHostnames = new Set<string>()

    async function chooseWorkspace(): Promise<void> {
      if (!workspace) {
        errorMessage.value = '此瀏覽器不支援 ROM 工作目錄，請改用選擇本機 TGZ。'
        return
      }

      workspaceChoosing.value = true
      errorMessage.value = null
      try {
        const snapshot = await workspace.chooseDirectory()
        workspaceSupported.value = snapshot.supported
        workspaceDirectoryName.value = snapshot.directoryName
      } catch (error: unknown) {
        const downloadError =
          error instanceof DownloadError
            ? error
            : new DownloadError('write', '無法選擇 ROM 工作目錄。')
        errorMessage.value = downloadError.message
      } finally {
        workspaceChoosing.value = false
      }
    }

    async function runDownload(
      details: XiaomiFastbootRomDetails,
      excludedHostnames: readonly string[]
    ): Promise<void> {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      result.value = null
      localFile.value = null
      errorMessage.value = null
      showCorsFallback.value = false
      selectedStreamingHostname.value = null
      selectedMirrorResumable.value = false
      attemptedStreamingHostnames.value = []
      mirrorProbes.value = []
      progress.value = { ...idleDownloadProgress, phase: 'checking-source' }

      try {
        workspace?.ensureReady()
        const selection = await mirrorSelector.select(
          details.mirrors,
          details.filename,
          controller.signal,
          {
            excludedHostnames,
            onState(value) {
              if (activeController === controller) mirrorState.value = value
            }
          }
        )
        if (activeController !== controller) return
        attemptedStreamingHostnames.value = selection.attemptedHostnames
        mirrorProbes.value = selection.probes
        if (!selection.mirror) {
          progress.value = { ...idleDownloadProgress, phase: 'error' }
          errorMessage.value = '此 ROM 目前沒有可供網頁讀取的官方鏡像，請改用瀏覽器下載後選擇 TGZ。'
          showCorsFallback.value = true
          return
        }

        selectedStreamingHostname.value = selection.mirror.hostname
        selectedMirrorResumable.value = selection.resumable
        const completed = await service.download(
          {
            filename: details.filename,
            url: selection.mirror.url,
            expectedMd5: details.md5,
            checksumReferenceSource: XFU_CHECKSUM_REFERENCE_SOURCE,
            resumable: selection.resumable,
            deferIntegrity: true
          },
          {
            signal: controller.signal,
            onProgress(value) {
              if (activeController === controller) progress.value = value
            }
          }
        )
        result.value = {
          filename: completed.filename,
          bytesWritten: completed.bytesWritten,
          integrityStatus: completed.integrityStatus,
          calculatedMd5: completed.calculatedMd5,
          calculatedSha256: completed.calculatedSha256,
          checksumReferenceSource: completed.checksumReferenceSource
        }
        localFile.value = completed.file
      } catch (error: unknown) {
        if (activeController !== controller) return
        const downloadError =
          error instanceof DownloadError
            ? error
            : new DownloadError('network', '無法下載 ROM，請稍後再試。')
        if (downloadError.integrityEvidence) {
          const evidence = downloadError.integrityEvidence
          result.value = {
            filename: details.filename,
            bytesWritten: evidence.fileSizeBytes ?? 0,
            integrityStatus: evidence.status,
            calculatedMd5: evidence.calculatedMd5 ?? '',
            calculatedSha256: evidence.calculatedSha256 ?? '',
            checksumReferenceSource: evidence.checksumReferenceSource
          }
        }
        progress.value = {
          ...progress.value,
          phase: downloadError.code === 'cancelled' ? 'cancelled' : 'error'
        }
        errorMessage.value = downloadError.message
        showCorsFallback.value = downloadError.code === 'cors'
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    async function startDownload(
      details: XiaomiFastbootRomDetails,
      excludedHostnames: readonly string[]
    ): Promise<void> {
      const pending = runDownload(details, excludedHostnames)
      activeDownloadPromise = pending
      try {
        await pending
      } finally {
        if (activeDownloadPromise === pending) activeDownloadPromise = null
      }
    }

    async function download(details: XiaomiFastbootRomDetails): Promise<void> {
      currentDetails.value = details
      excludedStreamingHostnames.clear()
      await startDownload(details, [])
    }

    function selectLocalFile(file: File, expectedMd5: string | null): void {
      void expectedMd5
      if (!file.name.endsWith('.tgz')) {
        errorMessage.value = '請選擇副檔名為 .tgz 的 Fastboot ROM。'
        return
      }
      activeController?.abort()
      localFile.value = null
      result.value = null
      errorMessage.value = null
      showCorsFallback.value = false
      selectedStreamingHostname.value = null
      attemptedStreamingHostnames.value = []
      progress.value = {
        phase: 'local-ready',
        bytesReceived: file.size,
        totalBytes: file.size,
        percent: 100
      }
      result.value = {
        filename: file.name,
        bytesWritten: file.size,
        integrityStatus: 'not-calculated',
        calculatedMd5: null,
        calculatedSha256: null,
        checksumReferenceSource: XFU_CHECKSUM_REFERENCE_SOURCE
      }
      localFile.value = file
    }

    function pause(): void {
      if (progress.value.phase !== 'downloading') return
      if (!selectedMirrorResumable.value) {
        errorMessage.value = '目前站內來源不支援安全續傳，無法暫停。'
        return
      }
      if (!service.pause) {
        errorMessage.value = '目前下載服務不支援暫停。'
        return
      }
      service.pause()
    }

    function resume(): void {
      if (progress.value.phase !== 'paused') return
      if (!service.resume) {
        errorMessage.value = '目前下載服務不支援繼續下載。'
        return
      }
      service.resume()
    }

    function applyIntegrityEvidence(evidence: RomArchiveIntegrityEvidence): void {
      const file = localFile.value
      if (!file || file.size !== evidence.size || file.lastModified !== evidence.lastModified)
        return
      result.value = {
        filename: evidence.filename,
        bytesWritten: evidence.size,
        integrityStatus: evidence.status,
        calculatedMd5: evidence.calculatedMd5,
        calculatedSha256: evidence.calculatedSha256,
        checksumReferenceSource: evidence.checksumReferenceSource
      }
      if (evidence.status === 'trusted-mismatch') {
        progress.value = { ...progress.value, phase: 'error' }
        errorMessage.value = '本機 TGZ 的 MD5 與可信參考值不符，此狀態永久禁止覆寫。'
      }
    }

    function continueSlowDownload(): void {
      service.acknowledgeSlowWarning?.()
      progress.value = { ...progress.value, slowWarning: null }
    }

    async function switchMirror(): Promise<void> {
      const details = currentDetails.value
      const hostname = selectedStreamingHostname.value
      if (!details || !hostname) return
      excludedStreamingHostnames.add(hostname)
      activeController?.abort()
      await activeDownloadPromise?.catch(() => undefined)
      progress.value = { ...idleDownloadProgress, phase: 'switching-mirror' }
      await startDownload(details, [...excludedStreamingHostnames])
    }

    function useBrowserFallback(): void {
      const controller = activeController
      activeController = null
      controller?.abort()
      service.acknowledgeSlowWarning?.()
      showCorsFallback.value = true
      progress.value = { ...idleDownloadProgress, phase: 'browser-fallback' }
    }

    function cancel(): void {
      activeController?.abort()
      activeController = null
      if (
        ['checking-source', 'preparing-destination', 'downloading', 'paused', 'verifying'].includes(
          progress.value.phase
        )
      ) {
        progress.value = { ...progress.value, phase: 'cancelled' }
      }
    }

    function reset(): void {
      activeController?.abort()
      activeController = null
      progress.value = { ...idleDownloadProgress }
      result.value = null
      errorMessage.value = null
      showCorsFallback.value = false
      selectedStreamingHostname.value = null
      selectedMirrorResumable.value = false
      attemptedStreamingHostnames.value = []
      mirrorProbes.value = []
      mirrorState.value = 'idle'
      localFile.value = null
      currentDetails.value = null
      excludedStreamingHostnames.clear()
    }

    return {
      progress,
      result,
      errorMessage,
      showCorsFallback,
      selectedStreamingHostname,
      selectedMirrorResumable,
      attemptedStreamingHostnames,
      mirrorProbes,
      mirrorState,
      localFile,
      workspaceSupported,
      workspaceDirectoryName,
      workspaceChoosing,
      chooseWorkspace,
      download,
      selectLocalFile,
      pause,
      resume,
      applyIntegrityEvidence,
      continueSlowDownload,
      switchMirror,
      useBrowserFallback,
      cancel,
      reset
    }
  })
}

const workspaceService = new BrowserRomWorkspace()
const downloadService = new BrowserStreamDownloader(workspaceService)
const mirrorSelector = new BrowserXiaomiStreamingMirrorSelector()

export const useXiaomiRomDownloadStore = createXiaomiRomDownloadStore(
  downloadService,
  'xiaomi-rom-download',
  workspaceService,
  new BrowserFileMd5Verifier(),
  mirrorSelector
)
