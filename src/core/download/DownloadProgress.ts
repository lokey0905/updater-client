import type { SlowThroughputWarning } from './SlowThroughputPolicy'

export type DownloadPhase =
  | 'idle'
  | 'checking-source'
  | 'preparing-destination'
  | 'downloading'
  | 'switching-mirror'
  | 'browser-fallback'
  | 'paused'
  | 'verifying'
  | 'completed'
  | 'cancelled'
  | 'error'
  | 'local-ready'

export interface DownloadProgress {
  phase: DownloadPhase
  bytesReceived: number
  totalBytes: number | null
  percent: number | null
  speedBytesPerSecond?: number | null
  etaSeconds?: number | null
  slowWarning?: SlowThroughputWarning | null
}

export const idleDownloadProgress: DownloadProgress = {
  phase: 'idle',
  bytesReceived: 0,
  totalBytes: null,
  percent: null,
  slowWarning: null
}
