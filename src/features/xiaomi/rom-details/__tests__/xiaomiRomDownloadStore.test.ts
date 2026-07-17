import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { RomWorkspaceService } from '@/core/download/BrowserRomWorkspace'
import type { FileMd5Verifier } from '@/core/download/BrowserFileMd5Verifier'
import type { DownloadService } from '@/core/download/DownloadService'
import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'

import type { StreamingMirrorSelector } from '../services/XiaomiStreamingMirrorSelector'
import { createXiaomiRomDownloadStore } from '../stores/xiaomiRomDownload'
import type { XiaomiFastbootRomDetails, XiaomiRomMirror } from '../types'
import { createSafeXiaomiRomMirror } from '../utils/romDownloadSafety'

const filename = 'sea_images_OS1.0.8.0.tgz'
const md5 = '0068aafcca87f806107670e3329237f7'
const sha256 = 'a'.repeat(64)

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

  it('offers the browser fallback when no official mirror passes the CORS probe', async () => {
    const download = vi.fn<DownloadService['download']>()
    const select = vi.fn<StreamingMirrorSelector['select']>().mockResolvedValue({
      mirror: null,
      attemptedHostnames: ['cdnorg.d.miui.com', 'bigota.d.miui.com'],
      probes: [],
      resumable: false
    })
    const useStore = createXiaomiRomDownloadStore(
      { download },
      'xiaomi-rom-download-host-rejection',
      undefined,
      { verify: vi.fn() },
      { select }
    )
    const store = useStore()
    const fallback = mirror('bn.d.miui.com')

    await store.download(details([fallback]))

    expect(download).not.toHaveBeenCalled()
    expect(store.showCorsFallback).toBe(true)
    expect(store.errorMessage).toContain('沒有可供網頁讀取的官方鏡像')
    expect(store.attemptedStreamingHostnames).toEqual(['cdnorg.d.miui.com', 'bigota.d.miui.com'])
  })

  it('downloads from the official mirror selected by the per-ROM CORS probe', async () => {
    const file = new File([Uint8Array.from([1])], filename)
    const download = vi.fn<DownloadService['download']>().mockResolvedValue({
      filename,
      bytesWritten: 1,
      integrityStatus: 'trusted-match',
      calculatedMd5: md5,
      calculatedSha256: sha256,
      checksumReferenceSource: 'XiaomiFirmwareUpdater',
      file
    })
    const preferred = mirror('cdnorg.d.miui.com')
    const select = vi.fn<StreamingMirrorSelector['select']>().mockResolvedValue({
      mirror: preferred,
      attemptedHostnames: [preferred.hostname],
      probes: [],
      resumable: true
    })
    const useStore = createXiaomiRomDownloadStore(
      { download },
      'xiaomi-rom-download-host-accepted',
      undefined,
      { verify: vi.fn() },
      { select }
    )
    const store = useStore()

    await store.download(details([preferred]))

    expect(download).toHaveBeenCalledOnce()
    expect(download).toHaveBeenCalledWith(
      expect.objectContaining({ url: preferred.url }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(store.localFile).toBe(file)
    expect(store.selectedStreamingHostname).toBe('cdnorg.d.miui.com')
    expect(store.result).toEqual({
      filename,
      bytesWritten: 1,
      integrityStatus: 'trusted-match',
      calculatedMd5: md5,
      calculatedSha256: sha256,
      checksumReferenceSource: 'XiaomiFirmwareUpdater'
    })
  })

  it('keeps one selected workspace across ROM download state resets', async () => {
    const chooseDirectory = vi.fn().mockResolvedValue({
      supported: true,
      directoryName: 'Xiaomi ROMs'
    })
    const workspace: RomWorkspaceService = {
      getSnapshot: () => ({ supported: true, directoryName: null }),
      chooseDirectory,
      ensureReady: vi.fn(),
      createFile: vi.fn()
    }
    const useStore = createXiaomiRomDownloadStore(
      { download: vi.fn() },
      'xiaomi-rom-download-workspace',
      workspace
    )
    const store = useStore()

    await store.chooseWorkspace()
    store.reset()

    expect(chooseDirectory).toHaveBeenCalledOnce()
    expect(store.workspaceDirectoryName).toBe('Xiaomi ROMs')
  })

  it('delegates pause and resume only for matching download phases', () => {
    const pause = vi.fn()
    const resume = vi.fn()
    const useStore = createXiaomiRomDownloadStore(
      { download: vi.fn(), pause, resume },
      'xiaomi-rom-download-pause-resume'
    )
    const store = useStore()

    store.pause()
    store.selectedMirrorResumable = true
    store.progress = { ...store.progress, phase: 'downloading' }
    store.pause()
    store.resume()
    store.progress = { ...store.progress, phase: 'paused' }
    store.resume()

    expect(pause).toHaveBeenCalledOnce()
    expect(resume).toHaveBeenCalledOnce()
  })

  it('acknowledges a slow warning without discarding the current download offset', () => {
    const acknowledgeSlowWarning = vi.fn()
    const useStore = createXiaomiRomDownloadStore(
      { download: vi.fn(), acknowledgeSlowWarning },
      'xiaomi-rom-download-slow-continue'
    )
    const store = useStore()
    store.progress = {
      phase: 'downloading',
      bytesReceived: 20 * 1024 * 1024,
      totalBytes: 8_000_000_000,
      percent: 1,
      slowWarning: {
        id: 1,
        detectedAt: 10_000,
        speedBytesPerSecond: 1_000_000,
        etaSeconds: 7_000
      }
    }

    store.continueSlowDownload()

    expect(acknowledgeSlowWarning).toHaveBeenCalledOnce()
    expect(store.progress.bytesReceived).toBe(20 * 1024 * 1024)
    expect(store.progress.slowWarning).toBeNull()
  })

  it('aborts the partial download and excludes the current host when switching mirror', async () => {
    const first = mirror('cdnorg.d.miui.com')
    const second = mirror('bigota.d.miui.com')
    const select = vi
      .fn<StreamingMirrorSelector['select']>()
      .mockResolvedValueOnce({
        mirror: first,
        attemptedHostnames: [first.hostname, second.hostname],
        probes: [],
        resumable: true
      })
      .mockResolvedValueOnce({
        mirror: second,
        attemptedHostnames: [second.hostname],
        probes: [],
        resumable: true
      })
    const file = new File([Uint8Array.from([1])], filename)
    const download = vi
      .fn<DownloadService['download']>()
      .mockImplementationOnce(
        (_request, options) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('cancelled', 'AbortError')),
              { once: true }
            )
          })
      )
      .mockResolvedValueOnce({
        filename,
        bytesWritten: file.size,
        integrityStatus: 'trusted-match',
        calculatedMd5: md5,
        calculatedSha256: null,
        checksumReferenceSource: 'XiaomiFirmwareUpdater',
        file
      })
    const store = createXiaomiRomDownloadStore(
      { download },
      'xiaomi-rom-download-switch-mirror',
      undefined,
      { verify: vi.fn() },
      { select }
    )()

    const original = store.download(details([first, second]))
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce())
    await store.switchMirror()
    await original

    expect(download).toHaveBeenCalledTimes(2)
    expect(download.mock.calls[0]?.[0].url).toBe(first.url)
    expect(download.mock.calls[1]?.[0].url).toBe(second.url)
    expect(select.mock.calls[1]?.[3]).toEqual(
      expect.objectContaining({ excludedHostnames: [first.hostname] })
    )
    expect(store.localFile).toBe(file)
  })

  it('aborts station streaming before entering browser fallback state', async () => {
    let observedSignal: AbortSignal | undefined
    const download = vi
      .fn<DownloadService['download']>()
      .mockImplementation((_request, options) => {
        observedSignal = options?.signal
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('cancelled', 'AbortError')),
            { once: true }
          )
        })
      })
    const preferred = mirror('cdnorg.d.miui.com')
    const select = vi.fn<StreamingMirrorSelector['select']>().mockResolvedValue({
      mirror: preferred,
      attemptedHostnames: [preferred.hostname],
      probes: [],
      resumable: true
    })
    const store = createXiaomiRomDownloadStore(
      { download },
      'xiaomi-rom-download-browser-fallback',
      undefined,
      { verify: vi.fn() },
      { select }
    )()
    const pending = store.download(details([preferred, mirror('bn.d.miui.com')]))
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce())

    store.useBrowserFallback()
    await pending

    expect(observedSignal?.aborted).toBe(true)
    expect(store.progress.phase).toBe('browser-fallback')
    expect(store.showCorsFallback).toBe(true)
  })

  it('exposes a manually selected TGZ to the single-pass processing pipeline without pre-hashing', () => {
    const file = new File([Uint8Array.from([1, 2, 3])], filename)
    const verify = vi.fn<FileMd5Verifier['verify']>().mockResolvedValue({
      integrityStatus: 'trusted-match',
      calculatedMd5: md5,
      calculatedSha256: sha256
    })
    const useStore = createXiaomiRomDownloadStore(
      { download: vi.fn() },
      'xiaomi-rom-download-local-verification',
      undefined,
      { verify }
    )
    const store = useStore()

    store.selectLocalFile(file, md5)

    expect(verify).not.toHaveBeenCalled()
    expect(store.localFile).toBe(file)
    expect(store.result).toMatchObject({
      integrityStatus: 'not-calculated',
      calculatedMd5: null,
      calculatedSha256: null
    })
  })

  it('hard-blocks a trusted mismatch reported by the archive processing pipeline', () => {
    const file = new File([Uint8Array.from([1])], filename)
    const useStore = createXiaomiRomDownloadStore(
      { download: vi.fn() },
      'xiaomi-rom-download-local-mismatch',
      undefined,
      { verify: vi.fn() }
    )
    const store = useStore()

    store.selectLocalFile(file, md5)
    store.applyIntegrityEvidence({
      status: 'trusted-mismatch',
      calculatedMd5: 'b'.repeat(32),
      calculatedSha256: sha256,
      checksumReferenceSource: 'XiaomiFirmwareUpdater',
      fileSizeBytes: file.size,
      sizeCheckPassed: true,
      evidenceVersion: 1,
      fileToken: 'test-token',
      filename,
      size: file.size,
      lastModified: file.lastModified,
      archiveInspectionHash: 'c'.repeat(64),
      scriptHashes: {},
      inspectorVersion: '2',
      parserVersion: '3',
      firstMegabyteSha256: 'd'.repeat(64),
      lastMegabyteSha256: 'd'.repeat(64),
      createdAt: new Date().toISOString()
    } satisfies RomArchiveIntegrityEvidence)

    expect(store.localFile).toBe(file)
    expect(store.progress.phase).toBe('error')
    expect(store.result?.integrityStatus).toBe('trusted-mismatch')
    expect(store.errorMessage).toContain('永久禁止覆寫')
  })
})
