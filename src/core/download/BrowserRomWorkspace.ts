import { DownloadError } from './DownloadError'

import type { DownloadDestinationProvider, DownloadFileHandle } from './BrowserStreamDownloader'

export interface RomWorkspaceSnapshot {
  supported: boolean
  directoryName: string | null
}

export type RomWorkspaceFileHandle = DownloadFileHandle

export interface RomWorkspaceDirectoryHandle {
  readonly name: string
  getFileHandle(name: string, options: { create: boolean }): Promise<RomWorkspaceFileHandle>
}

export interface DirectoryPickerOptions {
  id: string
  mode: 'readwrite'
}

export type DirectoryPicker = (
  options: DirectoryPickerOptions
) => Promise<RomWorkspaceDirectoryHandle>

export interface RomWorkspaceService extends DownloadDestinationProvider {
  chooseDirectory(): Promise<RomWorkspaceSnapshot>
  getSnapshot(): RomWorkspaceSnapshot
}

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options: DirectoryPickerOptions) => Promise<RomWorkspaceDirectoryHandle>
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  )
}

function getDefaultDirectoryPicker(): DirectoryPicker | null {
  if (typeof window === 'undefined' || !window.isSecureContext) return null
  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker
  return picker ? picker.bind(window) : null
}

function assertSafeFilename(filename: string): void {
  if (
    !filename.endsWith('.tgz') ||
    filename === '.' ||
    filename === '..' ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('\0')
  ) {
    throw new DownloadError('write', 'ROM 檔名不安全，無法寫入工作目錄。')
  }
}

export class BrowserRomWorkspace implements RomWorkspaceService {
  private readonly picker: DirectoryPicker | null
  private directory: RomWorkspaceDirectoryHandle | null = null

  constructor(picker: DirectoryPicker | null = getDefaultDirectoryPicker()) {
    this.picker = picker
  }

  getSnapshot(): RomWorkspaceSnapshot {
    return {
      supported: this.picker !== null,
      directoryName: this.directory?.name ?? null
    }
  }

  async chooseDirectory(): Promise<RomWorkspaceSnapshot> {
    if (!this.picker) {
      throw new DownloadError(
        'unsupported',
        '此瀏覽器不支援 ROM 工作目錄，請改用 Chromium 系列瀏覽器或選擇本機 TGZ。'
      )
    }

    try {
      this.directory = await this.picker({ id: 'xiaomi-rom-workspace', mode: 'readwrite' })
      return this.getSnapshot()
    } catch (error: unknown) {
      if (isAbortError(error)) throw new DownloadError('cancelled', '已取消選擇 ROM 工作目錄。')
      throw new DownloadError('write', '無法取得 ROM 工作目錄的寫入權限。')
    }
  }

  ensureReady(): void {
    if (!this.directory) {
      throw new DownloadError('workspace-required', '請先選擇 ROM 工作目錄。')
    }
  }

  async createFile(filename: string): Promise<RomWorkspaceFileHandle> {
    this.ensureReady()
    assertSafeFilename(filename)
    return this.directory!.getFileHandle(filename, { create: true })
  }
}
