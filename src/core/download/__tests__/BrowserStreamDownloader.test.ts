import { describe, expect, it, vi } from 'vitest'

import { BrowserStreamDownloader } from '../BrowserStreamDownloader'
import type {
  DownloadFileHandle,
  DownloadWritable,
  SaveFilePicker,
  StreamingMd5Factory
} from '../BrowserStreamDownloader'

const expectedMd5 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

function createDestination() {
  const write = vi.fn<(chunk: Uint8Array) => Promise<void>>().mockResolvedValue(undefined)
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const abort = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const writable: DownloadWritable = { write, close, abort }
  const handle: DownloadFileHandle = {
    createWritable: vi.fn().mockResolvedValue(writable)
  }
  const picker: SaveFilePicker = vi.fn().mockResolvedValue(handle)
  return { picker, write, close, abort }
}

function md5Factory(digest = expectedMd5) {
  const chunks: number[][] = []
  const factory: StreamingMd5Factory = vi.fn().mockResolvedValue({
    update(chunk: Uint8Array) {
      chunks.push([...chunk])
    },
    digestHex() {
      return digest
    }
  })
  return { factory, chunks }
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
    const md5 = md5Factory()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(streamingResponse())
    const progress = vi.fn()
    const downloader = new BrowserStreamDownloader(fetchMock, destination.picker, md5.factory)

    const result = await downloader.download(
      {
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5
      },
      { onProgress: progress }
    )

    expect(destination.picker).toHaveBeenCalledBefore(fetchMock)
    expect(destination.write).toHaveBeenCalledTimes(2)
    expect(md5.chunks).toEqual([[1, 2], [3]])
    expect(destination.close).toHaveBeenCalledOnce()
    expect(destination.abort).not.toHaveBeenCalled()
    expect(result).toEqual({
      filename: 'sea_images.tgz',
      bytesWritten: 3,
      md5: expectedMd5,
      checksumVerified: true
    })
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'completed', bytesReceived: 3 })
    )
  })

  it('allows streaming download when upstream MD5 is unknown without claiming verification', async () => {
    const destination = createDestination()
    const calculatedMd5 = 'cccccccccccccccccccccccccccccccc'
    const downloader = new BrowserStreamDownloader(
      vi.fn<typeof fetch>().mockResolvedValue(streamingResponse()),
      destination.picker,
      md5Factory(calculatedMd5).factory
    )

    const result = await downloader.download({
      filename: 'fuxi_images.tgz',
      url: 'https://bn.d.miui.com/fuxi_images.tgz',
      expectedMd5: null
    })

    expect(result).toEqual({
      filename: 'fuxi_images.tgz',
      bytesWritten: 3,
      md5: calculatedMd5,
      checksumVerified: false
    })
    expect(destination.close).toHaveBeenCalledOnce()
    expect(destination.abort).not.toHaveBeenCalled()
  })

  it('aborts the destination when checksum verification fails', async () => {
    const destination = createDestination()
    const downloader = new BrowserStreamDownloader(
      vi.fn<typeof fetch>().mockResolvedValue(streamingResponse()),
      destination.picker,
      md5Factory('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb').factory
    )

    await expect(
      downloader.download({
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5
      })
    ).rejects.toMatchObject({ code: 'checksum' })
    expect(destination.abort).toHaveBeenCalledOnce()
    expect(destination.close).not.toHaveBeenCalled()
  })

  it('reports browser fetch TypeError as a CORS fallback condition', async () => {
    const destination = createDestination()
    const downloader = new BrowserStreamDownloader(
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')),
      destination.picker,
      md5Factory().factory
    )

    await expect(
      downloader.download({
        filename: 'sea_images.tgz',
        url: 'https://bigota.d.miui.com/sea_images.tgz',
        expectedMd5
      })
    ).rejects.toMatchObject({
      code: 'cors',
      message: '此下載站不允許網頁直接讀取 ROM。'
    })
  })
})
