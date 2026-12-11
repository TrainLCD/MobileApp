// The replay selected a 15-second range and separate stability thresholds.
// Native barometer and DeviceMotion timestamps use the same boot-time clock,
// though iOS CMAltimeter timestamps trail CMDeviceMotion by ~2.7 s on delivery.
const WINDOW_MS = 15_000;
const MAX_GAP_MS = 3_000;
const MAX_DELIVERY_LAG_MS = 3_000;

export type BarometerEvidence = {
  status: 'MISSING' | 'WARMING' | 'STALE' | 'VARIABLE' | 'STABLE';
  sampleSensorMs: number | null;
  pressureHpa: number | null;
  rangeHpa: number | null;
};

function missingBarometerEvidence(): BarometerEvidence {
  return {
    status: 'MISSING',
    sampleSensorMs: null,
    pressureHpa: null,
    rangeHpa: null,
  };
}

type Sample = {
  timeMs: number;
  pressure: number;
  rangeHpa: number | null;
  stable: boolean | null;
  deliveryLagMs: number;
};

export class BarometerWindow {
  private samples: Sample[] = [];
  private lastClockMs: number | null = null;
  private lastSampleClockMs: number | null = null;

  observeClock(timeMs: number) {
    if (
      Number.isFinite(timeMs) &&
      (this.lastClockMs == null || timeMs > this.lastClockMs)
    ) {
      this.lastClockMs = timeMs;
    }
  }

  add(timeMs: number, pressure: number) {
    const previous = this.samples.at(-1);
    if (
      !Number.isFinite(timeMs) ||
      timeMs < 0 ||
      !Number.isFinite(pressure) ||
      pressure <= 0
    ) {
      this.samples = [];
      this.lastSampleClockMs = null;
      return;
    }
    if (previous && timeMs <= previous.timeMs) return;
    if (previous && timeMs - previous.timeMs > MAX_GAP_MS) {
      this.samples = [];
      this.lastSampleClockMs = null;
    }
    // Only treat a positive clock offset as hardware filter lag (e.g. iOS
    // CMAltimeter) when motion samples keep arriving between barometer ticks.
    const interleaved =
      this.lastClockMs != null &&
      this.lastSampleClockMs != null &&
      this.lastClockMs > this.lastSampleClockMs;
    const rawLagMs =
      interleaved && this.lastClockMs != null ? this.lastClockMs - timeMs : 0;
    const deliveryLagMs =
      rawLagMs > 0 && rawLagMs <= MAX_DELIVERY_LAG_MS ? rawLagMs : 0;
    this.lastSampleClockMs = this.lastClockMs;
    const sample: Sample = {
      timeMs,
      pressure,
      rangeHpa: null,
      stable: null,
      deliveryLagMs,
    };
    this.samples.push(sample);
    while (
      this.samples.length > 1 &&
      this.samples[1].timeMs <= timeMs - WINDOW_MS
    ) {
      this.samples.shift();
    }
    if (timeMs - this.samples[0].timeMs < WINDOW_MS) return;
    // The oldest sample establishes coverage and may predate the range itself.
    const pressures = this.samples
      .filter((sample) => sample.timeMs >= timeMs - WINDOW_MS)
      .map((sample) => sample.pressure);
    sample.rangeHpa = Math.max(...pressures) - Math.min(...pressures);
    sample.stable = sample.rangeHpa <= (previous?.stable ? 0.144 : 0.08);
  }

  evidence(timeMs: number): BarometerEvidence {
    const sample = this.samples.findLast((s) => s.timeMs <= timeMs);
    if (!sample) return missingBarometerEvidence();
    const status =
      timeMs - sample.timeMs > MAX_GAP_MS + sample.deliveryLagMs
        ? 'STALE'
        : sample.stable == null
          ? 'WARMING'
          : sample.stable
            ? 'STABLE'
            : 'VARIABLE';
    return {
      status,
      sampleSensorMs: sample.timeMs,
      pressureHpa: sample.pressure,
      rangeHpa: sample.rangeHpa,
    };
  }
}
