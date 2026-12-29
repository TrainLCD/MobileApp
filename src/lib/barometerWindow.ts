// The replay selected a 15-second range and separate stability thresholds.
// Native barometer and DeviceMotion timestamps use the same boot-time clock,
// though iOS CMAltimeter timestamps trail CMDeviceMotion by ~2.7 s on delivery.
const WINDOW_MS = 15_000;
const MAX_GAP_MS = 3_000;
const MAX_DELIVERY_LAG_MS = 3_000;
// Ride pressure is requested at 1 Hz. Allow jitter between readings, but
// require the latest one within a nominal sample interval of the motion score.
const RECENT_WINDOW_MS = 3_000;
const RECENT_MAX_GAP_MS = 1_500;
const RECENT_MAX_AGE_MS = 1_000;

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

export type TrialPressure = Pick<
  BarometerWindow,
  | 'seriesId'
  | 'observeClock'
  | 'evidence'
  | 'recentRangeHpa'
  | 'lastDeliveredRangeHpa'
>;

let nextSeries = 0;
export class BarometerWindow {
  private samples: Sample[] = [];
  private observer?: { clock: () => number | null; changed: () => void };

  // The native ride reads the same series as the recorder. Preserve delivery
  // lag and hysteresis when the sensor clock advances without a JS decision.
  follow(observer: { clock: () => number | null; changed: () => void }) {
    this.observer = observer;
    return () => {
      if (this.observer === observer) this.observer = undefined;
    };
  }
  readings() {
    return this.samples.map((sample) => ({
      ...sample,
      recent: this.recentRangeHpa(sample.timeMs),
    }));
  }
  private series = ++nextSeries;
  private lastClockMs: number | null = null;
  private lastSampleClockMs: number | null = null;

  // The rolling window can refill during a motion gap, so a consumer
  // may never see WARMING after pressure readings were interrupted.
  get seriesId() {
    return this.series;
  }

  private resetSamples() {
    this.samples = [];
    this.series = ++nextSeries;
    this.lastSampleClockMs = null;
  }

  observeClock(timeMs: number) {
    if (
      Number.isFinite(timeMs) &&
      (this.lastClockMs == null || timeMs > this.lastClockMs)
    ) {
      this.lastClockMs = timeMs;
    }
  }

  add(timeMs: number, pressure: number) {
    const clock = this.observer?.clock();
    if (clock != null) this.observeClock(clock);
    this.append(timeMs, pressure);
    this.observer?.changed();
  }

  private append(timeMs: number, pressure: number) {
    const previous = this.samples.at(-1);
    if (
      !Number.isFinite(timeMs) ||
      timeMs < 0 ||
      !Number.isFinite(pressure) ||
      pressure <= 0
    ) {
      this.resetSamples();
      return;
    }
    if (previous && timeMs <= previous.timeMs) return;
    if (previous && timeMs - previous.timeMs > MAX_GAP_MS) {
      this.resetSamples();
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

  // For a past stop, a late brake release, or corroborating phone handling.
  // Before ETA, handling also requires a falling 15 s range and both motion
  // models. For early short-window stops without that trend use recentRangeHpa(t).
  lastDeliveredRangeHpa(timeMs: number): number | null {
    const latest = this.samples.at(-1);
    if (!latest) return null;
    const age = timeMs - (latest.timeMs + latest.deliveryLagMs);
    if (!(age >= 0 && age <= RECENT_MAX_GAP_MS)) return null;
    return this.recentRangeHpa(latest.timeMs);
  }

  recentRangeHpa(timeMs: number): number | null {
    const latestIndex = this.samples.findLastIndex((s) => s.timeMs <= timeMs);
    const latest = this.samples[latestIndex];
    if (!latest || timeMs - latest.timeMs > RECENT_MAX_AGE_MS) return null;

    const startMs = latest.timeMs - RECENT_WINDOW_MS;
    let min = latest.pressure;
    let max = latest.pressure;
    for (let i = latestIndex - 1; i >= 0; i--) {
      const sample = this.samples[i];
      if (this.samples[i + 1].timeMs - sample.timeMs > RECENT_MAX_GAP_MS)
        return null;
      // An older reading can establish coverage without entering the range.
      if (sample.timeMs >= startMs) {
        min = Math.min(min, sample.pressure);
        max = Math.max(max, sample.pressure);
      }
      if (sample.timeMs <= startMs)
        return latestIndex - i >= 3 ? max - min : null;
    }
    return null;
  }
}
