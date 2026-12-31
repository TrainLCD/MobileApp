import type { DeviceMotionMeasurement } from 'expo-sensors';
import type { BarometerEvidence, TrialPressure } from './barometerWindow';
import type {
  Estimate,
  ImuShadowEstimator,
  Leg,
  MotionSample,
} from './imuShadow';
import type {
  ImuStopTrial,
  StopTrialLeg,
  StopTrialObservation,
} from './imuStopTrial';

type Segment = Pick<Leg, 'distanceM' | 'etaSeconds'>;
type Pressure =
  | { series: null }
  | {
      series: number;
      evidence: BarometerEvidence;
      recent: number | null;
      delivered: number | null;
    };

export type ImuState =
  | { trial: ReturnType<typeof ImuStopTrial.checkpoint> }
  | { estimator: ReturnType<typeof ImuShadowEstimator.checkpoint> };

export type ImuEvent =
  | { kind: 'restoreImu'; state: ImuState }
  | { kind: 'resetTrial' }
  | { kind: 'incompleteMotion'; timeMs: number | null }
  | { kind: 'moving'; timeMs: number; reportAccepted?: true }
  | { kind: 'stopped'; timeMs: number }
  | { kind: 'applied'; comparison?: { observedMs: number; acceptedMs: number } }
  | { kind: 'field'; timeMs: number; magnitude: number }
  | ((
      | { kind: 'motion'; sample: MotionSample; diagnostics?: boolean }
      | {
          kind: 'deviceMotion';
          data: DeviceMotionMeasurement;
          receivedAtMs?: number;
        }
    ) & {
      magnetic: boolean;
      leg?: Segment & {
        tracksDeparture: boolean;
        departureMs: number | null;
        midLegStartMs?: number;
      };
      pressure?: Pressure;
    })
  | { kind: 'leg'; leg: Segment; receivedAtMs?: number }
  | { kind: 'estimate'; sample: MotionSample; receivedAtMs?: number }
  | { kind: 'observe'; nowMs: number; periodic: boolean }
  | { kind: 'invalidate'; reason: string };

type TrialResult = {
  decision: StopTrialObservation | null;
  lastMotionTimeMs: number | null;
  restartLookbackMs: number;
};
type NativeUpdate = {
  decision: StopTrialObservation | null;
  arrivalCandidate: boolean;
  timeMs: number;
};
export type ImuResult = Estimate | TrialResult | NativeUpdate | boolean | null;
export type CompareImu = (event: ImuEvent, expected: ImuResult) => void;

export function eventTimeMs(event: ImuEvent): number | undefined {
  if ('sample' in event) return event.sample.timeMs;
  if ('timeMs' in event) return event.timeMs ?? undefined;
  if ('nowMs' in event) return event.nowMs;
  if (event.kind === 'deviceMotion' && event.data.acceleration)
    return event.data.acceleration.timestamp * 1000;
  return undefined;
}

// Keep the same absolute tolerances in mobile comparisons and offline replays.
// Decision times, optional flags, missing observations and phase order are exact.
const tolerance: Record<string, number> = {
  latitude: 1e-10,
  longitude: 1e-10,
  distanceM: 1e-6,
  imuDistanceM: 1e-6,
  speedMps: 1e-6,
  imuSpeedMps: 1e-6,
  sigmaM: 1e-6,
  magneticSd: 1e-6,
  stopProbability: 1e-12,
};
export function imuDifference(
  expected: unknown,
  actual: unknown,
  key = 'result',
  includePath = false
): string | null {
  if (expected === actual) return null;
  if (
    typeof expected === 'number' &&
    typeof actual === 'number' &&
    Math.abs(expected - actual) <= (tolerance[key] ?? 0)
  )
    return null;
  if (
    !expected ||
    !actual ||
    typeof expected !== 'object' ||
    typeof actual !== 'object'
  )
    return key;
  if (Array.isArray(expected) !== Array.isArray(actual)) return key;
  for (const field of new Set([
    ...Object.keys(expected),
    ...Object.keys(actual),
  ])) {
    const diff = imuDifference(
      Reflect.get(expected, field),
      Reflect.get(actual, field),
      includePath && Array.isArray(expected) ? '[]' : field,
      includePath
    );
    if (diff !== null) {
      // Build the path only on a mismatch. Other comparisons use the leaf key.
      if (!includePath || key === 'result') return diff;
      return diff.startsWith('[]') ? key + diff : `${key}.${diff}`;
    }
  }
  return null;
}

// Rust accepts an absent attitude, but requires all three angles when present.
export function rotationInput(r: MotionSample['rotation']) {
  if (r && ![r.alpha, r.beta, r.gamma].every(Number.isFinite)) return undefined;
  return r;
}

// JSON represents non-finite values as null. Preserve invalid-motion semantics
// without sending null coordinates to a typed native vector.
export function motionInput(sample: MotionSample): MotionSample {
  const a = sample.acceleration;
  const total = sample.accelerationIncludingGravity;
  if (![a?.x, a?.y, a?.z, total.x, total.y, total.z].every(Number.isFinite)) {
    return {
      timeMs: sample.timeMs,
      acceleration: null,
      accelerationIncludingGravity: { x: 0, y: 0, z: 0 },
      rotationDegPerSecond: null,
    };
  }
  const rotation = rotationInput(sample.rotation);
  return rotation === sample.rotation ? sample : { ...sample, rotation };
}

export const segment = ({ distanceM, etaSeconds }: Segment) => ({
  distanceM,
  etaSeconds,
});

export type RideEstimator = Pick<
  ImuShadowEstimator,
  | 'leg'
  | 'snapshot'
  | 'step'
  | 'invalidate'
  | 'snapshotForPeriodicObservation'
  | 'snapshotAtReceiptTime'
>;
export type RideTrial = Omit<ImuStopTrial, 'step'> & {
  step(
    ...args: [
      ...Parameters<ImuStopTrial['step']>,
      data?: DeviceMotionMeasurement,
    ]
  ): StopTrialObservation | null;
};

export function compareEstimator(
  estimator: ImuShadowEstimator,
  compare: CompareImu,
  receivedAtMs?: number,
  state?: ImuState
): RideEstimator {
  compare({ kind: 'leg', leg: segment(estimator.leg), receivedAtMs }, null);
  if (state) compare({ kind: 'restoreImu', state }, null);
  const check = (event: ImuEvent, value: Estimate) => {
    compare(event, value);
    return value;
  };
  return {
    leg: estimator.leg,
    snapshot: () => estimator.snapshot(),
    step: (sample, receivedAtMs) =>
      check(
        Number.isFinite(sample.timeMs)
          ? { kind: 'estimate', sample: motionInput(sample), receivedAtMs }
          : { kind: 'invalidate', reason: 'invalid-time' },
        estimator.step(sample, receivedAtMs)
      ),
    invalidate: (reason) =>
      check({ kind: 'invalidate', reason }, estimator.invalidate(reason)),
    snapshotAtReceiptTime: (nowMs) =>
      check(
        { kind: 'observe', nowMs, periodic: false },
        estimator.snapshotAtReceiptTime(nowMs)
      ),
    snapshotForPeriodicObservation: (nowMs) =>
      check(
        { kind: 'observe', nowMs, periodic: true },
        estimator.snapshotForPeriodicObservation(nowMs)
      ),
  };
}

// Pressure aggregation belongs to the shared OS sensor subscription. Give the
// classifier the exact evidence visible at this callback, including series breaks.
export function pressureReader(preserveSeries = false) {
  let last: number | undefined;
  let series = 0;
  return (
    window: TrialPressure | null | undefined,
    timeMs: number
  ): Pressure | undefined => {
    if (window === undefined) return undefined;
    if (window === null) return { series: null };
    if (last !== window.seriesId) {
      last = window.seriesId;
      series++;
    }
    return {
      series: preserveSeries ? window.seriesId : series,
      evidence: window.evidence(timeMs),
      recent: window.recentRangeHpa(timeMs),
      delivered: window.lastDeliveredRangeHpa(timeMs),
    };
  };
}
export function guidance(leg?: StopTrialLeg) {
  if (!leg) return undefined;
  const midLegStartMs = leg.getMidLegStartMs?.();
  return {
    ...segment(leg),
    ...(midLegStartMs != null && { midLegStartMs }),
    tracksDeparture: !!leg.getDepartureSensorMs,
    departureMs: leg.getDepartureSensorMs?.() ?? null,
  };
}

export function compareTrial(
  trial: ImuStopTrial,
  compare: CompareImu,
  state?: ImuState
): RideTrial {
  // A restored detector already knows the OS pressure series.
  const pressure = pressureReader(!!state);
  compare({ kind: 'resetTrial' }, null);
  if (state) compare({ kind: 'restoreImu', state }, null);
  return {
    get guidanceLeg() {
      return trial.guidanceLeg;
    },
    set guidanceLeg(value) {
      trial.guidanceLeg = value;
    },
    get lastMotionTimeMs() {
      return trial.lastMotionTimeMs;
    },
    get restartLookbackMs() {
      return trial.restartLookbackMs;
    },
    noteIncompleteMotion(timeMs) {
      trial.noteIncompleteMotion(timeMs);
      compare({ kind: 'incompleteMotion', timeMs }, null);
    },
    addField(timeMs, magnitude) {
      const accepted = trial.addField(timeMs, magnitude);
      if (Number.isFinite(timeMs) && Number.isFinite(magnitude))
        compare({ kind: 'field', timeMs, magnitude }, accepted);
      return accepted;
    },
    startFromMovingFix(timeMs) {
      const accepted = trial.startFromMovingFix(timeMs);
      compare({ kind: 'moving', timeMs, reportAccepted: true }, accepted);
      return accepted;
    },
    syncStopped(timeMs) {
      trial.syncStopped(timeMs);
      compare({ kind: 'stopped', timeMs }, null);
    },
    markArrivalApplied(comparison) {
      trial.markArrivalApplied(comparison);
      compare({ kind: 'applied', comparison }, null);
    },
    step(sample, magnetic, diagnose, window, data) {
      const decision = trial.step(sample, magnetic, diagnose, window);
      if (Number.isFinite(sample.timeMs)) {
        const context = {
          magnetic: magnetic ?? false,
          leg: guidance(trial.guidanceLeg),
          pressure: pressure(window, sample.timeMs),
        };
        const input = motionInput(sample);
        if (
          data &&
          input === sample &&
          Number.isFinite(input.rotationDegPerSecond)
        ) {
          // Guidance exercises independent native timestamp selection. The
          // distance estimator has a separate lifetime and comparison channel.
          compare(
            { kind: 'deviceMotion', data, ...context },
            decision
              ? { timeMs: sample.timeMs, decision, arrivalCandidate: false }
              : null
          );
        } else {
          compare(
            { kind: 'motion', sample: input, ...context },
            {
              decision,
              lastMotionTimeMs: trial.lastMotionTimeMs,
              restartLookbackMs: trial.restartLookbackMs,
            }
          );
        }
      }
      return decision;
    },
  };
}
