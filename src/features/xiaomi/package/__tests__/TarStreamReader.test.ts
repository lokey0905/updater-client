import { describe, expect, it } from 'vitest'

import { TarStreamError, TarStreamReader } from '../archive/TarStreamReader'
import { inspectXiaomiTarStream } from '../services/inspectXiaomiTgz'
import { chunkedStream, createPaxPathRecord, createTar, type TestTarEntry } from './tarTestUtils'

describe('TarStreamReader', () => {
  it('supports USTAR prefix and 512-byte alignment', async () => {
    const tar = createTar([
      { name: 'boot.img', prefix: 'root/images', content: Uint8Array.from([1, 2, 3]) },
      { name: 'flash_all.bat', prefix: 'root', content: 'fastboot flash boot images/boot.img\r\n' }
    ])

    const entries = await new TarStreamReader().scan(chunkedStream(tar), {
      capture: (entry) => entry.path.endsWith('.bat')
    })

    expect(entries.map((entry) => [entry.path, entry.size])).toEqual([
      ['root/images/boot.img', 3],
      ['root/flash_all.bat', 37]
    ])
    expect(entries[0]?.content).toBeNull()
    expect(new TextDecoder().decode(entries[1]?.content ?? new Uint8Array())).toContain(
      'fastboot flash boot'
    )
  })

  it('supports GNU long name', async () => {
    const longPath = `root/${'nested/'.repeat(15)}images/super.img`
    const tar = createTar([
      { name: '././@LongLink', type: 'L', content: `${longPath}\0` },
      { name: 'placeholder', content: 'image' }
    ])

    const entries = await new TarStreamReader().scan(chunkedStream(tar))
    expect(entries[0]?.path).toBe(longPath)
  })

  it('supports PAX path records', async () => {
    const paxPath = 'root/very-long-directory/images/vendor_boot.img'
    const tar = createTar([
      { name: 'PaxHeader', type: 'x', content: createPaxPathRecord(paxPath) },
      { name: 'vendor_boot.img', content: 'image' }
    ])

    const entries = await new TarStreamReader().scan(chunkedStream(tar))
    expect(entries[0]?.path).toBe(paxPath)
  })

  it.each([
    '../images/boot.img',
    '/absolute/boot.img',
    'C:\\images\\boot.img',
    'root/C:/images/boot.img',
    'root/../../boot.img'
  ])('blocks unsafe path %s', async (path) => {
    const tar = createTar([{ name: path, content: 'image' }])
    await expect(new TarStreamReader().scan(chunkedStream(tar))).rejects.toBeInstanceOf(
      TarStreamError
    )
  })

  it('blocks symbolic links and duplicate normalized paths', async () => {
    const linkTar = createTar([{ name: 'root/images/boot.img', type: '2', linkName: '../target' }])
    await expect(new TarStreamReader().scan(chunkedStream(linkTar))).rejects.toThrow('symbolic')

    const duplicateTar = createTar([
      { name: './root/images/boot.img', content: 'first' },
      { name: 'root/images/boot.img', content: 'second' }
    ])
    await expect(new TarStreamReader().scan(chunkedStream(duplicateTar))).rejects.toThrow(
      '重複 path'
    )
  })

  it('honors AbortSignal while streaming archive data', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      new TarStreamReader().scan(
        chunkedStream(
          createTar([{ name: 'root/images/super.img', content: new Uint8Array(4096) }])
        ),
        { signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('drains bytes after the TAR end marker for single-pass upstream hashing', async () => {
    const tar = createTar([{ name: 'root/flash_all.bat', content: '@echo off\r\n' }])
    const trailing = Uint8Array.from([9, 8, 7, 6])
    const sourceChunks: Uint8Array[] = []
    for (let offset = 0; offset < tar.length; offset += 512) {
      sourceChunks.push(tar.subarray(offset, offset + 512))
    }
    sourceChunks.push(trailing)
    let sourceIndex = 0
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = sourceChunks[sourceIndex]
          sourceIndex += 1
          if (chunk) controller.enqueue(chunk)
          else controller.close()
        }
      },
      { highWaterMark: 0 }
    )

    await new TarStreamReader().scan(stream, { drainAfterEnd: true })

    expect(sourceIndex).toBeGreaterThan(sourceChunks.length)
  })
})

describe('inspectXiaomiTarStream', () => {
  it('captures only small flash scripts while images remain metadata', async () => {
    const scriptEntries: TestTarEntry[] = [
      { name: 'rom/images/super.img', content: new Uint8Array(4097) },
      { name: 'rom/flash_all.bat', content: 'fastboot flash super images/super.img\r\n' },
      { name: 'rom/flash_all.sh', content: 'fastboot flash super images/super.img\n' }
    ]

    const inspection = await inspectXiaomiTarStream(
      'rom.tgz',
      chunkedStream(createTar(scriptEntries))
    )

    expect(inspection.entries).toHaveLength(3)
    expect(inspection.scripts.map((script) => script.basename)).toEqual([
      'flash_all.bat',
      'flash_all.sh'
    ])
    expect(inspection.scripts[0]?.content).toContain('fastboot flash super')
  })
})
