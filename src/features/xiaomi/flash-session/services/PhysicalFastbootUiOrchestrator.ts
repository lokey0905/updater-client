import { featureFlags } from '@/config/features'
import {
  browserRomIntegrityEvidenceService,
  type RomIntegrityEvidenceService
} from '@/core/download/RomIntegrityEvidenceService'
import type { PhysicalFastbootTransport } from '@/core/transports/FastbootTransport'
import { FastbootTransportError } from '@/core/transports/fastboot/FastbootTransportError'
import { WebUsbFastbootTransport } from '@/core/transports/fastboot/WebUsbFastbootTransport'

import type { XiaomiExtractionDirectoryHandle } from '../../package/services/XiaomiImageExtractor'
import type {
  PhysicalDryRunUiState,
  PhysicalFastbootCapabilities,
  PhysicalFastbootConfirmation,
  PhysicalFastbootConfirmationInput,
  PhysicalFastbootConnectionSummary,
  PhysicalFastbootDryRunUiResult,
  PhysicalFastbootSessionInput,
  PhysicalFastbootUiEvent,
  PhysicalFlashSessionState,
  PhysicalValidationExecutionScope
} from '../physicalTypes'
import {
  operationChangesBootloaderState,
  operationChangesMode,
  operationIsDestructive
} from './physicalFastbootCapabilities'
import {
  PhysicalFastbootDryRunService,
  type PhysicalFastbootDryRunResult
} from './PhysicalFastbootDryRunService'
import {
  PhysicalFastbootExecutor,
  type PhysicalFastbootExecutionResult
} from './PhysicalFastbootExecutor'

export interface PhysicalFastbootUiPolicyContext {
  sourceSafetyPassed: boolean
  allowUnverifiedRomOverride: boolean
  unverifiedRomOverrideAccepted: boolean
}

export interface PhysicalFastbootSessionDraft {
  rom: PhysicalFastbootSessionInput['rom']
  archive: PhysicalFastbootSessionInput['archive']
  plan: PhysicalFastbootSessionInput['plan']
  capabilities: PhysicalFastbootCapabilities
}

export interface PhysicalFastbootUiOrchestratorOptions {
  createTransport?: () => PhysicalFastbootTransport
  dryRunService?: PhysicalFastbootDryRunService
  executor?: PhysicalFastbootExecutor
  evidenceService?: RomIntegrityEvidenceService
  physicalValidationModeEnabled?: boolean
  reconnectTimeoutMs?: number
  onEvent?: (event: PhysicalFastbootUiEvent) => void
}

export interface PhysicalFastbootExecuteOptions {
  policy: PhysicalFastbootUiPolicyContext
  scope?: PhysicalValidationExecutionScope
}

export class PhysicalFastbootUiOrchestrationError extends Error {
  readonly category: string

  constructor(category: string, message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'PhysicalFastbootUiOrchestrationError'
    this.category = category
  }
}

function normalizeBoolean(value: string | null): boolean | null {
  const normalized = value?.trim().toLowerCase()
  if (normalized === 'yes' || normalized === 'true' || normalized === '1') return true
  if (normalized === 'no' || normalized === 'false' || normalized === '0') return false
  return null
}

function connectionSummary(
  product: string | null = null,
  isUserspace: boolean | null = null,
  unlocked: boolean | null = null
): PhysicalFastbootConnectionSummary {
  return {
    connected: true,
    product,
    mode:
      isUserspace === true
        ? 'fastbootd'
        : isUserspace === false
          ? 'bootloader-fastboot'
          : 'unknown',
    bootloaderState: unlocked === true ? 'unlocked' : unlocked === false ? 'locked' : 'unknown'
  }
}

function isVendorConfirmationRequired(result: PhysicalFastbootDryRunUiResult): boolean {
  return result.resolvedPlan.operations.some(
    ({ operation }) =>
      operation.type === 'fastboot-command' &&
      (operation.risk === 'opaque-vendor' || operation.risk === 'vendor-state-change')
  )
}

function classifyError(error: unknown, fallback: string): string {
  if (error instanceof PhysicalFastbootUiOrchestrationError) return error.category
  if (error instanceof FastbootTransportError) {
    const categories: Record<FastbootTransportError['code'], string> = {
      unsupported: 'browser-unsupported',
      'not-connected': 'transport-disconnected',
      permission: 'usb-permission-denied',
      disconnected: 'transport-disconnected',
      'invalid-argument': 'invalid-fastboot-command',
      device: 'usb-connection-failed',
      cancelled: 'usb-selection-cancelled'
    }
    return categories[error.code]
  }
  const message = error instanceof Error ? error.message.toLowerCase() : ''
  if (message.includes('product')) return 'product-mismatch'
  if (message.includes('unlock') || message.includes('locked')) return 'bootloader-locked'
  if (message.includes('anti')) return 'anti-rollback-failure'
  if (message.includes('crc')) return 'crc-unresolved'
  if (message.includes('integrity') || message.includes('checksum')) return 'integrity-failed'
  if (message.includes('映像') || message.includes('image')) return 'image-extraction-failed'
  if (message.includes('分區') || message.includes('partition'))
    return 'partition-resolution-failed'
  if (message.includes('capability')) return 'runtime-capability-unavailable'
  if (message.includes('disconnect') || message.includes('中斷')) return 'transport-disconnected'
  return fallback
}

export class PhysicalFastbootUiOrchestrator {
  private readonly createTransport: () => PhysicalFastbootTransport
  private readonly dryRunService: PhysicalFastbootDryRunService
  private readonly executor: PhysicalFastbootExecutor
  private readonly evidenceService: RomIntegrityEvidenceService
  private readonly physicalValidationModeEnabled: boolean
  private readonly reconnectTimeoutMs: number
  private readonly onEvent?: (event: PhysicalFastbootUiEvent) => void
  private readonly issuedConfirmations = new WeakSet<PhysicalFastbootConfirmation>()

  private transport: PhysicalFastbootTransport | null = null
  private extractionDirectory: XiaomiExtractionDirectoryHandle | null = null
  private input: PhysicalFastbootSessionInput | null = null
  private dryRunResult: PhysicalFastbootDryRunResult | null = null
  private cleanupPromise: Promise<void> = Promise.resolve()
  private reconnect: {
    target: 'bootloader' | 'fastboot'
    planHash: string
    resolve: () => void
    reject: (reason: unknown) => void
    timer: number
  } | null = null

  constructor(options: PhysicalFastbootUiOrchestratorOptions = {}) {
    this.createTransport = options.createTransport ?? (() => new WebUsbFastbootTransport())
    this.dryRunService = options.dryRunService ?? new PhysicalFastbootDryRunService()
    this.executor = options.executor ?? new PhysicalFastbootExecutor()
    this.evidenceService = options.evidenceService ?? browserRomIntegrityEvidenceService
    this.physicalValidationModeEnabled = options.physicalValidationModeEnabled ?? false
    this.reconnectTimeoutMs = options.reconnectTimeoutMs ?? 120_000
    this.onEvent = options.onEvent
  }

  setExtractionDirectory(directory: XiaomiExtractionDirectoryHandle): void {
    this.extractionDirectory = directory
    this.invalidateDryRun()
  }

  async connectDevice(): Promise<PhysicalFastbootConnectionSummary> {
    if (this.transport?.isConnected()) return connectionSummary()
    // Transport creation and requestDevice remain a direct consequence of this method's UI click.
    const transport = this.transport ?? this.createTransport()
    this.transport = transport
    this.emit({ type: 'state-change', state: 'connecting' })
    try {
      await transport.connect()
      this.invalidateDryRun()
      this.emit({ type: 'state-change', state: 'idle' })
      return connectionSummary()
    } catch (error: unknown) {
      this.transport = null
      this.emit({ type: 'state-change', state: 'failed' })
      throw new PhysicalFastbootUiOrchestrationError(
        classifyError(error, 'usb-connection-failed'),
        error instanceof Error ? error.message : '無法連接 Fastboot 裝置。',
        error
      )
    }
  }

  createSessionInput(draft: PhysicalFastbootSessionDraft): PhysicalFastbootSessionInput {
    const transport = this.transport
    if (!transport?.isConnected()) {
      throw new PhysicalFastbootUiOrchestrationError(
        'transport-disconnected',
        '請先由「連接 Fastboot 裝置」按鈕完成 WebUSB 連線。'
      )
    }
    const input: PhysicalFastbootSessionInput = { ...draft, transport }
    this.assertInput(input)
    return input
  }

  async runDryRun(
    input: PhysicalFastbootSessionInput,
    policy: PhysicalFastbootUiPolicyContext
  ): Promise<PhysicalFastbootDryRunUiResult> {
    this.assertInput(input)
    if (input.transport !== this.transport || !input.transport.isConnected()) {
      throw new PhysicalFastbootUiOrchestrationError(
        'transport-disconnected',
        '目前 session 的 Fastboot transport 已中斷。'
      )
    }
    if (!this.extractionDirectory) {
      throw new PhysicalFastbootUiOrchestrationError(
        'extraction-directory-missing',
        '請先選擇 ROM 映像暫存工作目錄。'
      )
    }
    if (this.executor.isRunning()) {
      throw new PhysicalFastbootUiOrchestrationError(
        'session-busy',
        '目前已有 Fastboot execution session 執行中。'
      )
    }

    await this.cleanupDryRunArtifacts()
    this.input = input
    this.emitDryRun('validating-file')
    const validation = await this.evidenceService.validate(
      input.archive.file,
      input.archive.integrityEvidence,
      { scriptHashes: input.archive.integrityEvidence.scriptHashes }
    )
    if (!validation.valid) {
      this.emitDryRun('blocked')
      throw new PhysicalFastbootUiOrchestrationError(
        'rom-identity-changed',
        `ROM identity 已變更，必須重新完整分析（${validation.reason}）。`
      )
    }

    this.emitDryRun('resolving-conditionals')
    try {
      const result = await this.dryRunService.run(
        input.transport,
        input.archive.file,
        input.archive.inspection,
        input.plan.parsedPlan,
        this.extractionDirectory,
        {
          integrity: input.archive.integrityEvidence,
          sourceSafetyPassed: policy.sourceSafetyPassed,
          allowUnverifiedRomOverride: policy.allowUnverifiedRomOverride,
          unverifiedRomOverrideAccepted: policy.unverifiedRomOverrideAccepted,
          evidenceReusable: true,
          fileIdentityValid: true,
          inventoryValid: input.plan.parsedPlan.missingFiles.length === 0,
          capabilities: input.capabilities,
          onState: (state) => this.mapDryRunState(state)
        }
      )
      this.emitDryRun('freezing-plan')
      this.dryRunResult = Object.freeze(result)
      const output: PhysicalFastbootDryRunUiResult = Object.freeze({
        preflight: result.preflight,
        resolvedPlan: result.resolvedPlan,
        readiness: result.readiness
      })
      this.emitDryRun(result.readiness.readyForDryRun ? 'ready' : 'blocked')
      return output
    } catch (error: unknown) {
      this.emitDryRun(
        error instanceof DOMException && error.name === 'AbortError' ? 'idle' : 'failed'
      )
      throw new PhysicalFastbootUiOrchestrationError(
        classifyError(error, 'dry-run-failed'),
        error instanceof Error ? error.message : '實體預檢與 dry-run 失敗。',
        error
      )
    }
  }

  prepareConfirmation(
    result: PhysicalFastbootDryRunUiResult,
    acknowledgements: PhysicalFastbootConfirmationInput
  ): PhysicalFastbootConfirmation {
    const input = this.requireCurrentInput()
    if (!this.dryRunResult || result.resolvedPlan !== this.dryRunResult.resolvedPlan) {
      throw new PhysicalFastbootUiOrchestrationError(
        'plan-hash-mismatch',
        'Dry-run result 已失效，請重新執行裝置預檢。'
      )
    }
    const token: PhysicalFastbootConfirmation = Object.freeze({
      planHash: result.resolvedPlan.planHash,
      fileToken: input.archive.fileToken,
      confirmedAt: Date.now(),
      ...acknowledgements
    })
    this.issuedConfirmations.add(token)
    return token
  }

  async execute(
    confirmation: PhysicalFastbootConfirmation,
    options: PhysicalFastbootExecuteOptions
  ): Promise<PhysicalFastbootExecutionResult> {
    const input = this.requireCurrentInput()
    const current = this.dryRunResult
    if (!current || !this.issuedConfirmations.has(confirmation)) {
      throw new PhysicalFastbootUiOrchestrationError(
        'confirmation-invalid',
        '執行確認不是由目前 session 建立。'
      )
    }
    if (
      confirmation.planHash !== current.resolvedPlan.planHash ||
      confirmation.fileToken !== input.archive.fileToken
    ) {
      this.invalidateDryRun()
      throw new PhysicalFastbootUiOrchestrationError(
        'confirmation-invalid',
        '確認綁定的 File token 或 ResolvedFlashPlan hash 已改變。'
      )
    }
    this.assertConfirmationRequirements(current, confirmation)
    if (!input.transport.isConnected()) {
      this.invalidateDryRun()
      throw new PhysicalFastbootUiOrchestrationError(
        'transport-disconnected',
        'Fastboot transport 已中斷，請重新執行 dry-run。'
      )
    }

    this.emit({ type: 'state-change', state: 'preflight' })
    const validation = await this.evidenceService.validate(
      input.archive.file,
      input.archive.integrityEvidence,
      { scriptHashes: input.archive.integrityEvidence.scriptHashes }
    )
    if (!validation.valid) {
      this.invalidateDryRun()
      throw new PhysicalFastbootUiOrchestrationError(
        'rom-identity-changed',
        `ROM integrity evidence 已失效（${validation.reason}）。`
      )
    }
    const revalidated = await this.dryRunService.revalidateExecution(
      input.transport,
      input.plan.parsedPlan,
      current.resolvedPlan,
      current.extracted.sources,
      current.extracted.files,
      {
        integrity: input.archive.integrityEvidence,
        sourceSafetyPassed: options.policy.sourceSafetyPassed,
        allowUnverifiedRomOverride: options.policy.allowUnverifiedRomOverride,
        unverifiedRomOverrideAccepted: options.policy.unverifiedRomOverrideAccepted,
        evidenceReusable: true,
        fileIdentityValid: true,
        inventoryValid: input.plan.parsedPlan.missingFiles.length === 0,
        capabilities: input.capabilities
      }
    )
    if (!revalidated.readiness.readyForExecution) {
      throw new PhysicalFastbootUiOrchestrationError(
        'readiness-failed',
        [
          ...revalidated.readiness.plan.blockingIssues,
          ...revalidated.readiness.plan.executionBlockingIssues
        ].join('；') || '執行前 readiness 未通過。'
      )
    }
    if (current.resolvedPlan.planHash !== confirmation.planHash) {
      throw new PhysicalFastbootUiOrchestrationError(
        'plan-hash-mismatch',
        '執行前 ResolvedFlashPlan hash 已改變。'
      )
    }

    let activeItemIndex = -1
    let activeImageBytes = 0
    this.emit({ type: 'state-change', state: 'flashing' })
    try {
      const result = await this.executor.execute(input.transport, current.resolvedPlan, {
        capabilities: input.capabilities,
        confirmations: {
          planHash: confirmation.planHash,
          primaryConfirmed: confirmation.generalConfirmed,
          destructiveConfirmed: confirmation.destructiveConfirmed,
          bootloaderStateChangeConfirmed: confirmation.bootloaderStateConfirmed,
          modeTransitionConfirmed: confirmation.modeTransitionConfirmed,
          vendorCommandsConfirmed: confirmation.vendorCommandsConfirmed
        },
        imageSources: current.extracted.sources,
        scope: options.scope,
        physicalValidationModeEnabled: this.physicalValidationModeEnabled,
        onOperation: (item, sequenceIndex, total) => {
          activeItemIndex = item.index
          activeImageBytes = item.imageSize ?? 0
          this.emit({
            type: 'operation-started',
            index: item.index,
            operation: item,
            sequenceIndex,
            total
          })
        },
        onProgress: (progress) => {
          this.emit({
            type: 'transfer-progress',
            index: activeItemIndex,
            progress,
            transferredBytes: Math.round(activeImageBytes * progress.fraction),
            totalBytes: activeImageBytes
          })
        },
        onOperationComplete: (completed, total) => {
          this.emit({
            type: 'operation-completed',
            index: activeItemIndex,
            completed,
            total
          })
        },
        onLog: (entry) => this.emit({ type: 'operation-log', entry }),
        onReconnectRequired: (target, expectedPlanHash) =>
          this.waitForReconnect(target, expectedPlanHash)
      })
      if (result.completed) {
        this.emit({ type: 'state-change', state: 'completed' })
        this.emit({ type: 'completed' })
      } else {
        this.emit({ type: 'state-change', state: 'stopped' })
      }
      return result
    } catch (error: unknown) {
      const category =
        error instanceof Error && 'category' in error && typeof error.category === 'string'
          ? error.category
          : classifyError(error, 'fastboot-command-failed')
      this.emit({
        type: 'operation-failed',
        index: activeItemIndex,
        category,
        message: error instanceof Error ? error.message : 'Fastboot operation 失敗。'
      })
      this.emit({ type: 'state-change', state: 'failed' })
      throw error
    }
  }

  requestCancel(): void {
    if (!this.executor.isRunning()) return
    this.emit({ type: 'state-change', state: 'cancel-requested' })
    this.executor.requestCancel()
  }

  async reconnectDevice(): Promise<PhysicalFastbootConnectionSummary> {
    const pending = this.reconnect
    const input = this.requireCurrentInput()
    if (!pending) {
      throw new PhysicalFastbootUiOrchestrationError(
        'reconnect-not-required',
        '目前沒有等待重新連線的 Fastboot operation。'
      )
    }
    try {
      await input.transport.disconnect()
      // connect() is called only from the explicit reconnect button action.
      await input.transport.connect()
      const product = await input.transport.getVariable('product')
      const expectedProduct = this.dryRunResult?.readiness.device.product?.trim().toLowerCase()
      if (!product || !expectedProduct || product.trim().toLowerCase() !== expectedProduct) {
        throw new PhysicalFastbootUiOrchestrationError(
          'product-mismatch',
          '重新連線的裝置 product 與目前 session 不符。'
        )
      }
      const userspace = normalizeBoolean(await input.transport.getVariable('is-userspace'))
      if (pending.target === 'fastboot' && userspace !== true) {
        throw new PhysicalFastbootUiOrchestrationError(
          'fastboot-mode-mismatch',
          '重新連線的裝置尚未進入 fastbootd。'
        )
      }
      if (pending.planHash !== this.dryRunResult?.resolvedPlan.planHash) {
        throw new PhysicalFastbootUiOrchestrationError(
          'plan-hash-mismatch',
          'Reconnect 前後 ResolvedFlashPlan hash 不一致。'
        )
      }
      this.clearReconnect()
      pending.resolve()
      this.emit({ type: 'state-change', state: 'flashing' })
      return connectionSummary(
        product,
        userspace,
        this.dryRunResult?.readiness.device.unlocked ?? null
      )
    } catch (error: unknown) {
      this.clearReconnect()
      pending.reject(error)
      throw error
    }
  }

  async disconnect(): Promise<void> {
    if (this.executor.isRunning()) {
      throw new PhysicalFastbootUiOrchestrationError(
        'session-busy',
        'Fastboot operation 執行中不能強制中斷；請要求在目前操作完成後停止。'
      )
    }
    this.clearReconnect()
    await this.transport?.disconnect()
    await this.cleanupDryRunArtifacts()
    this.transport = null
    this.input = null
    this.emit({ type: 'state-change', state: 'idle' })
    this.emitDryRun('idle')
  }

  async reset(options: { disconnect?: boolean } = {}): Promise<void> {
    if (this.executor.isRunning()) {
      throw new PhysicalFastbootUiOrchestrationError(
        'session-busy',
        'Fastboot operation 尚未停止，不能重設 session。'
      )
    }
    this.clearReconnect()
    await this.cleanupDryRunArtifacts()
    this.input = null
    this.extractionDirectory = null
    if (options.disconnect) {
      await this.transport?.disconnect()
      this.transport = null
    }
    this.emit({ type: 'state-change', state: 'idle' })
    this.emitDryRun('idle')
  }

  isConnected(): boolean {
    return this.transport?.isConnected() ?? false
  }

  private assertInput(input: PhysicalFastbootSessionInput): void {
    const { file, fileToken, integrityEvidence, inspection } = input.archive
    if (fileToken !== integrityEvidence.fileToken) {
      throw new PhysicalFastbootUiOrchestrationError(
        'file-token-mismatch',
        'File token 與 ROM integrity evidence 不一致。'
      )
    }
    if (
      file.name !== integrityEvidence.filename ||
      file.size !== integrityEvidence.size ||
      file.lastModified !== integrityEvidence.lastModified ||
      input.rom.filename !== file.name ||
      inspection.filename !== file.name
    ) {
      throw new PhysicalFastbootUiOrchestrationError(
        'rom-identity-changed',
        '目前 File 與已完成分析的 ROM identity 不一致。'
      )
    }
    const plan = input.plan.parsedPlan
    if (
      input.plan.mode !== plan.mode ||
      !plan.canonicalScript ||
      input.plan.canonicalScript !== plan.canonicalScript
    ) {
      throw new PhysicalFastbootUiOrchestrationError(
        'plan-mode-mismatch',
        '刷寫模式或 canonical BAT 與 ParsedFlashPlan 不一致。'
      )
    }
    if (!inspection.scripts.some((script) => script.path === plan.canonicalScript)) {
      throw new PhysicalFastbootUiOrchestrationError(
        'canonical-script-missing',
        'ROM inspection 不包含所選 ParsedFlashPlan 的 canonical BAT。'
      )
    }
  }

  private assertConfirmationRequirements(
    result: PhysicalFastbootDryRunResult,
    confirmation: PhysicalFastbootConfirmation
  ): void {
    const operations = result.resolvedPlan.operations
    if (!confirmation.generalConfirmed) {
      throw new PhysicalFastbootUiOrchestrationError(
        'confirmation-required',
        '尚未完成主要 ResolvedFlashPlan 確認。'
      )
    }
    if (
      operations.some(({ operation }) => operationIsDestructive(operation)) &&
      !confirmation.destructiveConfirmed
    ) {
      throw new PhysicalFastbootUiOrchestrationError(
        'confirmation-required',
        '資料清除或覆寫操作尚未獨立確認。'
      )
    }
    if (
      operations.some(({ operation }) => operationChangesBootloaderState(operation)) &&
      !confirmation.bootloaderStateConfirmed
    ) {
      throw new PhysicalFastbootUiOrchestrationError(
        'confirmation-required',
        'Bootloader 狀態變更尚未獨立確認。'
      )
    }
    if (
      operations.some(({ operation }) => operationChangesMode(operation)) &&
      !confirmation.modeTransitionConfirmed
    ) {
      throw new PhysicalFastbootUiOrchestrationError(
        'confirmation-required',
        '特殊模式切換尚未獨立確認。'
      )
    }
    if (isVendorConfirmationRequired(result) && !confirmation.vendorCommandsConfirmed) {
      throw new PhysicalFastbootUiOrchestrationError(
        'confirmation-required',
        'Literal OEM／vendor commands 尚未獨立確認。'
      )
    }
  }

  private requireCurrentInput(): PhysicalFastbootSessionInput {
    if (!this.input) {
      throw new PhysicalFastbootUiOrchestrationError(
        'session-input-missing',
        'Physical Fastboot session input 尚未建立。'
      )
    }
    return this.input
  }

  private mapDryRunState(state: PhysicalFlashSessionState): void {
    const mapped: Partial<Record<PhysicalFlashSessionState, PhysicalDryRunUiState>> = {
      connecting: 'reading-device',
      preflight: 'reading-device',
      'resolving-plan': 'resolving-partitions',
      'extracting-images': 'extracting-images',
      'ready-for-confirmation': 'freezing-plan',
      failed: 'failed',
      stopped: 'idle'
    }
    const next = mapped[state]
    if (next) this.emitDryRun(next)
  }

  private waitForReconnect(
    target: 'bootloader' | 'fastboot',
    expectedPlanHash: string
  ): Promise<void> {
    if (this.reconnect) {
      return Promise.reject(
        new PhysicalFastbootUiOrchestrationError(
          'reconnect-already-pending',
          '已有 Fastboot reconnect 等待中。'
        )
      )
    }
    this.emit({ type: 'state-change', state: 'reconnecting' })
    this.emit({ type: 'reconnect-required', target })
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        const current = this.reconnect
        this.reconnect = null
        current?.reject(
          new PhysicalFastbootUiOrchestrationError(
            'reconnect-timeout',
            'Fastboot reconnect 逾時，後續 operation 已停止。'
          )
        )
      }, this.reconnectTimeoutMs)
      this.reconnect = { target, planHash: expectedPlanHash, resolve, reject, timer }
    })
  }

  private clearReconnect(): void {
    if (this.reconnect) window.clearTimeout(this.reconnect.timer)
    this.reconnect = null
  }

  private invalidateDryRun(): void {
    void this.cleanupDryRunArtifacts()
    this.input = null
  }

  private async cleanupDryRunArtifacts(): Promise<void> {
    const current = this.dryRunResult
    this.dryRunResult = null
    if (current) {
      this.cleanupPromise = this.cleanupPromise
        .catch(() => undefined)
        .then(() => current.extracted.cleanup())
    }
    await this.cleanupPromise
  }

  private emit(event: PhysicalFastbootUiEvent): void {
    this.onEvent?.(event)
  }

  private emitDryRun(state: PhysicalDryRunUiState): void {
    this.emit({ type: 'dry-run-state-change', state })
  }
}

export function createBrowserPhysicalFastbootUiOrchestrator(
  onEvent?: (event: PhysicalFastbootUiEvent) => void
): PhysicalFastbootUiOrchestrator {
  return new PhysicalFastbootUiOrchestrator({
    physicalValidationModeEnabled:
      import.meta.env.DEV &&
      featureFlags.experimentalFlashing &&
      featureFlags.physicalFastbootFlashing,
    ...(onEvent ? { onEvent } : {})
  })
}
