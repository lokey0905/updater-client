import type { FastbootTransport } from '@/core/transports/FastbootTransport'
import {
  FASTBOOT_PREFLIGHT_VARIABLES,
  type FastbootDeviceIdentity,
  type FastbootPreflightVariable
} from '@/core/transports/fastboot/FastbootDeviceIdentity'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import type { XiaomiPreflightIssue, XiaomiPreflightResult } from '../types'

const UNLOCKED_VALUES = new Set(['1', 'yes', 'true', 'unlocked'])
const LOCKED_VALUES = new Set(['0', 'no', 'false', 'locked'])

async function readVariable(
  transport: FastbootTransport,
  name: FastbootPreflightVariable
): Promise<string | null> {
  try {
    return await transport.getVariable(name)
  } catch {
    return null
  }
}

export class XiaomiFastbootPreflightService {
  async inspect(
    transport: FastbootTransport,
    plan: XiaomiFlashPlan,
    files: ReadonlyMap<string, File>,
    md5Verified: boolean
  ): Promise<XiaomiPreflightResult> {
    const values = await Promise.all(
      FASTBOOT_PREFLIGHT_VARIABLES.map(
        async (name) => [name, await readVariable(transport, name)] as const
      )
    )
    const variables = Object.fromEntries(values) as Record<FastbootPreflightVariable, string | null>
    const identity: FastbootDeviceIdentity = {
      protocol: 'fastboot',
      ...(variables.product ? { product: variables.product } : {}),
      variables
    }
    const issues: XiaomiPreflightIssue[] = []

    if (!plan.executable) {
      issues.push({ code: 'plan-not-executable', message: '所選 FlashPlan 不可執行。' })
    }
    const missingFiles = plan.referencedFiles.filter((path) => !files.has(path))
    if (plan.missingFiles.length > 0 || missingFiles.length > 0) {
      issues.push({ code: 'missing-files', message: '尚未提取所有腳本引用的映像檔。' })
    }
    if (!md5Verified) {
      issues.push({ code: 'md5-not-verified', message: 'TGZ 尚未通過 MD5 驗證。' })
    }
    if (plan.expectedProducts.length === 0) {
      issues.push({
        code: 'missing-product-assertion',
        message: '腳本沒有可用的 product assertion。'
      })
    } else if (
      !variables.product ||
      !plan.expectedProducts.some(
        (product) => product.toLowerCase() === variables.product?.trim().toLowerCase()
      )
    ) {
      issues.push({
        code: 'product-mismatch',
        message: `裝置 product（${variables.product ?? 'unknown'}）與 ROM 不符。`
      })
    }

    const unlocked = variables.unlocked?.trim().toLowerCase() ?? null
    if (!unlocked || (!UNLOCKED_VALUES.has(unlocked) && !LOCKED_VALUES.has(unlocked))) {
      issues.push({
        code: 'bootloader-state-unknown',
        message: '無法確認 Bootloader 是否已解鎖。'
      })
    } else if (LOCKED_VALUES.has(unlocked)) {
      issues.push({ code: 'bootloader-locked', message: 'Bootloader 尚未解鎖。' })
    }

    if (
      plan.operations.some(
        (operation) => operation.type === 'set-active' && operation.slot === 'other'
      )
    ) {
      issues.push({ code: 'unsupported-slot', message: '腳本包含無法安全辨識的 slot。' })
    }

    if (
      plan.operations.some((operation) => operation.type === 'format' || operation.type === 'wipe')
    ) {
      issues.push({
        code: 'unverified-write-semantics',
        message: 'format 與 fastboot -w 尚未完成實體裝置語義驗證，目前只允許預覽。'
      })
    }

    const lockIndex = plan.operations.findIndex((operation) => operation.type === 'lock-bootloader')
    if (
      lockIndex >= 0 &&
      plan.operations.slice(lockIndex + 1).some((operation) => operation.type !== 'reboot')
    ) {
      issues.push({
        code: 'plan-not-executable',
        message: '重新鎖定命令後包含非 reboot 操作，無法安全分離鎖定階段。'
      })
    }

    return { passed: issues.length === 0, identity, issues }
  }
}
