import { describe, expect, it } from 'vitest'

import { ROM_SPEED_POLICY } from '@/config/romSpeedPolicy'

import { SlowThroughputMonitor } from '../SlowThroughputPolicy'

const slowSpeed = ROM_SPEED_POLICY.slowRateBytesPerSecond - 1
const slowEta = ROM_SPEED_POLICY.slowEtaMs / 1_000 + 1

function sample(now: number, speed = slowSpeed, eta = slowEta) {
  return {
    startedAt: 0,
    now,
    bytesReceived: ROM_SPEED_POLICY.minimumObservedBytes,
    speedBytesPerSecond: speed,
    etaSeconds: eta
  }
}

describe('SlowThroughputMonitor', () => {
  it('does not warn for a momentary low-speed sample', () => {
    const monitor = new SlowThroughputMonitor()
    expect(monitor.update(sample(ROM_SPEED_POLICY.slowWindowMs))).toBeNull()
    expect(monitor.update(sample(ROM_SPEED_POLICY.slowWindowMs * 2 - 1))).toBeNull()
  })

  it('warns only after the low-speed condition remains sustained', () => {
    const monitor = new SlowThroughputMonitor()
    monitor.update(sample(ROM_SPEED_POLICY.slowWindowMs))
    expect(monitor.update(sample(ROM_SPEED_POLICY.slowWindowMs * 2))).toMatchObject({
      speedBytesPerSecond: slowSpeed,
      etaSeconds: slowEta
    })
  })

  it('uses hysteresis and clears only after a meaningful recovery', () => {
    const monitor = new SlowThroughputMonitor()
    monitor.update(sample(8_000))
    const warning = monitor.update(sample(16_000))
    expect(warning).not.toBeNull()
    expect(
      monitor.update(sample(17_000, ROM_SPEED_POLICY.slowRateBytesPerSecond + 1, slowEta))
    ).toEqual(warning)
    expect(
      monitor.update(sample(18_000, ROM_SPEED_POLICY.recoveryRateBytesPerSecond, slowEta))
    ).toBeNull()
  })

  it('enforces notification cooldown after the user continues downloading', () => {
    const monitor = new SlowThroughputMonitor()
    monitor.update(sample(8_000))
    expect(monitor.update(sample(16_000))).not.toBeNull()
    monitor.acknowledge(16_000)
    monitor.update(sample(24_000))
    expect(monitor.update(sample(32_000))).toBeNull()
    monitor.update(sample(76_000))
    expect(monitor.update(sample(84_000))).not.toBeNull()
  })
})
