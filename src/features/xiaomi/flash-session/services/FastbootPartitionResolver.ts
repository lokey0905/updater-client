import type { PhysicalFastbootTransport } from '@/core/transports/FastbootTransport'

import type { ResolvedXiaomiFlashPlan, XiaomiResolvedFlashOperation } from '../../flash-plan/types'
import type { FlashImageSource } from '../../package/services/FlashImageSource'
import type {
  PhysicalResolvedFastbootPlan,
  PhysicalResolvedFlashOperation,
  ResolvedFastbootPartition
} from '../physicalTypes'

const SLOT_SUFFIX_PATTERN = /^(.*)_([ab])$/i

export class FastbootPartitionResolutionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FastbootPartitionResolutionError'
  }
}

function operationPartition(operation: XiaomiResolvedFlashOperation): string | null {
  return 'partition' in operation ? operation.partition : null
}

function normalizeSlot(value: string | null): 'a' | 'b' | null {
  const normalized = value?.trim().toLowerCase().replace(/^_/, '')
  return normalized === 'a' || normalized === 'b' ? normalized : null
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

export function calculateParsedPlanHash(plan: {
  canonicalScript: string | null
  mode: string
  operations: readonly unknown[]
  expectedProducts: readonly string[]
}): string {
  return stableHash(
    JSON.stringify({
      canonicalScript: plan.canonicalScript,
      mode: plan.mode,
      operations: plan.operations,
      expectedProducts: plan.expectedProducts
    })
  )
}

function freezePhysicalOperation(
  item: PhysicalResolvedFlashOperation
): PhysicalResolvedFlashOperation {
  if (item.partition) Object.freeze(item.partition)
  return Object.freeze(item)
}

export class FastbootPartitionResolver {
  async resolve(
    transport: PhysicalFastbootTransport,
    plan: ResolvedXiaomiFlashPlan,
    imageSources: ReadonlyMap<string, FlashImageSource>,
    options: { parsedPlanHash?: string } = {}
  ): Promise<PhysicalResolvedFastbootPlan> {
    const currentSlot = normalizeSlot(
      plan.resolvedVariables.product ? await this.readOptional(transport, 'current-slot') : null
    )
    const slotCountRaw = await this.readOptional(transport, 'slot-count')
    const slotCount =
      slotCountRaw && /^\d+$/.test(slotCountRaw.trim()) ? Number(slotCountRaw) : null
    const cache = new Map<string, ResolvedFastbootPartition>()

    const resolvePartition = async (
      scriptPartition: string
    ): Promise<ResolvedFastbootPartition> => {
      const cached = cache.get(scriptPartition)
      if (cached) return cached
      const explicit = SLOT_SUFFIX_PATTERN.exec(scriptPartition)
      if (explicit?.[1] && explicit[2]) {
        const result: ResolvedFastbootPartition = {
          scriptPartition,
          transportPartition: scriptPartition,
          slot: explicit[2].toLowerCase() as 'a' | 'b',
          resolution: 'explicit-slot'
        }
        cache.set(scriptPartition, result)
        return result
      }
      const hasSlot = (await this.readOptional(transport, `has-slot:${scriptPartition}`))
        ?.trim()
        .toLowerCase()
      if (hasSlot === 'yes') {
        if (!currentSlot) {
          throw new FastbootPartitionResolutionError(
            `分區 ${scriptPartition} 依賴 current slot，但裝置未提供 current-slot。`
          )
        }
        const result: ResolvedFastbootPartition = {
          scriptPartition,
          transportPartition: `${scriptPartition}_${currentSlot}`,
          slot: currentSlot,
          resolution: 'current-slot'
        }
        cache.set(scriptPartition, result)
        return result
      }
      const result: ResolvedFastbootPartition = {
        scriptPartition,
        transportPartition: scriptPartition,
        slot: null,
        resolution: 'literal'
      }
      cache.set(scriptPartition, result)
      return result
    }

    if (
      plan.operations.some((operation) => operation.type === 'set-active') &&
      !(slotCount !== null ? slotCount >= 2 : currentSlot !== null)
    ) {
      throw new FastbootPartitionResolutionError('裝置未證明支援 A/B slot，不能執行 set_active。')
    }

    const operations: PhysicalResolvedFlashOperation[] = []
    for (let index = 0; index < plan.operations.length; index += 1) {
      const operation = plan.operations[index]
      if (!operation) continue
      const scriptPartition = operationPartition(operation)
      const partition = scriptPartition ? await resolvePartition(scriptPartition) : null
      const source =
        operation.type === 'flash' ? imageSources.get(operation.archivePath) : undefined
      if (operation.type === 'flash' && !source) {
        throw new FastbootPartitionResolutionError(`缺少已提取映像：${operation.archivePath}`)
      }
      operations.push(
        freezePhysicalOperation({
          index,
          operation,
          partition,
          imageSize: source?.size ?? null,
          imageFilename: source?.filename ?? null
        })
      )
    }

    const parsedPlanHash = options.parsedPlanHash ?? plan.resolutionHash
    const hashInput = JSON.stringify({
      canonicalScript: plan.canonicalScript,
      parsedPlanHash,
      baseResolvedPlanHash: plan.resolutionHash,
      operations: operations.map((item) => ({
        index: item.index,
        operation: item.operation,
        partition: item.partition,
        imageSize: item.imageSize,
        imageFilename: item.imageFilename
      }))
    })
    const result: PhysicalResolvedFastbootPlan = {
      canonicalScript: plan.canonicalScript,
      parsedPlanHash,
      baseResolvedPlanHash: plan.resolutionHash,
      planHash: stableHash(hashInput),
      operations: Object.freeze(operations),
      totalImageBytes: operations.reduce((total, item) => total + (item.imageSize ?? 0), 0),
      createdAt: new Date().toISOString()
    }
    return Object.freeze(result)
  }

  private async readOptional(
    transport: PhysicalFastbootTransport,
    variable: string
  ): Promise<string | null> {
    try {
      return await transport.getVariable(variable)
    } catch {
      return null
    }
  }
}
