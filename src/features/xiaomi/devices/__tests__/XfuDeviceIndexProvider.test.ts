import { beforeEach, describe, expect, it, vi } from 'vitest'

import { defaultXfuSourceConfig } from '@/config/xfuSource'

import namesFixture from '../__fixtures__/names.yml?raw'
import {
  DeviceIndexError,
  parseXfuDeviceNamesYaml,
  XfuDeviceIndexProvider
} from '../providers/XfuDeviceIndexProvider'

describe('parseXfuDeviceNamesYaml', () => {
  it('normalizes display names and aliases with a formal YAML parser', () => {
    const air = parseXfuDeviceNamesYaml(namesFixture).find((entry) => entry.codename === 'air')

    expect(air).toEqual({
      codename: 'air',
      displayName: 'Redmi 13R 5G / 13C 5G / POCO M6 5G',
      aliases: ['Redmi 13R 5G', '13C 5G', 'POCO M6 5G'],
      normalizedSearchText: 'air redmi 13r 5g 13c 5g poco m6 5g redmi 13r 5g 13c 5g poco m6 5g'
    })
  })

  it('rejects a non-mapping YAML document', () => {
    expect(() => parseXfuDeviceNamesYaml('- sea\n- emerald')).toThrow(DeviceIndexError)
  })
})

describe('XfuDeviceIndexProvider', () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>()
  })

  it('fetches names.yml from configured GitHub Raw source', async () => {
    fetchMock.mockResolvedValue(new Response(namesFixture))
    const provider = new XfuDeviceIndexProvider(defaultXfuSourceConfig, fetchMock)

    const result = await provider.getDevices()

    expect(result.entries.find((entry) => entry.codename === 'sea')?.displayName).toBe(
      'Redmi Note 12S'
    )
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/XiaomiFirmwareUpdater/xmfirmwareupdater.github.io/master/data/names.yml',
      { signal: undefined }
    )
  })

  it('uses cache and forceRefresh bypasses it', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(namesFixture)))
    const provider = new XfuDeviceIndexProvider(defaultXfuSourceConfig, fetchMock)

    const first = await provider.getDevices()
    const second = await provider.getDevices()
    await provider.getDevices({ forceRefresh: true })

    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('propagates AbortSignal cancellation', async () => {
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
    const request = new XfuDeviceIndexProvider(defaultXfuSourceConfig, fetchMock).getDevices({
      signal: controller.signal
    })

    controller.abort()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  })
})
