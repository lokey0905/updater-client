import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import { FastbootDiagnosticService } from '../services/FastbootDiagnosticService'
import { createFastbootDiagnosticsStore } from '../stores/fastbootDiagnostics'
import type { ReadonlyFastbootProbe } from '../types'

function toMockError(value: unknown): Error {
  if (value instanceof Error) return value
  const error = new Error('mock connect failure')
  if (typeof value === 'object' && value !== null && 'name' in value) {
    if (typeof value.name === 'string') error.name = value.name
  }
  return error
}

class StoreProbe implements ReadonlyFastbootProbe {
  connected = false
  connectError: unknown = null

  connect(): Promise<void> {
    if (this.connectError !== null) return Promise.reject(toMockError(this.connectError))
    this.connected = true
    return Promise.resolve()
  }

  disconnect(): Promise<void> {
    this.connected = false
    return Promise.resolve()
  }

  isConnected(): boolean {
    return this.connected
  }

  getVariable(name: string): Promise<string | null> {
    return Promise.resolve(name === 'product' ? 'sea' : null)
  }
}

function createStore(probe: StoreProbe) {
  const service = new FastbootDiagnosticService(() => probe, {
    getBrowserCapabilities: () => ({ webUsbSupported: true, secureContext: true })
  })
  return createFastbootDiagnosticsStore(service, `fastboot-diagnostics-${Math.random()}`)()
}

describe('fastboot diagnostics store', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('keeps USB chooser cancellation as a specific Traditional Chinese error', async () => {
    const probe = new StoreProbe()
    probe.connectError = new DOMException('cancelled', 'NotFoundError')
    const store = createStore(probe)

    await store.connect()

    expect(store.errorCode).toBe('permission-cancelled')
    expect(store.errorMessage).toBe('已取消選擇裝置。')
  })

  it('connects and reads product without exposing the probe in state', async () => {
    const store = createStore(new StoreProbe())

    await store.connect()
    await store.readDeviceInformation()

    expect(store.status).toBe('success')
    expect(store.report?.product).toBe('sea')
    expect(Object.keys(store.$state)).not.toContain('probe')
    expect(Object.keys(store.$state)).not.toContain('transport')
  })
})
