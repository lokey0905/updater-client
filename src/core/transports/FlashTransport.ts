export type FlashProtocol = 'adb' | 'fastboot' | 'odin' | 'amlogic'

export interface DeviceIdentity {
  protocol: FlashProtocol
  product?: string
  model?: string
  serial?: string
}

export interface FlashTransport {
  readonly protocol: FlashProtocol

  connect(): Promise<void>
  disconnect(): Promise<void>
  isConnected(): boolean

  identify(): Promise<DeviceIdentity>
}
