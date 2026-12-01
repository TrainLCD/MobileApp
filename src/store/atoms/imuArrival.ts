import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom, type Getter } from 'jotai';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import { locationAtom } from './location';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import { autoModeEnabledAtom, stationForHeaderAtom } from './navigation';
import {
  activeImuDepartureAtom,
  approachingAtom,
  arrivedAtom,
  type ImuLegContext,
  lastImuArrivalAtom,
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

// Delayed fixes observed before arrival can still be delivered during the same ride.
export const holdingImuArrivalAtom = atom((get) => {
  const fix = get(locationAtom);
  const last = get(lastImuArrivalAtom);
  return (
    !!last &&
    ((fix?.timestamp ?? Number.NEGATIVE_INFINITY) <= last.arrivedAtMs ||
      coversBothStops(fix, last)) &&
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
  return !!departure && coversBothStops(get(locationAtom), departure);
});

const mayUseImu = (get: Getter, ctx: ImuLegContext, atMs: number) => {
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
      !coversBothStops(fix, ctx))
  );
};

export const applyImuArrivalAtom = atom(
  null,
  (get, set, ctx: ImuLegContext) => {
    const arrivedAtMs = Date.now();
    if (!mayUseImu(get, ctx, arrivedAtMs)) return false;
    set(lastImuArrivalAtom, {
      ...ctx,
      arrivedAtMs,
      correction: get(manualStationCorrectionAtom),
    });
    set(stationAtom, ctx.target);
    set(approachingAtom, false);
    set(arrivedAtom, true);
    set(stationForHeaderAtom, ctx.target);
    return true;
  }
);
