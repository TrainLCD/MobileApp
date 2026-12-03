import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom, type ExtractAtomValue, type Getter } from 'jotai';
import type { Station } from '~/@types/graphql';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import {
  ARRIVED_MAX_THRESHOLD,
  ARRIVED_MIN_THRESHOLD,
  BAD_ACCURACY_THRESHOLD,
} from '~/constants/threshold';
import type { RouteStop } from '~/lib/imuShadow';
import { getAccuracyBonus } from '~/utils/accuracyBonus';
import { locationAtom } from './location';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import { autoModeEnabledAtom, stationForHeaderAtom } from './navigation';
import stationState, {
  activeImuDepartureAtom,
  approachingAtom,
  arrivedAtom,
  type ImuLegContext,
  lastGpsRecoveryAtom,
  lastImuArrivalAtom,
  sameRouteStation,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from './station';

// Fresh underground fixes can cover both ends of the active leg.
const coversBothStops = (
  fix: LocationObject | null,
  { origin, target }: Pick<ImuLegContext, 'origin' | 'target'>
) => {
  const accuracy = fix?.coords?.accuracy;
  if (!fix || accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0)
    return false;
  return [origin, target].every(
    ({ latitude, longitude }) =>
      latitude != null &&
      longitude != null &&
      getDistance(fix.coords, { latitude, longitude }) <= accuracy
  );
};

const sameStop = (a: Station, b: Station) =>
  (a.id != null && a.id === b.id) ||
  (a.groupId != null && a.groupId === b.groupId);

const matchesRouteStop = (station: Station, stop: RouteStop) =>
  (station.id != null && station.id === stop.stationId) ||
  (station.groupId != null && station.groupId === stop.stationGroupId);

// A station result identifies the overlapping fix that needs rollback protection.
type FixDecision = 'hold' | 'use-gps' | Station;

const classifyCoarseFix = (
  fix: LocationObject | null,
  { target, stations, etaRoute }: ImuLegContext,
  recovery: 'target-only' | 'after-arrival' | { targetArrivalMs: number }
): FixDecision => {
  const accuracy = fix?.coords?.accuracy;
  if (!fix || accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0)
    return 'hold';
  if (accuracy < BAD_ACCURACY_THRESHOLD) return 'use-gps';

  let targetDistance = Number.POSITIVE_INFINITY;
  let candidate: Station | undefined;
  let candidateDistance = Number.POSITIVE_INFINITY;
  for (const station of stations) {
    const { latitude, longitude } = station;
    if (latitude == null || longitude == null) return 'hold';
    const distance = getDistance(fix.coords, { latitude, longitude });
    if (!Number.isFinite(distance)) return 'hold';
    if (distance > accuracy) continue;
    if (sameStop(station, target)) {
      targetDistance = Math.min(targetDistance, distance);
      continue;
    }
    if (candidate && !sameStop(candidate, station)) return 'hold';
    candidate ??= station;
    candidateDistance = Math.min(candidateDistance, distance);
  }
  if (!candidate) return Number.isFinite(targetDistance) ? 'use-gps' : 'hold';
  if (recovery === 'target-only' || !etaRoute) return 'hold';

  const overlapsTarget = Number.isFinite(targetDistance);
  if (overlapsTarget) {
    // Require an arrival even with the smallest GPS arrival radius, and rule
    // out the old target even with the largest. The error circle can cover both.
    const bonus = getAccuracyBonus(accuracy);
    if (
      recovery === 'after-arrival' ||
      targetDistance <= ARRIVED_MAX_THRESHOLD + bonus ||
      candidateDistance >= ARRIVED_MIN_THRESHOLD + bonus
    )
      return 'hold';
    const followingStop = etaRoute.stops.find(
      (stop, i) =>
        i > etaRoute.targetIndex &&
        stop.stopsHere &&
        !matchesRouteStop(target, stop)
    );
    const targetMinutes =
      etaRoute.stops[etaRoute.targetIndex]?.cumulativeMinutes;
    if (
      followingStop?.cumulativeMinutes == null ||
      targetMinutes == null ||
      !matchesRouteStop(candidate, followingStop)
    )
      return 'hold';
    // Arrival-to-arrival includes the dwell at the missed stop.
    const remainingMs =
      (followingStop.cumulativeMinutes - targetMinutes) * 60_000;
    if (
      !Number.isFinite(remainingMs) ||
      remainingMs <= 0 ||
      fix.timestamp < recovery.targetArrivalMs + remainingMs
    )
      return 'hold';
  }

  // A junction may have adjacent rows with different IDs. A separate visit to
  // the same platform (including a pass) cannot be distinguished by its fix.
  let lastIndex: number | undefined;
  let stopsHere = false;
  for (const [index, stop] of etaRoute.stops.entries()) {
    if (!matchesRouteStop(candidate, stop)) continue;
    if (
      index <= etaRoute.targetIndex ||
      (lastIndex != null && index !== lastIndex + 1)
    )
      return 'hold';
    lastIndex = index;
    stopsHere ||= stop.stopsHere === true;
  }
  if (!stopsHere) return 'hold';
  return overlapsTarget ? candidate : 'use-gps';
};

type Departure = NonNullable<ExtractAtomValue<typeof activeImuDepartureAtom>>;
const classifyDepartureFix = (
  fix: LocationObject | null,
  departure: Departure
): FixDecision => {
  if (coversBothStops(fix, departure)) return 'hold';
  const eta = departure.etaDeparture;
  if (!eta) return 'use-gps';
  if (!fix || fix.timestamp <= eta.observedAtMs) return 'hold';
  const seconds = departure.leg.etaSeconds;
  const targetArrivalMs =
    seconds == null ? null : eta.observedAtMs + seconds * 1000;
  return classifyCoarseFix(
    fix,
    departure,
    targetArrivalMs != null && fix.timestamp >= targetArrivalMs
      ? { targetArrivalMs }
      : 'target-only'
  );
};

// Delayed fixes observed before arrival can still be delivered during the same ride.
export const holdingImuArrivalAtom = atom((get) => {
  const fix = get(locationAtom);
  const last = get(lastImuArrivalAtom);
  return (
    !!last &&
    ((fix?.timestamp ?? Number.NEGATIVE_INFINITY) <= last.arrivedAtMs ||
      coversBothStops(fix, last) ||
      (last.usedLegEta &&
        classifyCoarseFix(fix, last, 'after-arrival') === 'hold')) &&
    last.correction === get(manualStationCorrectionAtom) &&
    last.stations === get(stationsAtom) &&
    last.target === get(stationAtom) &&
    last.bound === get(selectedBoundAtom) &&
    last.direction === get(selectedDirectionAtom) &&
    !get(autoModeEnabledAtom)
  );
});

export const heldEtaArrivalStationAtom = atom((get) => {
  const last = get(lastImuArrivalAtom);
  return last?.usedLegEta && get(holdingImuArrivalAtom) ? last.target : null;
});

const departureFixAtom = atom((get): FixDecision => {
  const departure = get(activeImuDepartureAtom);
  return departure
    ? classifyDepartureFix(get(locationAtom), departure)
    : 'use-gps';
});

// Let GPS confirm the recovery fix and refresh its ETA anchor. Hold subsequent
// coarse fixes only when the nearest station is the missed stop and both stops
// are still inside the error circle. Forward fixes remain available to GPS.
const wouldUndoGpsRecovery = (get: Getter) => {
  const recovery = get(lastGpsRecoveryAtom);
  if (
    !recovery ||
    get(autoModeEnabledAtom) ||
    recovery.correction !== get(manualStationCorrectionAtom)
  )
    return false;
  const fix = get(locationAtom);
  const accuracy = fix?.coords?.accuracy;
  if (
    !fix ||
    accuracy == null ||
    !Number.isFinite(accuracy) ||
    accuracy < BAD_ACCURACY_THRESHOLD
  )
    return false;
  let missed = Number.POSITIVE_INFINITY;
  let arrived = Number.POSITIVE_INFINITY;
  let nearest = Number.POSITIVE_INFINITY;
  for (const station of get(stationsAtom)) {
    const { latitude, longitude } = station;
    if (latitude == null || longitude == null) continue;
    const distance = getDistance(fix.coords, { latitude, longitude });
    nearest = Math.min(nearest, distance);
    if (sameStop(station, recovery.missed)) missed = Math.min(missed, distance);
    if (sameStop(station, recovery.arrived))
      arrived = Math.min(arrived, distance);
  }
  return missed === nearest && missed <= accuracy && arrived <= accuracy;
};

export const holdingImuProgressAtom = atom(
  (get) =>
    get(holdingImuArrivalAtom) ||
    get(departureFixAtom) === 'hold' ||
    wouldUndoGpsRecovery(get)
);

export const applyGpsRecoveryAtom = atom(
  null,
  (get, set, station: Station, fix: LocationObject) => {
    const departure = get(activeImuDepartureAtom);
    const candidate = get(departureFixAtom);
    if (
      !departure ||
      get(locationAtom) !== fix ||
      typeof candidate !== 'object' ||
      !sameStop(candidate, station)
    )
      return false;

    set(stationState, (prev) => ({
      ...prev,
      station,
      arrived: true,
      approaching: false,
    }));
    set(stationForHeaderAtom, station);
    set(lastGpsRecoveryAtom, {
      missed: departure.target,
      arrived: station,
      correction: departure.correction,
    });
    return true;
  }
);

const mayUseImu = (
  get: Getter,
  ctx: ImuLegContext,
  atMs: number,
  departure: Departure | null
) => {
  const fix = get(locationAtom);
  const correction = get(manualStationCorrectionAtom);
  return !(
    get(autoModeEnabledAtom) ||
    get(stationAtom) !== ctx.origin ||
    get(stationsAtom) !== ctx.stations ||
    get(selectedBoundAtom) !== ctx.bound ||
    get(selectedDirectionAtom) !== ctx.direction ||
    (correction &&
      correction.location === fix &&
      correction.stations === ctx.stations) ||
    (fix &&
      atMs - fix.timestamp <= LOCATION_TIME_INTERVAL &&
      !coversBothStops(fix, ctx) &&
      !(departure && get(departureFixAtom) === 'hold'))
  );
};

export const applyImuArrivalAtom = atom(
  null,
  (get, set, ctx: ImuLegContext) => {
    const arrivedAtMs = Date.now();
    const departure = get(activeImuDepartureAtom);
    const matchingDeparture =
      departure && sameRouteStation(departure.target, ctx.target)
        ? departure
        : null;
    if (!mayUseImu(get, ctx, arrivedAtMs, matchingDeparture)) return false;
    set(lastGpsRecoveryAtom, null);
    set(lastImuArrivalAtom, {
      ...ctx,
      arrivedAtMs,
      usedLegEta: matchingDeparture?.etaDeparture != null,
      correction: get(manualStationCorrectionAtom),
    });
    set(stationAtom, ctx.target);
    set(approachingAtom, false);
    set(arrivedAtom, true);
    set(stationForHeaderAtom, ctx.target);
    return true;
  }
);
