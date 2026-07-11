export interface XiaomiFirmwareUpdaterSourceConfig {
  owner: string
  repository: string
  ref: string
  rawBaseUrl: string
}

export const defaultXfuSourceConfig: XiaomiFirmwareUpdaterSourceConfig = {
  owner: 'XiaomiFirmwareUpdater',
  repository: 'xmfirmwareupdater.github.io',
  ref: 'master',
  rawBaseUrl: 'https://raw.githubusercontent.com'
}

export function getXfuSourceConfig(): XiaomiFirmwareUpdaterSourceConfig {
  return {
    owner: import.meta.env.VITE_XFU_REPO_OWNER || defaultXfuSourceConfig.owner,
    repository: import.meta.env.VITE_XFU_REPO_NAME || defaultXfuSourceConfig.repository,
    ref: import.meta.env.VITE_XFU_REPO_REF || defaultXfuSourceConfig.ref,
    rawBaseUrl: (
      import.meta.env.VITE_XFU_RAW_BASE_URL || defaultXfuSourceConfig.rawBaseUrl
    ).replace(/\/+$/, '')
  }
}
