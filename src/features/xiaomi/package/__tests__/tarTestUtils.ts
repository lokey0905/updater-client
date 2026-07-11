const BLOCK_SIZE = 512
const encoder = new TextEncoder()

export interface TestTarEntry {
  name: string
  content?: string | Uint8Array
  type?: '\0' | '0' | '1' | '2' | '5' | 'L' | 'x'
  prefix?: string
  linkName?: string
}

function writeString(target: Uint8Array, offset: number, length: number, value: string): void {
  target.set(encoder.encode(value).subarray(0, length), offset)
}

function writeOctal(target: Uint8Array, offset: number, length: number, value: number): void {
  writeString(target, offset, length, `${value.toString(8).padStart(length - 1, '0')}\0`)
}

function createHeader(entry: TestTarEntry, size: number): Uint8Array {
  const header = new Uint8Array(BLOCK_SIZE)
  writeString(header, 0, 100, entry.name)
  writeOctal(header, 100, 8, 0o644)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, 0)
  header.fill(32, 148, 156)
  header[156] = (entry.type ?? '0').charCodeAt(0)
  writeString(header, 157, 100, entry.linkName ?? '')
  writeString(header, 257, 6, 'ustar\0')
  writeString(header, 263, 2, '00')
  writeString(header, 345, 155, entry.prefix ?? '')

  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  writeString(header, 148, 8, `${checksum.toString(8).padStart(6, '0')}\0 `)
  return header
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const result = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

export function createTar(entries: TestTarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = []
  for (const entry of entries) {
    const content =
      typeof entry.content === 'string'
        ? encoder.encode(entry.content)
        : (entry.content ?? new Uint8Array())
    chunks.push(createHeader(entry, content.length), content)
    const padding = (BLOCK_SIZE - (content.length % BLOCK_SIZE)) % BLOCK_SIZE
    if (padding) chunks.push(new Uint8Array(padding))
  }
  chunks.push(new Uint8Array(BLOCK_SIZE * 2))
  return concat(chunks)
}

export function createPaxPathRecord(path: string): string {
  const body = `path=${path}\n`
  let length = encoder.encode(body).length + 2
  while (true) {
    const record = `${length} ${body}`
    const actual = encoder.encode(record).length
    if (actual === length) return record
    length = actual
  }
}

export function chunkedStream(bytes: Uint8Array, chunkSize = 127): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.subarray(offset, offset + chunkSize))
      }
      controller.close()
    }
  })
}
