/// <reference lib="webworker" />

import { inspectXiaomiTgzFile } from '../services/inspectXiaomiTgz'

self.onmessage = async (event: MessageEvent<{ file: File }>) => {
  try {
    const inspection = await inspectXiaomiTgzFile(event.data.file, (progress) => {
      self.postMessage({ type: 'progress', progress })
    })
    self.postMessage({ type: 'success', inspection })
  } catch (error: unknown) {
    self.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : 'TGZ 檢查失敗。'
    })
  }
}
