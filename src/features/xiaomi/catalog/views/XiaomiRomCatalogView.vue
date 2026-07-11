<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { featureFlags } from '@/config/features'

import type { XiaomiDeviceIndexEntry } from '../../devices/types'
import { useXiaomiDeviceSearchStore } from '../../devices/stores/xiaomiDeviceSearch'
import XiaomiFlashSessionPanel from '../../flash-session/components/XiaomiFlashSessionPanel.vue'
import { useXiaomiFlashSessionStore } from '../../flash-session/stores/xiaomiFlashSession'
import XiaomiFlashPlanPreview from '../../flash-plan/components/XiaomiFlashPlanPreview.vue'
import { useXiaomiPackageInspectionStore } from '../../package/stores/xiaomiPackageInspection'
import XiaomiRomDownloadPanel from '../../rom-details/components/XiaomiRomDownloadPanel.vue'
import { useXiaomiRomDownloadStore } from '../../rom-details/stores/xiaomiRomDownload'
import { useXiaomiRomDetailsStore } from '../../rom-details/stores/xiaomiRomDetails'
import XiaomiDeviceCombobox from '../components/XiaomiDeviceCombobox.vue'
import XiaomiOsFilter from '../components/XiaomiOsFilter.vue'
import XiaomiRegionNavigator from '../components/XiaomiRegionNavigator.vue'
import XiaomiRomCatalogError from '../components/XiaomiRomCatalogError.vue'
import XiaomiRomEmptyState from '../components/XiaomiRomEmptyState.vue'
import XiaomiRomList from '../components/XiaomiRomList.vue'
import XiaomiRomSourceStatus from '../components/XiaomiRomSourceStatus.vue'
import XiaomiSelectedRomPanel from '../components/XiaomiSelectedRomPanel.vue'
import {
  filterXiaomiRoms,
  getDefaultXiaomiRegion,
  getXiaomiOsFilters,
  getXiaomiRegionTabs,
  type XiaomiOsFilterValue,
  type XiaomiRegionFilter
} from '../services/romBrowserService'
import { useXiaomiRomCatalogStore } from '../stores/xiaomiRomCatalog'
import { normalizeXiaomiCodename } from '../utils/codename'

const route = useRoute()
const router = useRouter()
const catalogStore = useXiaomiRomCatalogStore()
const deviceSearchStore = useXiaomiDeviceSearchStore()
const romDetailsStore = useXiaomiRomDetailsStore()
const romDownloadStore = useXiaomiRomDownloadStore()
const packageInspectionStore = useXiaomiPackageInspectionStore()
const flashSessionStore = useXiaomiFlashSessionStore()
const experimentalFlashingEnabled = featureFlags.experimentalFlashing
const fastbootDiagnosticsEnabled = featureFlags.fastbootDiagnostics
const { normalizedCodename, status, result, errorMessage, selectedRomId } =
  storeToRefs(catalogStore)
const {
  status: detailsStatus,
  details: romDetails,
  errorMessage: detailsError
} = storeToRefs(romDetailsStore)
const {
  progress: downloadProgress,
  result: downloadResult,
  errorMessage: downloadError,
  showCorsFallback,
  localFile
} = storeToRefs(romDownloadStore)
const {
  status: inspectionStatus,
  progress: inspectionProgress,
  plans: flashPlans,
  selectedMode,
  selectedPlan,
  inspection,
  errorMessage: inspectionError
} = storeToRefs(packageInspectionStore)
const {
  entries: deviceEntries,
  suggestions,
  status: deviceSearchStatus,
  errorMessage: deviceSearchError
} = storeToRefs(deviceSearchStore)

const searchText = ref('')
const selectedDevice = ref<XiaomiDeviceIndexEntry | null>(null)
const selectedRegion = ref<XiaomiRegionFilter>('all')
const selectedOs = ref<XiaomiOsFilterValue>('all')
let requestedRegion: string | null = null
let requestedOs: string | null = null

const regionTabs = computed(() => getXiaomiRegionTabs(result.value?.roms ?? []))
const osOptions = computed(() => getXiaomiOsFilters(result.value?.roms ?? [], selectedRegion.value))
const filteredRoms = computed(() =>
  filterXiaomiRoms(result.value?.roms ?? [], selectedRegion.value, selectedOs.value)
)
const selectedRom = computed(
  () => result.value?.roms.find((rom) => rom.id === selectedRomId.value) ?? null
)
const deviceDisplayName = computed(
  () =>
    selectedDevice.value?.displayName ??
    result.value?.roms[0]?.deviceName ??
    normalizedCodename.value ??
    ''
)
const comboboxError = computed(() => {
  if (status.value === 'error' && !normalizedCodename.value) return errorMessage.value
  return deviceSearchStatus.value === 'error' ? deviceSearchError.value : null
})

function firstQueryValue(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function findDevice(codename: string): XiaomiDeviceIndexEntry | null {
  return deviceEntries.value.find((entry) => entry.codename === codename) ?? null
}

async function searchCodename(codename: string): Promise<void> {
  romDetailsStore.reset()
  romDownloadStore.reset()
  packageInspectionStore.reset()
  selectedRegion.value = 'all'
  selectedOs.value = 'all'
  await catalogStore.search(codename)
}

function selectDevice(entry: XiaomiDeviceIndexEntry): void {
  requestedRegion = null
  requestedOs = null
  selectedDevice.value = entry
  searchText.value = entry.displayName
  deviceSearchStore.clearSuggestions()
  void searchCodename(entry.codename)
}

function searchDirectly(value: string): void {
  let codename: string
  try {
    codename = normalizeXiaomiCodename(value)
  } catch {
    void catalogStore.search(value)
    return
  }

  const indexedDevice = findDevice(codename)
  selectedDevice.value = indexedDevice ?? {
    codename,
    displayName: value.trim() || codename,
    aliases: [value.trim() || codename],
    normalizedSearchText: codename
  }
  searchText.value = indexedDevice?.displayName ?? codename
  requestedRegion = null
  requestedOs = null
  void searchCodename(codename)
}

function updateDeviceSuggestions(value: string): void {
  void deviceSearchStore.search(value)
}

function syncUrl(): void {
  if (!result.value || !normalizedCodename.value) return
  void router.replace({
    query: {
      q: searchText.value || normalizedCodename.value,
      device: normalizedCodename.value,
      region: selectedRegion.value,
      os: selectedOs.value
    }
  })
}

function refreshArchive(): void {
  requestedRegion = selectedRegion.value
  requestedOs = selectedOs.value
  void catalogStore.refresh()
}

function readDetails(): void {
  if (selectedRom.value) void romDetailsStore.load(selectedRom.value)
}

function downloadRom(mirrorId: string): void {
  if (romDetails.value) void romDownloadStore.download(romDetails.value, mirrorId)
}

function inspectPackage(): void {
  if (localFile.value) void packageInspectionStore.inspect(localFile.value)
}

watch(selectedRomId, () => {
  romDetailsStore.reset()
  romDownloadStore.reset()
  packageInspectionStore.reset()
  flashSessionStore.reset()
  if (selectedRomId.value) flashSessionStore.setStage('rom-selected')
})
watch(detailsStatus, (value) => {
  if (value === 'loading') flashSessionStore.setStage('details-loading')
})
watch(romDetails, (value) => {
  romDownloadStore.reset()
  if (value) flashSessionStore.setStage('ready-to-download')
})
watch(
  () => downloadProgress.value.phase,
  (phase) => {
    if (['choosing-destination', 'downloading', 'verifying'].includes(phase)) {
      flashSessionStore.setStage('downloading')
    }
  }
)
watch(localFile, () => packageInspectionStore.reset())

watch(result, (catalog) => {
  if (!catalog) return
  const tabs = getXiaomiRegionTabs(catalog.roms)
  const regionIsAvailable = tabs.some((tab) => tab.key === requestedRegion)
  selectedRegion.value = regionIsAvailable
    ? (requestedRegion as string)
    : getDefaultXiaomiRegion(tabs)

  const availableOs = getXiaomiOsFilters(catalog.roms, selectedRegion.value)
  selectedOs.value = availableOs.some((option) => option.value === requestedOs)
    ? (requestedOs as XiaomiOsFilterValue)
    : 'all'
  requestedRegion = null
  requestedOs = null
  syncUrl()
})

watch(selectedRegion, () => {
  if (!osOptions.value.some((option) => option.value === selectedOs.value)) {
    selectedOs.value = 'all'
  }
  syncUrl()
})
watch(selectedOs, syncUrl)

onMounted(async () => {
  await deviceSearchStore.ensureIndex()
  const queryText = firstQueryValue(route.query.q)
  const device = firstQueryValue(route.query.device)
  searchText.value = queryText ?? ''

  if (!device) {
    if (queryText) await deviceSearchStore.search(queryText)
    return
  }

  try {
    const codename = normalizeXiaomiCodename(device)
    selectedDevice.value = findDevice(codename) ?? {
      codename,
      displayName: queryText ?? codename,
      aliases: [queryText ?? codename],
      normalizedSearchText: `${codename} ${queryText ?? ''}`.trim()
    }
    searchText.value = queryText ?? selectedDevice.value.displayName
    requestedRegion = firstQueryValue(route.query.region)
    requestedOs = firstQueryValue(route.query.os)
    await searchCodename(codename)
  } catch {
    await catalogStore.search(device)
  }
})

onBeforeUnmount(() => {
  catalogStore.cancel()
  deviceSearchStore.cancel()
  romDetailsStore.cancel()
  romDownloadStore.cancel()
  packageInspectionStore.cancel()
  flashSessionStore.reset()
})
</script>

<template>
  <main
    class="min-h-full bg-gradient-to-b from-cyan-50/60 to-transparent px-4 py-8 sm:px-6 lg:px-10 dark:from-cyan-950/20"
  >
    <div class="mx-auto max-w-7xl space-y-8">
      <nav v-if="fastbootDiagnosticsEnabled" class="flex justify-end" aria-label="診斷功能">
        <RouterLink
          class="rounded-xl border border-cyan-300 bg-white px-4 py-2 text-sm font-medium text-cyan-800 hover:bg-cyan-50 dark:border-cyan-800 dark:bg-white/5 dark:text-cyan-200"
          :to="{ name: 'fastboot_diagnostics' }"
        >
          Fastboot 唯讀診斷
        </RouterLink>
      </nav>

      <XiaomiDeviceCombobox
        v-model="searchText"
        :error-message="comboboxError"
        :loading="status === 'loading'"
        :suggestions="suggestions"
        @query="updateDeviceSuggestions"
        @select="selectDevice"
        @submit="searchDirectly"
      />

      <section
        v-if="status === 'loading'"
        class="rounded-3xl border border-black/10 bg-white/70 p-8 text-center dark:border-white/10 dark:bg-white/5"
        aria-live="polite"
      >
        <div class="bg-brand-primary mx-auto h-2 w-24 animate-pulse rounded-full"></div>
        <p class="mt-4 font-medium">正在讀取 MIUI 與 HyperOS 歷史 Archive…</p>
        <button
          class="mt-3 text-sm text-black/60 underline dark:text-white/60"
          type="button"
          @click="catalogStore.cancel"
        >
          取消查詢
        </button>
      </section>

      <XiaomiRomCatalogError
        v-else-if="status === 'error' && normalizedCodename && errorMessage"
        :message="errorMessage"
        @retry="searchDirectly(searchText)"
      />

      <template v-if="result && status !== 'loading'">
        <section
          class="rounded-3xl border border-black/10 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-white/5"
        >
          <div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
            <div>
              <p class="text-sm text-black/50 dark:text-white/50">裝置摘要</p>
              <h2 class="mt-1 text-2xl font-medium">{{ deviceDisplayName }}</h2>
              <p class="mt-1 font-mono text-sm text-black/55 dark:text-white/55">
                {{ result.codename }} · {{ result.roms.length }} 個 Fastboot ROM
              </p>
            </div>
            <button
              class="rounded-xl border border-black/15 px-4 py-2 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/5"
              type="button"
              @click="refreshArchive"
            >
              重新整理 Archive
            </button>
          </div>

          <p
            v-if="status === 'partial'"
            class="mt-5 rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
          >
            已顯示可用資料，但部分來源讀取失敗。
          </p>
          <div class="mt-5 grid gap-3 sm:grid-cols-2">
            <XiaomiRomSourceStatus :source="result.sources.hyperos" />
            <XiaomiRomSourceStatus :source="result.sources.miui" />
          </div>
        </section>

        <XiaomiRomEmptyState v-if="result.roms.length === 0" />

        <template v-else>
          <section
            class="space-y-6 rounded-3xl border border-black/10 bg-white p-5 shadow-sm sm:p-6 dark:border-white/10 dark:bg-white/5"
          >
            <XiaomiRegionNavigator v-model="selectedRegion" :tabs="regionTabs" />
            <XiaomiOsFilter v-model="selectedOs" :options="osOptions" />
          </section>

          <XiaomiRomList
            :roms="filteredRoms"
            :selected-rom-id="selectedRomId"
            @select="catalogStore.selectRom"
          />

          <XiaomiSelectedRomPanel
            v-if="selectedRom"
            :details="romDetails"
            :details-error="detailsError"
            :device-display-name="deviceDisplayName"
            :loading-details="detailsStatus === 'loading'"
            :rom="selectedRom"
            @read-details="readDetails"
          />
          <XiaomiRomDownloadPanel
            v-if="romDetails"
            :details="romDetails"
            :error-message="downloadError"
            :local-file="localFile"
            :progress="downloadProgress"
            :result="downloadResult"
            :show-cors-fallback="showCorsFallback"
            @cancel="romDownloadStore.cancel"
            @download="downloadRom"
            @select-local="romDownloadStore.selectLocalFile"
          />
          <XiaomiFlashPlanPreview
            v-if="localFile"
            :error-message="inspectionError"
            :filename="localFile.name"
            :plans="flashPlans"
            :progress="inspectionProgress"
            :selected-mode="selectedMode"
            :status="inspectionStatus"
            @cancel="packageInspectionStore.cancel"
            @inspect="inspectPackage"
            @select-mode="packageInspectionStore.selectMode"
          />
          <XiaomiFlashSessionPanel
            v-if="
              experimentalFlashingEnabled &&
              localFile &&
              inspection &&
              selectedPlan &&
              romDetails?.md5
            "
            :key="`${localFile.name}-${selectedPlan.mode}`"
            :codename="romDetails.codename"
            :expected-md5="romDetails.md5"
            :inspection="inspection"
            :plan="selectedPlan"
            :source-file="localFile"
          />
          <section
            v-else-if="localFile && inspection && selectedPlan && romDetails?.md5"
            class="rounded-3xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100"
          >
            FlashPlan 預覽已完成。實體 Fastboot 刷寫仍在實驗階段，此建置未啟用裝置連線與刷入按鈕。
          </section>
        </template>
      </template>
    </div>
  </main>
</template>
