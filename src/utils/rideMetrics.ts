import * as Device from 'expo-device';
import { atom, type createStore } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { startImuWindow } from '~/lib/imuMetrics';
import { type ModeChange, rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import {
  durationStats,
  interval,
  processingTimes,
  rideEnergy,
  sample,
} from '~/lib/rideGuidance/measurements';
import type { ReplayReport } from '~/lib/rideGuidance/profile';
import {
  acceptedLocation,
  changedGuidance,
  resetTransition,
  stopTiming,
  trackWindow,
} from '~/lib/rideGuidance/timing';
import { locationAtom } from '~/store/atoms/gpsProgress';
import { selectedLineAtom } from '~/store/atoms/line';
import {
  confirmedApproachingStationAtom,
  displayApproachingAtom,
  displayArrivedAtom,
  etaApproachStationAtom,
  rideKeyAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { sendRideEvent } from './rideObservation';
import { rideTrace } from './rideTrace';
import { sameStop, uniqueVisitIndex } from './stationVisits';

type Store = ReturnType<typeof createStore>;
let serial = 0;
const nextId = () => String(++serial);

export const rideTransportAtom = atom(
  (get) =>
    get(stationAtom)?.line?.transportType ??
    get(stationAtom)?.transportType ??
    get(selectedLineAtom)?.transportType
);

function context(store: Store) {
  const { rideId, routeRevision, visitOrder } = rideTrace(store).context;
  const type = store.get(rideTransportAtom);
  return {
    version: 1,
    rideId,
    routeRevision,
    visitOrder,
    osVersion: Device.osVersion ?? null,
    transport: type === TransportType.Bus ? 'bus' : 'rail',
  };
}

type Context = ReturnType<typeof context>;
const active = new WeakSet<Store>();
const pending = new WeakMap<Store, (start: Context) => void>();

// begin() may precede selection of the route. Bind the recording once, keep it
// available after alighting, and permanently invalidate it on withdrawal.
export function recordReplay(store: Store) {
  if (!store.get(telemetryEnabledAtom)) return;
  const inputSetId = nextId();
  let origin = active.has(store) ? context(store) : undefined;
  const bind = (start: Context) => {
    origin = start;
    pending.delete(store);
  };
  if (!origin) pending.set(store, bind);
  const clear = () => {
    unsubscribe();
    if (pending.get(store) === bind) pending.delete(store);
    origin = undefined;
  };
  const unsubscribe = store.sub(telemetryEnabledAtom, clear);
  return {
    clear,
    finish() {
      // A recording that ended before guidance started cannot belong to a later ride.
      if (!origin) clear();
    },
    report(result: ReplayReport, timestamp: number) {
      if (origin)
        void sendRideEvent(store, 'ride_guidance', timestamp, {
          ...origin,
          kind: 'summary',
          source: 'replay',
          runId: nextId(),
          inputSetId,
          sequence: 1,
          windowIndex: 1,
          final: true,
          ...result,
        });
    },
  };
}

const lineId = atom((get) => get(selectedLineAtom)?.id);
const currentId = atom((get) => get(stationAtom)?.id);
const approachId = atom(
  (get) =>
    (get(etaApproachStationAtom) ?? get(confirmedApproachingStationAtom))?.id
);

// useCurrentStation can show the outgoing platform at a through-service
// junction. Do not infer a visit from a group or a repeated platform alone.
function outgoingPlatformId(store: Store, id: number | null | undefined) {
  if (id == null) return;
  const stations = store.get(stationsAtom);
  const index = uniqueVisitIndex(stations, (station) => station.id === id);
  if (index < 0) return;
  const step = store.get(selectedDirectionAtom) === 'OUTBOUND' ? -1 : 1;
  const ahead = stations[index + step];
  if (ahead && sameStop(stations[index], ahead)) return ahead.id;
}

function recoveryCounts() {
  return {
    gpsRecoverySuccesses: 0,
    gpsRecoveryFailures: 0,
    gpsRecoveryTotalMs: 0,
    guidanceRecoverySuccesses: 0,
    guidanceRecoveryFailures: 0,
    guidanceRecoveryTotalMs: 0,
    imuRecoverySuccesses: 0,
    imuRecoveryFailures: 0,
    imuRecoveryTotalMs: 0,
  };
}

// Bound the lifetime of exact percentile samples even on an unchanged route.
const LIVE_WINDOW_MS = 10 * 60 * 1000;

export function measureRide(store: Store) {
  const engine = store.get(rideGuidanceAtom);
  const runId = nextId();
  let sequence = 0;
  let windowIndex = 1;
  let origin = context(store);
  let mode = engine.mode;
  let start = sample(engine.energyMeter, mode);
  const finishImu = startImuWindow(store);
  let recovery = recoveryCounts();
  let durations: number[] = [];
  const rustDurations: number[] = [];
  const typescriptDurations: number[] = [];
  let queries = 0;
  let notices = 0;
  active.add(store);
  pending.get(store)?.(origin);
  trackWindow(store, runId, windowIndex);

  let timer = setTimeout(rotate, LIVE_WINDOW_MS);
  function rotate() {
    if (active.has(store) && store.get(telemetryEnabledAtom)) close(false);
  }

  function comparisonTimes() {
    const rust = durationStats(rustDurations);
    const typescript = durationStats(typescriptDurations);
    return {
      rustTotalMs: rust.totalMs,
      rustP95Ms: rust.p95Ms,
      typescriptTotalMs: typescript.totalMs,
      typescriptP95Ms: typescript.p95Ms,
    };
  }

  function close(final: boolean, change?: ModeChange) {
    const end = sample(engine.energyMeter, final ? 'end' : engine.mode);
    const imu = finishImu(!final);
    const summary = {
      ...origin,
      kind: 'summary',
      source: 'live',
      runId,
      sequence: ++sequence,
      windowIndex,
      mode,
      inputSetId: null,
      final,
      ...interval(start, end),
      ...imu,
      ...recovery,
      ...processingTimes(durations, queries, notices),
      ...(mode === 'compare' && comparisonTimes()),
    };
    void sendRideEvent(store, 'ride_guidance', end.timestamp, summary);
    if (final) return;
    clearTimeout(timer);
    timer = setTimeout(rotate, LIVE_WINDOW_MS);
    origin = context(store);
    if (change)
      void sendRideEvent(store, 'ride_guidance', end.timestamp, {
        ...origin,
        kind: 'switch',
        runId,
        sequence: ++sequence,
        windowIndex,
        ...change,
      });
    trackWindow(store, runId, ++windowIndex);
    mode = engine.mode;
    start = end;
    durations = [];
    rustDurations.length = typescriptDurations.length = 0;
    queries = notices = 0;
    recovery = recoveryCounts();
  }

  engine.metrics = {
    recovery(source, success, ms) {
      if (success) recovery[`${source}RecoverySuccesses`]++;
      else recovery[`${source}RecoveryFailures`]++;
      recovery[`${source}RecoveryTotalMs`] += ms;
    },
    switched: (change) => close(false, change),
    compared(rustMs, typescriptMs) {
      rustDurations.push(rustMs);
      typescriptDurations.push(typescriptMs);
    },
    measured(elapsed, count) {
      durations.push(elapsed);
      if (count === null) queries++;
      else notices += count;
    },
  };

  const revise = () => {
    if (
      active.has(store) &&
      store.get(telemetryEnabledAtom) &&
      context(store).routeRevision !== origin.routeRevision
    ) {
      resetTransition(store);
      close(false);
    }
  };
  const updateOutput = () => {
    if (store.get(displayArrivedAtom)) {
      const id = store.get(currentId);
      changedGuidance(store, 'CURRENT', id, outgoingPlatformId(store, id));
    } else if (store.get(displayApproachingAtom))
      changedGuidance(store, 'ARRIVING', store.get(approachId));
    else changedGuidance(store, 'NEXT');
  };
  const subscriptions = [
    store.sub(rideKeyAtom, revise),
    store.sub(lineId, revise),
    store.sub(locationAtom, () =>
      acceptedLocation(store, store.get(locationAtom))
    ),
    ...[displayArrivedAtom, displayApproachingAtom, currentId, approachId].map(
      (a) => store.sub(a, updateOutput)
    ),
  ];
  return () => {
    clearTimeout(timer);
    for (const unsubscribe of subscriptions) unsubscribe();
    engine.metrics = undefined;
    active.delete(store);
    stopTiming(store);
    if (store.get(telemetryEnabledAtom)) close(true);
    else {
      rideEnergy('cancel');
      finishImu();
    }
  };
}
