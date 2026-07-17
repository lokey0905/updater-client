import { ROM_SPEED_POLICY } from '@/config/romSpeedPolicy'

export interface SlowThroughputSample {
  startedAt: number
  now: number
  bytesReceived: number
  speedBytesPerSecond: number | null
  etaSeconds: number | null
}

export interface SlowThroughputWarning {
  id: number
  detectedAt: number
  speedBytesPerSecond: number
  etaSeconds: number
}

export class SlowThroughputMonitor {
  private slowSince: number | null = null
  private activeWarning: SlowThroughputWarning | null = null
  private lastNotificationAt: number | null = null
  private sequence = 0

  update(sample: SlowThroughputSample): SlowThroughputWarning | null {
    const speed = sample.speedBytesPerSecond
    const etaSeconds = sample.etaSeconds
    const observationReady =
      sample.bytesReceived >= ROM_SPEED_POLICY.minimumObservedBytes &&
      sample.now - sample.startedAt >= ROM_SPEED_POLICY.slowWindowMs &&
      speed !== null &&
      etaSeconds !== null
    const slow =
      observationReady &&
      speed < ROM_SPEED_POLICY.slowRateBytesPerSecond &&
      etaSeconds * 1_000 > ROM_SPEED_POLICY.slowEtaMs
    const recovered =
      speed !== null &&
      etaSeconds !== null &&
      (speed >= ROM_SPEED_POLICY.recoveryRateBytesPerSecond ||
        etaSeconds * 1_000 <= ROM_SPEED_POLICY.recoveryEtaMs)

    if (!slow) {
      if (!this.activeWarning || recovered) {
        this.slowSince = null
        this.activeWarning = null
      }
      return this.activeWarning
    }

    this.slowSince ??= sample.now
    if (sample.now - this.slowSince < ROM_SPEED_POLICY.slowWindowMs) {
      return this.activeWarning
    }
    const cooldownPassed =
      this.lastNotificationAt === null ||
      sample.now - this.lastNotificationAt >= ROM_SPEED_POLICY.warningCooldownMs
    if (!this.activeWarning && cooldownPassed) {
      this.sequence += 1
      this.lastNotificationAt = sample.now
      this.activeWarning = {
        id: this.sequence,
        detectedAt: sample.now,
        speedBytesPerSecond: speed,
        etaSeconds
      }
    }
    return this.activeWarning
  }

  acknowledge(now: number): void {
    this.lastNotificationAt = now
    this.activeWarning = null
    this.slowSince = null
  }
}
