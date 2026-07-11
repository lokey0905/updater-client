import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CatalogNetworkError } from '../errors'
import type { RomCatalogProvider } from '../providers/RomCatalogProvider'
import { createXiaomiRomCatalogStore } from '../stores/xiaomiRomCatalog'
import type { XiaomiCatalogSourceResult, XiaomiFastbootRom, XiaomiRomCatalogResult } from '../types'

let storeSequence = 0

function source(
  operatingSystem: 'MIUI' | 'HyperOS',
  status: XiaomiCatalogSourceResult['status']
): XiaomiCatalogSourceResult {
  return {
    operatingSystem,
    url: `https://raw.example/${operatingSystem.toLowerCase()}/sea.md`,
    status,
    recordCount: status === 'success' ? 1 : 0,
    ...(status === 'failed' ? { errorMessage: '來源失敗。' } : {})
  }
}

function catalog(
  roms: XiaomiFastbootRom[] = [],
  miuiStatus: XiaomiCatalogSourceResult['status'] = 'success',
  hyperosStatus: XiaomiCatalogSourceResult['status'] = 'success'
): XiaomiRomCatalogResult {
  return {
    codename: 'sea',
    roms,
    sources: {
      miui: source('MIUI', miuiStatus),
      hyperos: source('HyperOS', hyperosStatus)
    },
    fetchedAt: '2026-07-10T08:00:00.000Z'
  }
}

const sampleRom: XiaomiFastbootRom = {
  id: 'miui:sea:sample',
  codename: 'sea',
  deviceName: 'Redmi Note 12S Taiwan',
  operatingSystem: 'MIUI',
  branch: 'Stable',
  method: 'Fastboot',
  region: 'Taiwan',
  regionCode: 'TW',
  version: 'V14.0.5.0.THZTWXM',
  androidVersion: '13.0',
  sizeText: '5.5 GB',
  releaseDate: '2023-11-02',
  detailPath: '/miui/sea/stable/V14.0.5.0.THZTWXM/',
  sourceUrl: 'https://raw.example/miui/sea.md'
}

function useTestStore(provider: RomCatalogProvider) {
  storeSequence += 1
  return createXiaomiRomCatalogStore(provider, `xiaomi-rom-catalog-test-${storeSequence}`)()
}

describe('xiaomiRomCatalog store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('transitions idle → loading → success', async () => {
    const provider: RomCatalogProvider = {
      getFastbootRoms: vi.fn().mockResolvedValue(catalog([sampleRom]))
    }
    const store = useTestStore(provider)

    const request = store.search('sea')
    expect(store.status).toBe('loading')
    await request

    expect(store.status).toBe('success')
    expect(store.result?.roms).toHaveLength(1)
  })

  it('transitions idle → loading → empty', async () => {
    const provider: RomCatalogProvider = {
      getFastbootRoms: vi.fn().mockResolvedValue(catalog([], 'not-found', 'not-found'))
    }
    const store = useTestStore(provider)

    await store.search('sea')

    expect(store.status).toBe('empty')
  })

  it('uses partial status when one source fails', async () => {
    const provider: RomCatalogProvider = {
      getFastbootRoms: vi.fn().mockResolvedValue(catalog([sampleRom], 'success', 'failed'))
    }
    const store = useTestStore(provider)

    await store.search('sea')

    expect(store.status).toBe('partial')
  })

  it('uses error status without exposing a stack trace', async () => {
    const networkError = new CatalogNetworkError([
      source('MIUI', 'failed'),
      source('HyperOS', 'failed')
    ])
    const provider: RomCatalogProvider = {
      getFastbootRoms: vi.fn().mockRejectedValue(networkError)
    }
    const store = useTestStore(provider)

    await store.search('sea')

    expect(store.status).toBe('error')
    expect(store.errorMessage).toBe('無法連線至 ROM 資料來源，請稍後再試。')
  })

  it('cancels the first request when a second search begins', async () => {
    let firstSignal: AbortSignal | undefined
    const provider: RomCatalogProvider = {
      getFastbootRoms: vi.fn((codename, options) => {
        if (codename !== 'sea') return Promise.resolve({ ...catalog([sampleRom]), codename })
        firstSignal = options?.signal
        return new Promise<XiaomiRomCatalogResult>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true }
          )
        })
      })
    }
    const store = useTestStore(provider)

    const firstRequest = store.search('sea')
    const secondRequest = store.search('sunstone')
    await Promise.all([firstRequest, secondRequest])

    expect(firstSignal?.aborted).toBe(true)
    expect(store.normalizedCodename).toBe('sunstone')
    expect(store.status).toBe('success')
  })

  it('does not call the provider for an invalid codename', async () => {
    const getFastbootRoms = vi.fn()
    const provider: RomCatalogProvider = {
      getFastbootRoms
    }
    const store = useTestStore(provider)

    await store.search('../sea')

    expect(getFastbootRoms).not.toHaveBeenCalled()
    expect(store.status).toBe('error')
    expect(store.errorMessage).toContain('裝置代號格式不正確')
  })

  it('keeps a validated selected ROM id and clears it for a new search', async () => {
    const provider: RomCatalogProvider = {
      getFastbootRoms: vi.fn().mockResolvedValue(catalog([sampleRom]))
    }
    const store = useTestStore(provider)

    await store.search('sea')
    store.selectRom(sampleRom.id)
    expect(store.selectedRomId).toBe(sampleRom.id)

    const secondSearch = store.search('sunstone')
    expect(store.selectedRomId).toBeNull()
    await secondSearch
  })
})
