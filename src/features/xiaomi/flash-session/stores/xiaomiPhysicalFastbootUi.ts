import { defineStore } from 'pinia'
import { markRaw, ref, shallowRef } from 'vue'

import { featureFlags } from '@/config/features'

import type { XiaomiExtractionDirectoryHandle } from '../../package/services/XiaomiImageExtractor'
import type {
  PhysicalDryRunUiState,
  PhysicalFastbootConfirmation,
  PhysicalFastbootConfirmationInput,
  PhysicalFastbootConnectionSummary,
  PhysicalFastbootDryRunUiResult,
  PhysicalFastbootReadinessReport,
  PhysicalFastbootUiEvent,
  PhysicalFlashOperationLog,
  PhysicalFlashSessionState,
  PhysicalResolvedFastbootPlan,
  PhysicalValidationExecutionScope
} from '../physicalTypes'
import type { XiaomiFlashExecutionProgress, XiaomiPreflightResult } from '../types'
import {
  createBrowserPhysicalFastbootUiOrchestrator,
  type PhysicalFastbootSessionDraft,
  type PhysicalFastbootUiOrchestrator,
  type PhysicalFastbootUiPolicyContext
} from '../services/PhysicalFastbootUiOrchestrator'

const disconnectedSummary = (): PhysicalFastbootConnectionSummary => ({
  connected: false,
  product: null,
  mode: 'unknown',
  bootloaderState: 'unknown'
})

const idleExecution = (): XiaomiFlashExecutionProgress => ({
  completedOperations: 0,
  totalOperations: 0,
  currentOperationIndex: null,
  currentOperation: null,
  partitionProgress: null,
  startedAt: null,
  elapsedMs: 0
})

export interface XiaomiPhysicalFastbootUiStoreDependencies {
  createOrchestrator?: (
    onEvent: (event: PhysicalFastbootUiEvent) => void
  ) => PhysicalFastbootUiOrchestrator
}

export function createXiaomiPhysicalFastbootUiStore(
  dependencies: XiaomiPhysicalFastbootUiStoreDependencies = {},
  storeId = 'xiaomi-physical-fastboot-ui'
) {
  return defineStore(storeId, () => {
    const physicalState = ref<PhysicalFlashSessionState>('idle')
    const dryRunState = ref<PhysicalDryRunUiState>('idle')
    const connection = ref<PhysicalFastbootConnectionSummary>(disconnectedSummary())
    const readiness = shallowRef<PhysicalFastbootReadinessReport | null>(null)
    const resolvedPlan = shallowRef<PhysicalResolvedFastbootPlan | null>(null)
    const preflight = shallowRef<XiaomiPreflightResult | null>(null)
    const execution = ref<XiaomiFlashExecutionProgress>(idleExecution())
    const logs = ref<PhysicalFlashOperationLog[]>([])
    const reconnectTarget = ref<'bootloader' | 'fastboot' | null>(null)
    const confirmationPrepared = ref(false)
    const errorCategory = ref<string | null>(null)
    const errorMessage = ref<string | null>(null)
    const extractionDirectorySelected = ref(false)
    let confirmation: PhysicalFastbootConfirmation | null = null
    let elapsedTimer: number | null = null

    const handleEvent = (event: PhysicalFastbootUiEvent): void => {
      switch (event.type) {
        case 'state-change':
          physicalState.value = event.state
          if (event.state === 'flashing') startElapsedTimer()
          if (['completed', 'stopped', 'failed', 'idle'].includes(event.state)) stopElapsedTimer()
          break
        case 'dry-run-state-change':
          dryRunState.value = event.state
          break
        case 'operation-started':
          execution.value.currentOperation = event.operation.operation
          execution.value.currentOperationIndex = event.sequenceIndex
          execution.value.totalOperations = event.total
          execution.value.partitionProgress = null
          break
        case 'transfer-progress':
          execution.value.partitionProgress = event.progress
          break
        case 'operation-completed':
          execution.value.completedOperations = event.completed
          break
        case 'operation-log':
          logs.value.push({ ...event.entry })
          break
        case 'operation-failed':
          errorCategory.value = event.category
          errorMessage.value = event.message
          break
        case 'reconnect-required':
          reconnectTarget.value = event.target
          break
        case 'completed':
          reconnectTarget.value = null
          break
      }
    }

    const orchestrator = markRaw(
      dependencies.createOrchestrator?.(handleEvent) ??
        createBrowserPhysicalFastbootUiOrchestrator(handleEvent)
    )

    async function connectDevice(): Promise<void> {
      if (physicalState.value === 'connecting') return
      clearError()
      try {
        connection.value = await orchestrator.connectDevice()
      } catch (error: unknown) {
        setError(error, 'usb-connection-failed', '無法連接 Fastboot 裝置。')
      }
    }

    function setExtractionDirectory(directory: XiaomiExtractionDirectoryHandle): void {
      orchestrator.setExtractionDirectory(markRaw(directory))
      extractionDirectorySelected.value = true
      invalidateResultState()
    }

    async function runDryRun(
      draft: PhysicalFastbootSessionDraft,
      policy: PhysicalFastbootUiPolicyContext
    ): Promise<void> {
      clearError()
      invalidateResultState()
      try {
        const input = orchestrator.createSessionInput(draft)
        const result = await orchestrator.runDryRun(input, policy)
        applyDryRunResult(result)
      } catch (error: unknown) {
        setError(error, 'dry-run-failed', '實體預檢與 dry-run 失敗。')
      }
    }

    function prepareConfirmation(
      acknowledgements: PhysicalFastbootConfirmationInput
    ): PhysicalFastbootConfirmation | null {
      const result = currentDryRunResult()
      if (!result) {
        setError(null, 'plan-missing', '請先完成實體預檢與 dry-run。')
        return null
      }
      try {
        confirmation = orchestrator.prepareConfirmation(result, acknowledgements)
        confirmationPrepared.value = true
        clearError()
        return confirmation
      } catch (error: unknown) {
        confirmation = null
        confirmationPrepared.value = false
        setError(error, 'confirmation-invalid', '無法建立目前計畫的確認 token。')
        return null
      }
    }

    async function execute(
      policy: PhysicalFastbootUiPolicyContext,
      scope: PhysicalValidationExecutionScope = { type: 'full-plan' }
    ): Promise<void> {
      if (
        !confirmation ||
        ['flashing', 'reconnecting', 'cancel-requested'].includes(physicalState.value)
      ) {
        if (!confirmation) setError(null, 'confirmation-required', '請先完成所有必要確認。')
        return
      }
      clearError()
      logs.value = []
      execution.value = {
        ...idleExecution(),
        totalOperations: resolvedPlan.value?.operations.length ?? 0,
        startedAt: new Date().toISOString()
      }
      try {
        await orchestrator.execute(confirmation, { policy, scope })
      } catch (error: unknown) {
        setError(error, 'fastboot-command-failed', '刷寫已停止，後續 operation 未執行。')
      }
    }

    function requestCancel(): void {
      orchestrator.requestCancel()
    }

    async function reconnectDevice(): Promise<void> {
      if (!reconnectTarget.value || physicalState.value !== 'reconnecting') return
      clearError()
      try {
        connection.value = await orchestrator.reconnectDevice()
        reconnectTarget.value = null
      } catch (error: unknown) {
        setError(error, 'reconnect-failed', '重新連線失敗，執行已停止。')
      }
    }

    async function disconnect(): Promise<void> {
      clearError()
      try {
        await orchestrator.disconnect()
        connection.value = disconnectedSummary()
        extractionDirectorySelected.value = false
        invalidateResultState()
      } catch (error: unknown) {
        setError(error, 'disconnect-failed', '無法安全中斷目前 Fastboot session。')
      }
    }

    async function reset(options: { disconnect?: boolean } = {}): Promise<void> {
      try {
        await orchestrator.reset(options)
      } catch (error: unknown) {
        setError(error, 'reset-failed', '無法重設目前 Fastboot session。')
        return
      }
      if (options.disconnect) connection.value = disconnectedSummary()
      extractionDirectorySelected.value = false
      invalidateResultState()
      logs.value = []
      execution.value = idleExecution()
      clearError()
    }

    function invalidate(): void {
      confirmation = null
      confirmationPrepared.value = false
      invalidateResultState()
      void orchestrator.reset().catch((error: unknown) => {
        setError(error, 'invalidation-failed', '無法清理舊的 physical dry-run。')
      })
    }

    function exportLogs(metadata: { codename: string; version: string; filename: string }): Blob {
      const payload = {
        exportedAt: new Date().toISOString(),
        state: physicalState.value,
        rom: metadata,
        deviceProduct: connection.value.product,
        planHash: resolvedPlan.value?.planHash ?? null,
        completedOperations: execution.value.completedOperations,
        totalOperations: execution.value.totalOperations,
        errorCategory: errorCategory.value,
        logs: logs.value.map((entry) => ({ ...entry }))
      }
      return new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    }

    function applyDryRunResult(result: PhysicalFastbootDryRunUiResult): void {
      readiness.value = result.readiness
      resolvedPlan.value = result.resolvedPlan
      preflight.value = result.preflight
      connection.value = {
        connected: true,
        product: result.readiness.device.product,
        mode:
          result.readiness.device.isUserspace === true
            ? 'fastbootd'
            : result.readiness.device.isUserspace === false
              ? 'bootloader-fastboot'
              : 'unknown',
        bootloaderState:
          result.readiness.device.unlocked === true
            ? 'unlocked'
            : result.readiness.device.unlocked === false
              ? 'locked'
              : 'unknown'
      }
      physicalState.value = result.readiness.readyForDryRun ? 'ready-for-confirmation' : 'failed'
      dryRunState.value = result.readiness.readyForDryRun ? 'ready' : 'blocked'
    }

    function currentDryRunResult(): PhysicalFastbootDryRunUiResult | null {
      if (!preflight.value || !resolvedPlan.value || !readiness.value) return null
      return {
        preflight: preflight.value,
        resolvedPlan: resolvedPlan.value,
        readiness: readiness.value
      }
    }

    function invalidateResultState(): void {
      readiness.value = null
      resolvedPlan.value = null
      preflight.value = null
      confirmation = null
      confirmationPrepared.value = false
      reconnectTarget.value = null
      if (!['flashing', 'reconnecting', 'cancel-requested'].includes(physicalState.value)) {
        physicalState.value = 'idle'
      }
      dryRunState.value = 'idle'
    }

    function clearError(): void {
      errorCategory.value = null
      errorMessage.value = null
    }

    function setError(error: unknown, fallbackCategory: string, fallbackMessage: string): void {
      const categorized =
        error && typeof error === 'object' && 'category' in error
          ? String(error.category)
          : fallbackCategory
      errorCategory.value = categorized
      errorMessage.value = error instanceof Error ? error.message : fallbackMessage
      if (['transport-disconnected', 'usb-connection-failed'].includes(categorized)) {
        connection.value = disconnectedSummary()
        confirmation = null
        confirmationPrepared.value = false
      }
      if (!['reconnecting', 'cancel-requested'].includes(physicalState.value)) {
        physicalState.value = 'failed'
      }
      if (import.meta.env.DEV && error) console.error(error)
    }

    function startElapsedTimer(): void {
      if (elapsedTimer !== null) return
      const started = performance.now() - execution.value.elapsedMs
      elapsedTimer = window.setInterval(() => {
        execution.value.elapsedMs = performance.now() - started
      }, 500)
    }

    function stopElapsedTimer(): void {
      if (elapsedTimer !== null) window.clearInterval(elapsedTimer)
      elapsedTimer = null
    }

    return {
      physicalState,
      dryRunState,
      connection,
      readiness,
      resolvedPlan,
      preflight,
      execution,
      logs,
      reconnectTarget,
      confirmationPrepared,
      errorCategory,
      errorMessage,
      extractionDirectorySelected,
      connectDevice,
      setExtractionDirectory,
      runDryRun,
      prepareConfirmation,
      execute,
      requestCancel,
      reconnectDevice,
      disconnect,
      reset,
      invalidate,
      exportLogs
    }
  })
}

export const useXiaomiPhysicalFastbootUiStore = createXiaomiPhysicalFastbootUiStore({
  createOrchestrator: createBrowserPhysicalFastbootUiOrchestrator
})

export const browserPhysicalFastbootCapabilities = Object.freeze({
  physicalFlashingEnabled:
    featureFlags.experimentalFlashing && featureFlags.physicalFastbootFlashing,
  destructiveOperationsEnabled: featureFlags.destructiveFastbootOperations,
  bootloaderStateChangesEnabled: featureFlags.bootloaderStateChanges,
  modeTransitionsEnabled: featureFlags.fastbootModeTransitions
})
