import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { FastbootTransportError } from '../FastbootTransportError'
import { WebUsbFastbootTransport, type FastbootModuleLoader } from '../WebUsbFastbootTransport'

class FakeFastbootDevice {
  static instances: FakeFastbootDevice[] = []

  isConnected = false
  device = null
  readonly commands: string[] = []
  readonly flashed: Array<{ partition: string; slot: string | undefined; blob: Blob }> = []
  readonly variables = new Map<string, string | null>([['product', 'sea']])

  constructor() {
    FakeFastbootDevice.instances.push(this)
  }

  connect(): Promise<void> {
    this.isConnected = true
    return Promise.resolve()
  }

  waitForDisconnect(): Promise<void> {
    return Promise.resolve()
  }

  getVariable(name: string): Promise<string | null> {
    return Promise.resolve(this.variables.get(name) ?? null)
  }

  runCommand(command: string): Promise<{ text: string }> {
    this.commands.push(command)
    return Promise.resolve({ text: '' })
  }

  flashBlob(
    partition: string,
    slot: string | undefined,
    blob: Blob,
    onProgress?: (progress: number) => void
  ): Promise<void> {
    this.flashed.push({ partition, slot, blob })
    onProgress?.(0.5)
    onProgress?.(1)
    return Promise.resolve()
  }

  reboot(target?: string): Promise<void> {
    this.commands.push(`reboot:${target ?? 'system'}`)
    return Promise.resolve()
  }
}

function createTransport(): {
  transport: WebUsbFastbootTransport
  loader: ReturnType<typeof vi.fn<FastbootModuleLoader>>
} {
  const loader = vi.fn<FastbootModuleLoader>().mockResolvedValue({
    FastbootDevice: FakeFastbootDevice
  })
  return { transport: new WebUsbFastbootTransport(loader), loader }
}

describe('WebUsbFastbootTransport', () => {
  beforeEach(() => {
    FakeFastbootDevice.instances = []
    Object.defineProperty(navigator, 'usb', { configurable: true, value: {} })
  })

  it('loads fastboot.js only when the user-triggered connect method runs', async () => {
    const { transport, loader } = createTransport()
    expect(loader).not.toHaveBeenCalled()

    await transport.connect()

    expect(loader).toHaveBeenCalledOnce()
    expect(transport.isConnected()).toBe(true)
    expect(await transport.identify()).toMatchObject({ protocol: 'fastboot', product: 'sea' })
  })

  it('maps only constrained adapter methods to library commands', async () => {
    const { transport } = createTransport()
    await transport.connect()
    const device = FakeFastbootDevice.instances[0]
    if (!device) throw new Error('fake device missing')

    await transport.erase('metadata')
    await transport.setActive('b')
    await transport.lockBootloader('flashing lock')
    await transport.executeCommand({ namespace: 'oem', command: 'cdms', args: [] })
    await transport.executeCommand({
      namespace: 'oem',
      command: 'vendor-action',
      args: ['1']
    })

    expect(device.commands).toEqual([
      'erase:metadata',
      'set_active:b',
      'flashing lock',
      'oem cdms',
      'oem vendor-action 1'
    ])
    expect('runRawFastbootCommand' in transport).toBe(false)
    expect('runOemCommand' in transport).toBe(false)
  })

  it('maps parsed format and wipe to constrained protocol commands', async () => {
    const { transport } = createTransport()
    await transport.connect()
    const device = FakeFastbootDevice.instances[0]
    if (!device) throw new Error('fake device missing')

    await transport.format('userdata')
    await transport.wipe()

    expect(device.commands).toEqual(['format:userdata', '-w'])
  })

  it('forwards file streaming progress from flashBlob', async () => {
    const { transport } = createTransport()
    await transport.connect()
    const progress = vi.fn()

    await transport.flash('boot_a', new File([new Uint8Array([1])], 'boot.img'), progress)

    expect(progress).toHaveBeenLastCalledWith({
      phase: 'flashing',
      fraction: 1,
      percent: 100
    })
    const device = FakeFastbootDevice.instances[0]
    expect(device?.flashed[0]).toMatchObject({ partition: 'boot_a', slot: undefined })
    expect(device?.flashed[0]?.blob).toBeInstanceOf(Blob)
  })

  it('rejects command injection through adapter arguments', async () => {
    const { transport } = createTransport()
    await transport.connect()

    await expect(transport.erase('userdata;reboot')).rejects.toMatchObject({
      code: 'invalid-argument'
    } satisfies Partial<FastbootTransportError>)
    await expect(transport.setActive('other')).rejects.toMatchObject({
      code: 'invalid-argument'
    })
    await expect(
      transport.executeCommand({
        namespace: 'oem',
        command: 'vendor-action',
        args: ['1 && reboot']
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
