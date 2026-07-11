import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { XiaomiFlashPlanService } from '../../flash-plan/services/XiaomiFlashPlanService'
import type { XiaomiFlashPlan, XiaomiFlashPlanMode } from '../../flash-plan/types'
import { XiaomiTgzInspectionError, XiaomiTgzInspector } from '../services/XiaomiTgzInspector'
import type { XiaomiPackageInspection, XiaomiTgzInspectorProgress } from '../types'

export type XiaomiPackageInspectionStatus = 'idle' | 'inspecting' | 'ready' | 'error'

export function createXiaomiPackageInspectionStore(
  inspector: XiaomiTgzInspector,
  planService: XiaomiFlashPlanService,
  storeId = 'xiaomi-package-inspection'
) {
  return defineStore(storeId, () => {
    const status = ref<XiaomiPackageInspectionStatus>('idle')
    const progress = ref<XiaomiTgzInspectorProgress>({
      entriesScanned: 0,
      uncompressedBytesScanned: 0,
      currentPath: null
    })
    const inspection = ref<XiaomiPackageInspection | null>(null)
    const plans = ref<XiaomiFlashPlan[]>([])
    const selectedMode = ref<XiaomiFlashPlanMode | null>(null)
    const errorMessage = ref<string | null>(null)
    let activeController: AbortController | null = null

    const selectedPlan = computed(
      () => plans.value.find((plan) => plan.mode === selectedMode.value) ?? null
    )

    async function inspect(file: File): Promise<void> {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      status.value = 'inspecting'
      inspection.value = null
      plans.value = []
      selectedMode.value = null
      errorMessage.value = null
      progress.value = {
        entriesScanned: 0,
        uncompressedBytesScanned: 0,
        currentPath: null
      }

      try {
        const result = await inspector.inspect(file, {
          signal: controller.signal,
          onProgress(value) {
            if (activeController === controller) progress.value = value
          }
        })
        if (activeController !== controller) return
        inspection.value = result
        plans.value = planService.createPlans(result)
        status.value = 'ready'
      } catch (error: unknown) {
        if (
          activeController !== controller ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return
        }
        status.value = 'error'
        errorMessage.value =
          error instanceof XiaomiTgzInspectionError
            ? error.message
            : 'TGZ 檢查失敗，無法建立刷機預覽計畫。'
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    function selectMode(mode: XiaomiFlashPlanMode): void {
      selectedMode.value = plans.value.some((plan) => plan.mode === mode && plan.executable)
        ? mode
        : null
    }

    function cancel(): void {
      activeController?.abort()
      activeController = null
      if (status.value === 'inspecting') status.value = 'idle'
    }

    function reset(): void {
      cancel()
      status.value = 'idle'
      inspection.value = null
      plans.value = []
      selectedMode.value = null
      errorMessage.value = null
    }

    return {
      status,
      progress,
      inspection,
      plans,
      selectedMode,
      selectedPlan,
      errorMessage,
      inspect,
      selectMode,
      cancel,
      reset
    }
  })
}

const tgzInspector = new XiaomiTgzInspector()
const flashPlanService = new XiaomiFlashPlanService()

export const useXiaomiPackageInspectionStore = createXiaomiPackageInspectionStore(
  tgzInspector,
  flashPlanService
)
