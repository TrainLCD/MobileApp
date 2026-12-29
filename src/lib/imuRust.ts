import type { createStore } from 'jotai';
import * as comparison from './imuComparisonHarness';
import {
  captureLeg,
  capturePressure,
  followGuidance,
  liveTargets,
  nativeTargets,
  streamed,
} from './imuHandoff';
import { timeEstimator, timeTrial } from './imuMetrics';
import {
  guidance,
  type ImuEvent,
  motionInput,
  pressureReader,
  type RideEstimator,
  type RideTrial,
  segment,
} from './imuParity';
import {
  type Estimate,
  ImuShadowEstimator,
  type Leg,
  MAX_GAP_SECONDS,
} from './imuShadow';
import type {
  StopScoreDiagnostic,
  StopTrialObservation,
  StopTrialPhase,
} from './imuStopTrial';
import { openRideSession } from './rideSession';

type Store = ReturnType<typeof createStore>;

export function rideEstimator(
  leg: Leg,
  receivedAtMs?: number,
  store?: Store
): RideEstimator {
  const run = followGuidance<RideEstimator>(
    store,
    (mode, report) =>
      mode === 'rust'
        ? rustEstimator(leg, receivedAtMs)
        : mode === 'compare'
          ? comparison.rideEstimator(leg, receivedAtMs, report)
          : new ImuShadowEstimator(leg, receivedAtMs),
    (target, input) => {
      if (input.kind === 'estimate')
        target.step(input.sample, input.receivedAtMs);
      else if (input.kind === 'invalidate') target.invalidate(input.reason);
      else if (input.kind === 'observe') {
        if (input.periodic) target.snapshotForPeriodicObservation(input.nowMs);
        else target.snapshotAtReceiptTime(input.nowMs);
      }
    }
  );
  const update = (apply: (target: RideEstimator) => Estimate) =>
    run(apply, apply);
  const owner = timeEstimator(store, {
    leg,
    snapshot: () => run((target) => target.snapshot()),
    step: (sample, at) => update((target) => target.step(sample, at)),
    invalidate: (reason) => update((target) => target.invalidate(reason)),
    snapshotAtReceiptTime: (now) =>
      update((target) => target.snapshotAtReceiptTime(now)),
    snapshotForPeriodicObservation: (now) =>
      update((target) => target.snapshotForPeriodicObservation(now)),
  });
  liveTargets.set(owner, run.native);
  return owner;
}

function replayTrial(target: RideTrial, input: ImuEvent) {
  switch (input.kind) {
    case 'incompleteMotion':
      target.noteIncompleteMotion(input.timeMs);
      break;
    case 'applied':
      target.markArrivalApplied(input.comparison);
      break;
    case 'stopped':
      target.syncStopped(input.timeMs);
      break;
    case 'moving':
      target.startFromMovingFix(input.timeMs);
      break;
    case 'field':
      target.addField(input.timeMs, input.magnitude);
      break;
    case 'motion': {
      const { leg, pressure } = input;
      target.guidanceLeg = leg
        ? {
            ...segment(leg),
            getMidLegStartMs: () => leg.midLegStartMs ?? null,
            getDepartureSensorMs: leg.tracksDeparture
              ? () => leg.departureMs
              : undefined,
          }
        : undefined;
      target.step(
        input.sample,
        input.magnetic,
        undefined,
        !pressure
          ? undefined
          : pressure.series === null
            ? null
            : {
                seriesId: pressure.series,
                observeClock() {},
                evidence: () => pressure.evidence,
                recentRangeHpa: () => pressure.recent,
                lastDeliveredRangeHpa: () => pressure.delivered,
              }
      );
      break;
    }
  }
}

export function rideTrial(
  diagnose?: (entry: StopScoreDiagnostic) => void,
  store?: Store
): RideTrial {
  const run = followGuidance<RideTrial>(
    store,
    (mode, report) => {
      if (mode === 'rust') return rustTrial();
      const { ImuStopTrial } =
        require('./imuStopTrial') as typeof import('./imuStopTrial');
      const trial = new ImuStopTrial();
      return mode === 'compare' ? comparison.rideTrial(trial, report) : trial;
    },
    replayTrial
  );
  const update = <T>(apply: (target: RideTrial) => T) => run(apply, apply);
  const owner: RideTrial = timeTrial(store, {
    get lastMotionTimeMs() {
      return run((target) => target.lastMotionTimeMs);
    },
    get restartLookbackMs() {
      return run((target) => target.restartLookbackMs);
    },
    noteIncompleteMotion: (t) =>
      update((target) => target.noteIncompleteMotion(t)),
    addField: (t, magnitude) =>
      update((target) => target.addField(t, magnitude)),
    startFromMovingFix: (t) => update((target) => target.startFromMovingFix(t)),
    syncStopped: (t) => update((target) => target.syncStopped(t)),
    markArrivalApplied: (value) =>
      update((target) => target.markArrivalApplied(value)),
    step(sample, magnetic, diagnostic, window, data) {
      const leg = captureLeg(this.guidanceLeg);
      const pressure = capturePressure(window, sample.timeMs);
      return run(
        (target) => {
          target.guidanceLeg = this.guidanceLeg;
          return target.step(
            sample,
            magnetic,
            diagnostic ?? diagnose,
            window,
            data
          );
        },
        (target) => {
          target.guidanceLeg = leg;
          target.step(sample, magnetic, undefined, pressure);
        }
      );
    },
  });
  liveTargets.set(owner, run.native);
  return owner;
}

function rustEstimator(leg: Leg, receivedAtMs?: number): RideEstimator {
  const send = openRideSession();
  send({ kind: 'leg', leg: segment(leg), receivedAtMs });
  const target: RideEstimator = {
    leg,
    snapshot: () => send<Estimate>({ kind: 'snapshot' }),
    step: (sample, receivedAtMs) =>
      send<Estimate>(
        Number.isFinite(sample.timeMs)
          ? { kind: 'estimate', sample: motionInput(sample), receivedAtMs }
          : { kind: 'invalidate', reason: 'invalid-time' }
      ),
    invalidate: (reason) => send<Estimate>({ kind: 'invalidate', reason }),
    snapshotAtReceiptTime: (nowMs) =>
      send<Estimate>({ kind: 'observe', nowMs, periodic: false }),
    snapshotForPeriodicObservation: (nowMs) =>
      send<Estimate>({ kind: 'observe', nowMs, periodic: true }),
  };
  if (send.session) nativeTargets.set(target, send.session);
  return target;
}

function rustTrial(): RideTrial {
  const send = openRideSession();
  const pressure = pressureReader(true);
  const status = () =>
    send<{
      phase: StopTrialPhase;
      lastMotionTimeMs: number | null;
      aboveThresholdMs: number | null;
      restartLookbackMs: number;
    }>({ kind: 'trialStatus' });
  let calibrating = false;
  let last: number | null = null;
  let phase: StopTrialPhase = 'waiting';
  const target: RideTrial = {
    get lastMotionTimeMs() {
      return streamed.has(send.session) ? status().lastMotionTimeMs : last;
    },
    get restartLookbackMs() {
      return status().restartLookbackMs;
    },
    noteIncompleteMotion(timeMs) {
      if (last != null && (timeMs == null || timeMs > last))
        send({ kind: 'incompleteMotion', timeMs });
    },
    addField(timeMs, magnitude) {
      return (
        Number.isFinite(timeMs) &&
        Number.isFinite(magnitude) &&
        send<boolean>({ kind: 'field', timeMs, magnitude })
      );
    },
    startFromMovingFix(timeMs) {
      send({ kind: 'moving', timeMs });
    },
    syncStopped(timeMs) {
      send({ kind: 'stopped', timeMs });
      if (!streamed.has(send.session)) phase = status().phase;
    },
    markArrivalApplied(comparison) {
      send({ kind: 'applied', comparison });
      if (!streamed.has(send.session)) phase = status().phase;
    },
    step(sample, useMagnetic, diagnose, window) {
      const magnetic = useMagnetic ?? false;
      const sensorMs = sample.timeMs;
      if (!Number.isFinite(sensorMs) || (last != null && sensorMs <= last))
        return null;
      window?.observeClock(sensorMs);
      const previous = last;
      const {
        decision,
        lastMotionTimeMs,
        calibrating: current,
      } = send<{
        calibrating?: boolean;
        decision: StopTrialObservation | null;
        lastMotionTimeMs: number | null;
      }>({
        kind: 'motion',
        diagnostics: !!diagnose,
        sample: motionInput(sample),
        magnetic,
        leg: guidance(this.guidanceLeg),
        pressure: pressure(window, sensorMs),
      });
      // Complete all bridge reads before publishing diagnostics. If status
      // fails the TS retry must be the only source of callbacks.
      const changed = decision && phase !== decision.guardedRestart;
      const score = decision && (changed || decision.stopProbability != null);
      const aboveThresholdMs =
        diagnose && score ? status().aboveThresholdMs : null;
      if (current != null && calibrating !== current) {
        diagnose?.({
          kind: 'calibration',
          sensorMs,
          state: current
            ? 'started'
            : decision?.accelerationStartMs != null
              ? 'confirmed'
              : 'interrupted',
        });
        calibrating = current;
      }
      last = lastMotionTimeMs;
      if (last == null) {
        if (previous != null) {
          this.guidanceLeg?.onInvalidMotion?.();
          diagnose?.({ kind: 'window', sensorMs, reason: 'invalid' });
        }
        return null;
      }
      if (previous == null || sensorMs - previous > MAX_GAP_SECONDS * 1000)
        diagnose?.({
          kind: 'window',
          sensorMs,
          reason: previous == null ? 'start' : 'gap',
        });
      if (decision) {
        phase = decision.guardedRestart;
        if (score)
          diagnose?.({
            kind: decision.stopProbability != null ? 'score' : 'transition',
            sensorMs,
            phase,
            probability: decision.stopProbability,
            magneticGuidance: magnetic,
            magneticObserved: decision.magneticSd != null,
            magneticVeto: decision.guardedMagneticVeto ?? null,
            aboveThresholdMs,
          });
      }
      return decision;
    },
  };
  if (send.session) nativeTargets.set(target, send.session);
  return target;
}

if (__DEV__ && process.env.EXPO_PUBLIC_IMU_PROFILE === '1') {
  Object.assign(globalThis, {
    trainLCDImuProfile: (
      engine: 'rust' | 'typescript',
      meter?: import('./rideGuidance/measurements').EnergyMeter
    ) =>
      (
        require('./imuProfile') as typeof import('./imuProfile')
      ).profileLastRide(engine, meter),
  });
}
