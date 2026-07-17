import { defineStore } from 'pinia'
import { markRaw, ref, shallowRef } from 'vue'

import { featureFlags } from '@/config/features'
import {
  createNotCalculatedIntegrityEvidence,
  type RomIntegrityEvidence
} from '@/core/download/RomIntegrity'
import {
  browserRomIntegrityEvidenceService,
  type RomArchiveIntegrityEvidence,
  type RomIntegrityEvidenceService
} from '@/core/download/RomIntegrityEvidenceService'
import { WebUsbFastbootTransport } from '@/core/transports/fastboot/WebUsbFastbootTransport'

import type {
  ResolvedXiaomiFlashPlan,
  XiaomiFlashPlan,
  XiaomiResolvedFlashOperation
} from '../../flash-plan/types'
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
import { evaluateRomFlashPolicy } from '../services/romFlashPolicy'
import { sanitizeFlashLogMessage } from '../services/sanitizeFlashLog'
import type {
  RomFlashPolicyContext,
  XiaomiFlashExecutionProgress,
  XiaomiFlashIntegrityLogMetadata,
  XiaomiFlashLogEntry,
  XiaomiFlashSessionState,
  XiaomiPreflightResult,
  UnverifiedRomAcknowledgements
} from '../types'

function isBootloaderLockOperation(operation: XiaomiResolvedFlashOperation): boolean {
  return (
    operation.type === 'lock-bootloader' ||
    (operation.type === 'fastboot-command' && operation.risk === 'bootloader-lock')
  )
}

function requiresHighRiskCommandConfirmation(operation: XiaomiResolvedFlashOperation): boolean {
  return operation.type === 'fastboot-command' && operation.risk !== 'read-only'
}

export interface XiaomiFlashSessionDependencies {
  runtime: XiaomiFlashRuntimeSession
  preflight: XiaomiFastbootPreflightService
  executor: XiaomiFlashExecutor
  extractor: XiaomiImageExtractor
  verifier: XiaomiLocalTgzVerifier
  evidenceService?: RomIntegrityEvidenceService
  allowUnverifiedRomOverride: boolean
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
  const evidenceService = markRaw(
    dependencies.evidenceService ?? browserRomIntegrityEvidenceService
  )

  return defineStore(storeId, () => {
    const state = ref<XiaomiFlashSessionState>('idle')
    const codename = ref<string | null>(null)
    const sourceSafetyPassed = ref(false)
    const integrity = ref<RomIntegrityEvidence>(createNotCalculatedIntegrityEvidence())
    const unverifiedRomOverrideAccepted = ref(false)
    const acknowledgementTimestamp = ref<string | null>(null)
    const activePlan = shallowRef<XiaomiFlashPlan | null>(null)
    const activeResolvedPlan = shallowRef<ResolvedXiaomiFlashPlan | null>(null)
    const confirmedResolutionHash = ref<string | null>(null)
    const vendorCommandConfirmed = ref(false)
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
    let activePolicyContext: RomFlashPolicyContext | null = null

    function setStage(stage: XiaomiFlashSessionState): void {
      if (
        ['idle', 'rom-selected', 'details-loading', 'ready-to-download', 'downloading'].includes(
          stage
        )
      ) {
        state.value = stage
      }
    }

    async function verifyPackage(
      file: File,
      md5: string | null,
      sizeText: string | null,
      deviceCodename: string,
      referenceSource: string | null,
      safeSource: boolean
    ): Promise<void> {
      cancelActiveWork()
      resetResults()
      runtime.setSourceFile(file)
      sourceSafetyPassed.value = safeSource
      integrity.value = createNotCalculatedIntegrityEvidence()
      unverifiedRomOverrideAccepted.value = false
      acknowledgementTimestamp.value = null
      codename.value = deviceCodename.toLowerCase()
      const controller = new AbortController()
      activeController = controller
      state.value = 'inspecting'

      try {
        const evidence = await verifier.verify(file, md5, sizeText, referenceSource, {
          signal: controller.signal,
          onProgress(progress) {
            if (activeController === controller) md5Progress.value = progress
          }
        })
        if (activeController !== controller) return
        runtime.setIntegrityEvidence(evidence)
        integrity.value = evidence
        if (evidence.status === 'trusted-mismatch') {
          fail('TGZ 的 MD5 與可信參考值不符，此狀態永久禁止覆寫。')
          return
        }
        state.value = 'downloaded'
      } catch (error: unknown) {
        handleFailure(error, '無法驗證本機 TGZ。')
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    async function useIntegrityEvidence(
      file: File,
      evidence: RomArchiveIntegrityEvidence,
      deviceCodename: string,
      safeSource: boolean,
      options: { strict?: boolean; scriptHashes?: Record<string, string> } = {}
    ): Promise<boolean> {
      cancelActiveWork()
      resetResults()
      sourceSafetyPassed.value = safeSource
      codename.value = deviceCodename.toLowerCase()
      state.value = 'inspecting'

      try {
        const validation = await evidenceService.validate(file, evidence, options)
        if (!validation.valid) {
          fail(`完整性證據已失效，必須重新完整雜湊與掃描（${validation.reason}）。`)
          return false
        }
        if (evidence.status === 'trusted-mismatch') {
          fail('TGZ 的 MD5 與可信參考值不符，此狀態永久禁止覆寫。')
          return false
        }
        runtime.setSourceFile(file)
        runtime.setIntegrityEvidence(evidence)
        integrity.value = evidence
        state.value = 'downloaded'
        return true
      } catch (error: unknown) {
        handleFailure(error, '無法快速重新驗證 TGZ 完整性證據。')
        return false
      }
    }

    async function extractImages(
      inspection: XiaomiPackageInspection,
      plan: XiaomiFlashPlan,
      directory: XiaomiExtractionDirectoryHandle
    ): Promise<void> {
      const source = runtime.getSourceFile()
      const evidence = runtime.getIntegrityEvidence()
      if (
        !source ||
        evidence.status === 'not-calculated' ||
        evidence.status === 'trusted-mismatch' ||
        !evidence.calculatedMd5 ||
        (evidence.status === 'reference-unavailable' && !evidence.calculatedSha256)
      ) {
        fail('必須先完成 TGZ 所需的雜湊檢查，且 checksum 不得不相符。')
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
      activeResolvedPlan.value = null
      confirmedResolutionHash.value = null
      vendorCommandConfirmed.value = false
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
      const evidence = runtime.getIntegrityEvidence()
      if (!plan || evidence.status === 'not-calculated') {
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
          {
            integrity: evidence,
            tgzSafetyPassed: true,
            sourceSafetyPassed: sourceSafetyPassed.value,
            allowUnverifiedRomOverride: dependencies.allowUnverifiedRomOverride,
            unverifiedRomOverrideAccepted: unverifiedRomOverrideAccepted.value
          }
        )
        preflight.value = result
        activeResolvedPlan.value = result.resolvedPlan
        activePolicyContext = result.policyContext
        if (result.policy.hardBlockReasons.length > 0) {
          state.value = 'failed'
          errorMessage.value = 'Fastboot 執行前預檢未通過。'
        } else if (result.policy.overrideRequired && !result.policy.allowed) {
          state.value = 'awaiting-unverified-rom-authorization'
        } else {
          state.value = 'plan-ready'
        }
      } catch (error: unknown) {
        handleFailure(error, '無法連接或讀取 Fastboot 裝置。')
      }
    }

    async function startFlashing(): Promise<void> {
      const parsedPlan = activePlan.value
      const plan = activeResolvedPlan.value
      const currentPreflight = preflight.value
      if (
        !parsedPlan ||
        !plan ||
        !currentPreflight ||
        !activePolicyContext ||
        state.value !== 'plan-ready' ||
        confirmedResolutionHash.value !== plan.resolutionHash
      ) {
        fail('Fastboot 執行前預檢尚未通過。')
        return
      }
      if (
        plan.operations.some(requiresHighRiskCommandConfirmation) &&
        !vendorCommandConfirmed.value
      ) {
        fail('必須單獨確認 canonical BAT 中的高風險 literal Fastboot 指令。')
        return
      }
      const policy = evaluateRomFlashPolicy({
        ...activePolicyContext,
        unverifiedRomOverrideAccepted: unverifiedRomOverrideAccepted.value
      })
      preflight.value = { ...currentPreflight, passed: policy.allowed, policy }
      if (!policy.allowed) {
        fail('ROM 安全政策未通過，無法開始刷寫。')
        return
      }

      const controller = new AbortController()
      activeController = controller
      logs.value = []
      const lockIndex = plan.operations.findIndex(isBootloaderLockOperation)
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
        state.value = plan.operations.some(isBootloaderLockOperation)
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
      const plan = activeResolvedPlan.value
      if (
        state.value !== 'awaiting-lock-confirmation' ||
        !plan ||
        !codename.value ||
        enteredCodename.trim().toLowerCase() !== codename.value ||
        !explicitlyConfirmed ||
        !preflight.value?.policy.lockAllowed
      ) {
        errorMessage.value = '請輸入正確 codename 並完成第二次明確確認。'
        return
      }
      const locks = plan.operations
        .map((operation, index) => ({ operation, index }))
        .filter((item) => isBootloaderLockOperation(item.operation))
      if (locks.length === 0) {
        fail('FlashPlan 缺少重新鎖定操作。')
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
        for (const lock of locks) {
          await executor.executeLock(
            runtime.getTransport(),
            lock.operation as
              | Extract<XiaomiResolvedFlashOperation, { type: 'lock-bootloader' }>
              | Extract<XiaomiResolvedFlashOperation, { type: 'fastboot-command' }>,
            lock.index,
            appendLog
          )
        }
        await executor.executePostLock(runtime.getTransport(), plan, appendLog)
        state.value = 'completed'
        errorMessage.value = null
      } catch (error: unknown) {
        handleFailure(error, 'Bootloader 未重新鎖定。')
      }
    }

    function authorizeUnverifiedRom(
      enteredCodename: string,
      acknowledgements: UnverifiedRomAcknowledgements
    ): void {
      const currentPreflight = preflight.value
      if (
        state.value !== 'awaiting-unverified-rom-authorization' ||
        !currentPreflight ||
        !activePolicyContext ||
        !codename.value ||
        enteredCodename.trim().toLowerCase() !== codename.value ||
        !acknowledgements.understandsNoTrustedChecksum ||
        !acknowledgements.understandsLocalHashesAreNotOfficial ||
        !acknowledgements.acceptsDeviceRiskAndNoRelock
      ) {
        errorMessage.value = '請完成三項獨立確認並輸入正確的 codename。'
        return
      }

      const policy = evaluateRomFlashPolicy({
        ...activePolicyContext,
        unverifiedRomOverrideAccepted: true
      })
      if (!policy.allowed || policy.hardBlockReasons.length > 0 || policy.lockAllowed) {
        preflight.value = { ...currentPreflight, passed: false, policy }
        errorMessage.value = 'ROM 仍有不可覆寫的安全阻擋，無法繼續。'
        return
      }

      unverifiedRomOverrideAccepted.value = true
      acknowledgementTimestamp.value = new Date().toISOString()
      preflight.value = { ...currentPreflight, passed: true, policy }
      errorMessage.value = null
      state.value = 'plan-ready'
    }

    function confirmResolvedPlan(resolutionHash: string, confirmVendorCommand: boolean): void {
      const plan = activeResolvedPlan.value
      if (!plan || state.value !== 'plan-ready' || resolutionHash !== plan.resolutionHash) {
        confirmedResolutionHash.value = null
        vendorCommandConfirmed.value = false
        errorMessage.value = '最終操作清單已變更，請重新確認 ResolvedFlashPlan。'
        return
      }
      const containsVendorCommand = plan.operations.some(requiresHighRiskCommandConfirmation)
      confirmedResolutionHash.value = resolutionHash
      vendorCommandConfirmed.value = containsVendorCommand ? confirmVendorCommand : false
      errorMessage.value = null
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
      sourceSafetyPassed.value = false
      integrity.value = createNotCalculatedIntegrityEvidence()
      unverifiedRomOverrideAccepted.value = false
      acknowledgementTimestamp.value = null
      activePlan.value = null
      activeResolvedPlan.value = null
      confirmedResolutionHash.value = null
      vendorCommandConfirmed.value = false
      resetResults()
    }

    function exportLogs(includeProduct = false): Blob {
      const evidence = runtime.getIntegrityEvidence()
      const integrityMetadata: XiaomiFlashIntegrityLogMetadata = {
        integrityStatus: evidence.status,
        calculatedMd5: evidence.calculatedMd5,
        calculatedSha256: evidence.calculatedSha256,
        checksumReferenceSource: evidence.checksumReferenceSource,
        unverifiedRomOverrideAccepted: unverifiedRomOverrideAccepted.value,
        acknowledgementTimestamp: acknowledgementTimestamp.value,
        selectedMode: activePlan.value?.mode ?? null
      }
      const sanitizedLogs = logs.value.map((entry) => ({
        ...entry,
        message: sanitizeFlashLogMessage(entry.message)
      }))
      const payload = {
        exportedAt: new Date().toISOString(),
        state: state.value,
        codename: codename.value,
        canonicalScript: activeResolvedPlan.value?.canonicalScript ?? null,
        resolvedPlanHash: activeResolvedPlan.value?.resolutionHash ?? null,
        vendorCommandConfirmed: vendorCommandConfirmed.value,
        ...integrityMetadata,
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
      activePolicyContext = null
      execution.value = idleExecutionProgress()
      logs.value = []
      errorMessage.value = null
      activePlan.value = null
      activeResolvedPlan.value = null
      confirmedResolutionHash.value = null
      vendorCommandConfirmed.value = false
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
      activeResolvedPlan,
      confirmedResolutionHash,
      vendorCommandConfirmed,
      md5Progress,
      extractionProgress,
      preflight,
      integrity,
      execution,
      logs,
      errorMessage,
      setStage,
      verifyPackage,
      useIntegrityEvidence,
      extractImages,
      connectAndPreflight,
      authorizeUnverifiedRom,
      confirmResolvedPlan,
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
  verifier: new XiaomiLocalTgzVerifier(),
  allowUnverifiedRomOverride: featureFlags.allowUnverifiedRomOverride
})
