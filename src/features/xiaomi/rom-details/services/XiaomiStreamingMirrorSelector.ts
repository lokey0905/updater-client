import { ROM_SPEED_POLICY } from '@/config/romSpeedPolicy'
import { DownloadError } from '@/core/download/DownloadError'

import type { XiaomiRomMirror } from '../types'
import {
  createSafeXiaomiRomMirror,
  isXiaomiStreamingDownloadMirror,
  XIAOMI_STREAMING_DOWNLOAD_HOSTNAMES
} from '../utils/romDownloadSafety'

export type MirrorProbeFailureReason =
  | 'cors-blocked'
  | 'timeout'
  | 'network'
  | 'http-error'
  | 'invalid-content-range'
  | 'range-unsupported'
  | 'total-size-mismatch'
  | 'missing-stream'

export type MirrorCapabilityStatus = 'passed' | 'range-unsupported' | 'failed'
export type MirrorProbeState =
  | 'idle'
  | 'probing-capability'
  | 'probing-speed'
  | 'selected'
  | 'all-unavailable'

export interface XiaomiMirrorProbeResult {
  mirror: XiaomiRomMirror
  capability: MirrorCapabilityStatus
  failureReason: MirrorProbeFailureReason | null
  httpStatus: number | null
  firstByteMs: number | null
  receivedBytes: number
  durationMs: number
  throughputBytesPerSecond: number | null
  totalBytes: number | null
  rangeSupported: boolean
  resumable: boolean
  totalSizeConsistent: boolean
  attempts: number
}

export interface StreamingMirrorSelection {
  mirror: XiaomiRomMirror | null
  attemptedHostnames: string[]
  probes: XiaomiMirrorProbeResult[]
  resumable: boolean
}

export interface StreamingMirrorSelectionOptions {
  excludedHostnames?: readonly string[]
  expectedTotalBytes?: number | null
  onState?: (state: MirrorProbeState) => void
}

export interface StreamingMirrorSelector {
  select(
    mirrors: XiaomiRomMirror[],
    filename: string,
    signal?: AbortSignal,
    options?: StreamingMirrorSelectionOptions
  ): Promise<StreamingMirrorSelection>
}

interface ParsedContentRange {
  start: number
  end: number
  total: number
}

interface CapabilityResult {
  status: MirrorCapabilityStatus
  failureReason: MirrorProbeFailureReason | null
  httpStatus: number | null
  totalBytes: number | null
  rangeSupported: boolean
  resumable: boolean
}

interface SelectorRuntime {
  now: () => number
  wait: (milliseconds: number) => Promise<void>
  random: () => number
}

const defaultRuntime: SelectorRuntime = {
  now: () => performance.now(),
  wait: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
  random: Math.random
}

function parseContentRange(value: string | null): ParsedContentRange | null {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value ?? '')
  if (!match?.[1] || !match[2] || !match[3]) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const total = Number(match[3])
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= end
  ) {
    return null
  }
  return { start, end, total }
}

function contentLength(response: Response): number | null {
  const value = Number(response.headers.get('content-length'))
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function getCandidates(
  mirrors: XiaomiRomMirror[],
  filename: string,
  excludedHostnames: readonly string[]
): XiaomiRomMirror[] {
  const excluded = new Set(excludedHostnames.map((hostname) => hostname.toLowerCase()))
  const byHostname = new Map<string, XiaomiRomMirror>()
  for (const mirror of mirrors) {
    const safeMirror = createSafeXiaomiRomMirror(mirror.url, filename)
    if (
      !safeMirror ||
      !isXiaomiStreamingDownloadMirror(safeMirror) ||
      excluded.has(safeMirror.hostname)
    ) {
      continue
    }
    byHostname.set(safeMirror.hostname, safeMirror)
  }
  return XIAOMI_STREAMING_DOWNLOAD_HOSTNAMES.flatMap((hostname) => {
    const mirror = byHostname.get(hostname)
    return mirror ? [mirror] : []
  })
}

function classifyFetchFailure(error: unknown, timedOut: boolean): MirrorProbeFailureReason {
  if (timedOut) return 'timeout'
  if (error instanceof TypeError && /cors|cross-origin|failed to fetch/i.test(error.message)) {
    return 'cors-blocked'
  }
  return 'network'
}

function emptyFailure(
  mirror: XiaomiRomMirror,
  failureReason: MirrorProbeFailureReason,
  attempts: number,
  httpStatus: number | null = null
): XiaomiMirrorProbeResult {
  return {
    mirror,
    capability: 'failed',
    failureReason,
    httpStatus,
    firstByteMs: null,
    receivedBytes: 0,
    durationMs: 0,
    throughputBytesPerSecond: null,
    totalBytes: null,
    rangeSupported: false,
    resumable: false,
    totalSizeConsistent: false,
    attempts
  }
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  worker: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let nextIndex = 0
  async function run(): Promise<void> {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      const value = values[index]
      if (value !== undefined) results[index] = await worker(value)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => run()))
  return results
}

export class BrowserXiaomiStreamingMirrorSelector implements StreamingMirrorSelector {
  private readonly fetchImplementation: typeof fetch
  private readonly runtime: SelectorRuntime

  constructor(
    fetchImplementation: typeof fetch = globalThis.fetch.bind(globalThis),
    runtime: Partial<SelectorRuntime> = {}
  ) {
    this.fetchImplementation = fetchImplementation
    this.runtime = { ...defaultRuntime, ...runtime }
  }

  async select(
    mirrors: XiaomiRomMirror[],
    filename: string,
    signal?: AbortSignal,
    options: StreamingMirrorSelectionOptions = {}
  ): Promise<StreamingMirrorSelection> {
    const candidates = getCandidates(mirrors, filename, options.excludedHostnames ?? [])
    options.onState?.('probing-capability')
    const probes = await mapWithConcurrency(
      candidates,
      ROM_SPEED_POLICY.probeConcurrency,
      (mirror) => this.probeWithRetry(mirror, signal, () => options.onState?.('probing-speed'))
    )
    if (signal?.aborted) throw new DownloadError('cancelled', '下載已取消。')

    const firstAvailable = probes.find((probe) => probe.capability !== 'failed')
    const expectedTotalBytes = options.expectedTotalBytes ?? firstAvailable?.totalBytes ?? null
    for (const probe of probes) {
      probe.totalSizeConsistent =
        probe.capability !== 'failed' &&
        probe.totalBytes !== null &&
        (expectedTotalBytes === null || probe.totalBytes === expectedTotalBytes)
      if (!probe.totalSizeConsistent && probe.capability !== 'failed') {
        probe.failureReason = 'total-size-mismatch'
      }
    }

    const ranked = probes
      .filter((probe) => probe.capability !== 'failed' && probe.totalSizeConsistent)
      .sort((first, second) => {
        if (first.resumable !== second.resumable) return first.resumable ? -1 : 1
        const throughput =
          (second.throughputBytesPerSecond ?? 0) - (first.throughputBytesPerSecond ?? 0)
        if (throughput !== 0) return throughput
        return (
          (first.firstByteMs ?? Number.POSITIVE_INFINITY) -
          (second.firstByteMs ?? Number.POSITIVE_INFINITY)
        )
      })
    const selected = ranked[0] ?? null
    options.onState?.(selected ? 'selected' : 'all-unavailable')
    return {
      mirror: selected?.mirror ?? null,
      attemptedHostnames: candidates.map((mirror) => mirror.hostname),
      probes,
      resumable: selected?.resumable ?? false
    }
  }

  private async probeWithRetry(
    mirror: XiaomiRomMirror,
    signal: AbortSignal | undefined,
    onThroughput: () => void
  ): Promise<XiaomiMirrorProbeResult> {
    let last = emptyFailure(mirror, 'network', 1)
    const attempts = ROM_SPEED_POLICY.probeRetryCount + 1
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (signal?.aborted) throw new DownloadError('cancelled', '下載已取消。')
      last = await this.probeMirror(mirror, attempt, signal, onThroughput)
      if (last.capability !== 'failed') return last
      if (attempt < attempts) {
        const spread =
          ROM_SPEED_POLICY.probeRetryJitterMaxMs - ROM_SPEED_POLICY.probeRetryJitterMinMs
        await this.runtime.wait(
          ROM_SPEED_POLICY.probeRetryJitterMinMs + Math.round(this.runtime.random() * spread)
        )
      }
    }
    return last
  }

  private async probeMirror(
    mirror: XiaomiRomMirror,
    attempts: number,
    signal: AbortSignal | undefined,
    onThroughput: () => void
  ): Promise<XiaomiMirrorProbeResult> {
    const capability = await this.probeCapability(mirror, signal)
    if (capability.status === 'failed') {
      return emptyFailure(
        mirror,
        capability.failureReason ?? 'network',
        attempts,
        capability.httpStatus
      )
    }
    onThroughput()
    return this.probeThroughput(mirror, capability, attempts, signal)
  }

  private async probeCapability(
    mirror: XiaomiRomMirror,
    signal?: AbortSignal
  ): Promise<CapabilityResult> {
    const request = await this.fetchWithTimeout(
      mirror.url,
      { credentials: 'omit', headers: { Range: 'bytes=0-0' } },
      signal
    )
    if ('failureReason' in request) {
      return {
        status: 'failed',
        failureReason: request.failureReason,
        httpStatus: null,
        totalBytes: null,
        rangeSupported: false,
        resumable: false
      }
    }
    const response = request.response
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return {
        status: 'failed',
        failureReason: 'http-error',
        httpStatus: response.status,
        totalBytes: null,
        rangeSupported: false,
        resumable: false
      }
    }
    if (response.status === 206) {
      const range = parseContentRange(response.headers.get('content-range'))
      await response.body?.cancel().catch(() => undefined)
      if (!range || range.start !== 0 || range.end !== 0) {
        return {
          status: 'failed',
          failureReason: 'invalid-content-range',
          httpStatus: response.status,
          totalBytes: range?.total ?? null,
          rangeSupported: false,
          resumable: false
        }
      }
      return {
        status: 'passed',
        failureReason: null,
        httpStatus: response.status,
        totalBytes: range.total,
        rangeSupported: true,
        resumable: true
      }
    }

    const totalBytes = contentLength(response)
    await response.body?.cancel().catch(() => undefined)
    return {
      status: 'range-unsupported',
      failureReason: 'range-unsupported',
      httpStatus: response.status,
      totalBytes,
      rangeSupported: false,
      resumable: false
    }
  }

  private async probeThroughput(
    mirror: XiaomiRomMirror,
    capability: CapabilityResult,
    attempts: number,
    signal?: AbortSignal
  ): Promise<XiaomiMirrorProbeResult> {
    const startedAt = this.runtime.now()
    const request = await this.fetchWithTimeout(
      mirror.url,
      {
        credentials: 'omit',
        headers: { Range: `bytes=0-${ROM_SPEED_POLICY.probeTargetBytes - 1}` }
      },
      signal
    )
    if ('failureReason' in request) {
      return emptyFailure(mirror, request.failureReason, attempts)
    }
    const response = request.response
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return emptyFailure(mirror, 'http-error', attempts, response.status)
    }
    if (!response.body) return emptyFailure(mirror, 'missing-stream', attempts, response.status)

    let totalBytes = contentLength(response)
    let rangeSupported = false
    if (response.status === 206) {
      const range = parseContentRange(response.headers.get('content-range'))
      if (!range || range.start !== 0 || range.end >= ROM_SPEED_POLICY.probeTargetBytes) {
        await response.body.cancel().catch(() => undefined)
        return emptyFailure(mirror, 'invalid-content-range', attempts, response.status)
      }
      totalBytes = range.total
      rangeSupported = true
    }
    if (
      capability.totalBytes !== null &&
      totalBytes !== null &&
      capability.totalBytes !== totalBytes
    ) {
      await response.body.cancel().catch(() => undefined)
      return emptyFailure(mirror, 'total-size-mismatch', attempts, response.status)
    }

    const reader = response.body.getReader()
    let receivedBytes = 0
    let firstByteMs: number | null = null
    try {
      while (receivedBytes < ROM_SPEED_POLICY.probeTargetBytes) {
        if (signal?.aborted) throw new DownloadError('cancelled', '下載已取消。')
        const remainingMs = Math.max(
          0,
          ROM_SPEED_POLICY.probeMaxDurationMs - (this.runtime.now() - startedAt)
        )
        const chunk = await this.readWithTimeout(reader, remainingMs)
        if (!chunk) return emptyFailure(mirror, 'timeout', attempts, response.status)
        if (chunk.done) break
        if (firstByteMs === null) firstByteMs = Math.max(0, this.runtime.now() - startedAt)
        receivedBytes += Math.min(
          chunk.value.byteLength,
          ROM_SPEED_POLICY.probeTargetBytes - receivedBytes
        )
        if (this.runtime.now() - startedAt >= ROM_SPEED_POLICY.probeMaxDurationMs) break
      }
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
    const measuredMs = Math.max(1, this.runtime.now() - startedAt)
    if (measuredMs < ROM_SPEED_POLICY.probeMinDurationMs) {
      await this.runtime.wait(ROM_SPEED_POLICY.probeMinDurationMs - measuredMs)
    }
    const durationMs = Math.max(ROM_SPEED_POLICY.probeMinDurationMs, this.runtime.now() - startedAt)
    return {
      mirror,
      capability: rangeSupported ? 'passed' : 'range-unsupported',
      failureReason: rangeSupported ? null : 'range-unsupported',
      httpStatus: response.status,
      firstByteMs,
      receivedBytes,
      durationMs,
      throughputBytesPerSecond: (receivedBytes * 1000) / durationMs,
      totalBytes,
      rangeSupported,
      resumable: rangeSupported && capability.resumable,
      totalSizeConsistent: true,
      attempts
    }
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    signal?: AbortSignal
  ): Promise<{ response: Response } | { failureReason: MirrorProbeFailureReason }> {
    const controller = new AbortController()
    let timedOut = false
    const forwardAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', forwardAbort, { once: true })
    const timeout = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, ROM_SPEED_POLICY.probeMaxDurationMs)
    try {
      return {
        response: await this.fetchImplementation(url, { ...init, signal: controller.signal })
      }
    } catch (error: unknown) {
      if (signal?.aborted) throw new DownloadError('cancelled', '下載已取消。')
      return { failureReason: classifyFetchFailure(error, timedOut) }
    } finally {
      window.clearTimeout(timeout)
      signal?.removeEventListener('abort', forwardAbort)
    }
  }

  private async readWithTimeout(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    milliseconds: number
  ): Promise<ReadableStreamReadResult<Uint8Array> | null> {
    if (milliseconds <= 0) return null
    let timeout: number | null = null
    try {
      return await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => {
          timeout = window.setTimeout(() => resolve(null), milliseconds)
        })
      ])
    } finally {
      if (timeout !== null) window.clearTimeout(timeout)
    }
  }
}
