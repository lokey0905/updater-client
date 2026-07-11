export type FirmwareSourceKind = 'local-file' | 'remote'

export interface FirmwareSource {
  readonly kind: FirmwareSourceKind
  readonly name: string
  readonly size: number | null

  open(): Promise<ReadableStream<Uint8Array>>
}
