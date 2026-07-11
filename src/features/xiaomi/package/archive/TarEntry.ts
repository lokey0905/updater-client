export type TarEntryType = 'file' | 'directory'

export class TarEntry {
  readonly path: string
  readonly size: number
  readonly type: TarEntryType
  readonly content: Uint8Array | null

  constructor(options: {
    path: string
    size: number
    type: TarEntryType
    content?: Uint8Array | null
  }) {
    this.path = options.path
    this.size = options.size
    this.type = options.type
    this.content = options.content ?? null
  }
}
