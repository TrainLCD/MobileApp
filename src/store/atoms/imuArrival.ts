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
import {
  activeImuDepartureAtom,
  approachingAtom,
  arrivedAtom,
  type ImuLegContext,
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

// Only an overdue departure can use a fix whose error circle still includes the missed target.
const holdCoarseFix = (
  fix: LocationObject | null,
  { target, stations, etaRoute }: ImuLegContext,
  recovery: 'target-only' | 'overdue-leg' | 'after-arrival'
) => {
  const accuracy = fix?.coords?.accuracy;
  if (!fix || accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0)
    return true;
  if (accuracy < BAD_ACCURACY_THRESHOLD) return false;

  let targetDistance = Number.POSITIVE_INFINITY;
  let candidate: Station | undefined;
  let candidateDistance = Number.POSITIVE_INFINITY;
  for (const station of stations) {
    const { latitude, longitude } = station;
    if (latitude == null || longitude == null) return true;
    const distance = getDistance(fix.coords, { latitude, longitude });
    if (!Number.isFinite(distance)) return true;
    if (distance > accuracy) continue;
    if (sameStop(station, target)) {
      targetDistance = Math.min(targetDistance, distance);
      continue;
    }
    if (candidate && !sameStop(candidate, station)) return true;
    candidate ??= station;
    candidateDistance = Math.min(candidateDistance, distance);
  }
  if (!candidate) return targetDistance === Number.POSITIVE_INFINITY;
  if (recovery === 'target-only' || !etaRoute) return true;

  if (targetDistance !== Number.POSITIVE_INFINITY) {
    // Require an arrival even with the smallest GPS arrival radius, and rule
    // out the old target even with the largest. The error circle can cover both.
    const bonus = getAccuracyBonus(accuracy);
    if (
      recovery !== 'overdue-leg' ||
      targetDistance <= ARRIVED_MAX_THRESHOLD + bonus ||
      candidateDistance >= ARRIVED_MIN_THRESHOLD + bonus
    )
      return true;
    const followingStop = etaRoute.stops.find(
      (stop, i) =>
        i > etaRoute.targetIndex &&
        stop.stopsHere &&
        !matchesRouteStop(target, stop)
    );
    if (!followingStop || !matchesRouteStop(candidate, followingStop))
      return true;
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
      return true;
    lastIndex = index;
    stopsHere ||= stop.stopsHere === true;
  }
  return !stopsHere;
};

type Departure = NonNullable<ExtractAtomValue<typeof activeImuDepartureAtom>>;
const holdFixAfterDeparture = (
  fix: LocationObject | null,
  departure: Departure
) => {
  const eta = departure.etaDeparture;
  if (!eta) return false;
  if (!fix || fix.timestamp <= eta.observedAtMs) return true;
  const seconds = departure.leg.etaSeconds;
  return holdCoarseFix(
    fix,
    departure,
    seconds != null && fix.timestamp >= eta.observedAtMs + seconds * 1000
      ? 'overdue-leg'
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
      (last.usedLegEta && holdCoarseFix(fix, last, 'after-arrival'))) &&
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

export const holdingImuProgressAtom = atom((get) => {
  if (get(holdingImuArrivalAtom)) return true;
  const departure = get(activeImuDepartureAtom);
  if (!departure) return false;
  const fix = get(locationAtom);
  return (
    coversBothStops(fix, departure) || holdFixAfterDeparture(fix, departure)
  );
});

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
      !(departure && holdFixAfterDeparture(fix, departure)))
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
