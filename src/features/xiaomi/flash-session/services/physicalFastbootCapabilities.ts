import type { XiaomiResolvedFlashOperation } from '../../flash-plan/types'
import type { PhysicalFastbootCapabilities, PhysicalFastbootWarning } from '../physicalTypes'

const DESTRUCTIVE_PARTITIONS = new Set(['userdata', 'metadata'])

export interface PhysicalCapabilityDecision {
  allowed: boolean
  requiredCapability: keyof PhysicalFastbootCapabilities | null
  warning: PhysicalFastbootWarning | null
}

function commandRisk(operation: XiaomiResolvedFlashOperation): string | null {
  return operation.type === 'fastboot-command' ? operation.risk : null
}

export function operationIsDestructive(operation: XiaomiResolvedFlashOperation): boolean {
  return (
    operation.type === 'erase' ||
    operation.type === 'format' ||
    operation.type === 'wipe' ||
    (operation.type === 'flash' && DESTRUCTIVE_PARTITIONS.has(operation.partition.toLowerCase()))
  )
}

export function operationChangesBootloaderState(operation: XiaomiResolvedFlashOperation): boolean {
  return (
    operation.type === 'lock-bootloader' ||
    commandRisk(operation) === 'bootloader-lock' ||
    commandRisk(operation) === 'bootloader-unlock'
  )
}

export function operationChangesMode(operation: XiaomiResolvedFlashOperation): boolean {
  return commandRisk(operation) === 'mode-transition'
}

export function evaluatePhysicalOperationCapability(
  operation: XiaomiResolvedFlashOperation,
  capabilities: PhysicalFastbootCapabilities,
  operationIndex?: number
): PhysicalCapabilityDecision {
  if (!capabilities.physicalFlashingEnabled) {
    return {
      allowed: false,
      requiredCapability: 'physicalFlashingEnabled',
      warning: {
        code: 'runtime-capability-disabled',
        message: '實體 Fastboot 刷寫 capability 未啟用。',
        operationIndex
      }
    }
  }
  if (operationChangesBootloaderState(operation)) {
    return {
      allowed: capabilities.bootloaderStateChangesEnabled,
      requiredCapability: 'bootloaderStateChangesEnabled',
      warning: {
        code: 'bootloader-state-change',
        message: '此操作會改變 Bootloader 狀態，需啟用獨立 capability 並二次確認。',
        operationIndex
      }
    }
  }
  if (operationChangesMode(operation)) {
    return {
      allowed: capabilities.modeTransitionsEnabled,
      requiredCapability: 'modeTransitionsEnabled',
      warning: {
        code: 'mode-transition',
        message: '此操作會切換至 EDL 或其他特殊模式，需啟用獨立 capability。',
        operationIndex
      }
    }
  }
  if (operationIsDestructive(operation)) {
    return {
      allowed: capabilities.destructiveOperationsEnabled,
      requiredCapability: 'destructiveOperationsEnabled',
      warning: {
        code: 'destructive-operation',
        message: '此操作會清除、格式化或覆寫使用者資料。',
        operationIndex
      }
    }
  }
  if (
    operation.type === 'fastboot-command' &&
    (operation.risk === 'opaque-vendor' || operation.risk === 'vendor-state-change')
  ) {
    return {
      allowed: true,
      requiredCapability: 'physicalFlashingEnabled',
      warning: {
        code: 'opaque-vendor-command',
        message: `Canonical BAT 包含需確認的 literal Fastboot 指令：${operation.rawCommand}`,
        operationIndex
      }
    }
  }
  return { allowed: true, requiredCapability: 'physicalFlashingEnabled', warning: null }
}
