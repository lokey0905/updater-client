import { describe, expect, it, vi } from 'vitest'

import { BrowserStreamDownloader } from '../BrowserStreamDownloader'
import type {
  DownloadDestinationProvider,
  DownloadFileHandle,
  DownloadWritable
} from '../BrowserStreamDownloader'
import type { DownloadProgress } from '../DownloadProgress'
import type { FileHashService } from '../FileHashService'

const expectedMd5 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const expectedSha256 = '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'
const checksumReferenceSource = 'XiaomiFirmwareUpdater'

function createDestination() {
  const file = new File([Uint8Array.from([1, 2, 3])], 'sea_images.tgz')
  const write = vi.fn<(chunk: Uint8Array) => Promise<void>>().mockResolvedValue(undefined)
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const abort = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const writable: DownloadWritable = { write, close, abort }
  const handle: DownloadFileHandle = {
    createWritable: vi.fn().mockResolvedValue(writable),
    getFile: vi.fn().mockResolvedValue(file)
  }
  const ensureReady = vi.fn()
  const createFile = vi.fn().mockResolvedValue(handle)
  const destination: DownloadDestinationProvider = { ensureReady, createFile }
  return { destination, ensureReady, createFile, file, write, close, abort }
}

function hashService(md5 = expectedMd5, sha256 = expectedSha256) {
  const calculate = vi
    .fn()
    .mockImplementation((_file: File, options: Parameters<FileHashService['calculate']>[1]) =>
      Promise.resolve({
        md5,
        sha256: options.calculateSha256 ? sha256 : null
      })
    )
  return { service: { calculate } satisfies FileHashService, calculate }
}

function streamingResponse(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.from([1, 2]))
      controller.enqueue(Uint8Array.from([3]))
      controller.close()
    }
  })
  return new Response(stream, {
    headers: { 'content-length': '3' }
  })
}

describe('BrowserStreamDownloader', () => {
  it('writes response chunks incrementally and verifies MD5', async () => {
    const destination = createDestination()
    const hashes = hashService()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(streamingResponse())
    const progress = vi.fn()
    const downloader = new BrowserStreamDownloader(
      destination.destination,
      fetchMock,
      hashes.service
    )

    const result = await downloader.download(
      {
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5,
        checksumReferenceSource
      },
      { onProgress: progress }
    )

    expect(destination.ensureReady).toHaveBeenCalledBefore(fetchMock)
    expect(fetchMock).toHaveBeenCalledWith('https://bigota.d.miui.com/sea_images.tgz', {
      credentials: 'omit',
      headers: { Range: 'bytes=0-' },
      signal: undefined
    })
    expect(destination.createFile).toHaveBeenCalledWith('sea_images.tgz')
    expect(destination.write).toHaveBeenCalledTimes(2)
    expect(hashes.calculate).toHaveBeenCalledWith(
      destination.file,
      expect.objectContaining({ calculateSha256: false })
    )
    expect(destination.close).toHaveBeenCalledOnce()
    expect(destination.abort).not.toHaveBeenCalled()
    expect(result).toEqual({
      filename: 'sea_images.tgz',
      bytesWritten: 3,
      integrityStatus: 'trusted-match',
      calculatedMd5: expectedMd5,
      calculatedSha256: null,
      checksumReferenceSource,
      file: destination.file
    })
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'completed', bytesReceived: 3 })
    )
  })

  it('allows streaming download when upstream MD5 is unknown without claiming verification', async () => {
    const destination = createDestination()
    const calculatedMd5 = 'cccccccccccccccccccccccccccccccc'
    const downloader = new BrowserStreamDownloader(
      destination.destination,
      vi.fn<typeof fetch>().mockResolvedValue(streamingResponse()),
      hashService(calculatedMd5).service
    )

    const result = await downloader.download({
      filename: 'fuxi_images.tgz',
      url: 'https://bn.d.miui.com/fuxi_images.tgz',
      expectedMd5: null,
      checksumReferenceSource
    })

    expect(result).toEqual({
      filename: 'fuxi_images.tgz',
      bytesWritten: 3,
      integrityStatus: 'reference-unavailable',
      calculatedMd5,
      calculatedSha256: expectedSha256,
      checksumReferenceSource,
      file: destination.file
    })
    expect(destination.close).toHaveBeenCalledOnce()
    expect(destination.abort).not.toHaveBeenCalled()
  })

  it('discards the destination when checksum verification fails', async () => {
    const destination = createDestination()
    const downloader = new BrowserStreamDownloader(
      destination.destination,
      vi.fn<typeof fetch>().mockResolvedValue(streamingResponse()),
      hashService('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb').service
    )

    await expect(
      downloader.download({
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5,
        checksumReferenceSource
      })
    ).rejects.toMatchObject({
      code: 'checksum',
      integrityEvidence: {
        status: 'trusted-mismatch',
        calculatedMd5: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        calculatedSha256: null
      }
    })
    expect(destination.abort).not.toHaveBeenCalled()
    expect(destination.createFile).toHaveBeenCalledOnce()
    expect(destination.close).toHaveBeenCalledTimes(2)
  })

  it('pauses without buffering the remaining response and resumes from the written offset', async () => {
    const file = new File([Uint8Array.from([1, 2, 3])], 'sea_images.tgz')
    const firstWrite = vi.fn<(chunk: Uint8Array) => Promise<void>>().mockResolvedValue(undefined)
    const firstClose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const firstAbort = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const secondWrite = vi.fn<(chunk: Uint8Array) => Promise<void>>().mockResolvedValue(undefined)
    const secondSeek = vi.fn<(position: number) => Promise<void>>().mockResolvedValue(undefined)
    const secondClose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const secondAbort = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const createWritable = vi
      .fn()
      .mockResolvedValueOnce({ write: firstWrite, close: firstClose, abort: firstAbort })
      .mockResolvedValueOnce({
        write: secondWrite,
        seek: secondSeek,
        close: secondClose,
        abort: secondAbort
      })
    const handle: DownloadFileHandle = {
      createWritable,
      getFile: vi.fn().mockResolvedValue(file)
    }
    const destination: DownloadDestinationProvider = {
      ensureReady: vi.fn(),
      createFile: vi.fn().mockResolvedValue(handle)
    }
    const firstStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([1, 2]))
      }
    })
    const resumedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([3]))
        controller.close()
      }
    })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(firstStream, { headers: { 'content-length': '3' } }))
      .mockResolvedValueOnce(
        new Response(resumedStream, {
          status: 206,
          headers: {
            'content-length': '1',
            'content-range': 'bytes 2-2/3'
          }
        })
      )
    let now = 0
    const downloader = new BrowserStreamDownloader(
      destination,
      fetchMock,
      hashService().service,
      () => (now += 1_000)
    )
    const observedProgress: DownloadProgress[] = []
    let pauseRequested = false

    const result = await downloader.download(
      {
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5,
        checksumReferenceSource
      },
      {
        onProgress(value) {
          observedProgress.push(value)
          if (value.phase === 'downloading' && !pauseRequested) {
            pauseRequested = true
            downloader.pause()
          } else if (value.phase === 'paused') {
            queueMicrotask(() => downloader.resume())
          }
        }
      }
    )

    expect(result.file).toBe(file)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://bigota.d.miui.com/sea_images.tgz',
      expect.objectContaining({ headers: { Range: 'bytes=0-' } })
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://bigota.d.miui.com/sea_images.tgz',
      expect.objectContaining({ headers: { Range: 'bytes=2-' } })
    )
    expect(createWritable).toHaveBeenNthCalledWith(1, undefined)
    expect(createWritable).toHaveBeenNthCalledWith(2, { keepExistingData: true })
    expect(secondSeek).toHaveBeenCalledWith(2)
    expect(firstWrite).toHaveBeenCalledWith(Uint8Array.from([1, 2]))
    expect(secondWrite).toHaveBeenCalledWith(Uint8Array.from([3]))
    expect(firstClose).toHaveBeenCalledOnce()
    expect(secondClose).toHaveBeenCalledOnce()
    expect(observedProgress).toContainEqual(
      expect.objectContaining({ phase: 'paused', bytesReceived: 2 })
    )
    expect(observedProgress).toContainEqual(
      expect.objectContaining({
        phase: 'downloading',
        speedBytesPerSecond: expect.any(Number),
        etaSeconds: expect.any(Number)
      })
    )
  })

  it('refuses to append a full response when a mirror ignores the resume Range', async () => {
    const destination = createDestination()
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(Uint8Array.from([1]))
            }
          }),
          { headers: { 'content-length': '3' } }
        )
      )
      .mockResolvedValueOnce(streamingResponse())
    const downloader = new BrowserStreamDownloader(
      destination.destination,
      fetchMock,
      hashService().service,
      (() => {
        let now = 0
        return () => (now += 1_000)
      })()
    )
    let paused = false

    await expect(
      downloader.download(
        {
          filename: 'sea_images.tgz',
          url: 'https://bigota.d.miui.com/sea_images.tgz',
          expectedMd5,
          checksumReferenceSource
        },
        {
          onProgress(value) {
            if (value.phase === 'downloading' && !paused) {
              paused = true
              downloader.pause()
            } else if (value.phase === 'paused') {
              queueMicrotask(() => downloader.resume())
            }
          }
        }
      )
    ).rejects.toMatchObject({ code: 'resume-unsupported' })
  })

  it('keeps pause disabled for a non-resumable 200 mirror', async () => {
    const destination = createDestination()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(streamingResponse())
    const downloader = new BrowserStreamDownloader(
      destination.destination,
      fetchMock,
      hashService().service,
      (() => {
        let now = 0
        return () => (now += 1_000)
      })()
    )
    const phases: DownloadProgress['phase'][] = []

    await downloader.download(
      {
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5,
        checksumReferenceSource,
        resumable: false
      },
      {
        onProgress(value) {
          phases.push(value.phase)
          if (value.phase === 'downloading') downloader.pause()
        }
      }
    )

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(phases).not.toContain('paused')
  })

  it('reports sustained low throughput without automatically cancelling the download', async () => {
    const destination = createDestination()
    const controller = new AbortController()
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new Uint8Array(16 * 1024 * 1024))
        streamController.enqueue(new Uint8Array(1024 * 1024))
      }
    })
    const downloader = new BrowserStreamDownloader(
      destination.destination,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(stream, { headers: { 'content-length': String(10 * 1024 ** 3) } })
        ),
      hashService().service,
      (() => {
        let now = 0
        return () => (now += 10_000)
      })()
    )
    const warnings: NonNullable<DownloadProgress['slowWarning']>[] = []

    await expect(
      downloader.download(
        {
          filename: 'sea_images.tgz',
          url: 'https://bigota.d.miui.com/sea_images.tgz',
          expectedMd5,
          checksumReferenceSource
        },
        {
          signal: controller.signal,
          onProgress(value) {
            if (value.slowWarning) {
              warnings.push(value.slowWarning)
              controller.abort()
            }
          }
        }
      )
    ).rejects.toMatchObject({ code: 'cancelled' })

    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.etaSeconds).toBeGreaterThan(45 * 60)
  })

  it('reports browser fetch TypeError as a CORS fallback condition', async () => {
    const destination = createDestination()
    const downloader = new BrowserStreamDownloader(
      destination.destination,
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')),
      hashService().service
    )

    await expect(
      downloader.download({
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5,
        checksumReferenceSource
      })
    ).rejects.toMatchObject({
      code: 'cors',
      message: '此下載站不允許網頁直接讀取 ROM。'
    })
    expect(destination.createFile).not.toHaveBeenCalled()
  })

  it('does not start a request before a ROM workspace is ready', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const createFile = vi.fn()
    const destination: DownloadDestinationProvider = {
      ensureReady() {
        throw new Error('workspace missing')
      },
      createFile
    }
    const downloader = new BrowserStreamDownloader(destination, fetchMock, hashService().service)

    await expect(
      downloader.download({
        filename: 'sea_images.tgz',
        url: 'https://bn.d.miui.com/sea_images.tgz',
        expectedMd5,
        checksumReferenceSource
      })
    ).rejects.toMatchObject({ code: 'write' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
