import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'
import type { FastbootDeviceIdentity } from '@/core/transports/fastboot/FastbootDeviceIdentity'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import type { FlashImageSource } from '../../package/services/FlashImageSource'
import type {
  PhysicalFastbootCapabilities,
  PhysicalFastbootReadinessReport,
  PhysicalResolvedFastbootPlan,
  PhysicalFastbootWarning
} from '../physicalTypes'
import { evaluatePhysicalOperationCapability } from './physicalFastbootCapabilities'

const TRUE_VALUES = new Set(['1', 'yes', 'true', 'unlocked'])
const FALSE_VALUES = new Set(['0', 'no', 'false', 'locked'])

function booleanValue(value: string | null): boolean | null {
  const normalized = value?.trim().toLowerCase()
  if (normalized && TRUE_VALUES.has(normalized)) return true
  if (normalized && FALSE_VALUES.has(normalized)) return false
  return null
}

export interface PhysicalFastbootReadinessContext {
  integrity: RomIntegrityEvidence
  evidenceReusable: boolean
  fileIdentityValid: boolean
  inventoryValid: boolean
  parsedPlan: XiaomiFlashPlan
  parsedPlanHash: string
  resolvedPlan: PhysicalResolvedFastbootPlan | null
  imageSources: ReadonlyMap<string, FlashImageSource>
  identity: FastbootDeviceIdentity | null
  connected: boolean
  preflightBlockingIssues?: string[]
  preflightExecutionBlockingIssues?: string[]
  capabilities: PhysicalFastbootCapabilities
}

export class PhysicalFastbootReadinessService {
  evaluate(context: PhysicalFastbootReadinessContext): PhysicalFastbootReadinessReport {
    const { parsedPlan, resolvedPlan, identity, integrity } = context
    const variables = identity?.variables
    const product = variables?.product?.trim().toLowerCase() ?? null
    const productMatches =
      Boolean(product) &&
      parsedPlan.expectedProducts.some((expected) => expected.toLowerCase() === product)
    const missingImages = resolvedPlan
      ? resolvedPlan.operations
          .filter((item) => item.operation.type === 'flash')
          .map((item) =>
            item.operation.type === 'flash' && !context.imageSources.has(item.operation.archivePath)
              ? item.operation.archivePath
              : null
          )
          .filter((path): path is string => path !== null)
      : [...parsedPlan.referencedFiles].filter((path) => !context.imageSources.has(path))
    const parseBlockingIssues = parsedPlan.issues
      .filter((issue) => issue.blocking)
      .map((issue) => issue.reason)
    const dryRunBlockingIssues = [
      ...parseBlockingIssues,
      ...(context.preflightBlockingIssues ?? [])
    ]
    if (integrity.status === 'trusted-mismatch') dryRunBlockingIssues.push('可信 checksum 不相符。')
    if (integrity.status === 'not-calculated') dryRunBlockingIssues.push('ROM checksum 尚未計算。')
    if (!context.evidenceReusable) dryRunBlockingIssues.push('ROM integrity evidence 已失效。')
    if (!context.fileIdentityValid) dryRunBlockingIssues.push('ROM 檔案 identity 已失效。')
    if (!context.inventoryValid) dryRunBlockingIssues.push('TGZ inventory 無效。')
    if (!context.connected) dryRunBlockingIssues.push('Fastboot transport 未連線。')
    if (!productMatches) dryRunBlockingIssues.push('裝置 product 與 canonical BAT assertion 不符。')
    if (!resolvedPlan) dryRunBlockingIssues.push('ResolvedFlashPlan 尚未建立。')
    if (missingImages.length > 0) dryRunBlockingIssues.push('缺少或無法開啟所需映像。')

    const executionBlockingIssues: string[] = [...(context.preflightExecutionBlockingIssues ?? [])]
    const warnings: PhysicalFastbootWarning[] = []
    if (integrity.status === 'reference-unavailable') {
      warnings.push({ code: 'unverified-rom', message: '可信校驗值未提供。' })
    }
    const unlocked = booleanValue(variables?.unlocked ?? null)
    if (unlocked !== true) {
      executionBlockingIssues.push(
        unlocked === false ? 'Bootloader 已鎖定。' : '無法確認 Bootloader 已解鎖。'
      )
    }
    for (const item of resolvedPlan?.operations ?? []) {
      const decision = evaluatePhysicalOperationCapability(
        item.operation,
        context.capabilities,
        item.index
      )
      if (decision.warning) warnings.push(decision.warning)
      if (!decision.allowed && decision.requiredCapability) {
        executionBlockingIssues.push(
          `Operation #${item.index + 1} 缺少 runtime capability：${decision.requiredCapability}。`
        )
      }
    }

    const uniqueDryRunBlocks = [...new Set(dryRunBlockingIssues)]
    const uniqueExecutionBlocks = [...new Set(executionBlockingIssues)]
    return {
      readyForDryRun: uniqueDryRunBlocks.length === 0,
      readyForExecution: uniqueDryRunBlocks.length === 0 && uniqueExecutionBlocks.length === 0,
      archive: {
        integrityVerified: integrity.status === 'trusted-match',
        integrityStatus: integrity.status,
        evidenceReusable: context.evidenceReusable,
        fileIdentityValid: context.fileIdentityValid,
        inventoryValid: context.inventoryValid,
        missingImages
      },
      plan: {
        parsedPlanHash: context.parsedPlanHash,
        resolvedPlanHash: resolvedPlan?.planHash ?? null,
        canonicalScript: parsedPlan.canonicalScript ?? parsedPlan.sourceScript,
        operationCount: resolvedPlan?.operations.length ?? parsedPlan.operations.length,
        unresolvedConditionals: resolvedPlan
          ? 0
          : parsedPlan.operations.filter((operation) => operation.type === 'conditional').length,
        blockingIssues: uniqueDryRunBlocks,
        executionBlockingIssues: uniqueExecutionBlocks
      },
      device: {
        connected: context.connected,
        product,
        productMatches,
        unlocked,
        currentSlot: variables?.['current-slot'] ?? null,
        isUserspace: booleanValue(variables?.['is-userspace'] ?? null),
        anti: variables?.anti ?? null,
        crc: variables?.crc ?? null
      },
      capabilities: { ...context.capabilities },
      warnings
    }
  }
}
