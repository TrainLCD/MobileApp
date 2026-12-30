import type { createStore } from 'jotai';
import type { ImuEvent, RideEstimator, RideTrial } from './imuParity';
import { durationStats } from './rideGuidance/measurements';
import { motionReceipt } from './rideGuidance/timing';

type Store = ReturnType<typeof createStore>;
const fields = new Set([
  'result',
  'decision',
  'timeMs',
  'lastMotionTimeMs',
  'restartLookbackMs',
  'accelerationStartMs',
  'vibrationStartMs',
  'guardedRestartStartMs',
  'baseline',
  'magnetic',
  'guardedRestart',
  'stopProbability',
  'magneticSd',
  'vetoEvidence',
  'assistedPhase',
  'pressureReleaseConfirmed',
  'tunnelStop',
  'recoveryStopCandidate',
  'comparisonChanged',
  'resumedUnassisted',
  'pressureAssistEnabled',
  'barometer',
  'status',
  'sampleSensorMs',
  'pressureHpa',
  'rangeHpa',
  'brakeReleaseConfirmed',
  'guardedMagneticVeto',
  'phase',
  'reason',
  'distanceM',
  'imuDistanceM',
  'speedMps',
  'imuSpeedMps',
  'sigmaM',
  'elapsedSeconds',
  'arrivalCandidate',
]);

class ImuWindow {
  durations: number[] = [];
  decisions = 0;
  latencies: number[] = [];
  estimates = 0;
  matches = 0;
  mismatches = 0;
  errors = 0;
  field: string | null = null;

  summary() {
    const { totalMs, p95Ms } = durationStats(this.durations);
    return {
      imuTrials: this.durations.length - this.estimates,
      imuEstimates: this.estimates,
      imuDecisions: this.decisions,
      imuTotalMs: totalMs,
      imuP95Ms: p95Ms,
      imuDecisionP95Ms:
        this.latencies.length === this.decisions
          ? durationStats(this.latencies).p95Ms
          : null,
      imuMatches: this.matches,
      imuMismatches: this.mismatches,
      imuBridgeErrors: this.errors,
      imuMismatchField: this.field,
    };
  }
}

// Look up the current window at delivery, not at session creation. A trial
// survives a change in consent or route and can be handed to another listener.
const windows = new WeakMap<Store, ImuWindow>();
// Native samples never cross the bridge for telemetry. Read the timings
// only at consent, controller or measurement boundaries.
type ReadTimes = (
  enabled: boolean
) => { durations: number[]; decisions: number[] } | null;
const nativeReaders = new WeakMap<Store, Set<(enabled: boolean) => void>>();
export function trackNativeImu(
  store: Store,
  read: ReadTimes,
  distance: boolean
) {
  const readers =
    nativeReaders.get(store) ?? new Set<(enabled: boolean) => void>();
  nativeReaders.set(store, readers);
  const drain = (enabled: boolean) => {
    const current = windows.get(store);
    try {
      const times = read(enabled);
      if (!times || !current) return;
      for (const ms of times.durations) current.durations.push(ms);
      if (distance) current.estimates += times.durations.length;
      else {
        current.decisions += times.decisions.length;
        for (const ms of times.decisions) current.latencies.push(ms);
      }
    } catch {
      if (current) current.errors++;
    }
  };
  readers.add(drain);
  drain(windows.has(store));
  return () => {
    readers.delete(drain);
    drain(false);
  };
}

export function startImuWindow(store: Store) {
  let window = new ImuWindow();
  for (const read of nativeReaders.get(store) ?? []) read(true);
  windows.set(store, window);
  return (continuing = false) => {
    // The native reader swaps buffers under the feed lock. Keep it enabled
    // across adjacent windows so samples cannot fall between stop and start.
    for (const read of nativeReaders.get(store) ?? []) read(continuing);
    const previous = window;
    if (continuing) {
      window = new ImuWindow();
      windows.set(store, window);
    } else windows.delete(store);
    return previous.summary();
  };
}

export function imuComparisonResult(
  store: Store | undefined,
  event: ImuEvent | null,
  result: 'match' | 'mismatch' | 'error',
  field?: string
) {
  const current = store && windows.get(store);
  if (!current) return;
  if (result === 'error') current.errors++;
  else if (result === 'mismatch') {
    current.mismatches++;
    current.field ??= field && fields.has(field) ? field : 'unknown';
  } else if (
    event?.kind === 'motion' ||
    event?.kind === 'deviceMotion' ||
    event?.kind === 'estimate'
  ) {
    current.matches++;
  }
}

export function timeTrial(store: Store | undefined, trial: RideTrial) {
  if (!store) return trial;
  const step = trial.step.bind(trial);
  trial.step = (...args) => {
    if (!windows.has(store)) return step(...args);
    const start = performance.now();
    const decision = step(...args);
    const end = performance.now();
    const current = windows.get(store);
    if (!current) return decision;
    current.durations.push(end - start);
    if (decision) {
      current.decisions++;
      const receipt = motionReceipt(store);
      if (receipt != null) current.latencies.push(end - receipt);
    }
    return decision;
  };
  return trial;
}

export function timeEstimator(
  store: Store | undefined,
  estimator: RideEstimator
) {
  if (!store) return estimator;
  const step = estimator.step.bind(estimator);
  estimator.step = (sample, at) => {
    if (!windows.has(store)) return step(sample, at);
    const start = performance.now();
    const estimate = step(sample, at);
    const current = windows.get(store);
    if (!current) return estimate;
    current.durations.push(performance.now() - start);
    current.estimates++;
    return estimate;
  };
  return estimator;
}
