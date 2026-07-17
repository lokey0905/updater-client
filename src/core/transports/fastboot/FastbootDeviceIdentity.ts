import type { DeviceIdentity } from '../FlashTransport'

export const FASTBOOT_PREFLIGHT_VARIABLES = [
  'product',
  'unlocked',
  'secure',
  'current-slot',
  'slot-count',
  'anti',
  'crc',
  'is-userspace',
  'max-download-size'
] as const

export type FastbootPreflightVariable = (typeof FASTBOOT_PREFLIGHT_VARIABLES)[number]

export interface FastbootDeviceIdentity extends DeviceIdentity {
  protocol: 'fastboot'
  product?: string
  variables: Record<FastbootPreflightVariable, string | null>
}
