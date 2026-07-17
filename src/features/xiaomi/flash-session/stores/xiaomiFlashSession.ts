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
import type { FastbootTransport } from '@/core/transports/FastbootTransport'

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
import {
  PhysicalFastbootDryRunService,
  UNVERIFIED_ROM_AUTHORIZATION_REQUIRED
} from '../services/PhysicalFastbootDryRunService'
import { PhysicalFastbootExecutor } from '../services/PhysicalFastbootExecutor'
import { evaluatePhysicalOperationCapability } from '../services/physicalFastbootCapabilities'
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
import type {
  PhysicalExecutionConfirmations,
  PhysicalFastbootCapabilities,
  PhysicalFastbootReadinessReport,
  PhysicalFlashOperationLog,
  PhysicalFlashSessionState,
  PhysicalResolvedFastbootPlan,
  PhysicalValidationExecutionScope
} from '../physicalTypes'

function isBootloaderLockOperation(operation: XiaomiResolvedFlashOperation): boolean {
  return (
    operation.type === 'lock-bootloader' ||
    (operation.type === 'fastboot-command' &&
      (operation.risk === 'bootloader-lock' || operation.risk === 'bootloader-unlock'))
  )
}

function requiresHighRiskCommandConfirmation(operation: XiaomiResolvedFlashOperation): boolean {
  return operation.type === 'fastboot-command' && operation.risk !== 'read-only'
}

export interface XiaomiFlashSessionDependencies {
  runtime: XiaomiFlashRuntimeSession
  createTransport?: () => FastbootTransport
  preflight: XiaomiFastbootPreflightService
  executor: XiaomiFlashExecutor
  extractor: XiaomiImageExtractor
  verifier: XiaomiLocalTgzVerifier
  evidenceService?: RomIntegrityEvidenceService
  allowUnverifiedRomOverride: boolean
  physicalDryRun?: PhysicalFastbootDryRunService
  physicalExecutor?: PhysicalFastbootExecutor
  physicalCapabilities?: PhysicalFastbootCapabilities
  physicalValidationModeEnabled?: boolean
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
  const physicalDryRunService = markRaw(
    dependencies.physicalDryRun ?? new PhysicalFastbootDryRunService()
  )
  const physicalExecutor = markRaw(dependencies.physicalExecutor ?? new PhysicalFastbootExecutor())
  const physicalCapabilities = Object.freeze(
    dependencies.physicalCapabilities ?? {
      physicalFlashingEnabled: false,
      destructiveOperationsEnabled: false,
      bootloaderStateChangesEnabled: false,
      modeTransitionsEnabled: false
    }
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
    const physicalState = ref<PhysicalFlashSessionState>('idle')
    const physicalReadiness = shallowRef<PhysicalFastbootReadinessReport | null>(null)
    const physicalResolvedPlan = shallowRef<PhysicalResolvedFastbootPlan | null>(null)
    const physicalLogs = ref<PhysicalFlashOperationLog[]>([])
    const errorMessage = ref<string | null>(null)
    let activeController: AbortController | null = null
    let elapsedTimer: number | null = null
    let reconnectResolve: (() => void) | null = null
    let reconnectReject: ((reason: unknown) => void) | null = null
    let reconnectTarget: 'bootloader' | 'fastboot' | null = null
    let activePolicyContext: RomFlashPolicyContext | null = null
    let extractionDirectory: XiaomiExtractionDirectoryHandle | null = null
    let physicalReconnectResolve: (() => void) | null = null
    let physicalReconnectReject: ((reason: unknown) => void) | null = null
    let physicalReconnectTimer: number | null = null
    let physicalReconnectTarget: 'bootloader' | 'fastboot' | null = null
    let physicalReconnectPlanHash: string | null = null

    function getOrCreateTransport(): FastbootTransport {
      if (!runtime.hasTransport()) {
        const createTransport = dependencies.createTransport
        if (!createTransport) throw new Error('Fastboot transport factory 尚未設定。')
        runtime.setTransport(markRaw(createTransport()))
      }
      return runtime.getTransport()
    }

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
        runtime.setImageSources(result.sources)
        state.value = 'awaiting-device'
      } catch (error: unknown) {
        handleFailure(error, '無法提取 FlashPlan 引用的映像。')
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    function setPhysicalExtractionDirectory(directory: XiaomiExtractionDirectoryHandle): void {
      extractionDirectory = markRaw(directory)
      errorMessage.value = null
    }

    async function runPhysicalDryRun(
      inspection: XiaomiPackageInspection,
      plan: XiaomiFlashPlan
    ): Promise<void> {
      const source = runtime.getSourceFile()
      const evidence = runtime.getIntegrityEvidence()
      const archiveEvidence = runtime.getArchiveIntegrityEvidence()
      if (!source || !extractionDirectory) {
        fail('請先選擇已驗證的 ROM 與映像暫存目錄。')
        return
      }
      if (!archiveEvidence) {
        fail('Physical dry-run 需要完整的 ROM 分析與 integrity evidence。')
        return
      }
      if (evidence.status === 'trusted-mismatch' || evidence.status === 'not-calculated') {
        fail('ROM integrity 尚未通過，不能執行 physical dry-run。')
        return
      }

      cancelActiveWork()
      const controller = new AbortController()
      activeController = controller
      activePlan.value = plan
      activeResolvedPlan.value = null
      physicalResolvedPlan.value = null
      physicalReadiness.value = null
      physicalLogs.value = []
      errorMessage.value = null
      try {
        const evidenceValidation = await evidenceService.validate(source, archiveEvidence, {
          scriptHashes: archiveEvidence.scriptHashes
        })
        if (!evidenceValidation.valid) {
          throw new Error(
            `ROM integrity evidence 已失效，必須重新完整分析（${evidenceValidation.reason}）。`
          )
        }
        const result = await physicalDryRunService.run(
          getOrCreateTransport(),
          source,
          inspection,
          plan,
          extractionDirectory,
          {
            integrity: evidence,
            sourceSafetyPassed: sourceSafetyPassed.value,
            allowUnverifiedRomOverride: dependencies.allowUnverifiedRomOverride,
            unverifiedRomOverrideAccepted: unverifiedRomOverrideAccepted.value,
            evidenceReusable: true,
            fileIdentityValid: true,
            inventoryValid: plan.missingFiles.length === 0,
            capabilities: physicalCapabilities,
            signal: controller.signal,
            onState(nextState) {
              if (activeController === controller) physicalState.value = nextState
            },
            onExtractionProgress(progress) {
              if (activeController === controller) extractionProgress.value = progress
            }
          }
        )
        if (activeController !== controller) return
        runtime.setExtractedFiles(result.extracted.files)
        runtime.setImageSources(result.extracted.sources)
        preflight.value = result.preflight
        activeResolvedPlan.value = result.preflight.resolvedPlan
        activePolicyContext = result.preflight.policyContext
        physicalResolvedPlan.value = result.resolvedPlan
        physicalReadiness.value = result.readiness
        physicalState.value = 'ready-for-confirmation'
        state.value =
          !result.preflight.policy.allowed && result.preflight.policy.overrideRequired
            ? 'awaiting-unverified-rom-authorization'
            : result.readiness.readyForDryRun
              ? 'plan-ready'
              : 'failed'
        if (!result.readiness.readyForDryRun) {
          errorMessage.value = 'Physical dry-run 尚有阻擋項目。'
        }
      } catch (error: unknown) {
        physicalState.value =
          error instanceof DOMException && error.name === 'AbortError' ? 'stopped' : 'failed'
        handleFailure(error, 'Physical Fastboot dry-run 失敗。')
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
        await getOrCreateTransport().connect()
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
      const disabledCapability = plan.operations
        .map((operation, index) =>
          evaluatePhysicalOperationCapability(operation, physicalCapabilities, index)
        )
        .find((decision) => !decision.allowed)
      if (disabledCapability) {
        fail(disabledCapability.warning?.message ?? '實體 Fastboot runtime capability 未啟用。')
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

    async function startPhysicalFlashing(
      confirmations: PhysicalExecutionConfirmations,
      scope: PhysicalValidationExecutionScope = { type: 'full-plan' }
    ): Promise<void> {
      const plan = physicalResolvedPlan.value
      const readiness = physicalReadiness.value
      const parsedPlan = activePlan.value
      const source = runtime.getSourceFile()
      const archiveEvidence = runtime.getArchiveIntegrityEvidence()
      if (
        !plan ||
        !readiness ||
        !parsedPlan ||
        !source ||
        !archiveEvidence ||
        physicalState.value !== 'ready-for-confirmation' ||
        confirmations.planHash !== plan.planHash
      ) {
        fail('Physical ResolvedFlashPlan 尚未完成或 hash 已改變。')
        return
      }
      if (!runtime.getTransport().isConnected()) {
        fail('Fastboot transport 已中斷，請重新執行 dry-run。')
        return
      }

      const controller = new AbortController()
      activeController = controller
      physicalState.value = 'preflight'
      state.value = 'preflight'
      errorMessage.value = null
      try {
        const evidenceValidation = await evidenceService.validate(source, archiveEvidence, {
          scriptHashes: archiveEvidence.scriptHashes
        })
        if (!evidenceValidation.valid) {
          throw new Error(
            `ROM integrity evidence 已失效，必須重新完整分析（${evidenceValidation.reason}）。`
          )
        }
        const revalidated = await physicalDryRunService.revalidateExecution(
          runtime.getTransport(),
          parsedPlan,
          plan,
          runtime.getImageSources(),
          runtime.getExtractedFiles(),
          {
            integrity: archiveEvidence,
            sourceSafetyPassed: sourceSafetyPassed.value,
            allowUnverifiedRomOverride: dependencies.allowUnverifiedRomOverride,
            unverifiedRomOverrideAccepted: unverifiedRomOverrideAccepted.value,
            evidenceReusable: true,
            fileIdentityValid: true,
            inventoryValid: parsedPlan.missingFiles.length === 0,
            capabilities: physicalCapabilities
          }
        )
        if (activeController !== controller) return
        preflight.value = revalidated.preflight
        physicalReadiness.value = revalidated.readiness
        if (!revalidated.readiness.readyForExecution) {
          throw new Error(
            `執行前 readiness 失敗：${[
              ...revalidated.readiness.plan.blockingIssues,
              ...revalidated.readiness.plan.executionBlockingIssues
            ].join('；')}`
          )
        }
        physicalLogs.value = []
        physicalState.value = 'flashing'
        state.value = 'flashing'
        execution.value = {
          ...idleExecutionProgress(),
          totalOperations: plan.operations.length,
          startedAt: new Date().toISOString()
        }
        startElapsedTimer()
        const hasBootloaderStateChanges = plan.operations.some((item) =>
          isBootloaderLockOperation(item.operation)
        )
        const result = await physicalExecutor.execute(runtime.getTransport(), plan, {
          capabilities: physicalCapabilities,
          confirmations,
          imageSources: runtime.getImageSources(),
          signal: controller.signal,
          scope:
            scope.type === 'full-plan' && hasBootloaderStateChanges
              ? { type: 'before-bootloader-state-change' }
              : scope,
          physicalValidationModeEnabled: dependencies.physicalValidationModeEnabled ?? false,
          onLog(entry) {
            physicalLogs.value.push(entry)
          },
          onOperation(item, index, total) {
            execution.value.currentOperation = item.operation
            execution.value.currentOperationIndex = index
            execution.value.totalOperations = total
            execution.value.partitionProgress = null
          },
          onProgress(progress) {
            execution.value.partitionProgress = progress
          },
          onOperationComplete(completed) {
            execution.value.completedOperations = completed
          },
          onReconnectRequired: waitForPhysicalReconnect
        })
        if (activeController !== controller) return
        if (result.completed) {
          if (hasBootloaderStateChanges && scope.type === 'full-plan') {
            physicalState.value = 'ready-for-confirmation'
            state.value = 'awaiting-lock-confirmation'
          } else {
            physicalState.value = 'completed'
            state.value = 'completed'
          }
        } else {
          physicalState.value = 'stopped'
          state.value = 'cancelled'
        }
      } catch (error: unknown) {
        physicalState.value = 'failed'
        handleFailure(error, 'Physical Fastboot operation 失敗，後續操作未執行。')
      } finally {
        stopElapsedTimer()
        if (activeController === controller) activeController = null
      }
    }

    function requestPhysicalCancel(): void {
      if (!physicalExecutor.isRunning()) {
        activeController?.abort()
        return
      }
      physicalState.value = 'cancel-requested'
      physicalExecutor.requestCancel()
    }

    function waitForPhysicalReconnect(
      target: 'bootloader' | 'fastboot',
      expectedPlanHash: string
    ): Promise<void> {
      physicalState.value = 'reconnecting'
      state.value = 'waiting-reconnect'
      physicalReconnectTarget = target
      physicalReconnectPlanHash = expectedPlanHash
      if (physicalReconnectTimer !== null) window.clearTimeout(physicalReconnectTimer)
      return new Promise((resolve, reject) => {
        physicalReconnectResolve = resolve
        physicalReconnectReject = reject
        physicalReconnectTimer = window.setTimeout(() => {
          clearPhysicalReconnect()
          reject(new Error('Fastboot reconnect 逾時，後續 operation 已停止。'))
        }, 120_000)
      })
    }

    async function reconnectPhysicalDevice(): Promise<void> {
      const plan = physicalResolvedPlan.value
      if (physicalState.value !== 'reconnecting' || !physicalReconnectResolve || !plan) return
      try {
        if (physicalReconnectPlanHash !== plan.planHash) {
          throw new Error('Reconnect 前後 ResolvedFlashPlan hash 不一致。')
        }
        await runtime.getTransport().disconnect()
        // Must remain a direct consequence of the user's reconnect button gesture.
        await runtime.getTransport().connect()
        const product = await runtime.getTransport().getVariable('product')
        const expected = preflight.value?.identity.variables.product?.trim().toLowerCase()
        if (!product || !expected || product.trim().toLowerCase() !== expected) {
          throw new Error('重新連線的裝置 product 與原 session 不符。')
        }
        if (physicalReconnectTarget === 'fastboot') {
          const userspace = await runtime.getTransport().getVariable('is-userspace')
          if (!['1', 'yes', 'true'].includes(userspace?.trim().toLowerCase() ?? '')) {
            throw new Error('重新連線的裝置尚未進入 fastbootd。')
          }
        }
        if (physicalReconnectPlanHash !== physicalResolvedPlan.value?.planHash) {
          throw new Error('Reconnect 後 ResolvedFlashPlan hash 已改變。')
        }
        const resolve = physicalReconnectResolve
        clearPhysicalReconnect()
        physicalState.value = 'flashing'
        state.value = 'flashing'
        resolve()
      } catch (error: unknown) {
        const reject = physicalReconnectReject
        clearPhysicalReconnect()
        reject?.(error)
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
      const physicalPlan = physicalResolvedPlan.value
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
        if (physicalPlan) {
          if (physicalPlan.baseResolvedPlanHash !== plan.resolutionHash) {
            throw new Error('Bootloader 二次確認前的 plan hash 已改變。')
          }
          physicalState.value = 'flashing'
          state.value = 'flashing'
          const result = await physicalExecutor.execute(runtime.getTransport(), physicalPlan, {
            capabilities: physicalCapabilities,
            confirmations: {
              planHash: physicalPlan.planHash,
              primaryConfirmed: true,
              destructiveConfirmed: true,
              bootloaderStateChangeConfirmed: true,
              modeTransitionConfirmed: false,
              vendorCommandsConfirmed: true
            },
            imageSources: runtime.getImageSources(),
            scope: { type: 'bootloader-state-change-phase' },
            onLog(entry) {
              physicalLogs.value.push(entry)
            },
            onReconnectRequired: waitForPhysicalReconnect
          })
          if (!result.completed) throw new Error('Bootloader state change 已取消。')
          physicalState.value = 'completed'
          state.value = 'completed'
          errorMessage.value = null
          return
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
      if (physicalReadiness.value) {
        const executionBlockingIssues = physicalReadiness.value.plan.executionBlockingIssues.filter(
          (issue) => issue !== UNVERIFIED_ROM_AUTHORIZATION_REQUIRED
        )
        physicalReadiness.value = {
          ...physicalReadiness.value,
          readyForExecution:
            physicalReadiness.value.readyForDryRun && executionBlockingIssues.length === 0,
          plan: {
            ...physicalReadiness.value.plan,
            executionBlockingIssues
          }
        }
      }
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
      if (physicalExecutor.isRunning()) {
        requestPhysicalCancel()
        return
      }
      activeController?.abort()
      activeController = null
      reconnectReject?.(createAbortError())
      clearReconnect()
      stopElapsedTimer()
      clearPhysicalReconnect()
      if (!['idle', 'completed'].includes(state.value)) state.value = 'cancelled'
    }

    function reset(): void {
      cancel()
      if (runtime.hasTransport()) {
        void runtime.getTransport().disconnect()
      }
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
      physicalState.value = 'idle'
      physicalReadiness.value = null
      physicalResolvedPlan.value = null
      physicalLogs.value = []
      extractionDirectory = null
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
        physicalResolvedPlanHash: physicalResolvedPlan.value?.planHash ?? null,
        vendorCommandConfirmed: vendorCommandConfirmed.value,
        ...integrityMetadata,
        ...(includeProduct ? { product: preflight.value?.identity.variables.product ?? null } : {}),
        logs: sanitizedLogs,
        physicalLogs: physicalLogs.value.map((entry) => ({ ...entry }))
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

    function clearPhysicalReconnect(): void {
      if (physicalReconnectTimer !== null) window.clearTimeout(physicalReconnectTimer)
      physicalReconnectTimer = null
      physicalReconnectResolve = null
      physicalReconnectReject = null
      physicalReconnectTarget = null
      physicalReconnectPlanHash = null
    }

    function cancelActiveWork(): void {
      activeController?.abort()
      activeController = null
      reconnectReject?.(createAbortError())
      clearReconnect()
      physicalReconnectReject?.(createAbortError())
      clearPhysicalReconnect()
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
      physicalState.value = 'idle'
      physicalReadiness.value = null
      physicalResolvedPlan.value = null
      physicalLogs.value = []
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
      physicalState,
      physicalReadiness,
      physicalResolvedPlan,
      physicalLogs,
      setStage,
      verifyPackage,
      useIntegrityEvidence,
      extractImages,
      setPhysicalExtractionDirectory,
      runPhysicalDryRun,
      connectAndPreflight,
      authorizeUnverifiedRom,
      confirmResolvedPlan,
      startFlashing,
      startPhysicalFlashing,
      requestPhysicalCancel,
      reconnectPhysicalDevice,
      reconnectDevice,
      confirmBootloaderLock,
      cancel,
      reset,
      exportLogs
    }
  })
}

const runtime = new XiaomiFlashRuntimeSession()

export const useXiaomiFlashSessionStore = createXiaomiFlashSessionStore({
  runtime,
  createTransport: () => new WebUsbFastbootTransport(),
  preflight: new XiaomiFastbootPreflightService(),
  executor: new XiaomiFlashExecutor(),
  extractor: new XiaomiImageExtractor(),
  verifier: new XiaomiLocalTgzVerifier(),
  allowUnverifiedRomOverride: featureFlags.allowUnverifiedRomOverride,
  physicalDryRun: new PhysicalFastbootDryRunService(),
  physicalExecutor: new PhysicalFastbootExecutor(),
  physicalCapabilities: {
    physicalFlashingEnabled:
      featureFlags.experimentalFlashing && featureFlags.physicalFastbootFlashing,
    destructiveOperationsEnabled: featureFlags.destructiveFastbootOperations,
    bootloaderStateChangesEnabled: featureFlags.bootloaderStateChanges,
    modeTransitionsEnabled: featureFlags.fastbootModeTransitions
  },
  physicalValidationModeEnabled:
    import.meta.env.DEV &&
    featureFlags.experimentalFlashing &&
    featureFlags.physicalFastbootFlashing
})
