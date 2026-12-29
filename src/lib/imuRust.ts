import type { createStore } from 'jotai';
import * as comparison from './imuComparisonHarness';
import { imuMode, timeEstimator, timeTrial } from './imuMetrics';
import {
  guidance,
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
  const estimator =
    imuMode === 'rust'
      ? rustEstimator(leg, receivedAtMs)
      : imuMode === 'compare'
        ? comparison.rideEstimator(leg, receivedAtMs, store)
        : new ImuShadowEstimator(leg, receivedAtMs);
  return timeEstimator(store, estimator);
}

export function rideTrial(
  diagnose?: (entry: StopScoreDiagnostic) => void,
  store?: Store
): RideTrial {
  if (imuMode === 'rust') return timeTrial(store, rustTrial(diagnose));
  // Keep the reference model lazy for Rust-only rides.
  const { ImuStopTrial } =
    require('./imuStopTrial') as typeof import('./imuStopTrial');
  const trial = new ImuStopTrial(diagnose);
  return timeTrial(
    store,
    imuMode === 'compare' ? comparison.rideTrial(trial, store) : trial
  );
}

function rustEstimator(leg: Leg, receivedAtMs?: number): RideEstimator {
  const send = openRideSession();
  send({ kind: 'leg', leg: segment(leg), receivedAtMs });
  return {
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
}

function rustTrial(
  defaultDiagnostic?: (entry: StopScoreDiagnostic) => void
): RideTrial {
  const send = openRideSession();
  const pressure = pressureReader();
  const status = () =>
    send<{
      phase: StopTrialPhase;
      aboveThresholdMs: number | null;
      restartLookbackMs: number;
    }>({ kind: 'trialStatus' });
  let calibrating = false;
  let last: number | null = null;
  let phase: StopTrialPhase = 'waiting';
  return {
    get lastMotionTimeMs() {
      return last;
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
      phase = status().phase;
    },
    markArrivalApplied(comparison) {
      send({ kind: 'applied', comparison });
      phase = status().phase;
    },
    step(sample, useMagnetic, diagnostic, window) {
      const magnetic = useMagnetic ?? false;
      const diagnose = diagnostic ?? defaultDiagnostic;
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
        const changed = phase !== decision.guardedRestart;
        phase = decision.guardedRestart;
        if (changed || decision.stopProbability != null)
          diagnose?.({
            kind: decision.stopProbability != null ? 'score' : 'transition',
            sensorMs,
            phase,
            probability: decision.stopProbability,
            magneticGuidance: magnetic,
            magneticObserved: decision.magneticSd != null,
            magneticVeto: decision.guardedMagneticVeto ?? null,
            aboveThresholdMs: status().aboveThresholdMs,
          });
      }
      return decision;
    },
  };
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
