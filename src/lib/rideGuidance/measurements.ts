import { requireNativeModule } from 'expo';

// An instrumented build may supply a cumulative meter. A battery percentage
// is not a counter and cannot stand in for an app measurement.
export type EnergyReading = {
  value: number;
  unit: 'mWh' | 'mAh';
  scope: 'app' | 'device' | 'js_thread';
  method: 'measured' | 'estimated';
};
export type EnergyMeter = () => EnergyReading | null;

function readCounter(meter?: EnergyMeter) {
  try {
    const reading = meter?.();
    if (
      reading &&
      ['mWh', 'mAh'].includes(reading.unit) &&
      ['app', 'device', 'js_thread'].includes(reading.scope) &&
      ['measured', 'estimated'].includes(reading.method)
    )
      return {
        value: reading.value,
        unit: reading.unit,
        scope: reading.scope,
        method: reading.method,
      };
  } catch {
    // A disconnected meter must not interrupt guidance.
  }
  return null;
}

function cpuTimes() {
  try {
    const module = requireNativeModule<{ cpuTimes(): number[] }>('TrainLCDImu');
    const [process, js, thread] = module.cpuTimes();
    return { process, js, thread };
  } catch {
    return null;
  }
}

export function sample(meter?: EnergyMeter) {
  return {
    timestamp: Date.now(),
    clock: performance.now(),
    cpu: cpuTimes(),
    meter,
    energy: readCounter(meter),
  };
}

function delta(a?: number, b?: number) {
  return typeof a === 'number' &&
    typeof b === 'number' &&
    a >= 0 &&
    b >= a &&
    Number.isFinite(b)
    ? b - a
    : null;
}

export function interval(
  start: ReturnType<typeof sample>,
  end: ReturnType<typeof sample>
) {
  const a = start.energy;
  const b = end.energy;
  const energyValue =
    a &&
    b &&
    start.meter === end.meter &&
    a.unit === b.unit &&
    a.scope === b.scope &&
    a.method === b.method
      ? delta(a.value, b.value)
      : null;
  return {
    startedAtMs: start.timestamp,
    durationMs: end.clock - start.clock,
    processCpuMs: delta(start.cpu?.process, end.cpu?.process),
    jsCpuMs:
      start.cpu &&
      Number.isFinite(start.cpu.thread) &&
      start.cpu.thread === end.cpu?.thread
        ? delta(start.cpu.js, end.cpu.js)
        : null,
    energyValue,
    energyUnit: energyValue == null ? null : (b?.unit ?? null),
    energyScope: energyValue == null ? null : (b?.scope ?? null),
    energyMethod: energyValue == null ? null : (b?.method ?? null),
  };
}

export function processingTimes(
  durations: number[],
  queries: number,
  notices: number
) {
  return {
    events: durations.length,
    queries,
    notices,
    ...durationStats(durations),
  };
}

export function durationStats(durations: number[]) {
  const events = durations.length;
  const totalMs = durations.reduce((sum, ms) => sum + ms, 0);
  durations.sort((a, b) => a - b);
  return {
    totalMs,
    p95Ms: events ? durations[Math.ceil(events * 0.95) - 1] : null,
  };
}
