export class GzipStreamError extends Error {
  constructor(message = '無法串流解壓縮 GZIP。') {
    super(message)
    this.name = 'GzipStreamError'
  }
}

export class GzipStreamReader {
  decompress(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') {
      throw new GzipStreamError('此瀏覽器不支援 GZIP 串流解壓縮。')
    }

    try {
      const decompressor = new DecompressionStream('gzip')
      const transform = decompressor as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
      return source.pipeThrough(transform)
    } catch {
      throw new GzipStreamError()
    }
  }
}
