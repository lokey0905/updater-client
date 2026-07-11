export function parseBooleanFeatureFlag(value: unknown): boolean {
  return value === 'true'
}

export const featureFlags = Object.freeze({
  experimentalFlashing: parseBooleanFeatureFlag(import.meta.env.VITE_ENABLE_EXPERIMENTAL_FLASHING)
})
