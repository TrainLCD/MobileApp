import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom, type ExtractAtomValue } from 'jotai';
import type { Station } from '~/@types/graphql';
import { BAD_ACCURACY_THRESHOLD } from '~/constants/threshold';
import { sameStop } from '~/utils/stationVisits';
import type { manualStationCorrectionAtom } from './manualStationCorrection';

// Shared by the location pipeline and station transitions without importing the pipeline.
export const lastPreciseFixTimeAtom = atom<number | null>(null);
type Fix = LocationObject | null;
export const locationAtom = atom(
  null as Fix,
  (get, set, update: Fix | ((prev: Fix) => Fix)) => {
    const fix =
      typeof update === 'function' ? update(get(locationAtom)) : update;
    const accuracy = fix?.coords?.accuracy;
    if (!fix) set(lastPreciseFixTimeAtom, null);
    else if (
      accuracy != null &&
      accuracy > 0 &&
      accuracy < BAD_ACCURACY_THRESHOLD
    )
      set(lastPreciseFixTimeAtom, fix.timestamp);
    set(locationAtom, fix);
  }
);

// GPS can pick a passing line-specific alias at a shared station. Only use
// the served platform while the observation still covers that platform.
export const resolveRecoveryPlatform = (
  nearest: Station | undefined,
  visit: RecoveredVisit | null,
  fix: LocationObject | null
) => {
  if (
    !nearest ||
    !visit ||
    visit.servesPlatform(nearest) ||
    !visit.isRecoveredPlatform(nearest)
  )
    return nearest;
  const platform = visit.arrived;
  const { latitude, longitude } = platform;
  if (latitude == null || longitude == null) return nearest;
  if (latitude === nearest.latitude && longitude === nearest.longitude)
    return platform;
  const accuracy = fix?.coords.accuracy;
  return fix &&
    accuracy != null &&
    Number.isFinite(accuracy) &&
    accuracy > 0 &&
    getDistance(fix.coords, { latitude, longitude }) <= accuracy
    ? platform
    : nearest;
};

export type RecoveredVisit = {
  atTimetableEnd: boolean;
  servesPlatform: (station: Station) => boolean;
  isRecoveredPlatform: (station: Station) => boolean;
  isScheduledReturn: (station: Station, atMs: number) => boolean;
  index: number;
  indexOfStation: (station: Station, start?: number) => number;
  arrived: Station;
  nextStation?: Station;
};

export const lastUsableRecoveryFixAtom = atom<LocationObject | null>(null);

export const lastGpsRecoveryAtom = atom<
  | (RecoveredVisit & {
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
    if (visit.isRecoveredPlatform(station)) {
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
    current && !visit.isRecoveredPlatform(current)
      ? visit.indexOfStation(current, visit.index + 1)
      : -1;
  return nearest.some((station) => {
    const next = visit.nextStation;
    if (
      next &&
      sameStop(station, next) &&
      (station.id === next.id ||
        (station.latitude === next.latitude &&
          station.longitude === next.longitude))
    )
      return false;
    const index = visit.indexOfStation(station);
    if (index < 0) return false;
    const backwards =
      (!visit.isRecoveredPlatform(station) &&
        index < visit.index &&
        covers(recoveredDistance)) ||
      (current &&
        !sameStop(station, current) &&
        index < currentIndex &&
        covers(currentDistance));
    if (!backwards) return false;
    const later = visit.indexOfStation(
      station,
      Math.max(currentIndex, visit.index + 1)
    );
    if (later < 0) return true;
    // The same platform can be passed before the cursor and served on the return.
    return !nearest.some(
      (other) =>
        other.id === station.id &&
        other.latitude === station.latitude &&
        other.longitude === station.longitude &&
        visit.isScheduledReturn(other, fix.timestamp)
    );
  });
};
