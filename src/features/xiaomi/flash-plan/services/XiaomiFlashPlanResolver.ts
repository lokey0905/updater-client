import type {
  ResolvedXiaomiFlashPlan,
  XiaomiFlashOperation,
  XiaomiFlashPlan,
  XiaomiResolvedFlashOperation
} from '../types'

export type XiaomiFlashPlanResolutionErrorCode =
  | 'product-mismatch'
  | 'anti-rollback-failure'
  | 'unresolved-conditional'
  | 'plan-not-executable'

export class XiaomiFlashPlanResolutionError extends Error {
  readonly code: XiaomiFlashPlanResolutionErrorCode

  constructor(code: XiaomiFlashPlanResolutionErrorCode, message: string) {
    super(message)
    this.name = 'XiaomiFlashPlanResolutionError'
    this.code = code
  }
}

export interface XiaomiFlashPlanResolutionVariables {
  product: string | null
  anti: string | null
  crc: string | null
}

function parseDeviceAnti(rawValue: string | null): number {
  const normalized = rawValue?.trim() ?? ''
  if (!normalized) return 0
  if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(normalized)) {
    throw new XiaomiFlashPlanResolutionError(
      'anti-rollback-failure',
      '裝置 anti 為非空但無法解析，禁止視為 0。'
    )
  }
  const value = normalized.toLowerCase().startsWith('0x')
    ? Number.parseInt(normalized.slice(2), 16)
    : Number.parseInt(normalized, 10)
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new XiaomiFlashPlanResolutionError(
      'anti-rollback-failure',
      '裝置 anti 超出安全整數範圍。'
    )
  }
  return value
}

function stableHash(value: string): string {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193) >>> 0
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0
  }
  return `${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`
}

function freezeOperation(operation: XiaomiResolvedFlashOperation): XiaomiResolvedFlashOperation {
  if ('source' in operation && operation.source) Object.freeze(operation.source)
  return Object.freeze(operation)
}

function resolveOperations(
  operations: XiaomiFlashOperation[],
  variables: XiaomiFlashPlanResolutionVariables
): XiaomiResolvedFlashOperation[] {
  const resolved: XiaomiResolvedFlashOperation[] = []
  for (const operation of operations) {
    switch (operation.type) {
      case 'assert-product': {
        const product = variables.product?.trim().toLowerCase()
        if (
          !product ||
          !operation.allowedProducts.some((value) => value.toLowerCase() === product)
        ) {
          throw new XiaomiFlashPlanResolutionError(
            'product-mismatch',
            `裝置 product（${variables.product ?? 'unknown'}）未通過 canonical BAT assertion。`
          )
        }
        break
      }
      case 'assert-anti-rollback': {
        const deviceVersion = parseDeviceAnti(variables.anti)
        if (deviceVersion > operation.packageVersion) {
          throw new XiaomiFlashPlanResolutionError(
            'anti-rollback-failure',
            `裝置 anti=${deviceVersion} 高於套件 anti=${operation.packageVersion}。`
          )
        }
        break
      }
      case 'conditional': {
        if (operation.condition.type !== 'fastboot-variable-equals') {
          throw new XiaomiFlashPlanResolutionError(
            'unresolved-conditional',
            'FlashPlan 包含無法解析的條件。'
          )
        }
        const rawValue = variables[operation.condition.variable]
        const branch =
          rawValue?.trim() === operation.condition.expectedValue ? operation.then : operation.else
        resolved.push(...resolveOperations(branch, variables))
        break
      }
      default:
        resolved.push(operation)
    }
  }
  return resolved
}

export class XiaomiFlashPlanResolver {
  resolve(
    plan: XiaomiFlashPlan,
    variables: XiaomiFlashPlanResolutionVariables,
    now = new Date()
  ): ResolvedXiaomiFlashPlan {
    if (!plan.executable || !plan.canonicalScript) {
      throw new XiaomiFlashPlanResolutionError(
        'plan-not-executable',
        'Canonical BAT 尚有 blocking issue，不能建立 ResolvedFlashPlan。'
      )
    }
    const operations = resolveOperations(plan.operations, variables).map(freezeOperation)
    const referencedFiles = [
      ...new Set(
        operations.flatMap((operation) =>
          operation.type === 'flash' ? [operation.archivePath] : []
        )
      )
    ]
    const hashInput = JSON.stringify({
      mode: plan.mode,
      policyMode: plan.policyMode,
      canonicalScript: plan.canonicalScript,
      operations,
      referencedFiles,
      expectedProducts: plan.expectedProducts,
      resolvedVariables: variables
    })
    const result: ResolvedXiaomiFlashPlan = {
      mode: plan.mode,
      policyMode: plan.policyMode,
      canonicalScript: plan.canonicalScript,
      operations: Object.freeze(operations),
      referencedFiles: Object.freeze(referencedFiles),
      expectedProducts: Object.freeze([...plan.expectedProducts]),
      resolvedVariables: Object.freeze({ ...variables }),
      resolutionHash: stableHash(hashInput),
      resolvedAt: now.toISOString()
    }
    return Object.freeze(result)
  }
}
