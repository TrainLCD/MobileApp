// The replay selected a 15-second range and separate stop/release thresholds.
// Native barometer and DeviceMotion timestamps use the same boot-time clock.
const WINDOW_MS = 15_000;
const MAX_GAP_MS = 3_000;

export class BarometerStop {
  private samples: { timeMs: number; pressure: number }[] = [];
  private stopped: boolean | null = null;

  add(timeMs: number, pressure: number) {
    const previous = this.samples.at(-1);
    if (
      !Number.isFinite(timeMs) ||
      !Number.isFinite(pressure) ||
      pressure <= 0
    ) {
      this.samples = [];
      this.stopped = null;
      return;
    }
    if (previous && timeMs <= previous.timeMs) return;
    if (previous && timeMs - previous.timeMs > MAX_GAP_MS) {
      this.samples = [];
      this.stopped = null;
    }
    this.samples.push({ timeMs, pressure });
    while (
      this.samples.length > 1 &&
      this.samples[1].timeMs <= timeMs - WINDOW_MS
    ) {
      this.samples.shift();
    }
    if (timeMs - this.samples[0].timeMs < WINDOW_MS) return;
    const pressures = this.samples.map((sample) => sample.pressure);
    this.stopped =
      Math.max(...pressures) - Math.min(...pressures) <=
      (this.stopped ? 0.144 : 0.08);
  }

  indicatesMotion(timeMs: number) {
    const last = this.samples.at(-1);
    return (
      !!last &&
      this.stopped === false &&
      timeMs >= last.timeMs &&
      timeMs - last.timeMs <= MAX_GAP_MS
    );
  }
}
