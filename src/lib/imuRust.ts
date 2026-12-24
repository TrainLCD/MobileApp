import {
  guidance,
  motionInput,
  pressureReader,
  type RideEstimator,
  type RideTrial,
  segment,
} from './imuParity';
import { type Estimate, type Leg, MAX_GAP_SECONDS } from './imuShadow';
import type {
  StopScoreDiagnostic,
  StopTrialObservation,
  StopTrialPhase,
} from './imuStopTrial';
import { openRideSession } from './rideSession';

export function rideEstimator(leg: Leg, receivedAtMs?: number): RideEstimator {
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

export function rideTrial(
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
    trainLCDImuProfile: (engine: 'rust' | 'typescript') =>
      (
        require('./imuProfile') as typeof import('./imuProfile')
      ).profileLastRide(engine),
  });
}
