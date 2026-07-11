import { beforeEach, describe, expect, it, vi } from 'vitest'

import { defaultXfuSourceConfig } from '@/config/xfuSource'

import type { XiaomiFastbootRom } from '../../catalog/types'
import detailFixture from '../__fixtures__/sea-hyperos-detail.md?raw'
import {
  RomDetailNetworkError,
  XfuGithubRomDetailProvider
} from '../providers/XfuGithubRomDetailProvider'

const rom: XiaomiFastbootRom = {
  id: 'hyperos:sea:os1',
  codename: 'sea',
  deviceName: 'Redmi Note 12S Taiwan',
  operatingSystem: 'HyperOS',
  branch: 'Stable',
  method: 'Fastboot',
  region: 'Taiwan',
  regionCode: 'TW',
  version: 'OS1.0.8.0.UHZTWXM',
  androidVersion: '14.0',
  sizeText: '5.7 GB',
  releaseDate: '2024-11-08',
  detailPath: '/hyperos/sea/stable/OS1.0.8.0.UHZTWXM/',
  sourceUrl: 'https://raw.example/archive.md'
}

describe('XfuGithubRomDetailProvider', () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>()
  })

  it('builds the update Markdown URL and parses details', async () => {
    fetchMock.mockResolvedValue(new Response(detailFixture))
    const provider = new XfuGithubRomDetailProvider(defaultXfuSourceConfig, fetchMock)

    const details = await provider.getFastbootRomDetails(rom)

    expect(details.filename).toMatch(/\.tgz$/)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/XiaomiFirmwareUpdater/xmfirmwareupdater.github.io/master/pages/hyperos/updates/sea/OS1.0.8.0.UHZTWXM.md',
      { signal: undefined }
    )
  })

  it('uses its cache and supports forceRefresh', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(detailFixture)))
    const provider = new XfuGithubRomDetailProvider(defaultXfuSourceConfig, fetchMock)

    const first = await provider.getFastbootRomDetails(rom)
    const second = await provider.getFastbootRomDetails(rom)
    await provider.getFastbootRomDetails(rom, { forceRefresh: true })

    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('reports a missing detail page', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 404 }))
    const provider = new XfuGithubRomDetailProvider(defaultXfuSourceConfig, fetchMock)

    await expect(provider.getFastbootRomDetails(rom)).rejects.toBeInstanceOf(RomDetailNetworkError)
  })
})
