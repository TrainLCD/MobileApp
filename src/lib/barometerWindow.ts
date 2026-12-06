// The replay selected a 15-second range and separate stability thresholds.
// Native barometer and DeviceMotion timestamps use the same boot-time clock.
const WINDOW_MS = 15_000;
const MAX_GAP_MS = 3_000;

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
};

export class BarometerWindow {
  private samples: Sample[] = [];

  add(timeMs: number, pressure: number) {
    const previous = this.samples.at(-1);
    if (
      !Number.isFinite(timeMs) ||
      timeMs < 0 ||
      !Number.isFinite(pressure) ||
      pressure <= 0
    ) {
      this.samples = [];
      return;
    }
    if (previous && timeMs <= previous.timeMs) return;
    if (previous && timeMs - previous.timeMs > MAX_GAP_MS) {
      this.samples = [];
    }
    const sample: Sample = { timeMs, pressure, rangeHpa: null, stable: null };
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
      timeMs - sample.timeMs > MAX_GAP_MS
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
