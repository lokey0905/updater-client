export function parseBooleanFeatureFlag(value: unknown): boolean {
  return value === 'true'
}

export const featureFlags = Object.freeze({
  experimentalFlashing: parseBooleanFeatureFlag(import.meta.env.VITE_ENABLE_EXPERIMENTAL_FLASHING),
  fastbootDiagnostics: parseBooleanFeatureFlag(import.meta.env.VITE_ENABLE_FASTBOOT_DIAGNOSTICS),
  allowUnverifiedRomOverride: parseBooleanFeatureFlag(
    import.meta.env.VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE
  ),
  miflashCompatibility: parseBooleanFeatureFlag(import.meta.env.VITE_ENABLE_MIFLASH_COMPATIBILITY),
  physicalFastbootFlashing: parseBooleanFeatureFlag(
    import.meta.env.VITE_ENABLE_PHYSICAL_FASTBOOT_FLASHING
  ),
  destructiveFastbootOperations: parseBooleanFeatureFlag(
    import.meta.env.VITE_ENABLE_DESTRUCTIVE_FASTBOOT_OPERATIONS
  ),
  bootloaderStateChanges: parseBooleanFeatureFlag(
    import.meta.env.VITE_ENABLE_BOOTLOADER_STATE_CHANGES
  ),
  fastbootModeTransitions: parseBooleanFeatureFlag(
    import.meta.env.VITE_ENABLE_FASTBOOT_MODE_TRANSITIONS
  )
})
