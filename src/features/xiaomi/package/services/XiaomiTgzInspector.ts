import TgzInspectorWorker from '../workers/tgzInspector.worker.ts?worker'

import type { XiaomiPackageInspection, XiaomiTgzInspectorProgress } from '../types'

export class XiaomiTgzInspectionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XiaomiTgzInspectionError'
  }
}

interface WorkerSuccessMessage {
  type: 'success'
  inspection: XiaomiPackageInspection
}

interface WorkerProgressMessage {
  type: 'progress'
  progress: XiaomiTgzInspectorProgress
}

interface WorkerErrorMessage {
  type: 'error'
  message: string
}

type WorkerResponse = WorkerSuccessMessage | WorkerProgressMessage | WorkerErrorMessage

export class XiaomiTgzInspector {
  inspect(
    file: File,
    options: {
      signal?: AbortSignal
      onProgress?: (progress: XiaomiTgzInspectorProgress) => void
    } = {}
  ): Promise<XiaomiPackageInspection> {
    return new Promise((resolve, reject) => {
      const worker = new TgzInspectorWorker()
      const abort = () => {
        worker.terminate()
        reject(new DOMException('Aborted', 'AbortError'))
      }

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === 'progress') {
          options.onProgress?.(event.data.progress)
          return
        }
        worker.terminate()
        options.signal?.removeEventListener('abort', abort)
        if (event.data.type === 'success') resolve(event.data.inspection)
        else reject(new XiaomiTgzInspectionError(event.data.message))
      }
      worker.onerror = (event) => {
        worker.terminate()
        options.signal?.removeEventListener('abort', abort)
        reject(new XiaomiTgzInspectionError(event.message || 'TGZ Worker 執行失敗。'))
      }
      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) abort()
      else worker.postMessage({ file })
    })
  }
}
