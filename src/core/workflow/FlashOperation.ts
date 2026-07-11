export type FlashOperationKind = 'identify' | 'reboot' | 'flash' | 'erase'

export interface FlashOperation {
  id: string
  kind: FlashOperationKind
  label: string
  partition?: string
  artifactPath?: string
}
