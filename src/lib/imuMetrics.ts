import type { createStore } from 'jotai';
import { isDevApp } from '~/utils/isDevApp';
import type { ImuEvent, RideEstimator, RideTrial } from './imuParity';
import { durationStats } from './rideGuidance/measurements';
import { motionReceipt } from './rideGuidance/timing';

// Keep both instances on the same implementation across leg changes and
// recorder handoffs. The station publisher can change independently.
export function selectImuMode(value: string | undefined, development: boolean) {
  if (value === 'typescript' || value === 'rust') return value;
  if (development && (!value || value === 'compare')) return 'compare';
  return 'typescript';
}
export const imuMode = selectImuMode(
  process.env.EXPO_PUBLIC_IMU_ENGINE,
  isDevApp
);

type Store = ReturnType<typeof createStore>;
const fields = new Set([
  'result',
  'decision',
  'timeMs',
  'lastMotionTimeMs',
  'restartLookbackMs',
  'accelerationStartMs',
  'vibrationStartMs',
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
      imuMode,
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
export function startImuWindow(store: Store) {
  const window = new ImuWindow();
  windows.set(store, window);
  return () => {
    windows.delete(store);
    return window.summary();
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
    const current = windows.get(store);
    if (!current) return step(...args);
    const start = performance.now();
    const decision = step(...args);
    const end = performance.now();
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
    const current = windows.get(store);
    if (!current) return step(sample, at);
    const start = performance.now();
    const estimate = step(sample, at);
    current.durations.push(performance.now() - start);
    current.estimates++;
    return estimate;
  };
  return estimator;
}
