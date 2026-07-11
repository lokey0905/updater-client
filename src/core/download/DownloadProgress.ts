export type DownloadPhase =
  | 'idle'
  | 'choosing-destination'
  | 'downloading'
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
}

export const idleDownloadProgress: DownloadProgress = {
  phase: 'idle',
  bytesReceived: 0,
  totalBytes: null,
  percent: null
}
