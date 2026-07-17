import { TarEntry } from './TarEntry'

const TAR_BLOCK_SIZE = 512
const DEFAULT_MAX_PATH_LENGTH = 1024
const DEFAULT_MAX_CAPTURE_BYTES = 1024 * 1024

export class TarStreamError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TarStreamError'
  }
}

export interface TarScanOptions {
  capture?: (entry: TarEntry) => boolean
  openSink?: (entry: TarEntry) => Promise<TarEntrySink | null>
  maxCaptureBytes?: number
  maxPathLength?: number
  maxEntries?: number
  maxTotalBytes?: number
  onEntry?: (entry: TarEntry) => void | Promise<void>
  signal?: AbortSignal
  /** Drain the decompressed source after the TAR end marker so upstream
   * compressed-byte hashing observes the complete archive. */
  drainAfterEnd?: boolean
}

export interface TarEntrySink {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

class StreamByteReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly chunks: Uint8Array[] = []
  private chunkOffset = 0
  private bufferedBytes = 0
  private done = false

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader()
  }

  async readExactly(length: number, allowEof = false): Promise<Uint8Array | null> {
    if (length === 0) return new Uint8Array()
    await this.fill(length)
    if (this.bufferedBytes === 0 && allowEof) return null
    if (this.bufferedBytes < length) throw new TarStreamError('TAR 資料在 entry 結束前中斷。')

    const result = new Uint8Array(length)
    let written = 0
    while (written < length) {
      const chunk = this.chunks[0]
      if (!chunk) throw new TarStreamError('TAR 串流狀態錯誤。')
      const available = chunk.length - this.chunkOffset
      const amount = Math.min(available, length - written)
      result.set(chunk.subarray(this.chunkOffset, this.chunkOffset + amount), written)
      this.consume(amount)
      written += amount
    }
    return result
  }

  async discard(length: number, signal?: AbortSignal): Promise<void> {
    let remaining = length
    while (remaining > 0) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      if (this.bufferedBytes === 0) await this.fill(1)
      if (this.bufferedBytes === 0) throw new TarStreamError('TAR 資料在 entry 結束前中斷。')
      const chunk = this.chunks[0]
      if (!chunk) throw new TarStreamError('TAR 串流狀態錯誤。')
      const amount = Math.min(chunk.length - this.chunkOffset, remaining)
      this.consume(amount)
      remaining -= amount
    }
  }

  async pipe(length: number, sink: TarEntrySink, signal?: AbortSignal): Promise<void> {
    let remaining = length
    while (remaining > 0) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const chunk = await this.readExactly(Math.min(remaining, 1024 * 1024))
      if (!chunk) throw new TarStreamError('TAR entry 提早結束。')
      await sink.write(chunk)
      remaining -= chunk.byteLength
    }
  }

  async cancel(): Promise<void> {
    await this.reader.cancel()
  }

  async drain(signal?: AbortSignal): Promise<void> {
    this.chunks.length = 0
    this.chunkOffset = 0
    this.bufferedBytes = 0

    while (!this.done) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const next = await this.reader.read()
      this.done = next.done
    }
  }

  private async fill(minimum: number): Promise<void> {
    while (this.bufferedBytes < minimum && !this.done) {
      const next = await this.reader.read()
      this.done = next.done
      if (next.value?.length) {
        this.chunks.push(next.value)
        this.bufferedBytes += next.value.length
      }
    }
  }

  private consume(length: number): void {
    this.chunkOffset += length
    this.bufferedBytes -= length
    const chunk = this.chunks[0]
    if (chunk && this.chunkOffset === chunk.length) {
      this.chunks.shift()
      this.chunkOffset = 0
    }
  }
}

function decodeField(block: Uint8Array, offset: number, length: number): string {
  const field = block.subarray(offset, offset + length)
  const end = field.indexOf(0)
  return new TextDecoder().decode(end >= 0 ? field.subarray(0, end) : field).trim()
}

function parseOctal(block: Uint8Array, offset: number, length: number): number {
  const value = decodeField(block, offset, length).replace(/\s/g, '')
  if (!value) return 0
  if (!/^[0-7]+$/.test(value)) throw new TarStreamError('TAR entry size 不是合法八進位數字。')
  const parsed = Number.parseInt(value, 8)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new TarStreamError('TAR entry size 超出安全範圍。')
  }
  return parsed
}

function verifyChecksum(block: Uint8Array): void {
  const expected = parseOctal(block, 148, 8)
  let actual = 0
  for (let index = 0; index < block.length; index += 1) {
    actual += index >= 148 && index < 156 ? 32 : (block[index] ?? 0)
  }
  if (expected !== actual) throw new TarStreamError('TAR header checksum 不正確。')
}

function isZeroBlock(block: Uint8Array): boolean {
  return block.every((byte) => byte === 0)
}

function normalizeArchivePath(rawPath: string, maxLength: number): string {
  const path = rawPath.replace(/\\/g, '/')
  if (!path || path.length > maxLength) throw new TarStreamError('TAR entry path 長度不合理。')
  if (path.startsWith('/') || /^[a-z]:\//i.test(path)) {
    throw new TarStreamError('TAR 包含絕對路徑。')
  }

  const segments = path.split('/').filter((segment) => segment && segment !== '.')
  if (
    segments.some(
      (segment) => segment === '..' || /^[a-z]:$/i.test(segment) || /[\0-\x1f]/.test(segment)
    )
  ) {
    throw new TarStreamError('TAR 包含 path traversal。')
  }
  const normalized = segments.join('/')
  if (!normalized) throw new TarStreamError('TAR entry path 無效。')
  return normalized
}

function parsePaxPath(content: Uint8Array): string | null {
  let offset = 0
  let path: string | null = null
  while (offset < content.length) {
    let space = offset
    while (space < content.length && content[space] !== 32) space += 1
    if (space >= content.length) throw new TarStreamError('PAX record 格式不正確。')
    const length = Number(new TextDecoder().decode(content.subarray(offset, space)))
    if (!Number.isSafeInteger(length) || length <= 0 || offset + length > content.length) {
      throw new TarStreamError('PAX record 長度不正確。')
    }
    const record = new TextDecoder().decode(content.subarray(space + 1, offset + length - 1))
    const equals = record.indexOf('=')
    if (equals > 0 && record.slice(0, equals) === 'path') path = record.slice(equals + 1)
    offset += length
  }
  return path
}

function paddingFor(size: number): number {
  return (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE
}

export class TarStreamReader {
  async scan(
    stream: ReadableStream<Uint8Array>,
    options: TarScanOptions = {}
  ): Promise<TarEntry[]> {
    const reader = new StreamByteReader(stream)
    const entries: TarEntry[] = []
    const seenPaths = new Set<string>()
    const maxPathLength = options.maxPathLength ?? DEFAULT_MAX_PATH_LENGTH
    const maxCaptureBytes = options.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE_BYTES
    const maxEntries = options.maxEntries ?? 20_000
    const maxTotalBytes = options.maxTotalBytes ?? 64 * 1024 * 1024 * 1024
    let pendingLongName: string | null = null
    let pendingPaxPath: string | null = null
    let totalBytes = 0

    try {
      while (true) {
        if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        const header = await reader.readExactly(TAR_BLOCK_SIZE, true)
        if (!header) break
        if (isZeroBlock(header)) {
          if (options.drainAfterEnd) await reader.drain(options.signal)
          break
        }
        verifyChecksum(header)

        const size = parseOctal(header, 124, 12)
        const typeFlag = String.fromCharCode(header[156] ?? 0)
        const name = decodeField(header, 0, 100)
        const prefix = decodeField(header, 345, 155)
        const headerPath = prefix ? `${prefix}/${name}` : name

        if (typeFlag === 'x') {
          if (size > maxCaptureBytes) throw new TarStreamError('PAX header 過大。')
          const pax = await reader.readExactly(size)
          pendingPaxPath = parsePaxPath(pax ?? new Uint8Array())
          await reader.discard(paddingFor(size), options.signal)
          continue
        }

        if (typeFlag === 'L') {
          if (size > maxPathLength + 1) throw new TarStreamError('GNU long name 過長。')
          const longName = await reader.readExactly(size)
          pendingLongName = new TextDecoder()
            .decode(longName ?? new Uint8Array())
            .replace(/[\0\n]+$/g, '')
          await reader.discard(paddingFor(size), options.signal)
          continue
        }

        if (typeFlag === '1' || typeFlag === '2') {
          throw new TarStreamError('TAR 不允許 symbolic 或 hard link。')
        }
        if (!['\0', '0', '5'].includes(typeFlag)) {
          throw new TarStreamError(`TAR entry type 不受支援：${typeFlag}`)
        }

        const path = normalizeArchivePath(
          pendingPaxPath ?? pendingLongName ?? headerPath,
          maxPathLength
        )
        pendingPaxPath = null
        pendingLongName = null

        if (seenPaths.has(path)) throw new TarStreamError(`TAR 包含重複 path：${path}`)
        seenPaths.add(path)
        if (seenPaths.size > maxEntries) throw new TarStreamError('TAR entry 數量超出限制。')

        totalBytes += size
        if (!Number.isSafeInteger(totalBytes) || totalBytes > maxTotalBytes) {
          throw new TarStreamError('TAR 宣告的總大小超出限制。')
        }

        const type = typeFlag === '5' ? 'directory' : 'file'
        const metadata = new TarEntry({ path, size, type })
        const shouldCapture = type === 'file' && Boolean(options.capture?.(metadata))
        if (shouldCapture && size > maxCaptureBytes) {
          throw new TarStreamError(`腳本超出允許大小：${path}`)
        }

        const sink = type === 'file' ? await options.openSink?.(metadata) : null
        if (sink && shouldCapture) {
          throw new TarStreamError(`TAR entry 不可同時擷取並串流寫入：${path}`)
        }

        let content: Uint8Array | null = null
        if (sink) {
          try {
            await reader.pipe(size, sink, options.signal)
            await sink.close()
          } catch (error: unknown) {
            await sink.abort().catch(() => undefined)
            throw error
          }
        } else if (shouldCapture) {
          content = await reader.readExactly(size)
        } else {
          await reader.discard(size, options.signal)
        }
        await reader.discard(paddingFor(size), options.signal)

        const entry = new TarEntry({ path, size, type, content })
        entries.push(entry)
        await options.onEntry?.(entry)
      }
      return entries
    } catch (error: unknown) {
      await reader.cancel().catch(() => undefined)
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      if (error instanceof TarStreamError) throw error
      if (error instanceof Error) throw new TarStreamError(error.message)
      throw new TarStreamError('TAR 串流解析失敗。')
    }
  }
}
