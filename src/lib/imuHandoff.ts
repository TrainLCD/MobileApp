import type { createStore } from 'jotai';
import type { TrialPressure } from './barometerWindow';
import { imuComparisonResult } from './imuMetrics';
import type { ImuEvent } from './imuParity';
import type { StopTrialLeg } from './imuStopTrial';
import {
  buildGuidanceMode,
  type Mode,
  rideGuidanceAtom,
} from './rideGuidance/engine';
import { RideBridgeError } from './rideSession';

type Store = ReturnType<typeof createStore>;
export type Report = (
  event: ImuEvent | null,
  result: 'match' | 'mismatch' | 'error',
  field?: string
) => boolean;

// Keep inputs only for the lifetime of this trial or leg. A rolling 24 s
// window alone loses the confirmed departure and integrated distance. Never
// replay into the ride store, a diagnostic callback or the measurement window.
export function followGuidance<T>(
  store: Store | undefined,
  create: (mode: Mode, report: Report) => T
) {
  const engine = store?.get(rideGuidanceAtom);
  const selected = () => engine?.mode ?? buildGuidanceMode;
  const history: ((target: T) => void)[] = [];
  let mode = selected();
  let restoring = false;
  const report: Report = (event, result, field) => {
    if (restoring && result === 'match') return false;
    imuComparisonResult(store, event, result, field);
    if (result !== 'match' && engine?.mode === 'compare') {
      // The comparator has stopped and its live TS state remains current.
      // An immediate retry must open a fresh native session.
      mode = 'typescript';
      engine.rollbackImu(result === 'error' ? 'bridge_error' : 'mismatch');
    }
    return true;
  };
  function restore(next: Mode) {
    restoring = true;
    try {
      mode = next;
      const target = create(next, report);
      for (const replay of history) replay(target);
      return target;
    } finally {
      restoring = false;
    }
  }
  function fallback(error: unknown) {
    if (
      !engine ||
      engine.mode !== 'rust' ||
      !(error instanceof RideBridgeError)
    )
      throw error;
    imuComparisonResult(store, null, 'error');
    engine.rollbackImu('bridge_error');
    return restore('typescript');
  }
  let target: T;
  try {
    target = restore(mode);
  } catch (error) {
    target = fallback(error);
  }
  return function run<R>(
    apply: (target: T) => R,
    replay?: (target: T) => void
  ): R {
    let result: R;
    try {
      if (mode !== selected()) target = restore(selected());
      result = apply(target);
    } catch (error) {
      target = fallback(error);
      result = apply(target);
    }
    if (engine && replay) history.push(replay);
    return result;
  };
}

// Do not retain mutable sensor windows, the ride or its callbacks.
export function captureLeg(leg?: StopTrialLeg): StopTrialLeg | undefined {
  if (!leg) return;
  const { distanceM, etaSeconds, getDepartureSensorMs } = leg;
  const departure = getDepartureSensorMs?.() ?? null;
  return {
    distanceM,
    etaSeconds,
    getDepartureSensorMs: getDepartureSensorMs ? () => departure : undefined,
  };
}
export function capturePressure(
  window: TrialPressure | null | undefined,
  time: number
): TrialPressure | null | undefined {
  if (!window) return window;
  const evidence = window.evidence(time);
  const recent = window.recentRangeHpa(time);
  const delivered = window.lastDeliveredRangeHpa(time);
  return {
    seriesId: window.seriesId,
    observeClock() {},
    evidence: () => evidence,
    recentRangeHpa: () => recent,
    lastDeliveredRangeHpa: () => delivered,
  };
}
