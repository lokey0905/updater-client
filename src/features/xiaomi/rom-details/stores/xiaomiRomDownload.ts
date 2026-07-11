import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'

import { BrowserStreamDownloader } from '@/core/download/BrowserStreamDownloader'
import { DownloadError } from '@/core/download/DownloadError'
import type { DownloadResult, DownloadService } from '@/core/download/DownloadService'
import { idleDownloadProgress, type DownloadProgress } from '@/core/download/DownloadProgress'

import type { XiaomiFastbootRomDetails } from '../types'
import { createSafeXiaomiRomMirror, isXiaomiDownloadMirror } from '../utils/romDownloadSafety'

export function createXiaomiRomDownloadStore(
  service: DownloadService,
  storeId = 'xiaomi-rom-download'
) {
  return defineStore(storeId, () => {
    const progress = ref<DownloadProgress>({ ...idleDownloadProgress })
    const result = ref<DownloadResult | null>(null)
    const errorMessage = ref<string | null>(null)
    const showCorsFallback = ref(false)
    const localFile = shallowRef<File | null>(null)
    let activeController: AbortController | null = null

    async function download(details: XiaomiFastbootRomDetails, mirrorId: string): Promise<void> {
      activeController?.abort()
      const mirror = details.mirrors.find((item) => item.id === mirrorId)
      const verifiedMirror = mirror ? createSafeXiaomiRomMirror(mirror.url, details.filename) : null
      if (
        !mirror ||
        !verifiedMirror ||
        verifiedMirror.id !== mirror.id ||
        !isXiaomiDownloadMirror(verifiedMirror)
      ) {
        progress.value = { ...idleDownloadProgress, phase: 'error' }
        errorMessage.value = 'ROM 下載只允許使用 bn.d.miui.com。'
        return
      }

      const controller = new AbortController()
      activeController = controller
      result.value = null
      localFile.value = null
      errorMessage.value = null
      showCorsFallback.value = false

      try {
        result.value = await service.download(
          {
            filename: details.filename,
            url: verifiedMirror.url,
            expectedMd5: details.md5
          },
          {
            signal: controller.signal,
            onProgress(value) {
              if (activeController === controller) progress.value = value
            }
          }
        )
      } catch (error: unknown) {
        if (activeController !== controller) return
        const downloadError =
          error instanceof DownloadError
            ? error
            : new DownloadError('network', '無法下載 ROM，請稍後再試。')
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

    function selectLocalFile(file: File): void {
      if (!file.name.endsWith('.tgz')) {
        errorMessage.value = '請選擇副檔名為 .tgz 的 Fastboot ROM。'
        return
      }
      activeController?.abort()
      activeController = null
      localFile.value = file
      result.value = null
      errorMessage.value = null
      showCorsFallback.value = false
      progress.value = {
        phase: 'local-ready',
        bytesReceived: 0,
        totalBytes: file.size,
        percent: null
      }
    }

    function cancel(): void {
      activeController?.abort()
      activeController = null
      if (['choosing-destination', 'downloading', 'verifying'].includes(progress.value.phase)) {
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
      localFile.value = null
    }

    return {
      progress,
      result,
      errorMessage,
      showCorsFallback,
      localFile,
      download,
      selectLocalFile,
      cancel,
      reset
    }
  })
}

const downloadService = new BrowserStreamDownloader()

export const useXiaomiRomDownloadStore = createXiaomiRomDownloadStore(downloadService)
