import { describe, expect, it, vi } from 'vitest'

import { BrowserRomWorkspace } from '../BrowserRomWorkspace'
import type {
  DirectoryPicker,
  RomWorkspaceDirectoryHandle,
  RomWorkspaceFileHandle
} from '../BrowserRomWorkspace'

function createWorkspace() {
  const fileHandle: RomWorkspaceFileHandle = {
    createWritable: vi.fn(),
    getFile: vi.fn()
  }
  const getFileHandle = vi.fn().mockResolvedValue(fileHandle)
  const directory: RomWorkspaceDirectoryHandle = {
    name: 'Xiaomi ROMs',
    getFileHandle
  }
  const picker: DirectoryPicker = vi.fn().mockResolvedValue(directory)
  return { fileHandle, directory, getFileHandle, picker }
}

describe('BrowserRomWorkspace', () => {
  it('selects one directory and reuses it for later ROM files', async () => {
    const fixture = createWorkspace()
    const workspace = new BrowserRomWorkspace(fixture.picker)

    await expect(workspace.chooseDirectory()).resolves.toEqual({
      supported: true,
      directoryName: 'Xiaomi ROMs'
    })
    await workspace.createFile('sea_images.tgz')
    await workspace.createFile('umi_images.tgz')

    expect(fixture.picker).toHaveBeenCalledOnce()
    expect(fixture.getFileHandle).toHaveBeenNthCalledWith(1, 'sea_images.tgz', {
      create: true
    })
    expect(fixture.getFileHandle).toHaveBeenNthCalledWith(2, 'umi_images.tgz', {
      create: true
    })
  })

  it('rejects unsafe filenames before accessing the directory', async () => {
    const fixture = createWorkspace()
    const workspace = new BrowserRomWorkspace(fixture.picker)
    await workspace.chooseDirectory()

    await expect(workspace.createFile('../boot.img')).rejects.toMatchObject({ code: 'write' })
    expect(fixture.getFileHandle).not.toHaveBeenCalled()
  })

  it('classifies a cancelled directory chooser separately', async () => {
    const picker: DirectoryPicker = vi
      .fn()
      .mockRejectedValue(new DOMException('cancelled', 'AbortError'))
    const workspace = new BrowserRomWorkspace(picker)

    await expect(workspace.chooseDirectory()).rejects.toMatchObject({
      code: 'cancelled',
      message: '已取消選擇 ROM 工作目錄。'
    })
  })
})
