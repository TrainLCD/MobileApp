import { requireNativeModule } from 'expo';
import type { createStore } from 'jotai';
import { AppState, Platform } from 'react-native';
import { ridePressureAssistAtom } from '~/store/atoms/imuShadow';
import type { ImuEtaDeparture } from '~/store/atoms/station';
import { monotonicNow } from '~/utils/monotonicNow';
import type { observeMotion } from '~/utils/motionObservation';
import { liveCommand, liveTargets, streamFailures } from './imuHandoff';
import { imuComparisonResult, trackNativeImu } from './imuMetrics';
import { guidance, type RideEstimator, type RideTrial } from './imuParity';
import { type Estimate, getMotionSampleTimeMs } from './imuShadow';
import type { readMotionSample } from './imuShadowSensor';
import type {
  StopScoreDiagnostic,
  StopTrialLeg,
  StopTrialObservation,
  StopTrialPhase,
} from './imuStopTrial';
import { rideGuidanceAtom } from './rideGuidance/engine';
import { received, withReceipt } from './rideGuidance/timing';
import {
  type NativeSession,
  validEstimate,
  validMotionDecision,
} from './rideSession';

type Store = ReturnType<typeof createStore>;
type Packet = {
  receivedMs?: number;
  id: string;
  trial: string;
  distance: string;
  failed?: boolean;
  retry?: string;
  field?: string;
};
type Bridge = {
  motionClock(): number;
  startRide(
    id: string,
    trial: NativeSession,
    distance: NativeSession | null,
    magnetic?: boolean
  ): void;
  pauseRide(id: string): void;
  stopRide(id: string): void;
  addListener(
    name: 'rideDecision',
    callback: (packet: Packet) => void
  ): { remove(): void };
};
type TrialUpdate = {
  timeMs: number;
  decision: StopTrialObservation | null;
  invalid: boolean;
  gap: boolean;
  reset: boolean;
  calibrating: boolean;
  aboveThresholdMs: number | null;
};
const validTime = (time: number) => Number.isFinite(time) && time >= 0;

function readTrial(raw: string): TrialUpdate | null {
  if (typeof raw !== 'string') throw new Error('Missing native trial');
  const result: TrialUpdate | null = JSON.parse(raw);
  if (result === null) return null;
  if (
    !validTime(result.timeMs) ||
    !validMotionDecision(result.decision, result.timeMs) ||
    typeof result.invalid !== 'boolean' ||
    typeof result.gap !== 'boolean' ||
    typeof result.reset !== 'boolean' ||
    typeof result.calibrating !== 'boolean' ||
    (result.aboveThresholdMs !== null &&
      !Number.isFinite(result.aboveThresholdMs))
  )
    throw new Error('Invalid native trial');
  return result;
}

export type NativeUpdate = {
  confirmedAt?: ImuEtaDeparture;
  timeMs: number;
  decision: StopTrialObservation | null;
  estimate?: Estimate;
  gap: boolean;
  reset: boolean;
};

type Options = {
  owner: object;
  originObservedAt?: number;
  store: Store;
  trial: RideTrial;
  distance: RideEstimator | null;
  leg: StopTrialLeg;
  magnetic: boolean;
  previousMs: number | null;
  moving: boolean;
  startMidLeg: boolean;
  keepGap: () => boolean;
  wakeAfterMs: () => number | null;
  current: () => boolean;
  diagnostic: (entry: StopScoreDiagnostic) => void;
  accept: (update: NativeUpdate) => void;
  clock: (time: number) => void;
  resume?: () => void;
  retry: (
    data: Parameters<typeof readMotionSample>[0],
    completed?: TrialUpdate | null
  ) => void;
  monitor?: Pick<ReturnType<typeof observeMotion>, 'attach'>;
};
export type RideSubscription = {
  remove(): void;
  context?(): void;
  prepare?(owner: object | null, next?: Options): void;
  refresh?(options: Options): boolean;
};
let sequence = 0;
let currentId = '';
// Don't loop if the replacement stream fails before delivering any update.
const awaitingUpdate = new WeakSet<RideTrial>();
// On recurring stream errors keep Rust as the publisher but use the raw
// Expo subscription (as in recording). A new trial can use the stream again.
const rawTrials = new WeakSet<RideTrial>();

// A visit can outlive its subscription. Never retain the old callbacks or
// transfer an undelivered departure with a trial reused at the next station.
const pendingDepartures = new WeakMap<
  object,
  {
    trial: RideTrial;
    update: TrialUpdate;
    last: number;
    originObservedAt?: number;
    confirmedAt: ImuEtaDeparture;
  }
>();

export function pendingDepartureMatchesVisit(
  owner: object,
  originObservedAt?: number
) {
  const visit = pendingDepartures.get(owner)?.originObservedAt;
  // The first GPS fix can confirm a previously unobserved origin.
  return visit == null || visit === originObservedAt;
}

export function discardPendingDeparture(owner: object) {
  const pending = pendingDepartures.get(owner);
  pendingDepartures.delete(owner);
  return pending?.last;
}

// A native listener is separate from Expo's raw recording/waveform listeners.
// A queued event from an earlier leg must not update its successor.
export function startNativeRide(
  initial: Options,
  previous?: RideSubscription | null
): RideSubscription | undefined {
  let options = { ...initial };
  const { store, trial } = options;
  const engine = store.get(rideGuidanceAtom);
  let calibrating = false;
  let phase: StopTrialPhase = 'waiting';
  const isFresh = (timeMs: number) =>
    options.previousMs == null || timeMs > options.previousMs;
  function deliver(
    result: TrialUpdate | null,
    traveled: { timeMs: number; estimate: Estimate } | null,
    receipt: ReturnType<typeof received>,
    confirmedAt?: ImuEtaDeparture
  ) {
    const sensorMs = result?.timeMs ?? traveled?.timeMs;
    if (sensorMs == null || !isFresh(sensorMs)) return false;
    awaitingUpdate.delete(trial);
    const decision = result?.decision ?? null;
    if (result) {
      if (result.invalid) options.leg.onInvalidMotion?.();
      if (result.invalid || result.gap || options.previousMs == null)
        options.diagnostic({
          kind: 'window',
          sensorMs,
          reason: result.invalid ? 'invalid' : result.gap ? 'gap' : 'start',
        });
      if (result.calibrating !== calibrating) {
        calibrating = result.calibrating;
        options.diagnostic({
          kind: 'calibration',
          sensorMs,
          state: calibrating
            ? 'started'
            : decision?.accelerationStartMs != null
              ? 'confirmed'
              : 'interrupted',
        });
      }
      if (decision) {
        if (
          phase !== decision.guardedRestart ||
          decision.stopProbability != null
        )
          options.diagnostic({
            kind: decision.stopProbability != null ? 'score' : 'transition',
            sensorMs,
            phase: decision.guardedRestart,
            probability: decision.stopProbability,
            magneticGuidance: options.magnetic,
            magneticObserved: decision.magneticSd != null,
            magneticVeto: decision.guardedMagneticVeto ?? null,
            aboveThresholdMs: result.aboveThresholdMs,
          });
        phase = decision.guardedRestart;
      }
    }
    options.previousMs = sensorMs;
    withReceipt(store, receipt, () =>
      options.accept({
        confirmedAt,
        timeMs: sensorMs,
        decision,
        estimate: traveled?.estimate,
        gap: !!result?.gap,
        reset: !!result?.reset,
      })
    );
    return true;
  }

  // Drain before selecting the sensor path. Apply a queued departure before
  // advancing either clock, even if the subscription changed while inactive.
  const pending = pendingDepartures.get(options.owner);
  if (pending && options.current()) {
    const sameVisit = pendingDepartureMatchesVisit(
      options.owner,
      options.originObservedAt
    );
    pendingDepartures.delete(options.owner);
    if (pending.trial === trial) {
      if (sameVisit)
        deliver(pending.update, null, undefined, pending.confirmedAt);
      if (isFresh(pending.last)) options.clock(pending.last);
      options.previousMs = Math.max(options.previousMs ?? 0, pending.last);
    }
  }

  if (
    engine.mode !== 'rust' ||
    !liveTargets.has(trial) ||
    rawTrials.has(trial)
  ) {
    previous?.prepare?.(options.owner, options);
    return;
  }
  if (previous?.refresh?.(options)) return previous;
  previous?.prepare?.(null);
  if (engine.mode !== 'rust') return;
  const id = String(++sequence);
  const dispose: (() => void)[] = [];
  let closed = false;
  let connected = false;
  let stopped = false;
  let partial = false;
  let paused = false;
  let stop: (() => void) | undefined;
  const detach = () => {
    for (const release of dispose.splice(0).reverse()) {
      try {
        release();
      } catch {
        /* A missing native method must not prevent fallback. */
      }
    }
  };
  const remove = () => {
    if (closed) return;
    closed = true;
    if (stop) dispose.push(stop);
    detach();
  };
  let streamFailed = false;
  function fail() {
    streamFailed = true;
    remove();
    if (engine.mode === 'rust') {
      // Do not reconnect a broken stream in a loop. Expo supplies the next
      // raw sample, while classification and integration stay in Rust.
      rawTrials.add(trial);
      awaitingUpdate.delete(trial);
      liveTargets.get(trial)?.detach();
      if (options.distance) liveTargets.get(options.distance)?.detach();
      imuComparisonResult(store, null, 'error');
      engine.rollbackImu('bridge_error');
    }
  }
  function switchToRawMotion() {
    remove();
    if (!stopped) throw new Error('Producer still active');
    // Both objects must leave streamed mode. Otherwise JS inputs would be
    // journaled by a detached producer and could be replayed twice.
    for (const target of [trial, options.distance]) {
      if (!target) continue;
      const owner = liveTargets.get(target);
      if (!owner) throw new Error('Missing IMU owner');
      owner.rebuild(true);
    }
    rawTrials.add(trial);
    awaitingUpdate.delete(trial);
  }
  function controlFailed() {
    if (closed) return;
    // Context and pressure are snapshots. The raw path reads them directly
    // on each sample, so an ambiguous acknowledgement needs no reapplication.
    if (
      connected &&
      !closed &&
      currentId === id &&
      engine.mode === 'rust' &&
      options.current() &&
      options.resume
    ) {
      try {
        engine.measureRecovery('imu', switchToRawMotion);
      } catch {
        fail();
        return;
      }
      imuComparisonResult(store, null, 'error');
      engine.recordImuRecovery();
      options.resume();
    } else fail();
  }
  try {
    const bridge = requireNativeModule<Bridge>('TrainLCDImu');
    const android =
      Platform.OS === 'android'
        ? requireNativeModule<{
            setRideStream(id: string, magnetic: boolean): void;
          }>('ExponentDeviceMotion')
        : null;
    // Older installed binaries cannot provide a live journal for recovery.
    if (
      !bridge.startRide ||
      !bridge.stopRide ||
      (!android && !bridge.pauseRide) ||
      (android && !android.setRideStream)
    ) {
      // Before acquiring either session we can still use Expo samples with
      // the original Rust owners. Never overlap with a previous producer.
      if (currentId) throw new Error('Native IMU stream unavailable');
      rawTrials.add(trial);
      imuComparisonResult(store, null, 'error');
      engine.recordImuRecovery();
      return;
    }
    const session = liveTargets.get(trial)?.();
    if (!session) throw new Error('Missing native IMU session');
    const distanceSession = () => {
      if (!options.distance) return null;
      const target = liveTargets.get(options.distance)?.();
      if (!target) throw new Error('Missing distance session');
      return target;
    };
    let estimator = distanceSession();
    const command = <R>(input: object) => liveCommand<R>(session, input);
    const configure = () =>
      command({
        op: 'configure',
        checkpoint: true,
        leg: guidance(options.leg),
        magnetic: options.magnetic,
        previousMs: options.previousMs,
        keepGap: options.keepGap(),
        background: AppState.currentState !== 'active',
        moving: options.moving,
        startMidLeg: options.startMidLeg,
      });
    configure();
    let distanceCutoff: number | null = null;
    const belongsToDistance = (timeMs: number | null) =>
      distanceCutoff == null || (timeMs != null && timeMs > distanceCutoff);
    const configureDistance = (target: NativeSession) =>
      liveCommand(target, {
        op: 'configure',
        checkpoint: true,
        magnetic: false,
        previousMs: distanceCutoff ?? options.previousMs,
        keepGap: false,
        moving: false,
      });
    if (estimator) configureDistance(estimator);
    const clock = (includeDeparture = false) => {
      // Older binaries and ordinary clock reads return only the timestamp.
      const reply = command<number | null | [number, string]>({
        op: 'clock',
        includeDeparture,
      });
      if (Array.isArray(reply)) {
        if (!includeDeparture || reply.length !== 2 || !validTime(reply[0]))
          throw new Error('Invalid IMU clock');
        return { last: reply[0], departure: reply[1] };
      }
      if (reply !== null && !validTime(reply))
        throw new Error('Invalid IMU clock');
      return { last: reply };
    };
    const context = () => {
      if (closed || paused || !options.current()) return;
      try {
        command({
          op: 'context',
          leg: guidance(options.leg),
          keepGap: options.keepGap(),
          background: AppState.currentState !== 'active',
          wakeAfterMs: options.wakeAfterMs(),
        });
      } catch {
        controlFailed();
      }
    };
    let releasePressure: (() => void) | undefined;
    function pressure() {
      releasePressure?.();
      const window = store.get(ridePressureAssistAtom);
      const changed = () => {
        if (closed) return;
        try {
          command({
            op: 'pressure',
            enabled: window !== undefined,
            series: window?.seriesId ?? null,
            samples: window?.readings() ?? [],
          });
        } catch {
          controlFailed();
        }
      };
      releasePressure = window?.follow({
        changed,
        clock: () => {
          try {
            return clock().last;
          } catch {
            controlFailed();
            return null;
          }
        },
      });
      changed();
    }
    dispose.push(
      () => releasePressure?.(),
      store.sub(ridePressureAssistAtom, pressure)
    );
    pressure();
    if (closed) return;
    dispose.push(
      trackNativeImu(
        store,
        (enabled) => command({ op: 'metrics', enabled }),
        false
      )
    );
    streamFailures.set(session, fail);
    dispose.push(() => streamFailures.delete(session));
    const trackDistance = (target: NativeSession) => {
      const release = trackNativeImu(
        store,
        (enabled) => liveCommand(target, { op: 'metrics', enabled }),
        true
      );
      streamFailures.set(target, fail);
      return () => {
        streamFailures.delete(target);
        release();
      };
    };
    let releaseDistance = estimator ? trackDistance(estimator) : undefined;
    dispose.push(() => releaseDistance?.());
    if (options.monitor)
      dispose.push(
        options.monitor.attach((enabled) => {
          try {
            return command({ op: 'summary', enabled });
          } catch {
            return null;
          }
        })
      );
    const listener = bridge.addListener('rideDecision', (packet: Packet) => {
      if (
        closed ||
        paused ||
        id !== packet.id ||
        id !== currentId ||
        !options.current() ||
        engine.mode !== 'rust'
      )
        return;
      // Only elapsed time can be shared between the two monotonic clocks.
      // Include computation and queueing in display, speech and notice latency.
      let receipt = received(store, 'imu');
      if (receipt) {
        try {
          const elapsed =
            packet.receivedMs == null
              ? Number.NaN
              : bridge.motionClock() - packet.receivedMs;
          if (Number.isFinite(elapsed) && elapsed >= 0)
            receipt.start -= elapsed;
          else receipt = undefined;
        } catch {
          receipt = undefined;
        }
      }
      let result: TrialUpdate | null;
      let traveled: { timeMs: number; estimate: Estimate } | null = null;
      if (packet.failed) {
        // The completed trial belongs to the visit, but a failed distance
        // sample belongs only to the estimator that received it.
        partial = packet.trial != null;
        let data: Parameters<typeof readMotionSample>[0] | undefined;
        let field: { timeMs: number; magnitude: number } | undefined;
        try {
          data = packet.retry ? JSON.parse(packet.retry) : undefined;
          field = packet.field ? JSON.parse(packet.field) : undefined;
          result = partial ? readTrial(packet.trial) : null;
        } catch {
          fail();
          return;
        }
        const time = getMotionSampleTimeMs(data?.acceleration?.timestamp);
        if (
          (result !== null && result.timeMs !== time) ||
          (field != null &&
            (!validTime(field.timeMs) || !Number.isFinite(field.magnitude)))
        ) {
          fail();
          return;
        }
        const retry = !partial || belongsToDistance(time);
        const failed = partial ? options.distance : trial;
        const owner = failed && liveTargets.get(failed);
        // Both platforms stop producing before sending this packet. Drain
        // timings and detach the old listener before taking the journal.
        // Never transfer a late distance failure to the next leg.
        const repeated = awaitingUpdate.has(trial);
        const pendingTime = time ?? field?.timeMs;
        const fresh =
          pendingTime != null &&
          Number.isFinite(pendingTime) &&
          (options.previousMs == null || pendingTime > options.previousMs);
        if (
          owner &&
          options.resume &&
          retry &&
          (data || field) &&
          (!repeated || fresh)
        ) {
          remove();
          try {
            engine.measureRecovery('imu', () => {
              if (repeated) switchToRawMotion();
              else {
                owner.rebuild();
                awaitingUpdate.add(trial);
              }
            });
            imuComparisonResult(store, null, 'error');
            engine.recordImuRecovery();
          } catch {
            fail();
          }
        } else fail();
        if (field) {
          const { timeMs, magnitude } = field;
          withReceipt(store, receipt, () => trial.addField(timeMs, magnitude));
        }
        if (retry) {
          // A failed iOS field update also carries the unprocessed motion.
          // A completed trial is never classified twice on a distance error.
          if (data) {
            const sample = data;
            withReceipt(store, receipt, () =>
              options.retry(sample, partial ? result : undefined)
            );
          }
          if (!streamFailed && engine.mode === 'rust' && options.current())
            options.resume?.();
          return;
        }
        // Deliver a queued phase change below without feeding the new estimator.
      } else {
        try {
          result = readTrial(packet.trial);
          if (typeof packet.distance !== 'string')
            throw new Error('Missing native distance');
          traveled = JSON.parse(packet.distance);
          if (traveled !== null) {
            if (!validTime(traveled.timeMs))
              throw new Error('Invalid distance clock');
            // An old estimator can still have queued results after a leg change.
            if (!belongsToDistance(traveled.timeMs)) traveled = null;
            else if (result !== null && result.timeMs !== traveled.timeMs)
              throw new Error('Mismatched native clocks');
            else if (!validEstimate(traveled.estimate)) {
              // Restoring this trial will not emit its transition again.
              // Keep the validated edge and let accept advance the clock.
              if (!result?.decision && !result?.gap && !result?.invalid)
                throw new Error('Invalid native distance');
              partial = true;
              traveled = null;
              fail();
            }
          }
        } catch {
          fail();
          return;
        }
      }
      if (deliver(result, traveled, receipt)) context();
    });
    dispose.push(() => listener.remove());
    const advanceClock = (sameVisit: boolean) => {
      // Freeze the producer first. Deliver a queued departure before the
      // final sample time would make it stale. A partial packet owns its edge.
      if (partial) return;
      const { last, departure } = clock(sameVisit);
      if (last == null) return;
      if (departure != null) {
        let update: TrialUpdate | null = null;
        try {
          update = readTrial(departure);
        } catch {
          // A malformed optional update must not discard a valid clock.
        }
        const decision = update?.decision;
        if (
          update &&
          decision &&
          update.timeMs <= last &&
          isFresh(update.timeMs) &&
          (decision.assistedPhase ?? decision.guardedRestart) === 'running'
        ) {
          if (!options.current()) {
            // Reconstruct confirmation on both clocks before the inactive interval.
            const elapsed = last - update.timeMs;
            pendingDepartures.set(options.owner, {
              trial,
              update,
              last,
              originObservedAt: options.originObservedAt,
              confirmedAt: {
                observedAtMs: Date.now() - elapsed,
                clockMs: monotonicNow() - elapsed,
              },
            });
            return;
          }
          deliver(update, null, undefined);
        }
      }
      options.clock(last);
    };
    stop = () => {
      const active = currentId === id;
      if (active) {
        currentId = '';
        bridge.stopRide(id);
        android?.setRideStream('', false);
        stopped = true;
      }
      if (!paused) advanceClock(active);
    };
    const connect = () => {
      if (android) {
        bridge.startRide(id, session, estimator);
        android.setRideStream(id, options.magnetic);
      } else bridge.startRide(id, session, estimator, options.magnetic);
    };
    // At a visit boundary freeze the old trial before arming its restart guard.
    // Android keeps its sensor registration until setRideStream('', false).
    // On iOS keep the hub subscriber until its handler is replaced or removed.
    const pause = () => {
      if (android) bridge.stopRide(id);
      else bridge.pauseRide(id);
    };
    const prepare = (owner: object | null, next?: Options) => {
      if (closed || paused || (owner === options.owner && !next)) return;
      // A mode change can coincide with React replacing the callbacks.
      // Keep the delivered clock, just as for a same-visit refresh.
      const sameVisit = owner === options.owner && next?.trial === trial;
      if (sameVisit)
        options = {
          ...next,
          previousMs: options.previousMs ?? next.previousMs,
        };
      paused = true;
      try {
        pause();
        advanceClock(sameVisit && currentId === id);
        detach();
      } catch {
        fail();
      }
    };
    const refresh = (next: Options) => {
      if (
        closed ||
        paused ||
        next.owner !== options.owner ||
        next.trial !== trial
      )
        return false;
      // The same visit keeps its notification ID and JS listener. A queued
      // decision belongs to the refreshed callbacks, even if Rust is ahead.
      const changedDistance = options.distance !== next.distance;
      const changedMagnetic = options.magnetic !== next.magnetic;
      // Keep the delivered clock distinct from the most recent native sample.
      // While rebinding, the caller does not own the next subscription yet.
      // Never call its resume callback synchronously from context().
      connected = false;
      options = { ...next, previousMs: options.previousMs ?? next.previousMs };
      try {
        // Freeze the producer before reading the final clock of the previous
        // distance estimator. Its queued estimates cannot describe a new leg.
        if (changedDistance || changedMagnetic) pause();
        if (changedDistance) {
          distanceCutoff = clock().last;
          releaseDistance?.();
          releaseDistance = undefined;
          estimator = distanceSession();
          if (estimator) {
            configureDistance(estimator);
            releaseDistance = trackDistance(estimator);
          }
        }
        if (changedMagnetic) configure();
        if (changedDistance || changedMagnetic) connect();
        context();
      } catch {
        fail();
      }
      connected = !closed;
      return !closed;
    };
    try {
      connect();
    } catch (error) {
      // A rejected replacement can leave the previous iOS subscriber paused.
      previous?.remove();
      currentId = id;
      throw error;
    }
    currentId = id;
    context();
    connected = !closed;
    return closed ? undefined : { remove, context, prepare, refresh };
  } catch {
    fail();
    return;
  }
}
