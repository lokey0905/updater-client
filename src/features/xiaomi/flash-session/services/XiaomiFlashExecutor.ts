import type { FastbootTransport, FlashProgress } from '@/core/transports/FastbootTransport'
import { FastbootTransportError } from '@/core/transports/fastboot/FastbootTransportError'

import type { ResolvedXiaomiFlashPlan, XiaomiResolvedFlashOperation } from '../../flash-plan/types'
import type { XiaomiFlashLogEntry } from '../types'

export class XiaomiFlashExecutionError extends Error {
  readonly operationIndex: number
  readonly cause: unknown

  constructor(message: string, operationIndex: number, cause?: unknown) {
    super(message)
    this.name = 'XiaomiFlashExecutionError'
    this.operationIndex = operationIndex
    this.cause = cause
  }
}

export interface XiaomiFlashExecutorCallbacks {
  onLog?: (entry: XiaomiFlashLogEntry) => void
  onOperation?: (operation: XiaomiResolvedFlashOperation, index: number, total: number) => void
  onProgress?: (progress: FlashProgress) => void
  onOperationComplete?: (index: number, total: number) => void
  onReconnectRequired?: (target: 'bootloader' | 'fastboot') => Promise<void>
}

function partitionOf(operation: XiaomiResolvedFlashOperation): string | null {
  return 'partition' in operation ? operation.partition : null
}

function errorCategory(error: unknown): string {
  return error instanceof FastbootTransportError ? error.code : 'unknown'
}

function isLockOperation(operation: XiaomiResolvedFlashOperation): boolean {
  return (
    operation.type === 'lock-bootloader' ||
    (operation.type === 'fastboot-command' && operation.risk === 'bootloader-lock')
  )
}

function logEntry(
  operation: XiaomiResolvedFlashOperation,
  operationIndex: number,
  status: XiaomiFlashLogEntry['status'],
  durationMs: number | null,
  error: unknown = null
): XiaomiFlashLogEntry {
  const operationSource =
    operation.type === 'fastboot-command'
      ? { sourceScript: operation.sourceScript, sourceLine: operation.sourceLine }
      : 'source' in operation && operation.source
        ? {
            sourceScript: operation.source.sourceScript,
            sourceLine: operation.source.sourceLineStart
          }
        : { sourceScript: null, sourceLine: null }
  return {
    timestamp: new Date().toISOString(),
    operationIndex,
    operationType: operation.type,
    partition: partitionOf(operation),
    status,
    durationMs,
    errorCategory: error ? errorCategory(error) : null,
    message: error instanceof Error ? error.message : null,
    ...operationSource
  }
}

export class XiaomiFlashExecutor {
  async executeMain(
    transport: FastbootTransport,
    plan: ResolvedXiaomiFlashPlan,
    files: ReadonlyMap<string, File>,
    options: XiaomiFlashExecutorCallbacks & { signal?: AbortSignal } = {}
  ): Promise<XiaomiFlashLogEntry[]> {
    const logs: XiaomiFlashLogEntry[] = []
    const lockIndex = plan.operations.findIndex(isLockOperation)
    const mainOperations = plan.operations
      .map((operation, originalIndex) => ({ operation, originalIndex }))
      .filter(
        ({ operation, originalIndex }) =>
          !isLockOperation(operation) && (lockIndex < 0 || originalIndex < lockIndex)
      )

    for (let index = 0; index < mainOperations.length; index += 1) {
      const item = mainOperations[index]
      if (!item) continue
      const { operation, originalIndex } = item
      if (options.signal?.aborted) {
        const entry = logEntry(operation, originalIndex, 'cancelled', 0)
        logs.push(entry)
        options.onLog?.(entry)
        throw new DOMException('Aborted', 'AbortError')
      }

      options.onOperation?.(operation, index, mainOperations.length)
      const startedAt = performance.now()
      const started = logEntry(operation, originalIndex, 'started', null)
      logs.push(started)
      options.onLog?.(started)

      try {
        await this.executeOperation(transport, operation, files, options)
        const success = logEntry(operation, originalIndex, 'success', performance.now() - startedAt)
        logs.push(success)
        options.onLog?.(success)
        options.onOperationComplete?.(index, mainOperations.length)
      } catch (error: unknown) {
        const failed = logEntry(
          operation,
          originalIndex,
          error instanceof DOMException && error.name === 'AbortError' ? 'cancelled' : 'failed',
          performance.now() - startedAt,
          error
        )
        logs.push(failed)
        options.onLog?.(failed)
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        throw new XiaomiFlashExecutionError(
          'Fastboot 操作失敗，已停止後續流程。',
          originalIndex,
          error
        )
      }
    }
    return logs
  }

  async executeLock(
    transport: FastbootTransport,
    operation:
      | Extract<XiaomiResolvedFlashOperation, { type: 'lock-bootloader' }>
      | Extract<XiaomiResolvedFlashOperation, { type: 'fastboot-command' }>,
    originalIndex: number,
    onLog?: (entry: XiaomiFlashLogEntry) => void
  ): Promise<XiaomiFlashLogEntry[]> {
    const command =
      operation.type === 'fastboot-command'
        ? operation.rawCommand.trim().toLowerCase()
        : operation.command.trim().toLowerCase()
    if (!isLockOperation(operation)) {
      throw new XiaomiFlashExecutionError('重新鎖定命令不在允許清單內。', originalIndex)
    }
    const logs: XiaomiFlashLogEntry[] = []
    const startedAt = performance.now()
    const started = logEntry(operation, originalIndex, 'started', null)
    logs.push(started)
    onLog?.(started)
    try {
      if (operation.type === 'fastboot-command') {
        await transport.executeCommand(operation)
      } else {
        if (command !== 'flashing lock' && command !== 'oem lock') {
          throw new XiaomiFlashExecutionError('不允許的 Bootloader 鎖定命令。', originalIndex)
        }
        await transport.lockBootloader(command)
      }
      const success = logEntry(operation, originalIndex, 'success', performance.now() - startedAt)
      logs.push(success)
      onLog?.(success)
      return logs
    } catch (error: unknown) {
      const failed = logEntry(
        operation,
        originalIndex,
        'failed',
        performance.now() - startedAt,
        error
      )
      logs.push(failed)
      onLog?.(failed)
      throw new XiaomiFlashExecutionError('Bootloader 重新鎖定失敗。', originalIndex, error)
    }
  }

  async executePostLock(
    transport: FastbootTransport,
    plan: ResolvedXiaomiFlashPlan,
    onLog?: (entry: XiaomiFlashLogEntry) => void
  ): Promise<XiaomiFlashLogEntry[]> {
    let lockIndex = -1
    for (let index = 0; index < plan.operations.length; index += 1) {
      const operation = plan.operations[index]
      if (operation && isLockOperation(operation)) lockIndex = index
    }
    if (lockIndex < 0) return []
    const logs: XiaomiFlashLogEntry[] = []
    for (let index = lockIndex + 1; index < plan.operations.length; index += 1) {
      const operation = plan.operations[index]
      if (!operation || operation.type !== 'reboot') {
        throw new XiaomiFlashExecutionError('Lock 後只允許原腳本中的 reboot 操作。', index)
      }
      const startedAt = performance.now()
      const started = logEntry(operation, index, 'started', null)
      logs.push(started)
      onLog?.(started)
      try {
        await transport.reboot(operation.target === 'system' ? undefined : operation.target)
        const success = logEntry(operation, index, 'success', performance.now() - startedAt)
        logs.push(success)
        onLog?.(success)
      } catch (error: unknown) {
        const failed = logEntry(operation, index, 'failed', performance.now() - startedAt, error)
        logs.push(failed)
        onLog?.(failed)
        throw new XiaomiFlashExecutionError('重新鎖定後的 reboot 失敗。', index, error)
      }
    }
    return logs
  }

  private async executeOperation(
    transport: FastbootTransport,
    operation: XiaomiResolvedFlashOperation,
    files: ReadonlyMap<string, File>,
    callbacks: XiaomiFlashExecutorCallbacks
  ): Promise<void> {
    switch (operation.type) {
      case 'flash': {
        const file = files.get(operation.archivePath)
        if (!file) throw new Error(`缺少映像：${operation.archivePath}`)
        return transport.flash(operation.partition, file, callbacks.onProgress)
      }
      case 'erase':
        return transport.erase(operation.partition)
      case 'format':
        return transport.format(operation.partition)
      case 'wipe':
        return transport.wipe()
      case 'set-active':
        return transport.setActive(operation.slot)
      case 'reboot': {
        const target = operation.target === 'system' ? undefined : operation.target
        await transport.reboot(target)
        if (target) await callbacks.onReconnectRequired?.(target)
        return
      }
      case 'lock-bootloader':
        throw new Error('Lock operation 不可出現在主要刷寫流程。')
      case 'fastboot-command':
        if (operation.risk === 'bootloader-lock') {
          throw new Error('Bootloader lock 不可出現在主要刷寫流程。')
        }
        return transport.executeCommand(operation)
    }
  }
}
