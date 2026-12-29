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
import { type NativeSession, RideBridgeError } from './rideSession';

type Store = ReturnType<typeof createStore>;
export type Report = (
  event: ImuEvent | null,
  result: 'match' | 'mismatch' | 'error',
  field?: string
) => boolean;

// Keep inputs only for the lifetime of this trial or leg. A rolling 24 s
// window alone loses the confirmed departure and integrated distance. Never
// replay into the ride store, a diagnostic callback or the measurement window.
export function liveCommand<R>(session: NativeSession, input: object): R {
  try {
    const output = session.send(JSON.stringify({ kind: 'live', input }));
    if (output != null) return JSON.parse(output);
  } catch {
    // The original exception can contain sensor readings.
  }
  throw new RideBridgeError('Native IMU command failed');
}

export const nativeTargets = new WeakMap<object, NativeSession>();
export const liveTargets = new WeakMap<
  object,
  () => NativeSession | undefined
>();
export const streamed = new WeakSet<NativeSession>();

export function followGuidance<T extends object>(
  store: Store | undefined,
  create: (mode: Mode, report: Report) => T,
  replayInput: (target: T, input: ImuEvent) => void
) {
  const engine = store?.get(rideGuidanceAtom);
  const selected = () => engine?.mode ?? buildGuidanceMode;
  const history: ((target: T) => void)[] = [];
  let mode = selected();
  let restoring = false;
  let native: NativeSession | undefined;
  const controls: { at: number; apply: (target: T) => void }[] = [];
  // The journal stays in Rust throughout normal guidance, even on a leg
  // change. Only a publisher handoff needs the inputs on the JS side.
  function transfer() {
    if (!native) return;
    const [offset, records] = liveCommand<[number, ImuEvent[]]>(native, {
      op: 'take',
    });
    native = undefined;
    const reset = records[0]?.kind === 'resetTrial';
    if (reset) history.length = 0;
    // A control exactly at the discarded prefix belongs to the old trial.
    const ordered = controls.splice(0).filter((c) => !reset || c.at > offset);
    history.push((target) => {
      let next = 0;
      for (let i = 0; i <= records.length; i++) {
        while (next < ordered.length && ordered[next].at <= i + offset)
          ordered[next++].apply(target);
        if (i < records.length) replayInput(target, records[i]);
      }
    });
  }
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
      transfer();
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
  function run<R>(apply: (target: T) => R, replay?: (target: T) => void): R {
    let result: R;
    try {
      if (mode !== selected()) target = restore(selected());
      result = apply(target);
      if (engine && replay && native) {
        controls.push({
          at: liveCommand<number>(native, { op: 'cursor' }),
          apply: replay,
        });
        return result;
      }
    } catch (error) {
      target = fallback(error);
      result = apply(target);
    }
    if (engine && replay) history.push(replay);
    return result;
  }
  return Object.assign(run, {
    native: () =>
      run((target) => {
        native = nativeTargets.get(target);
        if (native) streamed.add(native);
        return native;
      }),
  });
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
