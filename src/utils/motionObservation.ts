import { atom, type createStore } from 'jotai';
import { AppState } from 'react-native';
import {
  type Estimate,
  MAX_GAP_SECONDS,
  MAX_ROTATION_DEG_PER_SECOND,
  type MotionSample,
} from '~/lib/imuShadow';
import type { StopScoreDiagnostic } from '~/lib/imuStopTrial';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { observeRide } from './rideObservation';
import { rideTrace } from './rideTrace';

type Store = ReturnType<typeof createStore>;
type Source = 'sensor' | 'recording';
let serial = 0;
type Counts = {
  first: number | null;
  last: number | null;
  complete: number;
  incomplete: number;
  duplicate: number;
  past: number;
  invalidGravity: number;
  invalidWhileTurning: number;
  realigned: number;
};
type ReadCounts = (enabled: boolean) => Counts | null;

// A recording can outlive the active route. Keep one cache per consent
// interval in this store, even if consent changes between estimator ticks.
const motionSessionAtom = atom((get) =>
  get(telemetryEnabledAtom)
    ? { distanceReports: new WeakMap<object, Estimate>() }
    : null
);

// Summarise at the callback boundary, including callbacks the detector rejects.
// A subscription without any complete input must remain distinguishable from rest.
export function observeMotion(store: Store, source: Source) {
  let id = 0;
  let context: ReturnType<typeof rideTrace>['context'] | undefined;
  let last: number | null = null;
  let first: number | null = null;
  let complete = 0;
  let duplicate = 0;
  let past = 0;
  let incomplete = 0;
  let invalidGravity = 0;
  let invalidWhileTurning = 0;
  let realigned = 0;
  let received: number | null = null;
  let scores: StopScoreDiagnostic[] = [];
  let native: ReadCounts | undefined;
  function collect(enabled: boolean) {
    const counts = native?.(enabled);
    if (!counts || !context) return;
    first ??= counts.first;
    last = counts.last ?? last;
    complete += counts.complete;
    duplicate += counts.duplicate;
    past += counts.past;
    incomplete += counts.incomplete;
    invalidGravity += counts.invalidGravity;
    invalidWhileTurning += counts.invalidWhileTurning;
    realigned += counts.realigned;
  }
  function flush(event: string, state = AppState.currentState) {
    collect(!!context && store.get(telemetryEnabledAtom));
    if (context && store.get(telemetryEnabledAtom))
      void observeRide(store, 'motion', Date.now(), {
        // The event clock belongs to the active visit. A final summary can
        // describe an earlier one after a correction or a change of route.
        summaryContext: JSON.stringify(context),
        source,
        subscription: id,
        event,
        state: state ?? null,
        first,
        last,
        complete,
        duplicate,
        past,
        incomplete,
        invalidGravity,
        invalidWhileTurning,
        realigned,
        lastReceiptAgeMs:
          received == null ? null : performance.now() - received,
        scores: JSON.stringify(scores),
      });
    complete = duplicate = past = incomplete = 0;
    invalidGravity = invalidWhileTurning = realigned = 0;
    scores = [];
  }
  function syncVisit() {
    if (!context) return;
    const next = rideTrace(store).context;
    if (next === context) return;
    flush('visit-end');
    context = next;
    first = last = received = null;
  }
  function start() {
    native?.(false);
    context = undefined;
    first = last = received = null;
    complete = duplicate = past = incomplete = 0;
    invalidGravity = invalidWhileTurning = realigned = 0;
    scores = [];
    if (!store.get(telemetryEnabledAtom)) return;
    context = rideTrace(store).context;
    id = ++serial;
    flush('subscribed');
  }
  start();
  const unsubscribe = store.sub(motionSessionAtom, start);
  const change = AppState.addEventListener('change', (state) =>
    flush('state', state)
  );
  return {
    // Read aggregate counters at the same consent and lifecycle boundaries as
    // the raw listener. A packet delivery timestamp is unavailable in JS.
    attach(read: ReadCounts) {
      // Detaching drained the previous reader into the previous visit.
      // Attribute those counters before enabling the replacement.
      syncVisit();
      received = null;
      native = read;
      read(!!context);
      const timer = setInterval(() => {
        if (!context) return;
        flush('summary');
        const next = rideTrace(store).context;
        if (next !== context) {
          context = next;
          first = last = null;
        }
      }, 10000);
      return () => {
        clearInterval(timer);
        if (native === read) {
          collect(false);
          native = undefined;
        }
      };
    },
    score(entry: StopScoreDiagnostic) {
      if (context) scores.push(entry);
    },
    input(
      sample: MotionSample | null,
      rawTotal = sample?.accelerationIncludingGravity
    ) {
      if (!context) return;
      syncVisit();
      if (!sample || sample.rotationDegPerSecond == null) incomplete++;
      else if (last === sample.timeMs) duplicate++;
      else if (last != null && sample.timeMs < last) past++;
      else {
        if (last != null && sample.timeMs - last > MAX_GAP_SECONDS * 1000)
          flush('gap');
        const linear = sample.acceleration;
        if (linear && rawTotal) {
          const norm = Math.hypot(
            rawTotal.x - linear.x,
            rawTotal.y - linear.y,
            rawTotal.z - linear.z
          );
          if (norm < 7 || norm > 12) {
            invalidGravity++;
            if (sample.rotationDegPerSecond > MAX_ROTATION_DEG_PER_SECOND)
              invalidWhileTurning++;
            if (rawTotal !== sample.accelerationIncludingGravity) realigned++;
          }
        }
        received = performance.now();
        last = sample.timeMs;
        complete++;
        if (first == null) {
          first = last;
          flush('first');
        }
      }
      if (complete + duplicate + past + incomplete >= 100) flush('summary');
    },
    end() {
      flush('end');
      context = undefined;
      unsubscribe();
      change.remove();
    },
  };
}

// A retained estimator must not report the same failure after a route refetch.
export function observeDistance(
  store: Store,
  source: Source,
  estimator: object,
  sensorMs: number | null,
  estimate: Estimate
) {
  const reported = store.get(motionSessionAtom)?.distanceReports;
  if (!reported) return;
  const previous = reported.get(estimator);
  if (
    previous?.phase === estimate.phase &&
    previous.arrivalCandidate === estimate.arrivalCandidate
  )
    return;
  reported.set(estimator, estimate);
  if (
    estimate.phase === 'invalid' ||
    estimate.phase === 'stopped' ||
    estimate.arrivalCandidate ||
    (estimate.phase === 'accelerating' &&
      (!previous || previous.phase === 'waiting'))
  )
    void observeRide(store, 'distance', Date.now(), {
      source,
      sensorMs,
      phase: estimate.phase,
      reason: estimate.reason,
      arrivalCandidate: estimate.arrivalCandidate,
      elapsedSeconds: estimate.elapsedSeconds,
      distanceM: estimate.distanceM,
      imuDistanceM: estimate.imuDistanceM,
      sigmaM: estimate.sigmaM,
    });
}
