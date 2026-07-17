import FileHashWorker from './workers/fileHash.worker.ts?worker'

import type {
  FileHashOptions,
  FileHashProgress,
  FileHashResult,
  FileHashService
} from './FileHashService'

type FileHashWorkerResponse =
  | { type: 'progress'; progress: FileHashProgress }
  | { type: 'success'; result: FileHashResult }
  | { type: 'error'; message: string }

export class BrowserFileHashService implements FileHashService {
  calculate(file: File, options: FileHashOptions): Promise<FileHashResult> {
    return new Promise((resolve, reject) => {
      const worker = new FileHashWorker()
      let settled = false

      const cleanup = () => {
        worker.terminate()
        options.signal?.removeEventListener('abort', abort)
      }
      const finish = (callback: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        callback()
      }
      const abort = () => {
        finish(() => reject(new DOMException('Aborted', 'AbortError')))
      }

      worker.onmessage = (event: MessageEvent<FileHashWorkerResponse>) => {
        const response = event.data
        if (response.type === 'progress') {
          options.onProgress?.(response.progress)
          return
        }
        if (response.type === 'success') finish(() => resolve(response.result))
        else finish(() => reject(new Error(response.message)))
      }
      worker.onerror = (event) => {
        finish(() => reject(new Error(event.message || '檔案雜湊 Worker 執行失敗。')))
      }

      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) abort()
      else worker.postMessage({ file, calculateSha256: options.calculateSha256 })
    })
  }
}
