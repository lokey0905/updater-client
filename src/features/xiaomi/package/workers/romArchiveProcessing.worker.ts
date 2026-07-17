/// <reference lib="webworker" />

import forge from 'node-forge'

import { getRomIntegrityStatus } from '@/core/download/RomIntegrity'

import { XiaomiFlashPlanService } from '../../flash-plan/services/XiaomiFlashPlanService'
import type { XiaomiScriptPolicyMode } from '../../flash-plan/types'
import { checkXiaomiRomFileSize } from '../../flash-session/services/XiaomiRomFileSizePolicy'
import { GzipStreamReader } from '../archive/GzipStreamReader'
import { inspectXiaomiTarStream } from '../services/inspectXiaomiTgz'
import {
  XIAOMI_FLASH_PARSER_VERSION,
  XIAOMI_TGZ_INSPECTOR_VERSION
} from '../services/archiveProcessingVersions'
import type { RomArchiveProcessingProgress } from '../services/RomArchiveProcessingPipeline'

export interface RomArchiveWorkerRequest {
  file: File
  expectedMd5: string | null
  checksumReferenceSource: string | null
  expectedSizeBytes: number | null
  expectedSizeText: string | null
  calculateSha256: boolean
  policyMode: XiaomiScriptPolicyMode
  catalogCodename: string | null
}

type WorkerResponse =
  | { type: 'progress'; progress: RomArchiveProcessingProgress }
  | { type: 'success'; result: WorkerArchiveProcessingResult }
  | { type: 'error'; message: string }

interface WorkerArchiveProcessingResult {
  inspection: Awaited<ReturnType<typeof inspectXiaomiTarStream>>
  plans: ReturnType<XiaomiFlashPlanService['createPlans']>
  integrity: import('@/core/download/RomIntegrity').RomIntegrityEvidence
  archiveInspectionHash: string
  scriptHashes: Record<string, string>
  inspectorVersion: string
  parserVersion: string
  firstMegabyteSha256: string
  lastMegabyteSha256: string
}

const FINGERPRINT_BYTES = 1024 * 1024

function updateDigest(digest: forge.md.MessageDigest, chunk: Uint8Array): void {
  const blockSize = 32 * 1024
  for (let offset = 0; offset < chunk.length; offset += blockSize) {
    const block = chunk.subarray(offset, offset + blockSize)
    let binary = ''
    for (const byte of block) binary += String.fromCharCode(byte)
    digest.update(binary, 'raw')
  }
}

function sha256Text(value: string): string {
  const digest = forge.md.sha256.create()
  digest.update(value, 'utf8')
  return digest.digest().toHex().toLowerCase()
}

export async function processRomArchiveFile(
  request: RomArchiveWorkerRequest,
  onProgress: (progress: RomArchiveProcessingProgress) => void = (progress) =>
    self.postMessage({ type: 'progress', progress } satisfies WorkerResponse)
): Promise<WorkerArchiveProcessingResult> {
  const md5 = forge.md.md5.create()
  const sha256 = request.calculateSha256 ? forge.md.sha256.create() : null
  const firstMegabyte = forge.md.sha256.create()
  let firstMegabyteBytes = 0
  const lastMegabyte = new Uint8Array(FINGERPRINT_BYTES)
  let lastMegabyteBytes = 0
  let lastMegabyteOffset = 0
  let compressedBytesRead = 0
  let entriesScanned = 0
  let uncompressedBytesScanned = 0
  let currentPath: string | null = null
  let lastProgressAt = 0

  const emitProgress = (phase: RomArchiveProcessingProgress['phase'], force = false) => {
    const now = performance.now()
    if (!force && now - lastProgressAt < 100) return
    onProgress({
      phase,
      compressedBytesRead,
      totalCompressedBytes: request.file.size,
      percent:
        request.file.size > 0
          ? Math.min(100, (compressedBytesRead / request.file.size) * 100)
          : 100,
      entriesScanned,
      uncompressedBytesScanned,
      currentPath
    })
    lastProgressAt = now
  }

  const hashingStream = request.file.stream().pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        updateDigest(md5, chunk)
        if (sha256) updateDigest(sha256, chunk)
        if (firstMegabyteBytes < FINGERPRINT_BYTES) {
          const remaining = FINGERPRINT_BYTES - firstMegabyteBytes
          const prefix = chunk.subarray(0, Math.min(remaining, chunk.byteLength))
          updateDigest(firstMegabyte, prefix)
          firstMegabyteBytes += prefix.byteLength
        }
        let offset = 0
        while (offset < chunk.byteLength) {
          const writable = Math.min(
            FINGERPRINT_BYTES - lastMegabyteOffset,
            chunk.byteLength - offset
          )
          lastMegabyte.set(chunk.subarray(offset, offset + writable), lastMegabyteOffset)
          lastMegabyteOffset = (lastMegabyteOffset + writable) % FINGERPRINT_BYTES
          lastMegabyteBytes = Math.min(FINGERPRINT_BYTES, lastMegabyteBytes + writable)
          offset += writable
        }
        compressedBytesRead += chunk.byteLength
        controller.enqueue(chunk)
        emitProgress('hashing')
      }
    })
  )
  const tarStream = new GzipStreamReader().decompress(hashingStream)
  const inspection = await inspectXiaomiTarStream(
    request.file.name,
    tarStream,
    (progress) => {
      entriesScanned = progress.entriesScanned
      uncompressedBytesScanned = progress.uncompressedBytesScanned
      currentPath = progress.currentPath
      emitProgress('scanning')
    },
    { drainAfterEnd: true }
  )

  emitProgress('parsing', true)
  const calculatedMd5 = md5.digest().toHex().toLowerCase()
  const calculatedSha256 = sha256?.digest().toHex().toLowerCase() ?? null
  const orderedLastMegabyte = new Uint8Array(lastMegabyteBytes)
  if (lastMegabyteBytes < FINGERPRINT_BYTES) {
    orderedLastMegabyte.set(lastMegabyte.subarray(0, lastMegabyteBytes))
  } else {
    const tailLength = FINGERPRINT_BYTES - lastMegabyteOffset
    orderedLastMegabyte.set(lastMegabyte.subarray(lastMegabyteOffset), 0)
    orderedLastMegabyte.set(lastMegabyte.subarray(0, lastMegabyteOffset), tailLength)
  }
  const lastMegabyteDigest = forge.md.sha256.create()
  updateDigest(lastMegabyteDigest, orderedLastMegabyte)
  const scriptHashes = Object.fromEntries(
    inspection.scripts.map((script) => [script.path, sha256Text(script.content)])
  )
  const archiveInspectionHash = sha256Text(
    JSON.stringify({
      filename: inspection.filename,
      entries: inspection.entries,
      scripts: scriptHashes,
      antiRollback: inspection.antiRollback
    })
  )
  const plans = new XiaomiFlashPlanService(request.policyMode).createPlans(inspection, {
    catalogCodename: request.catalogCodename
  })
  const sizeCheckPassed =
    request.expectedSizeBytes !== null
      ? request.expectedSizeBytes === request.file.size
      : checkXiaomiRomFileSize(request.file.size, request.expectedSizeText).passed

  emitProgress('parsing', true)
  return {
    inspection,
    plans,
    integrity: {
      status: getRomIntegrityStatus(request.expectedMd5, calculatedMd5),
      calculatedMd5,
      calculatedSha256,
      checksumReferenceSource: request.checksumReferenceSource,
      fileSizeBytes: request.file.size,
      sizeCheckPassed
    },
    archiveInspectionHash,
    scriptHashes,
    inspectorVersion: XIAOMI_TGZ_INSPECTOR_VERSION,
    parserVersion: XIAOMI_FLASH_PARSER_VERSION,
    firstMegabyteSha256: firstMegabyte.digest().toHex().toLowerCase(),
    lastMegabyteSha256: lastMegabyteDigest.digest().toHex().toLowerCase()
  }
}

self.onmessage = async (event: MessageEvent<RomArchiveWorkerRequest>) => {
  try {
    const result = await processRomArchiveFile(event.data)
    self.postMessage({ type: 'success', result } satisfies WorkerResponse)
  } catch (error: unknown) {
    self.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : 'ROM archive processing 失敗'
    } satisfies WorkerResponse)
  }
}
