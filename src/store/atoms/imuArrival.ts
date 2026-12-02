import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom, type Getter } from 'jotai';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import { BAD_ACCURACY_THRESHOLD } from '~/constants/threshold';
import { locationAtom } from './location';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import { autoModeEnabledAtom, stationForHeaderAtom } from './navigation';
import {
  activeImuDepartureAtom,
  approachingAtom,
  arrivedAtom,
  type ImuEtaDeparture,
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

// A coarse fix at a platform can still identify that stop on a widely spaced line.
const holdCoarseFix = (
  fix: LocationObject | null,
  { target, stations }: ImuLegContext
) => {
  const accuracy = fix?.coords?.accuracy;
  if (accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0 || !fix)
    return true;
  if (accuracy < BAD_ACCURACY_THRESHOLD) return false;
  if (
    target.latitude == null ||
    target.longitude == null ||
    getDistance(fix.coords, {
      latitude: target.latitude,
      longitude: target.longitude,
    }) > accuracy
  )
    return true;
  return stations.some((station) => {
    if (
      station.id === target.id ||
      (target.groupId != null && station.groupId === target.groupId)
    )
      return false;
    return (
      station.latitude == null ||
      station.longitude == null ||
      getDistance(fix.coords, {
        latitude: station.latitude,
        longitude: station.longitude,
      }) <= accuracy
    );
  });
};

const holdFixAfterDeparture = (
  fix: LocationObject | null,
  ctx: ImuLegContext,
  departure?: ImuEtaDeparture
) =>
  departure != null &&
  ((fix?.timestamp ?? 0) <= departure.observedAtMs || holdCoarseFix(fix, ctx));

// Delayed fixes observed before arrival can still be delivered during the same ride.
export const holdingImuArrivalAtom = atom((get) => {
  const fix = get(locationAtom);
  const last = get(lastImuArrivalAtom);
  return (
    !!last &&
    ((fix?.timestamp ?? Number.NEGATIVE_INFINITY) <= last.arrivedAtMs ||
      coversBothStops(fix, last) ||
      (last.usedLegEta && holdCoarseFix(fix, last))) &&
    last.correction === get(manualStationCorrectionAtom) &&
    last.stations === get(stationsAtom) &&
    last.target === get(stationAtom) &&
    last.bound === get(selectedBoundAtom) &&
    last.direction === get(selectedDirectionAtom) &&
    !get(autoModeEnabledAtom)
  );
});

export const holdingImuProgressAtom = atom((get) => {
  if (get(holdingImuArrivalAtom)) return true;
  const departure = get(activeImuDepartureAtom);
  if (!departure) return false;
  const fix = get(locationAtom);
  return (
    coversBothStops(fix, departure) ||
    holdFixAfterDeparture(fix, departure, departure.etaDeparture)
  );
});

const mayUseImu = (
  get: Getter,
  ctx: ImuLegContext,
  atMs: number,
  eta?: ImuEtaDeparture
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
      !holdFixAfterDeparture(fix, ctx, eta))
  );
};

export const applyImuArrivalAtom = atom(
  null,
  (get, set, ctx: ImuLegContext) => {
    const arrivedAtMs = Date.now();
    const departure = get(activeImuDepartureAtom);
    const eta =
      departure && sameRouteStation(departure.target, ctx.target)
        ? departure.etaDeparture
        : undefined;
    if (!mayUseImu(get, ctx, arrivedAtMs, eta)) return false;
    set(lastImuArrivalAtom, {
      ...ctx,
      arrivedAtMs,
      usedLegEta: eta != null,
      correction: get(manualStationCorrectionAtom),
    });
    set(stationAtom, ctx.target);
    set(approachingAtom, false);
    set(arrivedAtom, true);
    set(stationForHeaderAtom, ctx.target);
    return true;
  }
);
