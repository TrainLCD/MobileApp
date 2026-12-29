import { requireNativeModule } from 'expo';
import type { createStore } from 'jotai';
import { AppState, Platform } from 'react-native';
import { ridePressureAssistAtom } from '~/store/atoms/imuShadow';
import type { observeMotion } from '~/utils/motionObservation';
import { liveCommand, liveTargets } from './imuHandoff';
import { imuComparisonResult, trackNativeImu } from './imuMetrics';
import { guidance, type RideEstimator, type RideTrial } from './imuParity';
import type { Estimate } from './imuShadow';
import type { readMotionSample } from './imuShadowSensor';
import type {
  StopScoreDiagnostic,
  StopTrialLeg,
  StopTrialObservation,
  StopTrialPhase,
} from './imuStopTrial';
import { rideGuidanceAtom } from './rideGuidance/engine';
import { received, withReceipt } from './rideGuidance/timing';
import type { NativeSession } from './rideSession';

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
export type NativeUpdate = {
  timeMs: number;
  decision: StopTrialObservation | null;
  estimate?: Estimate;
  gap: boolean;
  reset: boolean;
};

type Options = {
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
  retry: (
    data: Parameters<typeof readMotionSample>[0],
    completed?: TrialUpdate | null
  ) => void;
  monitor?: ReturnType<typeof observeMotion>;
};
let sequence = 0;
let currentId = '';

// A native listener is separate from Expo's raw recording/waveform listeners.
// A queued event from an earlier leg must not update its successor.
export function startNativeRide(options: Options) {
  const { store, trial, distance, leg, magnetic, diagnostic } = options;
  const engine = store.get(rideGuidanceAtom);
  if (engine.mode !== 'rust' || !liveTargets.has(trial)) return;
  const id = String(++sequence);
  const dispose: (() => void)[] = [];
  let closed = false;
  let partial = false;
  const remove = () => {
    if (closed) return;
    closed = true;
    for (const release of dispose.reverse()) {
      try {
        release();
      } catch {
        /* A missing native method must not prevent fallback. */
      }
    }
  };
  function fail() {
    if (engine.mode === 'rust') {
      imuComparisonResult(store, null, 'error');
      engine.rollbackImu('bridge_error');
    }
    remove();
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
      (android && !android.setRideStream)
    )
      throw new Error('Native IMU stream unavailable');
    const session = liveTargets.get(trial)?.();
    const estimator = distance ? liveTargets.get(distance)?.() : null;
    if (!session || estimator === undefined)
      throw new Error('Missing native IMU session');
    const command = <R>(input: object) => liveCommand<R>(session, input);
    command({
      op: 'configure',
      leg: guidance(leg),
      magnetic,
      previousMs: options.previousMs,
      keepGap: options.keepGap(),
      background: AppState.currentState !== 'active',
      moving: options.moving,
      startMidLeg: options.startMidLeg,
    });
    if (estimator)
      liveCommand(estimator, {
        op: 'configure',
        magnetic: false,
        previousMs: options.previousMs,
        keepGap: false,
        moving: false,
      });
    const clock = () => command<number | null>({ op: 'clock' });
    const context = () => {
      if (closed || !options.current()) return;
      try {
        command({
          op: 'context',
          leg: guidance(leg),
          keepGap: options.keepGap(),
          background: AppState.currentState !== 'active',
          wakeAfterMs: options.wakeAfterMs(),
        });
      } catch {
        fail();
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
          fail();
        }
      };
      releasePressure = window?.follow({
        changed,
        clock: () => {
          try {
            return clock();
          } catch {
            fail();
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
    if (estimator)
      dispose.push(
        trackNativeImu(
          store,
          (enabled) => liveCommand(estimator, { op: 'metrics', enabled }),
          true
        )
      );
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
    let calibrating = false;
    let phase: StopTrialPhase = 'waiting';
    const listener = bridge.addListener('rideDecision', (packet: Packet) => {
      if (
        closed ||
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
      if (packet.failed) {
        // Only the rejected packet crosses the bridge on failure. A completed
        // trial is already in the journal, so retry only its distance step.
        partial = packet.trial != null;
        fail();
        withReceipt(store, receipt, () => {
          if (packet.field) {
            const field = JSON.parse(packet.field);
            trial.addField(field.timeMs, field.magnitude);
          }
          if (packet.retry)
            options.retry(
              JSON.parse(packet.retry),
              partial ? JSON.parse(packet.trial) : undefined
            );
        });
        return;
      }
      let result: TrialUpdate | null;
      let traveled: { timeMs: number; estimate: Estimate } | null;
      try {
        result = JSON.parse(packet.trial);
        traveled = JSON.parse(packet.distance);
      } catch {
        fail();
        return;
      }
      const sensorMs = result?.timeMs ?? traveled?.timeMs;
      if (sensorMs == null) return;
      const decision = result?.decision ?? null;
      if (result) {
        if (result.invalid) leg.onInvalidMotion?.();
        if (result.invalid || result.gap || options.previousMs == null)
          diagnostic({
            kind: 'window',
            sensorMs,
            reason: result.invalid ? 'invalid' : result.gap ? 'gap' : 'start',
          });
        options.previousMs = sensorMs;
        if (result.calibrating !== calibrating) {
          calibrating = result.calibrating;
          diagnostic({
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
            diagnostic({
              kind: decision.stopProbability != null ? 'score' : 'transition',
              sensorMs,
              phase: decision.guardedRestart,
              probability: decision.stopProbability,
              magneticGuidance: magnetic,
              magneticObserved: decision.magneticSd != null,
              magneticVeto: decision.guardedMagneticVeto ?? null,
              aboveThresholdMs: result.aboveThresholdMs,
            });
          phase = decision.guardedRestart;
        }
      }
      withReceipt(store, receipt, () =>
        options.accept({
          timeMs: sensorMs,
          decision,
          estimate: traveled?.estimate,
          gap: !!result?.gap,
          reset: !!result?.reset,
        })
      );
      context();
    });
    dispose.push(() => listener.remove());
    dispose.push(() => {
      bridge.stopRide?.(id);
      if (currentId === id) {
        currentId = '';
        android?.setRideStream?.('', false);
      }
      try {
        const last = clock();
        if (!partial && last != null) options.clock(last);
      } catch {
        /* Already detached. */
      }
    });
    currentId = id;
    if (android) {
      bridge.startRide(id, session, estimator);
      android.setRideStream(id, magnetic);
    } else bridge.startRide(id, session, estimator, magnetic);
    context();
    return closed ? undefined : { remove, context };
  } catch {
    fail();
    return;
  }
}
