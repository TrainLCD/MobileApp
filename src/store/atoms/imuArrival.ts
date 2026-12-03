import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom, type ExtractAtomValue, type Getter } from 'jotai';
import type { Station } from '~/@types/graphql';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import {
  ARRIVED_MAX_THRESHOLD,
  BAD_ACCURACY_THRESHOLD,
} from '~/constants/threshold';
import { locationAtom, previousFixAtom } from './location';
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

// A newer fix must identify one physical stop. After the scheduled arrival it
// can also recover a missed stop from the service's direction-ordered ETA route.
const holdCoarseFix = (
  fix: LocationObject | null,
  { target, stations, etaRoute }: ImuLegContext,
  allowLaterStop: boolean
) => {
  const accuracy = fix?.coords?.accuracy;
  if (!fix || accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0)
    return true;
  if (accuracy < BAD_ACCURACY_THRESHOLD) return false;

  let candidate: Station | undefined;
  for (const station of stations) {
    const { latitude, longitude } = station;
    if (latitude == null || longitude == null) return true;
    if (getDistance(fix.coords, { latitude, longitude }) > accuracy) continue;
    if (candidate && !sameStop(candidate, station)) return true;
    candidate ??= station;
  }
  if (!candidate) return true;
  if (sameStop(candidate, target)) return false;
  if (!allowLaterStop || !etaRoute) return true;

  // A junction may have adjacent rows with different IDs. A separate visit to
  // the same platform (including a pass) cannot be distinguished by its fix.
  let lastIndex: number | undefined;
  let stopsHere = false;
  for (const [index, stop] of etaRoute.stops.entries()) {
    if (
      !(candidate.id != null && candidate.id === stop.stationId) &&
      !(candidate.groupId != null && candidate.groupId === stop.stationGroupId)
    )
      continue;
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
// Recover one missed stop only when two fixes independently put the train in
// the following scheduled stop's arrival zone after its own predicted arrival.
const confirmsFollowingStop = (
  departure: Departure,
  previous: LocationObject | null,
  current: LocationObject
) => {
  const { etaRoute, etaDeparture, leg, stations, origin } = departure;
  if (
    !previous ||
    !etaRoute ||
    !etaDeparture ||
    leg.etaSeconds == null ||
    current.timestamp - previous.timestamp < LOCATION_TIME_INTERVAL
  )
    return false;
  const { stops, targetIndex } = etaRoute;
  const target = stops[targetIndex];
  const following = stops.find(
    (stop, i) =>
      i > targetIndex &&
      stop.stopsHere &&
      stop.stationId !== target.stationId &&
      !(
        target.stationGroupId != null &&
        stop.stationGroupId === target.stationGroupId
      )
  );
  if (
    following?.stationId == null ||
    target.cumulativeMinutes == null ||
    following.cumulativeMinutes == null
  )
    return false;
  const minutes = following.cumulativeMinutes - target.cumulativeMinutes;
  if (
    !Number.isFinite(minutes) ||
    minutes <= 0 ||
    previous.timestamp <
      etaDeparture.observedAtMs + (leg.etaSeconds + minutes * 60) * 1000
  )
    return false;
  const matchesFollowing = (s: {
    stationId?: number | null;
    stationGroupId?: number | null;
  }) =>
    s.stationId === following.stationId ||
    (following.stationGroupId != null &&
      s.stationGroupId === following.stationGroupId);
  // Separate visits to the same platform cannot be distinguished spatially.
  const first = stops.findIndex(matchesFollowing);
  if (
    first <= targetIndex ||
    stops
      .slice(first + 1)
      .some(
        (s, i) => matchesFollowing(s) && !matchesFollowing(stops[first + i])
      )
  )
    return false;
  return [previous, current].every((fix) => {
    const accuracy = fix.coords?.accuracy;
    if (
      accuracy == null ||
      !Number.isFinite(accuracy) ||
      accuracy <= 0 ||
      origin.latitude == null ||
      origin.longitude == null ||
      getDistance(fix.coords, {
        latitude: origin.latitude,
        longitude: origin.longitude,
      }) <= accuracy
    )
      return false;
    let found = false;
    for (const station of stations) {
      if (station.latitude == null || station.longitude == null) return false;
      if (
        getDistance(fix.coords, {
          latitude: station.latitude,
          longitude: station.longitude,
        }) > ARRIVED_MAX_THRESHOLD
      )
        continue;
      if (
        !matchesFollowing({
          stationId: station.id,
          stationGroupId: station.groupId,
        })
      )
        return false;
      found = true;
    }
    return found;
  });
};

const holdFixAfterDeparture = (
  fix: LocationObject | null,
  departure: Departure,
  previous: LocationObject | null
) => {
  const eta = departure.etaDeparture;
  if (!eta) return false;
  if (!fix || fix.timestamp <= eta.observedAtMs) return true;
  const seconds = departure.leg.etaSeconds;
  return (
    holdCoarseFix(
      fix,
      departure,
      seconds != null && fix.timestamp >= eta.observedAtMs + seconds * 1000
    ) && !confirmsFollowingStop(departure, previous, fix)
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
      (last.usedLegEta && holdCoarseFix(fix, last, true))) &&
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
    coversBothStops(fix, departure) ||
    holdFixAfterDeparture(fix, departure, get(previousFixAtom))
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
      !(
        departure && holdFixAfterDeparture(fix, departure, get(previousFixAtom))
      ))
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
