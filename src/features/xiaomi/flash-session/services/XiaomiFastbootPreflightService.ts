import type { PhysicalFastbootTransport } from '@/core/transports/FastbootTransport'
import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'
import {
  FASTBOOT_PREFLIGHT_VARIABLES,
  type FastbootDeviceIdentity,
  type FastbootPreflightVariable
} from '@/core/transports/fastboot/FastbootDeviceIdentity'

import type { ResolvedXiaomiFlashPlan, XiaomiFlashPlan } from '../../flash-plan/types'
import {
  XiaomiFlashPlanResolutionError,
  XiaomiFlashPlanResolver
} from '../../flash-plan/services/XiaomiFlashPlanResolver'
import type { XiaomiFastbootDeviceSnapshot, XiaomiPreflightResult } from '../types'
import { evaluateRomFlashPolicy } from './romFlashPolicy'

const UNLOCKED_VALUES = new Set(['1', 'yes', 'true', 'unlocked'])
const LOCKED_VALUES = new Set(['0', 'no', 'false', 'locked'])

function isBootloaderLockOperation(operation: XiaomiFlashPlan['operations'][number]): boolean {
  return (
    operation.type === 'lock-bootloader' ||
    (operation.type === 'fastboot-command' && operation.risk === 'bootloader-lock')
  )
}

async function readVariable(
  transport: PhysicalFastbootTransport,
  name: FastbootPreflightVariable
): Promise<string | null> {
  try {
    return await transport.getVariable(name)
  } catch {
    return null
  }
}

function getBootloaderState(value: string | null): 'unlocked' | 'locked' | 'unknown' {
  const normalized = value?.trim().toLowerCase() ?? null
  if (normalized && UNLOCKED_VALUES.has(normalized)) return 'unlocked'
  if (normalized && LOCKED_VALUES.has(normalized)) return 'locked'
  return 'unknown'
}

export class XiaomiFastbootPreflightService {
  private readonly resolver = new XiaomiFlashPlanResolver()

  async inspectDevice(
    transport: PhysicalFastbootTransport,
    plan: XiaomiFlashPlan
  ): Promise<XiaomiFastbootDeviceSnapshot> {
    // Fastboot is a serial protocol. Read every variable independently and in order.
    const variables = {} as Record<FastbootPreflightVariable, string | null>
    for (const name of FASTBOOT_PREFLIGHT_VARIABLES) {
      variables[name] = await readVariable(transport, name)
    }
    const identity: FastbootDeviceIdentity = {
      protocol: 'fastboot',
      ...(variables.product ? { product: variables.product } : {}),
      variables
    }
    const productMatches =
      Boolean(variables.product) &&
      plan.expectedProducts.some(
        (product) => product.toLowerCase() === variables.product?.trim().toLowerCase()
      )

    let resolvedPlan: ResolvedXiaomiFlashPlan | null = null
    let resolutionError: XiaomiFlashPlanResolutionError | null = null
    try {
      resolvedPlan = this.resolver.resolve(plan, {
        product: variables.product,
        anti: variables.anti,
        crc: variables.crc
      })
    } catch (error: unknown) {
      if (error instanceof XiaomiFlashPlanResolutionError) resolutionError = error
      else throw error
    }
    const hasAntiAssertion = plan.operations.some(
      (operation) => operation.type === 'assert-anti-rollback'
    )
    return {
      identity,
      productMatches,
      bootloaderState: getBootloaderState(variables.unlocked),
      antiRollbackPolicyPassed:
        !hasAntiAssertion || resolutionError?.code !== 'anti-rollback-failure',
      resolvedPlan,
      resolutionErrorCode: resolutionError?.code ?? null
    }
  }

  evaluateSnapshot(
    plan: XiaomiFlashPlan,
    files: ReadonlyMap<string, File>,
    snapshot: XiaomiFastbootDeviceSnapshot,
    options: {
      integrity: RomIntegrityEvidence
      tgzSafetyPassed: boolean
      sourceSafetyPassed: boolean
      allowUnverifiedRomOverride: boolean
      unverifiedRomOverrideAccepted: boolean
    }
  ): XiaomiPreflightResult {
    const missingFiles = snapshot.resolvedPlan
      ? snapshot.resolvedPlan.referencedFiles.filter((path) => !files.has(path))
      : plan.referencedFiles.filter((path) => !files.has(path))
    const lockIndex = plan.operations.findIndex(isBootloaderLockOperation)
    const postLockOperations = lockIndex >= 0 ? plan.operations.slice(lockIndex + 1) : []
    const firstPostLockReboot = postLockOperations.findIndex(
      (operation) => operation.type === 'reboot'
    )
    const hasUnsafePostLockOperation =
      postLockOperations.some(
        (operation) => !isBootloaderLockOperation(operation) && operation.type !== 'reboot'
      ) ||
      (firstPostLockReboot >= 0 &&
        postLockOperations.slice(firstPostLockReboot + 1).some(isBootloaderLockOperation))
    let policyPlan = hasUnsafePostLockOperation ? { ...plan, executable: false } : plan
    if (
      snapshot.resolutionErrorCode === 'unresolved-conditional' ||
      snapshot.resolutionErrorCode === 'plan-not-executable'
    ) {
      policyPlan = { ...policyPlan, executable: false }
    }
    const policyContext = {
      integrity: options.integrity,
      plan: policyPlan,
      missingExtractedFiles: missingFiles,
      tgzSafetyPassed: options.tgzSafetyPassed,
      sourceSafetyPassed: options.sourceSafetyPassed,
      productMatches: snapshot.productMatches,
      bootloaderState: snapshot.bootloaderState,
      antiRollbackPolicyPassed: snapshot.antiRollbackPolicyPassed,
      allowUnverifiedRomOverride: options.allowUnverifiedRomOverride,
      unverifiedRomOverrideAccepted: options.unverifiedRomOverrideAccepted
    } as const
    const policy = evaluateRomFlashPolicy(policyContext)
    return {
      passed: policy.allowed,
      identity: snapshot.identity,
      issues: policy.hardBlockReasons,
      policy,
      policyContext,
      resolvedPlan: snapshot.resolvedPlan
    }
  }

  async inspect(
    transport: PhysicalFastbootTransport,
    plan: XiaomiFlashPlan,
    files: ReadonlyMap<string, File>,
    options: {
      integrity: RomIntegrityEvidence
      tgzSafetyPassed: boolean
      sourceSafetyPassed: boolean
      allowUnverifiedRomOverride: boolean
      unverifiedRomOverrideAccepted: boolean
    }
  ): Promise<XiaomiPreflightResult> {
    const snapshot = await this.inspectDevice(transport, plan)
    return this.evaluateSnapshot(plan, files, snapshot, options)
  }
}
