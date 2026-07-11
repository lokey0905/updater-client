import { defineStore } from 'pinia'
import { markRaw, ref, shallowRef } from 'vue'

import { WebUsbFastbootTransport } from '@/core/transports/fastboot/WebUsbFastbootTransport'

import type { XiaomiFlashOperation, XiaomiFlashPlan } from '../../flash-plan/types'
import {
  XiaomiImageExtractor,
  type XiaomiExtractionDirectoryHandle,
  type XiaomiImageExtractionProgress
} from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import { XiaomiFastbootPreflightService } from '../services/XiaomiFastbootPreflightService'
import { XiaomiFlashExecutionError, XiaomiFlashExecutor } from '../services/XiaomiFlashExecutor'
import { XiaomiFlashRuntimeSession } from '../services/XiaomiFlashRuntimeSession'
import {
  XiaomiLocalTgzVerifier,
  type XiaomiLocalTgzVerificationProgress
} from '../services/XiaomiLocalTgzVerifier'
import type {
  XiaomiFlashExecutionProgress,
  XiaomiFlashLogEntry,
  XiaomiFlashSessionState,
  XiaomiPreflightResult
} from '../types'

export interface XiaomiFlashSessionDependencies {
  runtime: XiaomiFlashRuntimeSession
  preflight: XiaomiFastbootPreflightService
  executor: XiaomiFlashExecutor
  extractor: XiaomiImageExtractor
  verifier: XiaomiLocalTgzVerifier
}

const idleExecutionProgress = (): XiaomiFlashExecutionProgress => ({
  completedOperations: 0,
  totalOperations: 0,
  currentOperationIndex: null,
  currentOperation: null,
  partitionProgress: null,
  startedAt: null,
  elapsedMs: 0
})

function createAbortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

export function createXiaomiFlashSessionStore(
  dependencies: XiaomiFlashSessionDependencies,
  storeId = 'xiaomi-flash-session'
) {
  const runtime = markRaw(dependencies.runtime)
  const preflightService = markRaw(dependencies.preflight)
  const executor = markRaw(dependencies.executor)
  const extractor = markRaw(dependencies.extractor)
  const verifier = markRaw(dependencies.verifier)

  return defineStore(storeId, () => {
    const state = ref<XiaomiFlashSessionState>('idle')
    const codename = ref<string | null>(null)
    const expectedMd5 = ref<string | null>(null)
    const activePlan = shallowRef<XiaomiFlashPlan | null>(null)
    const md5Progress = ref<XiaomiLocalTgzVerificationProgress | null>(null)
    const extractionProgress = ref<XiaomiImageExtractionProgress | null>(null)
    const preflight = ref<XiaomiPreflightResult | null>(null)
    const execution = ref<XiaomiFlashExecutionProgress>(idleExecutionProgress())
    const logs = ref<XiaomiFlashLogEntry[]>([])
    const errorMessage = ref<string | null>(null)
    let activeController: AbortController | null = null
    let elapsedTimer: number | null = null
    let reconnectResolve: (() => void) | null = null
    let reconnectReject: ((reason: unknown) => void) | null = null
    let reconnectTarget: 'bootloader' | 'fastboot' | null = null

    function setStage(stage: XiaomiFlashSessionState): void {
      if (
        ['idle', 'rom-selected', 'details-loading', 'ready-to-download', 'downloading'].includes(
          stage
        )
      ) {
        state.value = stage
      }
    }

    async function verifyPackage(file: File, md5: string, deviceCodename: string): Promise<void> {
      cancelActiveWork()
      resetResults()
      runtime.setSourceFile(file)
      expectedMd5.value = md5.toLowerCase()
      codename.value = deviceCodename.toLowerCase()
      const controller = new AbortController()
      activeController = controller
      state.value = 'inspecting'

      try {
        const calculated = await verifier.verify(file, md5, {
          signal: controller.signal,
          onProgress(progress) {
            if (activeController === controller) md5Progress.value = progress
          }
        })
        if (activeController !== controller) return
        runtime.markMd5Verified(calculated)
        state.value = 'downloaded'
      } catch (error: unknown) {
        handleFailure(error, '無法驗證本機 TGZ。')
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    async function extractImages(
      inspection: XiaomiPackageInspection,
      plan: XiaomiFlashPlan,
      directory: XiaomiExtractionDirectoryHandle
    ): Promise<void> {
      const source = runtime.getSourceFile()
      const md5 = expectedMd5.value
      if (!source || !md5 || !runtime.isMd5Verified(md5)) {
        fail('必須先完成 TGZ MD5 驗證。')
        return
      }
      if (!plan.executable) {
        fail('所選 FlashPlan 不可執行。')
        return
      }

      cancelActiveWork()
      const controller = new AbortController()
      activeController = controller
      activePlan.value = plan
      extractionProgress.value = {
        filesExtracted: 0,
        totalFiles: plan.referencedFiles.length,
        bytesExtracted: 0,
        currentPath: null
      }
      state.value = 'extracting'
      errorMessage.value = null

      try {
        const result = await extractor.extract(source, inspection, plan, directory, {
          signal: controller.signal,
          onProgress(progress) {
            if (activeController === controller) extractionProgress.value = progress
          }
        })
        if (activeController !== controller) return
        runtime.setExtractedFiles(result.files)
        state.value = 'awaiting-device'
      } catch (error: unknown) {
        handleFailure(error, '無法提取 FlashPlan 引用的映像。')
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    async function connectAndPreflight(): Promise<void> {
      const plan = activePlan.value
      const md5 = expectedMd5.value
      if (!plan || !md5) {
        fail('尚未選擇並提取 FlashPlan。')
        return
      }

      errorMessage.value = null
      try {
        // This is the only initial connection path and must be called by a button click.
        await runtime.getTransport().connect()
        state.value = 'preflight'
        const result = await preflightService.inspect(
          runtime.getTransport(),
          plan,
          runtime.getExtractedFiles(),
          runtime.isMd5Verified(md5)
        )
        preflight.value = result
        state.value = result.passed ? 'plan-ready' : 'failed'
        if (!result.passed) errorMessage.value = 'Fastboot 執行前預檢未通過。'
      } catch (error: unknown) {
        handleFailure(error, '無法連接或讀取 Fastboot 裝置。')
      }
    }

    async function startFlashing(): Promise<void> {
      const plan = activePlan.value
      if (!plan || !preflight.value?.passed || state.value !== 'plan-ready') {
        fail('Fastboot 執行前預檢尚未通過。')
        return
      }

      const controller = new AbortController()
      activeController = controller
      logs.value = []
      const lockIndex = plan.operations.findIndex(
        (operation) => operation.type === 'lock-bootloader'
      )
      execution.value = {
        ...idleExecutionProgress(),
        totalOperations: lockIndex < 0 ? plan.operations.length : lockIndex,
        startedAt: new Date().toISOString()
      }
      state.value = 'flashing'
      errorMessage.value = null
      startElapsedTimer()

      try {
        await executor.executeMain(runtime.getTransport(), plan, runtime.getExtractedFiles(), {
          signal: controller.signal,
          onLog: appendLog,
          onOperation(operation, index, total) {
            execution.value.currentOperation = operation
            execution.value.currentOperationIndex = index
            execution.value.totalOperations = total
            execution.value.partitionProgress = null
          },
          onProgress(progress) {
            execution.value.partitionProgress = progress
          },
          onOperationComplete(index) {
            execution.value.completedOperations = index + 1
          },
          onReconnectRequired: waitForReconnect
        })
        if (activeController !== controller) return
        state.value = plan.operations.some((operation) => operation.type === 'lock-bootloader')
          ? 'awaiting-lock-confirmation'
          : 'completed'
      } catch (error: unknown) {
        handleFailure(error, '刷寫已停止，後續操作與重新鎖定均未執行。')
      } finally {
        stopElapsedTimer()
        if (activeController === controller) activeController = null
      }
    }

    async function reconnectDevice(): Promise<void> {
      if (state.value !== 'waiting-reconnect' || !reconnectResolve) return
      try {
        await runtime.getTransport().disconnect()
        await runtime.getTransport().connect()
        const product = await runtime.getTransport().getVariable('product')
        const expectedProduct = preflight.value?.identity.variables.product
        if (
          !product ||
          !expectedProduct ||
          product.toLowerCase() !== expectedProduct.toLowerCase()
        ) {
          throw new Error('重新連接的裝置 product 與原裝置不符。')
        }
        if (reconnectTarget === 'fastboot') {
          const isUserspace = await runtime.getTransport().getVariable('is-userspace')
          if (isUserspace?.trim().toLowerCase() !== 'yes') {
            throw new Error('裝置尚未進入 userspace Fastboot（fastbootd）。')
          }
        }
        const resolve = reconnectResolve
        clearReconnect()
        state.value = 'flashing'
        resolve()
      } catch (error: unknown) {
        const reject = reconnectReject
        clearReconnect()
        reject?.(error)
      }
    }

    async function confirmBootloaderLock(
      enteredCodename: string,
      explicitlyConfirmed: boolean
    ): Promise<void> {
      const plan = activePlan.value
      if (
        state.value !== 'awaiting-lock-confirmation' ||
        !plan ||
        !codename.value ||
        enteredCodename.trim().toLowerCase() !== codename.value ||
        !explicitlyConfirmed
      ) {
        errorMessage.value = '請輸入正確 codename 並完成第二次明確確認。'
        return
      }
      const locks = plan.operations
        .map((operation, index) => ({ operation, index }))
        .filter(
          (
            item
          ): item is {
            operation: Extract<XiaomiFlashOperation, { type: 'lock-bootloader' }>
            index: number
          } => item.operation.type === 'lock-bootloader'
        )
      if (locks.length !== 1 || !locks[0]) {
        fail('FlashPlan 的重新鎖定操作數量不正確。')
        return
      }

      try {
        const product = await runtime.getTransport().getVariable('product')
        if (
          !product ||
          !plan.expectedProducts.some(
            (expected) => expected.toLowerCase() === product.toLowerCase()
          )
        ) {
          throw new Error('重新鎖定前的 product 再次檢查未通過。')
        }
        await executor.executeLock(
          runtime.getTransport(),
          locks[0].operation,
          locks[0].index,
          appendLog
        )
        await executor.executePostLock(runtime.getTransport(), plan, appendLog)
        state.value = 'completed'
        errorMessage.value = null
      } catch (error: unknown) {
        handleFailure(error, 'Bootloader 未重新鎖定。')
      }
    }

    function cancel(): void {
      activeController?.abort()
      activeController = null
      reconnectReject?.(createAbortError())
      clearReconnect()
      stopElapsedTimer()
      if (!['idle', 'completed'].includes(state.value)) state.value = 'cancelled'
    }

    function reset(): void {
      cancel()
      void runtime.getTransport().disconnect()
      runtime.reset()
      state.value = 'idle'
      codename.value = null
      expectedMd5.value = null
      activePlan.value = null
      resetResults()
    }

    function exportLogs(includeProduct = false): Blob {
      const sanitizedLogs = logs.value.map((entry) => ({
        ...entry,
        message:
          entry.message?.replace(/\bserial(?:no)?\s*[:=]\s*\S+/gi, 'serial=[redacted]') ?? null
      }))
      const payload = {
        exportedAt: new Date().toISOString(),
        state: state.value,
        codename: codename.value,
        mode: activePlan.value?.mode ?? null,
        ...(includeProduct ? { product: preflight.value?.identity.variables.product ?? null } : {}),
        logs: sanitizedLogs
      }
      return new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    }

    function waitForReconnect(target: 'bootloader' | 'fastboot'): Promise<void> {
      state.value = 'waiting-reconnect'
      reconnectTarget = target
      return new Promise((resolve, reject) => {
        reconnectResolve = resolve
        reconnectReject = reject
      })
    }

    function appendLog(entry: XiaomiFlashLogEntry): void {
      logs.value.push(entry)
    }

    function startElapsedTimer(): void {
      stopElapsedTimer()
      const started = performance.now()
      elapsedTimer = window.setInterval(() => {
        execution.value.elapsedMs = performance.now() - started
      }, 500)
    }

    function stopElapsedTimer(): void {
      if (elapsedTimer !== null) window.clearInterval(elapsedTimer)
      elapsedTimer = null
    }

    function clearReconnect(): void {
      reconnectResolve = null
      reconnectReject = null
      reconnectTarget = null
    }

    function cancelActiveWork(): void {
      activeController?.abort()
      activeController = null
      reconnectReject?.(createAbortError())
      clearReconnect()
      stopElapsedTimer()
    }

    function resetResults(): void {
      md5Progress.value = null
      extractionProgress.value = null
      preflight.value = null
      execution.value = idleExecutionProgress()
      logs.value = []
      errorMessage.value = null
      activePlan.value = null
    }

    function fail(message: string): void {
      state.value = 'failed'
      errorMessage.value = message
    }

    function handleFailure(error: unknown, fallback: string): void {
      if (error instanceof DOMException && error.name === 'AbortError') {
        state.value = 'cancelled'
        errorMessage.value = '操作已取消。'
        return
      }
      if (import.meta.env.DEV) console.error(error)
      fail(
        error instanceof XiaomiFlashExecutionError
          ? fallback
          : error instanceof Error
            ? error.message
            : fallback
      )
    }

    return {
      state,
      codename,
      activePlan,
      md5Progress,
      extractionProgress,
      preflight,
      execution,
      logs,
      errorMessage,
      setStage,
      verifyPackage,
      extractImages,
      connectAndPreflight,
      startFlashing,
      reconnectDevice,
      confirmBootloaderLock,
      cancel,
      reset,
      exportLogs
    }
  })
}

const transport = new WebUsbFastbootTransport()
const runtime = new XiaomiFlashRuntimeSession(transport)

export const useXiaomiFlashSessionStore = createXiaomiFlashSessionStore({
  runtime,
  preflight: new XiaomiFastbootPreflightService(),
  executor: new XiaomiFlashExecutor(),
  extractor: new XiaomiImageExtractor(),
  verifier: new XiaomiLocalTgzVerifier()
})
