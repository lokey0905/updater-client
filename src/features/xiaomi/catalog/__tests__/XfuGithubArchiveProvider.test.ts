import { beforeEach, describe, expect, it, vi } from 'vitest'

import { defaultXfuSourceConfig } from '@/config/xfuSource'

import hyperosArchive from '../__fixtures__/sea-hyperos.md?raw'
import miuiArchive from '../__fixtures__/sea-miui.md?raw'
import { CatalogNetworkError } from '../errors'
import { XfuGithubArchiveProvider } from '../providers/XfuGithubArchiveProvider'

function response(body: string, status = 200): Response {
  return new Response(body, { status })
}

function createProvider(fetchImplementation: typeof fetch) {
  return new XfuGithubArchiveProvider(defaultXfuSourceConfig, fetchImplementation)
}

const sortableArchive = `
<tr>
  <td>Device B</td><td>Stable</td><td>Fastboot</td><td>V2</td>
  <td>14</td><td>5 GB</td><td>2024-01-01</td><td><a href="/miui/sea/v2/">Download</a></td>
</tr>
<tr>
  <td>Device A</td><td>Stable</td><td>Fastboot</td><td>V10</td>
  <td>14</td><td>5 GB</td><td>2024-01-01</td><td><a href="/miui/sea/v10/">Download</a></td>
</tr>
<tr>
  <td>Device C</td><td>Stable</td><td>Fastboot</td><td>V99</td>
  <td>14</td><td>5 GB</td><td>unknown</td><td><a href="/miui/sea/v99/">Download</a></td>
</tr>`

describe('XfuGithubArchiveProvider', () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>()
  })

  it('merges MIUI 200 and HyperOS 200 responses', async () => {
    fetchMock.mockResolvedValueOnce(response(miuiArchive))
    fetchMock.mockResolvedValueOnce(response(hyperosArchive))

    const result = await createProvider(fetchMock).getFastbootRoms(' SEA ')

    expect(result.codename).toBe('sea')
    expect(result.roms).toHaveLength(3)
    expect(result.roms[0]?.operatingSystem).toBe('HyperOS')
    expect(result.sources.miui.status).toBe('success')
    expect(result.sources.hyperos.status).toBe('success')
  })

  it('returns MIUI data when HyperOS is 404', async () => {
    fetchMock.mockResolvedValueOnce(response(miuiArchive))
    fetchMock.mockResolvedValueOnce(response('', 404))

    const result = await createProvider(fetchMock).getFastbootRoms('sea')

    expect(result.roms).toHaveLength(2)
    expect(result.sources.hyperos.status).toBe('not-found')
  })

  it('returns an empty result when both archives are 404', async () => {
    fetchMock.mockResolvedValue(response('', 404))

    const result = await createProvider(fetchMock).getFastbootRoms('sea')

    expect(result.roms).toEqual([])
    expect(result.sources.miui.status).toBe('not-found')
    expect(result.sources.hyperos.status).toBe('not-found')
  })

  it('returns partial data when MIUI is 500 and HyperOS succeeds', async () => {
    fetchMock.mockResolvedValueOnce(response('', 500))
    fetchMock.mockResolvedValueOnce(response(hyperosArchive))

    const result = await createProvider(fetchMock).getFastbootRoms('sea')

    expect(result.roms).toHaveLength(1)
    expect(result.sources.miui.status).toBe('failed')
    expect(result.sources.hyperos.status).toBe('success')
  })

  it('throws CatalogNetworkError when both sources fail', async () => {
    fetchMock.mockResolvedValue(response('', 500))

    await expect(createProvider(fetchMock).getFastbootRoms('sea')).rejects.toBeInstanceOf(
      CatalogNetworkError
    )
  })

  it('propagates AbortSignal cancellation as AbortError', async () => {
    fetchMock.mockImplementation((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      })
    })
    const controller = new AbortController()
    const request = createProvider(fetchMock).getFastbootRoms('sea', {
      signal: controller.signal
    })

    controller.abort()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('uses the memory cache for repeated codenames', async () => {
    fetchMock.mockResolvedValueOnce(response(miuiArchive))
    fetchMock.mockResolvedValueOnce(response('', 404))
    const provider = createProvider(fetchMock)

    const first = await provider.getFastbootRoms('sea')
    const second = await provider.getFastbootRoms('sea')

    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('skips the memory cache with forceRefresh', async () => {
    fetchMock.mockResolvedValueOnce(response(miuiArchive))
    fetchMock.mockResolvedValueOnce(response('', 404))
    fetchMock.mockResolvedValueOnce(response(miuiArchive))
    fetchMock.mockResolvedValueOnce(response('', 404))
    const provider = createProvider(fetchMock)

    await provider.getFastbootRoms('sea')
    await provider.getFastbootRoms('sea', { forceRefresh: true })

    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('deduplicates repeated archive records', async () => {
    const duplicateRow = miuiArchive.replace(/---[\s\S]*?---/, '').trim()
    fetchMock.mockResolvedValueOnce(response(`${duplicateRow}\n${duplicateRow}`))
    fetchMock.mockResolvedValueOnce(response('', 404))

    const result = await createProvider(fetchMock).getFastbootRoms('sea')

    expect(result.roms).toHaveLength(2)
  })

  it('sorts valid dates first, then versions naturally in descending order', async () => {
    fetchMock.mockResolvedValueOnce(response(sortableArchive))
    fetchMock.mockResolvedValueOnce(response('', 404))

    const result = await createProvider(fetchMock).getFastbootRoms('sea')

    expect(result.roms.map((rom) => rom.version)).toEqual(['V10', 'V2', 'V99'])
  })
})
