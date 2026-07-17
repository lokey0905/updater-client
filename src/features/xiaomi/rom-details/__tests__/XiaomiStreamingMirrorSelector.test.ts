import { describe, expect, it, vi } from 'vitest'

import { ROM_SPEED_POLICY } from '@/config/romSpeedPolicy'

import {
  BrowserXiaomiStreamingMirrorSelector,
  type MirrorProbeFailureReason
} from '../services/XiaomiStreamingMirrorSelector'
import type { XiaomiRomMirror } from '../types'
import { createSafeXiaomiRomMirror } from '../utils/romDownloadSafety'

const filename = 'sea_global_images_V14.0.9.0.THZMIXM_20231204.0000.00_13.0_global_e2728f59b9.tgz'
const totalBytes = 6_871_947_673

function mirror(hostname: string): XiaomiRomMirror {
  const value = createSafeXiaomiRomMirror(`https://${hostname}/V14.0.9.0/${filename}`, filename)
  if (!value) throw new Error(`invalid test mirror: ${hostname}`)
  return value
}

function partialResponse(bytes: number, total = totalBytes, start = 0): Response {
  const body = new Uint8Array(bytes)
  return new Response(body, {
    status: 206,
    headers: {
      'content-length': String(bytes),
      'content-range': `bytes ${start}-${start + bytes - 1}/${total}`
    }
  })
}

function runtime() {
  let now = 0
  return {
    now: () => (now += 1_000),
    wait: vi.fn().mockResolvedValue(undefined),
    random: () => 0
  }
}

function successfulFetch(bytesByHostname: Record<string, number>): typeof fetch {
  return vi.fn<typeof fetch>().mockImplementation((input, init) => {
    const requestUrl =
      input instanceof Request ? input.url : input instanceof URL ? input.href : input
    const hostname = new URL(requestUrl).hostname
    const range = (init?.headers as Record<string, string> | undefined)?.Range
    return Promise.resolve(
      range === 'bytes=0-0'
        ? partialResponse(1)
        : partialResponse(bytesByHostname[hostname] ?? 1024)
    )
  })
}

describe('XiaomiStreamingMirrorSelector', () => {
  it('runs capability and throughput probes with omitted credentials', async () => {
    const fetchMock = successfulFetch({ 'cdnorg.d.miui.com': ROM_SPEED_POLICY.probeTargetBytes })
    const selector = new BrowserXiaomiStreamingMirrorSelector(fetchMock, runtime())
    const cdnorg = mirror('cdnorg.d.miui.com')

    const result = await selector.select([cdnorg], filename)

    expect(result.mirror).toEqual(cdnorg)
    expect(result.resumable).toBe(true)
    expect(fetchMock).toHaveBeenNthCalledWith(1, cdnorg.url, {
      credentials: 'omit',
      headers: { Range: 'bytes=0-0' },
      signal: expect.any(AbortSignal)
    })
    expect(fetchMock).toHaveBeenNthCalledWith(2, cdnorg.url, {
      credentials: 'omit',
      headers: { Range: `bytes=0-${ROM_SPEED_POLICY.probeTargetBytes - 1}` },
      signal: expect.any(AbortSignal)
    })
    expect(result.probes[0]).toMatchObject({
      receivedBytes: ROM_SPEED_POLICY.probeTargetBytes,
      totalBytes,
      rangeSupported: true,
      resumable: true,
      totalSizeConsistent: true
    })
    expect(result.probes[0]?.throughputBytesPerSecond).toBeGreaterThan(0)
  })

  it.each<[MirrorProbeFailureReason, unknown]>([
    ['cors-blocked', new TypeError('CORS blocked')],
    ['network', new Error('DNS lookup failed')]
  ])('classifies %s capability failures', async (reason, failure) => {
    const selector = new BrowserXiaomiStreamingMirrorSelector(
      vi.fn<typeof fetch>().mockRejectedValue(failure),
      runtime()
    )
    const result = await selector.select([mirror('cdnorg.d.miui.com')], filename)
    expect(result.mirror).toBeNull()
    expect(result.probes[0]).toMatchObject({ failureReason: reason, attempts: 2 })
  })

  it('classifies an aborted probe deadline as timeout', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('timed out', 'AbortError')),
            { once: true }
          )
        })
      })
      const selector = new BrowserXiaomiStreamingMirrorSelector(fetchMock, {
        now: () => 0,
        wait: () => Promise.resolve(),
        random: () => 0
      })
      const pending = selector.select([mirror('cdnorg.d.miui.com')], filename)
      await vi.runAllTimersAsync()
      const result = await pending
      expect(result.probes[0]).toMatchObject({ failureReason: 'timeout', attempts: 2 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('records HTTP and invalid Content-Range failures separately', async () => {
    const httpSelector = new BrowserXiaomiStreamingMirrorSelector(
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 })),
      runtime()
    )
    const invalidSelector = new BrowserXiaomiStreamingMirrorSelector(
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(Uint8Array.from([1]), {
          status: 206,
          headers: { 'content-range': `bytes 1-1/${totalBytes}` }
        })
      ),
      runtime()
    )
    const candidate = mirror('cdnorg.d.miui.com')
    expect((await httpSelector.select([candidate], filename)).probes[0]?.failureReason).toBe(
      'http-error'
    )
    expect((await invalidSelector.select([candidate], filename)).probes[0]?.failureReason).toBe(
      'invalid-content-range'
    )
  })

  it('marks a 200 source non-resumable instead of claiming Range support', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(Uint8Array.from([1, 2, 3]), {
        status: 200,
        headers: { 'content-length': '3' }
      })
    )
    const selector = new BrowserXiaomiStreamingMirrorSelector(fetchMock, runtime())
    const result = await selector.select([mirror('cdnorg.d.miui.com')], filename)
    expect(result.mirror).not.toBeNull()
    expect(result.resumable).toBe(false)
    expect(result.probes[0]).toMatchObject({
      capability: 'range-unsupported',
      failureReason: 'range-unsupported',
      rangeSupported: false,
      resumable: false
    })
  })

  it('rejects throughput responses whose total differs from capability', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(partialResponse(1, totalBytes))
      .mockResolvedValueOnce(partialResponse(1024, totalBytes + 1))
      .mockResolvedValueOnce(partialResponse(1, totalBytes))
      .mockResolvedValueOnce(partialResponse(1024, totalBytes + 1))
    const selector = new BrowserXiaomiStreamingMirrorSelector(fetchMock, runtime())
    const result = await selector.select([mirror('cdnorg.d.miui.com')], filename)
    expect(result.mirror).toBeNull()
    expect(result.probes[0]?.failureReason).toBe('total-size-mismatch')
  })

  it('selects the highest-throughput safe resumable mirror, then latency', async () => {
    const selector = new BrowserXiaomiStreamingMirrorSelector(
      successfulFetch({
        'cdnorg.d.miui.com': 512 * 1024,
        'bigota.d.miui.com': ROM_SPEED_POLICY.probeTargetBytes
      }),
      runtime()
    )
    const result = await selector.select(
      [mirror('cdnorg.d.miui.com'), mirror('bigota.d.miui.com')],
      filename
    )
    expect(result.mirror?.hostname).toBe('bigota.d.miui.com')
  })

  it('never runs more than two mirror probes concurrently', async () => {
    let active = 0
    let maximum = 0
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      active += 1
      maximum = Math.max(maximum, active)
      await new Promise((resolve) => window.setTimeout(resolve, 1))
      active -= 1
      const range = (init?.headers as Record<string, string> | undefined)?.Range
      return range === 'bytes=0-0' ? partialResponse(1) : partialResponse(1024)
    })
    const selector = new BrowserXiaomiStreamingMirrorSelector(fetchMock, runtime())
    await selector.select(
      [mirror('cdnorg.d.miui.com'), mirror('bigota.d.miui.com'), mirror('hugeota.d.miui.com')],
      filename
    )
    expect(maximum).toBeLessThanOrEqual(ROM_SPEED_POLICY.probeConcurrency)
  })

  it('never probes a URL outside the allowlist or with a mismatched basename', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const selector = new BrowserXiaomiStreamingMirrorSelector(fetchMock, runtime())
    const unsafe: XiaomiRomMirror = {
      id: 'evil',
      hostname: 'evil.example',
      url: `https://evil.example/${filename}`
    }
    const result = await selector.select([unsafe], filename)
    expect(result).toEqual({ mirror: null, attemptedHostnames: [], probes: [], resumable: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
