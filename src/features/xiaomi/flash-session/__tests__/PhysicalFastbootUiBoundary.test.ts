import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

const componentPath =
  'src/features/xiaomi/flash-session/components/XiaomiPhysicalFastbootWorkflow.vue'
const orchestratorPath =
  'src/features/xiaomi/flash-session/services/PhysicalFastbootUiOrchestrator.ts'
const storePath = 'src/features/xiaomi/flash-session/stores/xiaomiPhysicalFastbootUi.ts'

describe('physical Fastboot browser UI boundary', () => {
  it('wires real ROM analysis inputs into the physical workflow component', () => {
    const view = source('src/features/xiaomi/catalog/views/XiaomiRomCatalogView.vue')
    expect(view).toContain('<XiaomiPhysicalFastbootWorkflow')
    expect(view).toContain(':source-file="localFile"')
    expect(view).toContain(':integrity-evidence="packageIntegrity"')
    expect(view).toContain(':inspection="inspection"')
    expect(view).toContain(':plan="selectedPlan"')
    expect(view).toContain(':version="romDetails.version"')
  })

  it('never calls transport write methods from Vue', () => {
    const component = source(componentPath)
    for (const forbidden of [
      '.flashPartition(',
      '.erasePartition(',
      '.formatPartition(',
      '.wipeDevice(',
      '.setActiveSlot(',
      '.runLiteralCommand(',
      '.reboot('
    ]) {
      expect(component).not.toContain(forbidden)
    }
    expect(component).toContain('store.execute(policy(), scope)')
  })

  it('makes the connect and reconnect WebUSB paths explicit user actions', () => {
    const component = source(componentPath)
    const orchestrator = source(orchestratorPath)
    expect(component).toContain('@click="connectDevice"')
    expect(component).toContain('@click="reconnectDevice"')
    expect(component).not.toContain('onMounted(connectDevice')
    expect(orchestrator).toContain('this.createTransport()')
    expect(orchestrator).toContain('await transport.connect()')
    expect(orchestrator).toContain(
      'connect() is called only from the explicit reconnect button action'
    )
  })

  it('binds confirmation issuance to the orchestrator instead of checkbox-only execution', () => {
    const component = source(componentPath)
    const orchestrator = source(orchestratorPath)
    expect(component).toContain('store.prepareConfirmation(acknowledgements)')
    expect(orchestrator).toContain('issuedConfirmations.has(confirmation)')
    expect(orchestrator).toContain('confirmation.planHash !== current.resolvedPlan.planHash')
    expect(orchestrator).toContain('confirmation.fileToken !== input.archive.fileToken')
  })

  it('keeps runtime objects outside serializable Pinia state', () => {
    const store = source(storePath)
    const stateDeclarations = store.slice(
      store.indexOf('const physicalState'),
      store.indexOf('let confirmation')
    )
    expect(stateDeclarations).not.toContain('File>')
    expect(stateDeclarations).not.toContain('USBDevice')
    expect(stateDeclarations).not.toContain('FileSystemHandle')
    expect(stateDeclarations).not.toContain('PhysicalFastbootTransport')
    expect(store).toContain('const orchestrator = markRaw(')
  })

  it('shows phased dry-run, frozen plan, progress, stop-after-current, and reconnect states', () => {
    const component = source(componentPath)
    expect(component).toContain('執行裝置預檢與 Dry-run')
    expect(component).toContain('本計畫已凍結')
    expect(component).toContain('Plan hash：')
    expect(component).toContain('目前操作完成後停止')
    expect(component).toContain('重新連接裝置')
    expect(component).toContain('beforeunload')
    expect(component).toContain("manager.request('screen')")
  })

  it('keeps physical execution and developer validation gated by build flags', () => {
    const component = source(componentPath)
    const store = source(storePath)
    expect(component).toContain(
      'featureFlags.experimentalFlashing && featureFlags.physicalFastbootFlashing'
    )
    expect(component).toContain('import.meta.env.DEV && physicalExecutionEnabled')
    expect(component).toContain('實體刷寫功能目前尚未在此建置中開放')
    expect(store).toContain('featureFlags.destructiveFastbootOperations')
    expect(store).toContain('featureFlags.bootloaderStateChanges')
    expect(store).toContain('featureFlags.fastbootModeTransitions')
  })

  it('does not expose a raw command field or render USB serial/local paths', () => {
    const component = source(componentPath)
    expect(component).not.toContain('USB serial')
    expect(component).not.toContain('serialNumber')
    expect(component).not.toContain('run raw command')
    expect(component).not.toContain('v-model="rawCommand"')
    expect(component).not.toContain('v-model="commandInput"')
    expect(component).not.toContain('webkitRelativePath')
  })
})
