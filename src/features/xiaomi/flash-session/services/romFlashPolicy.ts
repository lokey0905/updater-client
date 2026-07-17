import type { XiaomiFlashPlan } from '../../flash-plan/types'
import type {
  FlashPolicyDecision,
  FlashPolicyHardBlockCode,
  FlashPolicyReason,
  RomFlashPolicyContext
} from '../types'

function reason(code: FlashPolicyHardBlockCode, message: string): FlashPolicyReason {
  return { code, message }
}

function hasUnsupportedSlot(plan: XiaomiFlashPlan): boolean {
  return plan.operations.some(
    (operation) => operation.type === 'set-active' && operation.slot === 'other'
  )
}

export function evaluateRomFlashPolicy(context: RomFlashPolicyContext): FlashPolicyDecision {
  const hardBlockReasons: FlashPolicyReason[] = []
  const warnings: string[] = []
  const { integrity, plan } = context

  if (integrity.status === 'trusted-mismatch') {
    hardBlockReasons.push(
      reason('checksum-mismatch', 'TGZ 的 MD5 與可信參考值不符，此狀態永久禁止覆寫。')
    )
  } else if (integrity.status === 'not-calculated') {
    hardBlockReasons.push(reason('integrity-not-calculated', '尚未完成本機雜湊計算。'))
  } else if (
    !integrity.calculatedMd5 ||
    (integrity.status === 'reference-unavailable' && !integrity.calculatedSha256)
  ) {
    hardBlockReasons.push(
      reason(
        'integrity-not-calculated',
        integrity.status === 'reference-unavailable'
          ? '缺少可信 checksum 時，必須完成本機 MD5 與 SHA-256 計算。'
          : '尚未完成可信 MD5 比對。'
      )
    )
  }

  if (!plan.executable) {
    hardBlockReasons.push(
      reason('plan-not-executable', 'Canonical BAT 含未解析裝置流程、缺檔或其他硬性阻擋。')
    )
  }
  if (plan.missingFiles.length > 0 || context.missingExtractedFiles.length > 0) {
    hardBlockReasons.push(reason('missing-files', '尚未提取所有腳本引用的映像檔。'))
  }
  if (!context.tgzSafetyPassed) {
    hardBlockReasons.push(reason('tgz-safety-failed', 'TGZ/TAR 安全檢查尚未通過。'))
  }
  if (!context.sourceSafetyPassed) {
    hardBlockReasons.push(
      reason('unsafe-source', 'ROM 來源未通過 HTTPS、mirror allowlist 與 URL basename 檢查。')
    )
  }
  if (plan.expectedProducts.length === 0) {
    hardBlockReasons.push(reason('missing-product-assertion', '腳本沒有可用的 product assertion。'))
  } else if (!context.productMatches) {
    hardBlockReasons.push(reason('product-mismatch', '裝置 product 與 ROM 不符。'))
  }

  if (context.bootloaderState === 'locked') {
    hardBlockReasons.push(reason('bootloader-locked', 'Bootloader 尚未解鎖。'))
  } else if (context.bootloaderState === 'unknown') {
    hardBlockReasons.push(reason('bootloader-state-unknown', '無法確認 Bootloader 是否已解鎖。'))
  }

  if (hasUnsupportedSlot(plan)) {
    hardBlockReasons.push(reason('unsupported-slot', '腳本包含無法安全辨識的 slot。'))
  }
  if (
    plan.operations.some((operation) => operation.type === 'format' || operation.type === 'wipe')
  ) {
    warnings.push('計畫包含 experimental format／fastboot -w，必須在最終操作清單中額外確認。')
  }
  if (plan.effects.wipesUserdata) warnings.push('計畫會清除或覆寫 userdata。')
  if (plan.effects.wipesMetadata) warnings.push('計畫會清除或覆寫 metadata。')
  if (plan.effects.flashesCriticalPartitions) warnings.push('計畫會刷入 boot chain 關鍵分區。')
  for (const operation of plan.operations) {
    if (operation.type !== 'fastboot-command' || operation.risk === 'read-only') continue
    warnings.push(`高風險 Fastboot 指令：${operation.rawCommand}（${operation.risk}）。`)
  }
  if (!context.antiRollbackPolicyPassed) {
    hardBlockReasons.push(
      reason('anti-rollback-failure', '裝置 anti-rollback 資訊未通過 canonical BAT 政策。')
    )
  }

  const overrideRequired = integrity.status === 'reference-unavailable'
  if (overrideRequired) {
    warnings.push('可信校驗值未提供；本機 MD5 與 SHA-256 不是官方驗證結果。')
    if (!context.allowUnverifiedRomOverride) {
      hardBlockReasons.push(
        reason('unverified-rom-override-disabled', '此建置未啟用未驗證 ROM 人工授權流程。')
      )
    }
    if (!integrity.sizeCheckPassed) {
      hardBlockReasons.push(
        reason('file-size-unverified', 'TGZ 檔案大小與上游顯示資料不符或無法驗證。')
      )
    }
    if (plan.effects.locksBootloader || plan.mode === 'clean-all-and-lock') {
      hardBlockReasons.push(
        reason(
          'unverified-rom-lock-forbidden',
          '未驗證 ROM 永遠不得執行 flash_all_lock 或任何 Bootloader 重新鎖定操作。'
        )
      )
    }
  }

  const hasHardBlock = hardBlockReasons.length > 0
  const allowed = !hasHardBlock && (!overrideRequired || context.unverifiedRomOverrideAccepted)
  const lockAllowed = !hasHardBlock && integrity.status === 'trusted-match'

  return {
    allowed,
    hardBlockReasons,
    overrideRequired,
    warnings,
    lockAllowed
  }
}
