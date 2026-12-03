import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom, type ExtractAtomValue } from 'jotai';
import type { Station } from '~/@types/graphql';
import type { RouteStop } from '~/lib/imuShadow';
import type { manualStationCorrectionAtom } from './manualStationCorrection';

// Shared by the location pipeline and station transitions without importing the pipeline.
export const locationAtom = atom<LocationObject | null>(null);

export const sameStop = (a: Station, b: Station) =>
  (a.id != null && a.id === b.id) ||
  (a.groupId != null && a.groupId === b.groupId);

export const matchesRouteStop = (station: Station, stop: RouteStop) =>
  (station.id != null && station.id === stop.stationId) ||
  (station.groupId != null && station.groupId === stop.stationGroupId);

export type RecoveredVisit = {
  stops: readonly RouteStop[];
  index: number;
  arrived: Station;
  nextStation?: Station;
};

export const lastGpsRecoveryAtom = atom<
  | (RecoveredVisit & {
      lastUsableFix: LocationObject;
      correction: ExtractAtomValue<typeof manualStationCorrectionAtom>;
    })
  | null
>(null);

// Determine direction from the service's visit order. A return to an earlier
// station needs a fix that excludes the recovered platform, including its aliases.
export const wouldUndoGpsRecovery = (
  fix: LocationObject,
  stations: Station[],
  visit: RecoveredVisit,
  current: Station | null
) => {
  const nearest: Station[] = [];
  let nearestDistance = Number.POSITIVE_INFINITY;
  let recoveredDistance = Number.POSITIVE_INFINITY;
  let currentDistance = Number.POSITIVE_INFINITY;
  for (const station of stations) {
    const { latitude, longitude } = station;
    if (latitude == null || longitude == null) continue;
    const distance = getDistance(fix.coords, { latitude, longitude });
    if (sameStop(station, visit.arrived)) {
      recoveredDistance = Math.min(recoveredDistance, distance);
    }
    if (current && sameStop(station, current))
      currentDistance = Math.min(currentDistance, distance);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest.length = 0;
    }
    if (distance === nearestDistance) nearest.push(station);
  }
  const accuracy = fix.coords.accuracy;
  const covers = (distance: number) =>
    !(
      accuracy != null &&
      Number.isFinite(accuracy) &&
      accuracy > 0 &&
      Number.isFinite(distance) &&
      distance > accuracy
    );
  // The GPS cursor can pass additional platforms before the next confirmed stop.
  // Protect both the recovered stop and the newer cursor when a fix overlaps either.
  const currentIndex =
    current && !sameStop(current, visit.arrived)
      ? visit.stops.findIndex(
          (stop, i) => i > visit.index && matchesRouteStop(current, stop)
        )
      : -1;
  return nearest.some((station) => {
    if (visit.nextStation && sameStop(station, visit.nextStation)) return false;
    const index = visit.stops.findIndex((stop) =>
      matchesRouteStop(station, stop)
    );
    return (
      (!sameStop(station, visit.arrived) &&
        index < visit.index &&
        covers(recoveredDistance)) ||
      (current &&
        !sameStop(station, current) &&
        index < currentIndex &&
        covers(currentDistance))
    );
  });
};
