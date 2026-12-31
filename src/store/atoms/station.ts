import { atom, type ExtractAtomValue, type Getter } from 'jotai';
import { selectAtom } from 'jotai/utils';
import type { SetStateAction } from 'react';
import { type Station, TransportType } from '~/@types/graphql';
import type { Leg, RouteStop } from '~/lib/imuShadow';
import {
  type RideGuidance,
  rideGuidanceAtom,
  stopRef,
} from '~/lib/rideGuidance/engine';
import type { HeaderTransitionState } from '~/models/HeaderTransitionState';
import getIsPass, { type getTimetableService } from '~/utils/isPass';
import { freshRailSpeed } from '~/utils/railStopSpeed';
import { stationOnObservationDay } from '~/utils/stationOnObservationDay';
import { sameStop, stationVisitIndices } from '~/utils/stationVisits';
import type { LineDirection } from '../../models/Bound';
import { etaAnchorAtom } from './etaFallback';
import {
  lastGpsRecoveryAtom,
  lastUsableRecoveryFixAtom,
  locationAtom,
  wouldUndoGpsRecovery,
} from './gpsProgress';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import {
  autoModeEnabledAtom,
  firstStopAtom,
  headerStateAtom,
  trainTypeAtom,
} from './navigation';

export interface StationState {
  arrived: boolean;
  approaching: boolean;
  approachingStation?: Station | null;
  station: Station | null;
  stations: Station[];
  stationsCache: Station[][];
  pendingStation: Station | null;
  pendingStations: Station[];
  selectedDirection: LineDirection | null;
  selectedBound: Station | null;
  wantedDestination: Station | null;
}

// フィールド単位のプリミティブatom。
// モノリシックなオブジェクトatom全体を購読すると無関係なフィールドの変更でも
// 購読コンポーネントが再レンダーされるため、読み取りは必ずこちらを購読する。
export const arrivedAtom = atom(true);
export const approachingAtom = atom(false);
export const confirmedApproachingStationAtom = atom<Station | null>(null);
export const stationAtom = atom<Station | null>(null);
export const stationsAtom = atom<Station[]>([]);
export const stationsCacheAtom = atom<Station[][]>([]);
export const pendingStationAtom = atom<Station | null>(null);
export const pendingStationsAtom = atom<Station[]>([]);
export const selectedDirectionAtom = atom<LineDirection | null>(null);
export const selectedBoundAtom = atom<Station | null>(null);
export const wantedDestinationAtom = atom<Station | null>(null);

export type ImuLegContext = {
  rideKey?: symbol;
  etaRoute?: {
    stops: readonly RouteStop[];
    targetIndex: number;
    service: ReturnType<typeof getTimetableService>;
  };
  origin: Station;
  target: Station;
  stations: Station[];
  bound: Station;
  direction: LineDirection;
};
export type ImuEtaDeparture = { observedAtMs: number; clockMs: number };

export const lastImuArrivalAtom = atom<
  | (ImuLegContext & {
      arrivedAtMs: number;
      usedLegEta: boolean;
      correction: ExtractAtomValue<typeof manualStationCorrectionAtom>;
    })
  | null
>(null);

export { lastGpsRecoveryAtom };

export const confirmedGpsRecoveryAtom = atom((get) => {
  const previous = get(lastGpsRecoveryAtom);
  return previous &&
    previous.rideKey === get(rideKeyAtom) &&
    !get(autoModeEnabledAtom)
    ? previous
    : null;
});

// Arrival classification belongs to the visit. GPS continues reporting positions
// during a dwell, possibly on the next calendar day.
const stationVisitAtom = atom<{
  station: Station;
  timestamp: number;
  source: 'gps' | 'imu';
  referenceFix: ExtractAtomValue<typeof locationAtom>;
  origin: Station | null;
  rideKey: symbol;
} | null>(null);

export const observeStationVisitAtom = atom(
  null,
  (
    get,
    set,
    station: Station,
    timestamp: number,
    source: 'gps' | 'imu' | 'gps-correction'
  ) => {
    const previous = get(stationVisitAtom);
    const rideKey = get(rideKeyAtom);
    const sameVisit = (a: Station, b: Station) => {
      if (sameRouteStation(a, b)) return true;
      if (!sameStop(a, b)) return false;
      const stations = get(stationsAtom);
      return stationVisitIndices(stations).some(
        (rows) =>
          rows.some((row) => sameRouteStation(stations[row], a)) &&
          rows.some((row) => sameRouteStation(stations[row], b))
      );
    };
    const route = get(stationsAtom);
    const origin = get(stationAtom);
    const engine = guidanceFor(get);
    const at = stopRef(route, station);
    const arrived = get(arrivedAtom);
    // The current GPS fix can render again when the visit reaches the header.
    // A replacement platform object, a departure or a correction still needs
    // a visit decision, even if the station ID has not changed.
    if (
      source === 'gps' &&
      arrived &&
      previous?.station === station &&
      previous.rideKey === rideKey &&
      engine.isDwellingAt(at, previous.timestamp)
    )
      return;
    const decision = engine.send({
      op: 'visit',
      station: at,
      origin: stopRef(route, origin),
      timestamp,
      source,
      arrived,
      sameVisit:
        !!previous &&
        previous.rideKey === rideKey &&
        sameVisit(previous.station, station),
    });
    if (decision.reason === 'stale') return;
    if (decision.reason === 'same-visit' && previous) {
      if (previous.station !== station)
        set(stationVisitAtom, { ...previous, station });
      return;
    }
    set(stationVisitAtom, {
      station,
      timestamp,
      rideKey,
      source: source === 'gps-correction' ? 'gps' : source,
      referenceFix: source === 'imu' ? get(locationAtom) : null,
      origin:
        decision.reason === 'retain-origin' && previous
          ? previous.origin
          : source === 'gps-correction'
            ? null
            : origin,
    });
  }
);

export const currentStationVisitAtom = atom((get) => {
  const visit = get(stationVisitAtom);
  return visit &&
    sameRouteStation(visit.station, get(stationAtom)) &&
    visit.rideKey === get(rideKeyAtom)
    ? visit
    : undefined;
});

export const stationObservationTimeAtom = atom(
  (get) => get(currentStationVisitAtom)?.timestamp
);

export const observedStationAtom = atom((get) => {
  const station = get(stationAtom);
  return station
    ? stationOnObservationDay(station, get(stationObservationTimeAtom))
    : station;
});

export const holdingGpsRecoveryAtom = atom((get) => {
  const recovery = get(confirmedGpsRecoveryAtom);
  if (!recovery) return false;
  const fix = get(locationAtom);
  if (!fix) return false;
  return wouldUndoGpsRecovery(
    get(rideGuidanceAtom),
    fix,
    get(stationsAtom),
    recovery,
    get(stationAtom)
  );
});

// During a rollback hold the display uses the last fix used by station guidance.
export const heldApproachLocationAtom = atom((get) =>
  get(holdingGpsRecoveryAtom)
    ? (get(lastUsableRecoveryFixAtom) ?? undefined)
    : undefined
);

// Keep the confirmed departure separate from the GPS arrival state.
// Its leg identifies fixes that cannot distinguish departure from arrival.
const displayDepartureAtom = atom<
  | (ImuLegContext & {
      etaDeparture?: ImuEtaDeparture;
      etaApproaching: boolean;
      unresolvedRestart?: { observedAtMs: number; elapsedSeconds: number };
      ambiguousStopAt?: number;
      leg: Leg;
      correction: ExtractAtomValue<typeof manualStationCorrectionAtom>;
    })
  | null
>(null);

// A refetch can replace all station objects while preserving the same service.
export const sameRouteStation = (a: Station | null, b: Station | null) =>
  a === b ||
  (a?.id != null &&
    a.id === b?.id &&
    a.groupId === b.groupId &&
    a.line?.id === b.line?.id &&
    a.line?.transportType === b.line?.transportType &&
    a.trainType?.groupId === b.trainType?.groupId &&
    a.stopCondition === b.stopCondition);
export const sameRouteStops = (a: Station[], b: Station[]) =>
  a === b ||
  (a.length === b.length &&
    a.every((station, i) => sameRouteStation(station, b[i])));

// An identical refetch changes object identity but retains the visit. A new
// service, direction or manual correction invalidates queued observations.
export const rideScopeAtom = atom((get) => {
  const train = get(trainTypeAtom);
  return {
    stations: get(stationsAtom),
    bound: get(selectedBoundAtom),
    direction: get(selectedDirectionAtom),
    trainType: train?.typeId ?? null,
    trainGroup: train?.groupId ?? null,
    correction: get(manualStationCorrectionAtom),
  };
});
type Scope = ExtractAtomValue<typeof rideScopeAtom>;
const sameService = (a: Scope, b: Scope) =>
  a.direction === b.direction &&
  a.trainType === b.trainType &&
  a.trainGroup === b.trainGroup &&
  sameRouteStation(a.bound, b.bound) &&
  sameRouteStops(a.stations, b.stations);

// A selection change, including A → B → A, retires callbacks and platform
// objects from the previous ride. A change of operator on a through service
// does not change the selected train type. Identical refetches keep the key.
type RideKey = { scope: Scope; key: symbol; service: symbol };
const scopes = new WeakMap<RideGuidance, RideKey>();
const selectRideKey = (scope: Scope, previous?: RideKey): RideKey => {
  if (previous && sameService(previous.scope, scope)) {
    if (previous.scope.correction === scope.correction) return previous;
    // A manual selection retires the leg, but the motion window is still
    // valid for the restart guard on this service (#7746).
    return { scope, key: Symbol(), service: previous.service };
  }
  return { scope, key: Symbol(), service: Symbol() };
};

// The selector has a stable identity. Only allocate the subscription for
// stores that actually track a ride.
export const rideIdentityAtom = atom((get) =>
  get(selectAtom(rideScopeAtom, selectRideKey))
);
export const rideKeyAtom = atom((get) => get(rideIdentityAtom).key);

// Call from committed effects and write atoms only. A speculative render must
// never reset a session or consume its next notification.
export function guidanceFor(get: Getter, mounting = false) {
  const engine = get(rideGuidanceAtom);
  const scope = get(rideScopeAtom);
  const identity = get(rideIdentityAtom);
  const previous = scopes.get(engine);
  // A screen can remount during a ride, or open at a new origin on the
  // very same line. Only resume the matching position and notification log.
  const restart =
    mounting && !engine.canResume(stopRef(scope.stations, get(stationAtom)));
  if (previous === identity && !restart) return engine;
  scopes.set(engine, identity);
  const { stations, bound, direction, trainType, trainGroup, correction } =
    scope;
  if (!bound && engine.ended) return engine;
  if (restart || previous?.service !== identity.service) {
    if (previous?.scope.bound && !bound) {
      engine.send({ op: 'end' });
      return engine;
    }
    engine.send({
      op: 'route',
      route: {
        bound: stopRef(stations, bound),
        direction,
        trainType,
        trainGroup,
      },
      position: stopRef(stations, get(stationAtom)),
      arrived: get(arrivedAtom),
    });
  }
  if (
    correction &&
    correction !== previous?.scope.correction &&
    correction.stations === stations
  ) {
    engine.send(
      {
        op: 'manual',
        observedAt: correction.guidance?.timestamp ?? null,
        position: stopRef(stations, correction.station),
        arrived: get(arrivedAtom),
      },
      correction.guidance?.timestamp
    );
  }
  return engine;
}

export const activeImuDepartureAtom = atom((get) => {
  const departure = get(displayDepartureAtom);
  if (
    !departure ||
    departure.rideKey !== get(rideKeyAtom) ||
    !sameRouteStation(get(stationAtom), departure.origin) ||
    !sameRouteStation(get(selectedBoundAtom), departure.bound) ||
    get(selectedDirectionAtom) !== departure.direction ||
    !sameRouteStops(get(stationsAtom), departure.stations) ||
    get(manualStationCorrectionAtom) !== departure.correction ||
    get(autoModeEnabledAtom)
  )
    return null;
  return departure;
});

export const ambiguousImuStopAtom = atom(
  (get) => get(activeImuDepartureAtom)?.ambiguousStopAt != null
);

// 停車場所が未確定でも、発車時に案内していたダイヤ上の次駅は分かる。
export const heldImuNextStationAtom = atom((get) =>
  get(ambiguousImuStopAtom) ? get(activeImuDepartureAtom)?.target : undefined
);

export const holdAmbiguousStopAtom = atom(
  null,
  (get, set, observedAt: number) => {
    const departure = get(activeImuDepartureAtom);
    if (departure && departure.ambiguousStopAt == null) {
      guidanceFor(get).send({ op: 'ambiguous' }, observedAt);
      set(displayDepartureAtom, { ...departure, ambiguousStopAt: observedAt });
      // 接近を取り消すときは、表示中の言語のまま次駅案内に戻す。
      set(
        headerStateAtom,
        (state) =>
          state.replace(/^(ARRIVING|CURRENT)/, 'NEXT') as HeaderTransitionState
      );
    }
  }
);

export const imuEtaTargetAtom = atom((get) => {
  const departure = get(activeImuDepartureAtom);
  return departure?.etaDeparture ? departure.target : null;
});

// The train restarted after spending the arrival window at an unidentified
// stop. The original ETA alone can no longer locate it on this leg.
export const recordUnresolvedImuRestartAtom = atom(
  null,
  (get, set, elapsedSeconds: number) => {
    const departure = get(activeImuDepartureAtom);
    if (departure?.etaDeparture) {
      guidanceFor(get).send({ op: 'restart' });
      set(displayDepartureAtom, {
        ...departure,
        etaApproaching: false,
        unresolvedRestart: { observedAtMs: Date.now(), elapsedSeconds },
      });
    }
  }
);

// Ignore a callback queued for a previous stop, direction or visit.
export const markImuEtaApproachAtom = atom(
  null,
  (
    get,
    set,
    departure: NonNullable<ExtractAtomValue<typeof activeImuDepartureAtom>>,
    clockMs?: number
  ) => {
    if (
      departure !== get(activeImuDepartureAtom) ||
      !departure.etaDeparture ||
      departure.etaApproaching
    )
      return null;
    const result = guidanceFor(get).send({
      op: 'eta',
      target: stopRef(get(stationsAtom), departure.target),
      current: true,
      clockMs: clockMs ?? 0,
      departureMs: departure.etaDeparture.clockMs,
      seconds: departure.leg.etaSeconds,
      blocked:
        departure.ambiguousStopAt != null ||
        departure.unresolvedRestart != null,
      gps: clockMs == null,
    });
    if (result.reason === 'eta-approach')
      set(displayDepartureAtom, { ...departure, etaApproaching: true });
    return result.wakeAt;
  }
);
export const etaApproachStationAtom = atom((get) => {
  const departure = get(activeImuDepartureAtom);
  return departure?.etaApproaching && departure.ambiguousStopAt == null
    ? departure.target
    : null;
});
export const displayApproachingAtom = atom((get) => {
  const departure = get(activeImuDepartureAtom);
  return departure?.etaDeparture
    ? departure.etaApproaching && departure.ambiguousStopAt == null
    : get(approachingAtom);
});

export const displayArrivedAtom = atom(
  (get) => get(arrivedAtom) && !get(activeImuDepartureAtom)
);

export const showImuDepartureAtom = atom(
  null,
  (
    get,
    set,
    {
      leg,
      originGroupId,
      targetVisit,
      etaDeparture,
      etaRoute,
      stations,
      bound,
      direction,
    }: {
      leg: Leg;
      originGroupId?: number | null;
      targetVisit?: Station;
      etaDeparture?: ImuEtaDeparture;
      etaRoute?: ImuLegContext['etaRoute'];
      stations: Station[];
      bound: Station | null;
      direction: LineDirection | null;
    }
  ) => {
    const origin = get(stationAtom);
    const currentStations = get(stationsAtom);
    const eligible = (station: Station) =>
      targetVisit
        ? sameRouteStation(station, targetVisit)
        : !getIsPass(station);
    const target =
      currentStations.find((s) => s.id === leg.toId && eligible(s)) ??
      currentStations.find(
        (s) => s.id != null && leg.toAliases?.includes(s.id) && eligible(s)
      );
    const now = Date.now();
    const speed = freshRailSpeed(get(locationAtom), now);
    if (!origin || !target || !bound || !direction) return false;
    // Sensor subscriptions can restart on the same leg. Keep its first departure
    // even when a second publisher or a refreshed ETA supplies a new Leg object.
    const active = get(activeImuDepartureAtom);
    const previous =
      active?.etaDeparture && sameRouteStation(active.target, target)
        ? active
        : null;
    const decision = guidanceFor(get).send(
      {
        op: 'departure',
        origin: stopRef(currentStations, origin),
        target: stopRef(currentStations, target),
        speed,
        active: !!active,
        arrived: get(arrivedAtom),
        observedAt: etaDeparture?.observedAtMs ?? null,
        eligible:
          !get(autoModeEnabledAtom) &&
          origin.line?.transportType === TransportType.Rail &&
          target.line?.transportType === TransportType.Rail &&
          sameRouteStops(stations, currentStations) &&
          sameRouteStation(bound, get(selectedBoundAtom)) &&
          direction === get(selectedDirectionAtom) &&
          (origin.id === leg.fromId ||
            (originGroupId != null && origin.groupId === originGroupId)),
        previous: !!previous,
        sameSchedule:
          !!previous &&
          previous.leg.etaSeconds === leg.etaSeconds &&
          previous.etaRoute?.service === etaRoute?.service &&
          previous.etaRoute?.targetIndex === etaRoute?.targetIndex,
      },
      now
    );
    // A missing decision can be retried on a fresh sample. A definite
    // rejection (stationary, duplicate or ineligible) must not be retried.
    if (decision.reason === 'stale') return undefined;
    if (decision.reason !== 'departure') return false;
    set(lastImuArrivalAtom, null);
    set(displayDepartureAtom, {
      rideKey: get(rideKeyAtom),
      leg,
      etaDeparture: previous?.etaDeparture ?? etaDeparture,
      etaRoute,
      etaApproaching: previous?.etaApproaching ?? false,
      ambiguousStopAt: previous?.ambiguousStopAt,
      unresolvedRestart: previous?.unresolvedRestart,
      target,
      origin,
      bound,
      stations: currentStations,
      direction,
      correction: get(manualStationCorrectionAtom),
    });
    // When guidance starts in motion the header never observed the first departure edge.
    set(firstStopAtom, false);
    // Switch the station name immediately, even midway through a language cycle.
    set(
      headerStateAtom,
      (previous) =>
        previous.replace(/^CURRENT/, 'NEXT') as HeaderTransitionState
    );
    return true;
  }
);

export const clearImuDepartureAtom = atom(null, (get, set, leg: Leg) => {
  if (get(displayDepartureAtom)?.leg === leg) {
    guidanceFor(get).send({ op: 'clearDeparture' });
    set(displayDepartureAtom, null);
  }
});

// Changing sensor publishers does not identify the station at a held stop.
export const resetImuSensorDepartureAtom = atom(null, (get, set, leg: Leg) => {
  if (!get(ambiguousImuStopAtom)) set(clearImuDepartureAtom, leg);
});

const readStationState = (get: Getter): StationState => ({
  arrived: get(arrivedAtom),
  approaching: get(approachingAtom),
  approachingStation: get(confirmedApproachingStationAtom),
  station: get(stationAtom),
  stations: get(stationsAtom),
  stationsCache: get(stationsCacheAtom),
  pendingStation: get(pendingStationAtom),
  pendingStations: get(pendingStationsAtom),
  selectedDirection: get(selectedDirectionAtom),
  selectedBound: get(selectedBoundAtom),
  wantedDestination: get(wantedDestinationAtom),
});

// 互換ファサード: 既存の setStationState(prev => ({ ...prev, x })) 形式の
// 書き込みを、変更があったフィールドのatomだけへ分配する。
// 読み取りで購読すると全フィールドの変更で再レンダーされるため、
// 新規コードでの読み取り購読には使わずフィールドatomを使うこと。
const stationState = atom(
  readStationState,
  (get, set, update: SetStateAction<StationState>) => {
    const prev = readStationState(get);
    const next = typeof update === 'function' ? update(prev) : update;
    // Once positioning takes over, a later stop at the same station is a new visit.
    const departure = get(displayDepartureAtom);
    const recovery = get(lastGpsRecoveryAtom);
    const visit = get(stationVisitAtom);
    if (departure || recovery || visit || get(etaAnchorAtom)) {
      const changedRoute =
        !sameRouteStation(prev.selectedBound, next.selectedBound) ||
        prev.selectedDirection !== next.selectedDirection ||
        !sameRouteStops(prev.stations, next.stations);
      if (changedRoute) set(etaAnchorAtom, null);
      if (
        visit &&
        (changedRoute || !sameRouteStation(visit.station, next.station))
      )
        set(stationVisitAtom, null);
      if (
        departure &&
        (changedRoute ||
          !sameRouteStation(prev.station, next.station) ||
          (prev.arrived !== next.arrived &&
            (next.arrived || departure.etaDeparture == null)))
      ) {
        set(clearImuDepartureAtom, departure.leg);
      }
      // The recovered visit is unique on this service. GPS can select either
      // line's station ID at a junction while still on the same platform.
      if (
        recovery &&
        (changedRoute ||
          !next.station ||
          (!getIsPass(
            next.station,
            visit && sameRouteStation(visit.station, next.station)
              ? visit.timestamp
              : get(locationAtom)?.timestamp
          ) &&
            !recovery.isRecoveredPlatform(next.station)))
      )
        set(lastGpsRecoveryAtom, null);
    }
    if (!Object.is(prev.arrived, next.arrived)) {
      set(arrivedAtom, next.arrived);
    }
    if (!Object.is(prev.approaching, next.approaching)) {
      set(approachingAtom, next.approaching);
    }
    // 駅リストの再取得・行先や方向の変更後は、前の行程の判定を使わない。
    const approachingStation =
      next.approaching &&
      next.stations === prev.stations &&
      next.selectedDirection === prev.selectedDirection &&
      sameRouteStation(next.selectedBound, prev.selectedBound)
        ? (next.approachingStation ?? null)
        : null;
    if (prev.approachingStation !== approachingStation) {
      set(confirmedApproachingStationAtom, approachingStation);
    }
    if (!Object.is(prev.station, next.station)) {
      set(stationAtom, next.station);
    }
    if (!Object.is(prev.stations, next.stations)) {
      set(stationsAtom, next.stations);
    }
    if (!Object.is(prev.stationsCache, next.stationsCache)) {
      set(stationsCacheAtom, next.stationsCache);
    }
    if (!Object.is(prev.pendingStation, next.pendingStation)) {
      set(pendingStationAtom, next.pendingStation);
    }
    if (!Object.is(prev.pendingStations, next.pendingStations)) {
      set(pendingStationsAtom, next.pendingStations);
    }
    if (!Object.is(prev.selectedDirection, next.selectedDirection)) {
      set(selectedDirectionAtom, next.selectedDirection);
    }
    if (!Object.is(prev.selectedBound, next.selectedBound)) {
      set(selectedBoundAtom, next.selectedBound);
    }
    if (prev.selectedBound && !next.selectedBound) {
      set(lastImuArrivalAtom, null);
      guidanceFor(get);
    }
    if (!Object.is(prev.wantedDestination, next.wantedDestination)) {
      set(wantedDestinationAtom, next.wantedDestination);
    }
  }
);

export default stationState;
