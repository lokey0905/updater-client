import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

function readSource(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8')
}

describe('Xiaomi ROM selection flow', () => {
  it('automatically loads details and collapses the version list after selection', () => {
    const view = readSource('src/features/xiaomi/catalog/views/XiaomiRomCatalogView.vue')
    const list = readSource('src/features/xiaomi/catalog/components/XiaomiRomList.vue')

    expect(view).toContain('void romDetailsStore.load(rom)')
    expect(view).toContain('romListCollapsed.value = true')
    expect(view).toContain(':collapsed="romListCollapsed"')
    expect(list).toContain('展開版本清單')
    expect(list).toContain('收合版本清單')
  })

  it('does not require a second read-details button', () => {
    const panel = readSource('src/features/xiaomi/catalog/components/XiaomiSelectedRomPanel.vue')

    expect(panel).toContain('正在自動讀取 ROM 詳細資料')
    expect(panel).not.toContain("$emit('readDetails')")
  })

  it('offers browser-managed download with a local verification handoff', () => {
    const view = readSource('src/features/xiaomi/catalog/views/XiaomiRomCatalogView.vue')
    const downloadPanel = readSource(
      'src/features/xiaomi/rom-details/components/XiaomiRomDownloadPanel.vue'
    )

    expect(downloadPanel).toContain('使用瀏覽器下載')
    expect(downloadPanel).toContain('選擇已下載／本機 TGZ')
    expect(downloadPanel).toContain('cdnorg.d.miui.com')
    expect(downloadPanel).toContain('bn.d.miui.com')
    expect(downloadPanel).toContain('同一趟串流中計算')
    expect(view).toContain('romDownloadStore.selectLocalFile(file, romDetails.value.md5)')
  })

  it('uses one ROM workspace and automatically continues to TGZ inspection', () => {
    const view = readSource('src/features/xiaomi/catalog/views/XiaomiRomCatalogView.vue')
    const downloadPanel = readSource(
      'src/features/xiaomi/rom-details/components/XiaomiRomDownloadPanel.vue'
    )

    expect(downloadPanel).toContain('選擇一次 ROM 工作目錄')
    expect(downloadPanel).toContain('不會每次要求另存位置')
    expect(downloadPanel).toContain("emit('chooseWorkspace')")
    expect(downloadPanel).not.toContain('showSaveFilePicker')
    expect(view).toContain('void packageInspectionStore.inspect(file, {')
  })

  it('shows pause, resume, speed, and remaining-time controls for a streaming download', () => {
    const view = readSource('src/features/xiaomi/catalog/views/XiaomiRomCatalogView.vue')
    const downloadPanel = readSource(
      'src/features/xiaomi/rom-details/components/XiaomiRomDownloadPanel.vue'
    )

    expect(downloadPanel).toContain('暫停下載')
    expect(downloadPanel).toContain('繼續下載')
    expect(downloadPanel).toContain('目前速度')
    expect(downloadPanel).toContain('預估剩餘時間')
    expect(view).toContain('@pause="romDownloadStore.pause"')
    expect(view).toContain('@resume="romDownloadStore.resume"')
  })

  it('requires the build flag and three explicit acknowledgements for an unverified ROM', () => {
    const view = readSource('src/features/xiaomi/catalog/views/XiaomiRomCatalogView.vue')
    const panel = readSource(
      'src/features/xiaomi/flash-session/components/XiaomiFlashSessionPanel.vue'
    )
    const store = readSource('src/features/xiaomi/flash-session/stores/xiaomiFlashSession.ts')

    expect(view).toContain('featureFlags.allowUnverifiedRomOverride')
    expect(panel).toContain('v-model="understandsNoTrustedChecksum"')
    expect(panel).toContain('v-model="understandsLocalHashesAreNotOfficial"')
    expect(panel).toContain('v-model="acceptsDeviceRiskAndNoRelock"')
    expect(panel).toContain('以未驗證 ROM 繼續')
    expect(store).toContain('enteredCodename.trim().toLowerCase() !== codename.value')
    expect(panel).not.toContain('route.query')
    expect(panel).not.toContain('localStorage')
    expect(store).not.toContain('localStorage')
  })
})
