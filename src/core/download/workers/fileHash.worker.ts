import forge from 'node-forge'

import type { FileHashProgress, FileHashResult } from '../FileHashService'

interface FileHashWorkerRequest {
  file: File
  calculateSha256: boolean
}

type FileHashWorkerResponse =
  | { type: 'progress'; progress: FileHashProgress }
  | { type: 'success'; result: FileHashResult }
  | { type: 'error'; message: string }

function updateDigest(digest: forge.md.MessageDigest, chunk: Uint8Array): void {
  const blockSize = 32 * 1024
  for (let offset = 0; offset < chunk.length; offset += blockSize) {
    const block = chunk.subarray(offset, offset + blockSize)
    let binary = ''
    for (const byte of block) binary += String.fromCharCode(byte)
    digest.update(binary, 'raw')
  }
}

async function calculateHashes(file: File, calculateSha256: boolean): Promise<FileHashResult> {
  const md5 = forge.md.md5.create()
  const sha256 = calculateSha256 ? forge.md.sha256.create() : null
  const reader = file.stream().getReader()
  let bytesRead = 0
  let lastProgressAt = 0

  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      updateDigest(md5, chunk.value)
      if (sha256) updateDigest(sha256, chunk.value)
      bytesRead += chunk.value.byteLength

      const now = performance.now()
      if (now - lastProgressAt >= 100 || bytesRead === file.size) {
        self.postMessage({
          type: 'progress',
          progress: {
            bytesRead,
            totalBytes: file.size,
            percent: file.size > 0 ? Math.min(100, (bytesRead / file.size) * 100) : 100
          }
        } satisfies FileHashWorkerResponse)
        lastProgressAt = now
      }
    }
  } finally {
    reader.releaseLock()
  }

  return {
    md5: md5.digest().toHex().toLowerCase(),
    sha256: sha256?.digest().toHex().toLowerCase() ?? null
  }
}

self.onmessage = async (event: MessageEvent<FileHashWorkerRequest>) => {
  try {
    const result = await calculateHashes(event.data.file, event.data.calculateSha256)
    self.postMessage({ type: 'success', result } satisfies FileHashWorkerResponse)
  } catch (error: unknown) {
    self.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : '檔案雜湊計算失敗。'
    } satisfies FileHashWorkerResponse)
  }
}
