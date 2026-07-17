import { describe, expect, it } from 'vitest'

import { createTar } from './tarTestUtils'
import { processRomArchiveFile } from '../workers/romArchiveProcessing.worker'

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const compressed = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    }
  }).pipeThrough(
    new CompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
  )
  const reader = compressed.getReader()
  let result = new Uint8Array(bytes.byteLength * 2 + 1024)
  let offset = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    if (offset + chunk.value.byteLength > result.byteLength) {
      const grown = new Uint8Array((offset + chunk.value.byteLength) * 2)
      grown.set(result)
      result = grown
    }
    result.set(chunk.value, offset)
    offset += chunk.value.byteLength
  }
  return result.slice(0, offset)
}

describe('single-pass ROM archive processing', () => {
  it('reads the compressed File stream once while hashing, inspecting, and parsing all scripts', async () => {
    const batch = [
      'fastboot %* getvar product 2>&1 | findstr /r /c:"^product: *opal" || exit /B 1',
      'fastboot %* flash boot %~dp0images\\boot.img'
    ].join('\r\n')
    const shell = [
      'fastboot getvar product 2>&1 | grep -E "^product: *opal" || exit 1',
      'fastboot flash boot images/boot.img'
    ].join('\n')
    const tar = createTar([
      { name: 'opal/flash_all.bat', content: batch },
      { name: 'opal/flash_all.sh', content: shell },
      { name: 'opal/images/boot.img', content: new Uint8Array(2 * 1024 * 1024) }
    ])
    const tgz = await gzip(tar)
    let streamCalls = 0
    const file = {
      name: 'opal.tgz',
      size: tgz.byteLength,
      lastModified: 1,
      stream() {
        streamCalls += 1
        return new ReadableStream<Uint8Array>({
          start(controller) {
            for (let offset = 0; offset < tgz.byteLength; offset += 37) {
              controller.enqueue(tgz.subarray(offset, offset + 37))
            }
            controller.close()
          }
        })
      }
    } as File

    const result = await processRomArchiveFile(
      {
        file,
        expectedMd5: null,
        checksumReferenceSource: null,
        expectedSizeBytes: file.size,
        expectedSizeText: null,
        calculateSha256: true,
        policyMode: 'miflash-compatibility',
        catalogCodename: 'opal'
      },
      () => undefined
    )

    expect(streamCalls).toBe(1)
    expect(result.integrity.calculatedMd5).toMatch(/^[a-f0-9]{32}$/)
    expect(result.integrity.calculatedSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(result.inspection.scripts.map((script) => script.basename)).toEqual([
      'flash_all.bat',
      'flash_all.sh'
    ])
    expect(result.inspection.entries.find((entry) => entry.path.endsWith('boot.img'))?.size).toBe(
      2 * 1024 * 1024
    )
    expect(result.plans[0]?.operations).toContainEqual(
      expect.objectContaining({ type: 'flash', partition: 'boot' })
    )
  })
})
