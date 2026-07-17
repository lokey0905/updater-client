import type {
  FastbootLiteralCommand,
  PhysicalFastbootTransport,
  FlashProgress
} from '@/core/transports/FastbootTransport'
import { FastbootTransportError } from '@/core/transports/fastboot/FastbootTransportError'

import type { XiaomiResolvedFlashOperation } from '../../flash-plan/types'
import type { FlashImageSource } from '../../package/services/FlashImageSource'
import type {
  PhysicalExecutionConfirmations,
  PhysicalFastbootCapabilities,
  PhysicalFlashOperationLog,
  PhysicalResolvedFastbootPlan,
  PhysicalResolvedFlashOperation,
  PhysicalValidationExecutionScope
} from '../physicalTypes'
import {
  evaluatePhysicalOperationCapability,
  operationChangesBootloaderState,
  operationChangesMode,
  operationIsDestructive
} from './physicalFastbootCapabilities'

export class PhysicalFastbootExecutionError extends Error {
  readonly operationIndex: number | null
  readonly category: string

  constructor(message: string, operationIndex: number | null, category: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'PhysicalFastbootExecutionError'
    this.operationIndex = operationIndex
    this.category = category
  }
}

export interface PhysicalFastbootExecutorCallbacks {
  onLog?: (entry: PhysicalFlashOperationLog) => void
  onOperation?: (item: PhysicalResolvedFlashOperation, sequenceIndex: number, total: number) => void
  onProgress?: (progress: FlashProgress) => void
  onOperationComplete?: (completed: number, total: number) => void
  onReconnectRequired?: (
    target: 'bootloader' | 'fastboot',
    expectedPlanHash: string
  ) => Promise<void>
}

export interface PhysicalFastbootExecutionOptions extends PhysicalFastbootExecutorCallbacks {
  capabilities: PhysicalFastbootCapabilities
  confirmations: PhysicalExecutionConfirmations
  imageSources: ReadonlyMap<string, FlashImageSource>
  signal?: AbortSignal
  scope?: PhysicalValidationExecutionScope
  physicalValidationModeEnabled?: boolean
}

export interface PhysicalFastbootExecutionResult {
  completed: boolean
  cancelRequested: boolean
  logs: PhysicalFlashOperationLog[]
}

function errorCategory(error: unknown): string {
  if (error instanceof FastbootTransportError) return error.code
  if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
  return 'unknown'
}

function sourceOf(operation: XiaomiResolvedFlashOperation): {
  sourceScript: string
  sourceLine: number
} {
  if (operation.type === 'fastboot-command') {
    return { sourceScript: operation.sourceScript, sourceLine: operation.sourceLine }
  }
  if ('source' in operation && operation.source) {
    return {
      sourceScript: operation.source.sourceScript,
      sourceLine: operation.source.sourceLineStart
    }
  }
  return { sourceScript: 'unknown', sourceLine: 0 }
}

function literalCommand(
  operation: Extract<XiaomiResolvedFlashOperation, { type: 'fastboot-command' }>
): FastbootLiteralCommand {
  return {
    namespace: operation.namespace,
    command: operation.command,
    args: operation.args
  }
}

function bootloaderCommand(
  operation: Extract<XiaomiResolvedFlashOperation, { type: 'lock-bootloader' }>
): FastbootLiteralCommand {
  const [namespace, command, ...args] = operation.command.trim().toLowerCase().split(/\s+/)
  if ((namespace !== 'flashing' && namespace !== 'oem') || !command) {
    throw new PhysicalFastbootExecutionError(
      'Bootloader state command 不是 immutable literal Fastboot command。',
      null,
      'invalid-command'
    )
  }
  return { namespace, command, args }
}

function createLog(
  item: PhysicalResolvedFlashOperation,
  status: PhysicalFlashOperationLog['status'],
  startedAt: string,
  options: { completedAt?: string; durationMs?: number; errorCategory?: string } = {}
): PhysicalFlashOperationLog {
  const operation = item.operation
  const source = sourceOf(operation)
  return {
    index: item.index,
    type: operation.type,
    ...(item.partition ? { partition: item.partition.transportPartition } : {}),
    ...(item.imageFilename ? { imageFilename: item.imageFilename } : {}),
    ...(operation.type === 'fastboot-command'
      ? { literalCommand: operation.rawCommand }
      : operation.type === 'lock-bootloader'
        ? { literalCommand: operation.command }
        : {}),
    startedAt,
    status,
    ...options,
    ...source
  }
}

function selectOperations(
  plan: PhysicalResolvedFastbootPlan,
  scope: PhysicalValidationExecutionScope,
  validationModeEnabled: boolean
): PhysicalResolvedFlashOperation[] {
  if (scope.type === 'full-plan') return [...plan.operations]
  const bootloaderItem = plan.operations.find((item) =>
    operationChangesBootloaderState(item.operation)
  )
  const bootloaderIndex = bootloaderItem?.index ?? -1
  if (scope.type === 'before-bootloader-state-change') {
    return bootloaderIndex < 0
      ? [...plan.operations]
      : plan.operations.filter((item) => item.index < bootloaderIndex)
  }
  if (scope.type === 'bootloader-state-change-phase') {
    return bootloaderIndex < 0
      ? []
      : plan.operations.filter((item) => item.index >= bootloaderIndex)
  }
  if (!validationModeEnabled) {
    throw new PhysicalFastbootExecutionError(
      'Physical validation mode 未啟用，不能執行部分計畫。',
      null,
      'validation-mode-disabled'
    )
  }
  if (!Number.isInteger(scope.operationIndex) || scope.operationIndex < 0) {
    throw new PhysicalFastbootExecutionError('指定 operation index 無效。', null, 'invalid-scope')
  }
  if (scope.type === 'stop-before') {
    return plan.operations.filter((item) => item.index < scope.operationIndex)
  }
  const item = plan.operations.find((operation) => operation.index === scope.operationIndex)
  if (!item) {
    throw new PhysicalFastbootExecutionError(
      '指定 operation 不存在於 immutable plan。',
      null,
      'invalid-scope'
    )
  }
  return [item]
}

export class PhysicalFastbootExecutor {
  private running = false
  private cancelRequested = false

  requestCancel(): void {
    if (this.running) this.cancelRequested = true
  }

  isRunning(): boolean {
    return this.running
  }

  async execute(
    transport: PhysicalFastbootTransport,
    plan: PhysicalResolvedFastbootPlan,
    options: PhysicalFastbootExecutionOptions
  ): Promise<PhysicalFastbootExecutionResult> {
    if (this.running) {
      throw new PhysicalFastbootExecutionError(
        '同一 session 已有 Fastboot executor 執行中。',
        null,
        'already-running'
      )
    }
    if (
      options.confirmations.planHash !== plan.planHash ||
      !options.confirmations.primaryConfirmed
    ) {
      throw new PhysicalFastbootExecutionError(
        'ResolvedFlashPlan hash 尚未由使用者確認或已變更。',
        null,
        'plan-hash-mismatch'
      )
    }
    if (!transport.isConnected()) {
      throw new PhysicalFastbootExecutionError('Fastboot transport 未連線。', null, 'disconnected')
    }

    const scope = options.scope ?? { type: 'full-plan' as const }
    const operations = selectOperations(plan, scope, options.physicalValidationModeEnabled ?? false)
    this.assertConfirmations(operations, options.confirmations)
    for (const item of operations) {
      const capability = evaluatePhysicalOperationCapability(
        item.operation,
        options.capabilities,
        item.index
      )
      if (!capability.allowed) {
        throw new PhysicalFastbootExecutionError(
          capability.warning?.message ?? 'Runtime capability 未啟用。',
          item.index,
          'capability-disabled'
        )
      }
    }

    const logs: PhysicalFlashOperationLog[] = []
    const onAbort = () => {
      this.cancelRequested = true
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    this.running = true
    this.cancelRequested = options.signal?.aborted ?? false
    try {
      for (let sequenceIndex = 0; sequenceIndex < operations.length; sequenceIndex += 1) {
        const item = operations[sequenceIndex]
        if (!item) continue
        if (this.cancelRequested) {
          this.appendSkipped(operations.slice(sequenceIndex), logs, options.onLog)
          return { completed: false, cancelRequested: true, logs }
        }
        options.onOperation?.(item, sequenceIndex, operations.length)
        const startedAt = new Date().toISOString()
        const started = createLog(item, 'running', startedAt)
        logs.push(started)
        options.onLog?.(started)
        const startedTime = performance.now()
        try {
          await this.executeOperation(transport, item, plan.planHash, options)
          const completedAt = new Date().toISOString()
          const succeeded = createLog(item, 'succeeded', startedAt, {
            completedAt,
            durationMs: performance.now() - startedTime
          })
          logs.push(succeeded)
          options.onLog?.(succeeded)
          options.onOperationComplete?.(sequenceIndex + 1, operations.length)
        } catch (error: unknown) {
          const failed = createLog(item, 'failed', startedAt, {
            completedAt: new Date().toISOString(),
            durationMs: performance.now() - startedTime,
            errorCategory: errorCategory(error)
          })
          logs.push(failed)
          options.onLog?.(failed)
          this.appendSkipped(operations.slice(sequenceIndex + 1), logs, options.onLog)
          throw new PhysicalFastbootExecutionError(
            `Fastboot operation #${item.index + 1} 失敗，後續操作已停止。`,
            item.index,
            errorCategory(error),
            error
          )
        }
        if (this.cancelRequested) {
          this.appendSkipped(operations.slice(sequenceIndex + 1), logs, options.onLog)
          return { completed: false, cancelRequested: true, logs }
        }
      }
      return { completed: true, cancelRequested: false, logs }
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      this.running = false
      this.cancelRequested = false
    }
  }

  private assertConfirmations(
    operations: readonly PhysicalResolvedFlashOperation[],
    confirmations: PhysicalExecutionConfirmations
  ): void {
    if (
      operations.some((item) => operationIsDestructive(item.operation)) &&
      !confirmations.destructiveConfirmed
    ) {
      throw new PhysicalFastbootExecutionError(
        'Destructive operations 尚未獨立確認。',
        null,
        'confirmation-required'
      )
    }
    if (
      operations.some((item) => operationChangesBootloaderState(item.operation)) &&
      !confirmations.bootloaderStateChangeConfirmed
    ) {
      throw new PhysicalFastbootExecutionError(
        'Bootloader state change 尚未二次確認。',
        null,
        'confirmation-required'
      )
    }
    if (
      operations.some((item) => operationChangesMode(item.operation)) &&
      !confirmations.modeTransitionConfirmed
    ) {
      throw new PhysicalFastbootExecutionError(
        'Mode transition 尚未獨立確認。',
        null,
        'confirmation-required'
      )
    }
    if (
      operations.some(
        (item) =>
          item.operation.type === 'fastboot-command' &&
          (item.operation.risk === 'opaque-vendor' || item.operation.risk === 'vendor-state-change')
      ) &&
      !confirmations.vendorCommandsConfirmed
    ) {
      throw new PhysicalFastbootExecutionError(
        'Literal OEM/vendor commands 尚未確認。',
        null,
        'confirmation-required'
      )
    }
  }

  private async executeOperation(
    transport: PhysicalFastbootTransport,
    item: PhysicalResolvedFlashOperation,
    planHash: string,
    options: PhysicalFastbootExecutionOptions
  ): Promise<void> {
    const operation = item.operation
    switch (operation.type) {
      case 'flash': {
        const source = options.imageSources.get(operation.archivePath)
        if (!source) throw new Error(`缺少映像來源：${operation.archivePath}`)
        const image = await source.openBlob()
        if (image.size !== item.imageSize)
          throw new Error(`映像大小已變更：${operation.archivePath}`)
        if (!item.partition) throw new Error(`分區尚未解析：${operation.partition}`)
        await transport.flashPartition(item.partition.transportPartition, image, options.onProgress)
        return
      }
      case 'erase':
        if (!item.partition) throw new Error(`分區尚未解析：${operation.partition}`)
        return transport.erasePartition(item.partition.transportPartition)
      case 'format':
        if (!item.partition) throw new Error(`分區尚未解析：${operation.partition}`)
        return transport.formatPartition(item.partition.transportPartition)
      case 'wipe':
        return transport.wipeDevice()
      case 'set-active':
        if (operation.slot !== 'a' && operation.slot !== 'b') {
          throw new Error('set_active slot 尚未解析。')
        }
        return transport.setActiveSlot(operation.slot)
      case 'reboot': {
        const target = operation.target === 'system' ? undefined : operation.target
        await transport.reboot(target)
        if (target) await options.onReconnectRequired?.(target, planHash)
        return
      }
      case 'lock-bootloader':
        return transport.runLiteralCommand(bootloaderCommand(operation))
      case 'fastboot-command':
        return transport.runLiteralCommand(literalCommand(operation))
    }
  }

  private appendSkipped(
    items: readonly PhysicalResolvedFlashOperation[],
    logs: PhysicalFlashOperationLog[],
    onLog?: (entry: PhysicalFlashOperationLog) => void
  ): void {
    for (const item of items) {
      const entry = createLog(item, 'skipped-after-stop', new Date().toISOString())
      logs.push(entry)
      onLog?.(entry)
    }
  }
}
