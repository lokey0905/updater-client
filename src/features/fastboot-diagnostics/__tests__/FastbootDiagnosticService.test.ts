import { describe, expect, it, vi } from 'vitest'

import { FastbootTransportError } from '@/core/transports/fastboot/FastbootTransportError'

import {
  createFastbootDiagnosticExport,
  FastbootDiagnosticService,
  normalizeFastbootBoolean
} from '../services/FastbootDiagnosticService'
import {
  FastbootDiagnosticError,
  type FastbootBrowserCapabilities,
  type ReadonlyFastbootProbe
} from '../types'

const supportedBrowser: FastbootBrowserCapabilities = {
  webUsbSupported: true,
  secureContext: true
}

function toMockError(value: unknown): Error {
  if (value instanceof Error) return value
  const error = new Error('mock connect failure')
  if (typeof value === 'object' && value !== null && 'name' in value) {
    if (typeof value.name === 'string') error.name = value.name
  }
  return error
}

class MockReadonlyProbe implements ReadonlyFastbootProbe {
  connected = false
  connectLeavesDisconnected = false
  connectError: unknown = null
  readonly variables = new Map<string, string | null | Error | Promise<string | null>>()
  readonly getVariableCalls: string[] = []
  readonly writeCalls = {
    flash: 0,
    erase: 0,
    format: 0,
    wipe: 0,
    setActive: 0,
    reboot: 0,
    lockBootloader: 0
  }

  connect(): Promise<void> {
    if (this.connectError !== null) return Promise.reject(toMockError(this.connectError))
    this.connected = !this.connectLeavesDisconnected
    return Promise.resolve()
  }

  disconnect(): Promise<void> {
    this.connected = false
    return Promise.resolve()
  }

  isConnected(): boolean {
    return this.connected
  }

  async getVariable(name: string): Promise<string | null> {
    this.getVariableCalls.push(name)
    const value = this.variables.get(name) ?? null
    if (value instanceof Error) throw value
    return value
  }

  flash(): void {
    this.writeCalls.flash += 1
  }

  erase(): void {
    this.writeCalls.erase += 1
  }

  format(): void {
    this.writeCalls.format += 1
  }

  wipe(): void {
    this.writeCalls.wipe += 1
  }

  setActive(): void {
    this.writeCalls.setActive += 1
  }

  reboot(): void {
    this.writeCalls.reboot += 1
  }

  lockBootloader(): void {
    this.writeCalls.lockBootloader += 1
  }
}

function createService(
  probe: MockReadonlyProbe,
  browser: FastbootBrowserCapabilities = supportedBrowser
): FastbootDiagnosticService {
  return new FastbootDiagnosticService(() => probe, {
    getBrowserCapabilities: () => browser
  })
}

describe('FastbootDiagnosticService', () => {
  it('classifies an unsupported browser before requesting a device', async () => {
    const probe = new MockReadonlyProbe()
    const service = createService(probe, { webUsbSupported: false, secureContext: true })

    await expect(service.connect()).rejects.toMatchObject({ code: 'browser-unsupported' })
    expect(probe.connected).toBe(false)
  })

  it('rejects an insecure context before requesting a device', async () => {
    const probe = new MockReadonlyProbe()
    const service = createService(probe, { webUsbSupported: true, secureContext: false })

    await expect(service.connect()).rejects.toMatchObject({ code: 'insecure-context' })
    expect(probe.connected).toBe(false)
  })

  it('classifies cancellation of the USB chooser separately from connection failure', async () => {
    const probe = new MockReadonlyProbe()
    probe.connectError = new DOMException('cancelled', 'NotFoundError')

    await expect(createService(probe).connect()).rejects.toMatchObject({
      code: 'permission-cancelled',
      message: '已取消選擇裝置。'
    })
  })

  it('distinguishes a completed chooser without a connected device', async () => {
    const probe = new MockReadonlyProbe()
    probe.connectLeavesDisconnected = true

    await expect(createService(probe).connect()).rejects.toMatchObject({
      code: 'device-not-selected'
    })
  })

  it('classifies a generic connection rejection as connection-failed', async () => {
    const probe = new MockReadonlyProbe()
    probe.connectError = new Error('USB transfer failed')

    await expect(createService(probe).connect()).rejects.toMatchObject({
      code: 'connection-failed'
    })
  })

  it('requires product but preserves successful optional results and individual failures', async () => {
    const probe = new MockReadonlyProbe()
    probe.variables.set('product', 'sea')
    probe.variables.set('model', 'Redmi Note 12S')
    probe.variables.set('anti', new Error('not supported by this device'))
    const report = await createService(probe).connectAndProbe()

    expect(report.product).toBe('sea')
    expect(report.variables.find((item) => item.name === 'model')).toMatchObject({
      status: 'success',
      rawValue: 'Redmi Note 12S'
    })
    expect(report.variables.find((item) => item.name === 'anti')).toMatchObject({
      status: 'failed',
      errorCode: 'protocol-error'
    })
    expect(probe.getVariableCalls).toHaveLength(11)
  })

  it('marks a null optional variable as unsupported', async () => {
    const probe = new MockReadonlyProbe()
    probe.variables.set('product', 'sea')
    probe.variables.set('variant', new FastbootTransportError('unsupported', 'unknown variable'))
    const report = await createService(probe).connectAndProbe()

    expect(report.variables.find((item) => item.name === 'variant')).toMatchObject({
      status: 'unsupported',
      rawValue: null,
      normalizedValue: null,
      errorCode: 'unsupported'
    })
  })

  it('fails the overall diagnostic when product is missing', async () => {
    const probe = new MockReadonlyProbe()
    probe.variables.set('model', 'Xiaomi 13')

    await expect(createService(probe).connectAndProbe()).rejects.toMatchObject({
      code: 'required-variable-missing'
    } satisfies Partial<FastbootDiagnosticError>)
  })

  it.each([
    ['yes', true],
    ['true', true],
    ['1', true],
    ['no', false],
    ['false', false],
    ['0', false],
    ['unexpected', null],
    [null, null]
  ] as const)('normalizes boolean value %s without discarding the raw value', (raw, expected) => {
    expect(normalizeFastbootBoolean(raw)).toBe(expected)
  })

  it.each([
    ['yes', 'fastbootd'],
    ['no', 'bootloader-fastboot'],
    ['unknown', 'unknown']
  ] as const)('recognizes mode from is-userspace=%s', async (raw, expectedMode) => {
    const probe = new MockReadonlyProbe()
    probe.variables.set('product', 'sea')
    probe.variables.set('is-userspace', raw)

    expect((await createService(probe).connectAndProbe()).mode).toBe(expectedMode)
  })

  it.each([
    ['true', 'unlocked'],
    ['0', 'locked'],
    ['unknown', 'unknown']
  ] as const)('recognizes bootloader state from unlocked=%s', async (raw, expectedState) => {
    const probe = new MockReadonlyProbe()
    probe.variables.set('product', 'sea')
    probe.variables.set('unlocked', raw)
    probe.variables.set('secure', 'no')

    expect((await createService(probe).connectAndProbe()).bootloaderState).toBe(expectedState)
  })

  it('interrupts an active query when disconnect is requested', async () => {
    const probe = new MockReadonlyProbe()
    let resolveProduct: ((value: string) => void) | undefined
    probe.variables.set(
      'product',
      new Promise<string>((resolve) => {
        resolveProduct = resolve
      })
    )
    const service = createService(probe)
    const request = service.connectAndProbe()
    await vi.waitFor(() => expect(probe.getVariableCalls).toContain('product'))

    await service.disconnect()
    resolveProduct?.('sea')

    await expect(request).rejects.toMatchObject({ code: 'device-disconnected' })
  })

  it('never calls write or reboot methods present on a hostile mock', async () => {
    const probe = new MockReadonlyProbe()
    probe.variables.set('product', 'sea')

    await createService(probe).connectAndProbe()

    expect(probe.writeCalls).toEqual({
      flash: 0,
      erase: 0,
      format: 0,
      wipe: 0,
      setActive: 0,
      reboot: 0,
      lockBootloader: 0
    })
  })

  it('exports only allowlisted diagnostic fields and removes serial data', async () => {
    const probe = new MockReadonlyProbe()
    probe.variables.set('product', 'sea')
    probe.variables.set('model', 'Redmi Note 12S')
    const report = await createService(probe).connectAndProbe()
    const unsafeVariables = [
      ...report.variables,
      {
        name: 'serialno',
        status: 'success' as const,
        rawValue: 'DEVICE-SERIAL',
        normalizedValue: 'DEVICE-SERIAL',
        durationMs: 1
      }
    ]
    const exported = createFastbootDiagnosticExport(
      {
        report,
        variables: unsafeVariables,
        browser: report.browser,
        startedAt: report.startedAt,
        completedAt: report.completedAt,
        errorCode: null
      },
      'test-version'
    )
    const json = JSON.stringify(exported)

    expect(exported.applicationVersion).toBe('test-version')
    expect(json).not.toContain('serialno')
    expect(json).not.toContain('DEVICE-SERIAL')
  })
})
