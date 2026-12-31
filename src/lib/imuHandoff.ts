import { requireOptionalNativeModule } from 'expo';
import type { createStore } from 'jotai';
import type { TrialPressure } from './barometerWindow';
import { imuComparisonResult } from './imuMetrics';
import type { ImuEvent, ImuState } from './imuParity';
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

export function liveCommand<R>(session: NativeSession, input: object): R {
  try {
    const output = session.send(JSON.stringify({ kind: 'live', input }));
    if (output != null) return JSON.parse(output);
  } catch {
    // The original exception can contain sensor readings.
  }
  throw new RideBridgeError('Native IMU command failed');
}

// Bound the JS replay tail even if the sensor clock stops. At 10 Hz with
// motion and field events this amortizes one snapshot over about 13 s.
const REPLAY_BATCH = 256;
export const checkpointReaders = new WeakMap<object, () => ImuState>();
export const nativeTargets = new WeakMap<object, NativeSession>();
export const liveTargets = new WeakMap<
  object,
  {
    (): NativeSession | undefined;
    rebuild(raw?: boolean): void;
    detach(): void;
  }
>();
// A failed synchronous read must stop the live producer before its journal
// can be taken. Rebinding alone would refresh the same broken subscription.
export const streamFailures = new WeakMap<NativeSession, () => void>();
export const streamed = new WeakSet<NativeSession>();

export function followGuidance<T extends object>(
  store: Store | undefined,
  owner: 'trial' | 'estimator',
  create: (mode: Mode, report: Report, state?: ImuState) => T,
  replayInput: (target: T, input: ImuEvent) => void
) {
  const engine = store?.get(rideGuidanceAtom);
  const selected = () => engine?.mode ?? buildGuidanceMode;
  const history: ((target: T) => void)[] = [];
  let mode = selected();
  let restoring = false;
  let retryingPacket = false;
  let native: NativeSession | undefined;
  // Keep a detached checkpoint. Restoring TS may mutate the frame arrays
  // again, so each retry must receive its own copy.
  let checkpoint: string | undefined;
  function save(state: ImuState) {
    const valid =
      state &&
      typeof state === 'object' &&
      (owner === 'trial'
        ? 'trial' in state &&
          Array.isArray(state.trial?.frames) &&
          Array.isArray(state.trial.field?.samples) &&
          Array.isArray(state.trial.field?.scores) &&
          state.trial.guarded?.base?.detector &&
          state.trial.baseline?.detector &&
          state.trial.magnetic?.detector &&
          state.trial.tunnel
        : 'estimator' in state &&
          state.estimator?.leg &&
          Number.isFinite(state.estimator.x) &&
          Number.isFinite(state.estimator.imu_x) &&
          state.estimator.phase);
    if (!valid) throw new RideBridgeError('Missing IMU state');
    checkpoint = JSON.stringify(state);
    history.length = 0;
  }
  function compact(target: T) {
    try {
      if (
        !requireOptionalNativeModule<{ imuCheckpoint?: boolean }>('TrainLCDImu')
          ?.imuCheckpoint
      )
        return;
      const session = nativeTargets.get(target);
      const state = session
        ? liveCommand<ImuState>(session, { op: 'checkpoint' })
        : checkpointReaders.get(target)?.();
      if (state) save(state);
    } catch {
      // A failed read must never repeat a published decision. Keep the
      // previous state and tail until the next successful snapshot.
    }
  }
  // Older binaries still return an ordered journal. A new live session
  // contains the prefix too, including the inputs before the subscription.
  function transfer() {
    if (!native) return;
    const journal = liveCommand<[number, ImuEvent[]] | ImuState>(native, {
      op: 'take',
    });
    if (!Array.isArray(journal)) {
      save(journal);
      native = undefined;
      return;
    }
    if (!Array.isArray(journal[1]))
      throw new RideBridgeError('Missing native IMU history');
    const [, records] = journal;
    native = undefined;
    if (records[0]?.kind === 'resetTrial') {
      checkpoint = undefined;
      history.length = 0;
    }
    history.push((target) => {
      for (const input of records) replayInput(target, input);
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
      try {
        transfer();
      } catch (error) {
        // A lost take response (destructive on older binaries) leaves
        // no reliable state from which to continue the leg. Also handle
        // manual switches, where the engine has already left Rust.
        native = undefined;
        checkpoint = undefined;
        history.length = 0;
        if (owner === 'estimator') {
          history.push((target) =>
            replayInput(target, { kind: 'invalidate', reason: 'sample-gap' })
          );
        }
        if (next === 'rust') throw error;
        imuComparisonResult(store, null, 'error');
      }
      mode = next;
      retryingPacket = false;
      const target = create(
        next,
        report,
        checkpoint ? JSON.parse(checkpoint) : undefined
      );
      for (const replay of history) replay(target);
      return target;
    } finally {
      restoring = false;
    }
  }
  let target: T | undefined;
  // A failed live control may have been applied before the response was
  // lost. Only retry JS-owned inputs from the last acknowledged state.
  function recover<R>(error: unknown, apply: (target: T) => R): R | undefined {
    if (
      !engine ||
      engine.mode !== 'rust' ||
      !(error instanceof RideBridgeError)
    )
      throw error;
    const stop = native && streamFailures.get(native);
    if (stop) {
      stop();
      return undefined;
    }
    imuComparisonResult(store, null, 'error');
    if (!native && !retryingPacket) {
      try {
        const result = engine.measureRecovery('imu', () => {
          target = restore('rust');
          return apply(target);
        });
        engine.recordImuRecovery();
        return result;
      } catch (retryError) {
        if (!(retryError instanceof RideBridgeError)) throw retryError;
      }
    }
    // Never replay an unconfirmed sample. Rebuild from the last acknowledged
    // checkpoint and tail on the next input, not on a diagnostic getter.
    target = undefined;
    if (native) engine.rollbackImu('bridge_error');
    else engine.recordImuRecovery();
    return undefined;
  }
  try {
    target = restore(mode);
  } catch (error) {
    target = recover(error, (restored) => restored);
  }
  function run<R>(
    apply: (target: T) => R,
    replay?: (target: T) => void
  ): R | undefined {
    if (!target && !replay && !native) return undefined;
    let result: R | undefined;
    try {
      if (!target || mode !== selected()) target = restore(selected());
      result = apply(target);
    } catch (error) {
      result = recover(error, apply);
    }
    if (target && !native && engine && replay) {
      history.push(replay);
      if (history.length % REPLAY_BATCH === 0) compact(target);
    }
    return result;
  }
  const acquire = () =>
    run((target) => {
      retryingPacket = false;
      native = nativeTargets.get(target);
      if (native) streamed.add(native);
      return native;
    });
  return Object.assign(run, {
    native: Object.assign(acquire, {
      detach() {
        // The disconnected producer may still own a checkpoint. Take it
        // exactly once on the next read or raw sample.
        target = undefined;
        retryingPacket = false;
      },
      rebuild(raw = false) {
        // Only the stopped stream may request a handoff. The next sensor
        // input must run on the restored Rust target before reconnecting.
        target = restore('rust');
        retryingPacket = !raw;
      },
    }),
  });
}

// Do not retain mutable sensor windows, the ride or its callbacks.
export function captureLeg(leg?: StopTrialLeg): StopTrialLeg | undefined {
  if (!leg) return;
  const { distanceM, etaSeconds, getDepartureSensorMs } = leg;
  const departure = getDepartureSensorMs?.() ?? null;
  const midLegStart = leg.getMidLegStartMs?.() ?? null;
  return {
    distanceM,
    etaSeconds,
    getMidLegStartMs: () => midLegStart,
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
