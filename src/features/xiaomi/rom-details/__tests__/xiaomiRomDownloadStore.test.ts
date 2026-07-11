import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DownloadService } from '@/core/download/DownloadService'

import { createXiaomiRomDownloadStore } from '../stores/xiaomiRomDownload'
import type { XiaomiFastbootRomDetails, XiaomiRomMirror } from '../types'
import { createSafeXiaomiRomMirror } from '../utils/romDownloadSafety'

const filename = 'sea_images_OS1.0.8.0.tgz'
const md5 = '0068aafcca87f806107670e3329237f7'

function mirror(hostname: string): XiaomiRomMirror {
  const result = createSafeXiaomiRomMirror(`https://${hostname}/OS1.0.8.0/${filename}`, filename)
  if (!result) throw new Error(`invalid test mirror: ${hostname}`)
  return result
}

function details(mirrors: XiaomiRomMirror[]): XiaomiFastbootRomDetails {
  return {
    codename: 'sea',
    deviceName: 'Redmi Note 12S',
    operatingSystem: 'HyperOS',
    version: 'OS1.0.8.0.UHZTWXM',
    androidVersion: '14',
    branch: 'Stable',
    filename,
    sizeText: '6 GB',
    releaseDate: '2024-11-08',
    md5,
    mirrors,
    changelog: null
  }
}

describe('xiaomiRomDownload store', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('rejects a safe but throttled non-bn mirror before calling DownloadService', async () => {
    const download = vi.fn<DownloadService['download']>()
    const useStore = createXiaomiRomDownloadStore(
      { download },
      'xiaomi-rom-download-host-rejection'
    )
    const store = useStore()
    const throttled = mirror('bigota.d.miui.com')

    await store.download(details([throttled]), throttled.id)

    expect(download).not.toHaveBeenCalled()
    expect(store.errorMessage).toContain('bn.d.miui.com')
  })

  it('allows the bn.d.miui.com mirror', async () => {
    const download = vi.fn<DownloadService['download']>().mockResolvedValue({
      filename,
      bytesWritten: 1,
      md5,
      checksumVerified: true
    })
    const useStore = createXiaomiRomDownloadStore({ download }, 'xiaomi-rom-download-host-accepted')
    const store = useStore()
    const preferred = mirror('bn.d.miui.com')

    await store.download(details([preferred]), preferred.id)

    expect(download).toHaveBeenCalledOnce()
    expect(download).toHaveBeenCalledWith(
      expect.objectContaining({ url: preferred.url }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
  })
})
