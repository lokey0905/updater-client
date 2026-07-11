export interface XiaomiLocalTgzVerificationProgress {
  bytesRead: number
  totalBytes: number
  percent: number
}

export class XiaomiLocalTgzVerificationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XiaomiLocalTgzVerificationError'
  }
}

export class XiaomiLocalTgzVerifier {
  async verify(
    file: File,
    expectedMd5: string,
    options: {
      signal?: AbortSignal
      onProgress?: (progress: XiaomiLocalTgzVerificationProgress) => void
    } = {}
  ): Promise<string> {
    const { default: forge } = await import('node-forge')
    const digest = forge.md.md5.create()
    const reader = file.stream().getReader()
    let bytesRead = 0

    try {
      while (true) {
        if (options.signal?.aborted) {
          await reader.cancel()
          throw new DOMException('Aborted', 'AbortError')
        }
        const chunk = await reader.read()
        if (chunk.done) break
        const blockSize = 32 * 1024
        for (let offset = 0; offset < chunk.value.length; offset += blockSize) {
          const block = chunk.value.subarray(offset, offset + blockSize)
          let binary = ''
          for (const byte of block) binary += String.fromCharCode(byte)
          digest.update(binary, 'raw')
        }
        bytesRead += chunk.value.byteLength
        options.onProgress?.({
          bytesRead,
          totalBytes: file.size,
          percent: file.size > 0 ? Math.min(100, (bytesRead / file.size) * 100) : 100
        })
      }
    } finally {
      reader.releaseLock()
    }

    const calculated = digest.digest().toHex().toLowerCase()
    if (calculated !== expectedMd5.toLowerCase()) {
      throw new XiaomiLocalTgzVerificationError('本機 TGZ 的 MD5 與 ROM 詳細資料不符。')
    }
    return calculated
  }
}
