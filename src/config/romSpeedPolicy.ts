export const ROM_SPEED_POLICY = Object.freeze({
  probeTargetBytes: 4 * 1024 * 1024,
  probeMinDurationMs: 3_000,
  probeMaxDurationMs: 8_000,
  probeConcurrency: 2,
  probeRetryCount: 1,
  probeRetryJitterMinMs: 50,
  probeRetryJitterMaxMs: 150,

  minimumObservedBytes: 16 * 1024 * 1024,
  slowRateBytesPerSecond: 2 * 1024 * 1024,
  slowWindowMs: 8_000,
  slowEtaMs: 45 * 60 * 1_000,
  warningCooldownMs: 60_000,
  recoveryRateBytesPerSecond: 2.5 * 1024 * 1024,
  recoveryEtaMs: 40 * 60 * 1_000
})
