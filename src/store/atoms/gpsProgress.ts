import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom } from 'jotai';
import type { Station } from '~/@types/graphql';
import { point, type RideGuidance } from '~/lib/rideGuidance/engine';
import type {
  RecoveryDistances,
  RecoveryScan,
  Rollback,
} from '~/lib/rideGuidance/queries';
import { memoizeLastCalls, memoizeWeak } from '~/utils/memoizeLastCalls';
import type { AppLocation } from '~/utils/osLocation';
import { sameStop } from '~/utils/stationVisits';

// Shared by the location pipeline and station transitions without importing the pipeline.
export const locationAtom = atom<AppLocation | null>(null);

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
      rideKey: symbol;
    })
  | null
>(null);

// Do not search the timetable for every stop on every fix. First collect
// all ties, then look up visit order and return times for those rows only.
const recoveryPlatforms = memoizeWeak((visit: RecoveredVisit) =>
  memoizeLastCalls(
    (stations: Station[], current: Station | null) =>
      stations.map((station) => ({
        center: point(station),
        recovered: visit.isRecoveredPlatform(station),
        current: !!current && sameStop(station, current),
      })),
    1
  )
);

function recoveryDistances(input: RecoveryScan): RecoveryDistances {
  const nearest: number[] = [];
  let best = Number.POSITIVE_INFINITY;
  let recovered: number | null = null;
  let current: number | null = null;
  for (const [index, platform] of input.platforms.entries()) {
    if (!platform.center) continue;
    const distance = getDistance(input.point, platform.center);
    if (platform.recovered)
      recovered = Math.min(recovered ?? distance, distance);
    if (platform.current) current = Math.min(current ?? distance, distance);
    if (distance < best) {
      best = distance;
      nearest.length = 0;
    }
    if (distance === best) nearest.push(index);
  }
  return { nearest, recovered, current };
}

function rollback(input: Rollback) {
  const { accuracy, currentIndex, recoveredIndex } = input;
  const covers = (distance: number | null) =>
    accuracy == null ||
    accuracy <= 0 ||
    distance == null ||
    distance <= accuracy;
  // The GPS cursor can pass additional platforms before the next confirmed
  // stop. Protect both it and the recovered stop while a fix overlaps either.
  return input.candidates.some(
    (s) =>
      !s.next &&
      s.index >= 0 &&
      !s.scheduledReturn &&
      ((!s.recovered &&
        s.index < recoveredIndex &&
        covers(input.recoveredDistance)) ||
        (!s.current && s.index < currentIndex && covers(input.currentDistance)))
  );
}

export const wouldUndoGpsRecovery = (
  engine: RideGuidance,
  fix: LocationObject,
  stations: Station[],
  visit: RecoveredVisit,
  current: Station | null
) => {
  const center = point(fix.coords);
  if (!center) return false;
  const platforms = recoveryPlatforms(visit)(stations, current);
  const scan: RecoveryScan = { op: 'recoveryScan', point: center, platforms };
  const distances = engine.query(scan, () => recoveryDistances(scan));
  if (!distances) return true;
  const currentIndex =
    current && !visit.isRecoveredPlatform(current)
      ? visit.indexOfStation(current, visit.index + 1)
      : -1;
  const next = visit.nextStation;
  const input: Rollback = {
    op: 'rollback',
    accuracy: Number.isFinite(fix.coords.accuracy) ? fix.coords.accuracy : null,
    recoveredDistance: distances.recovered,
    currentDistance: distances.current,
    recoveredIndex: visit.index,
    currentIndex,
    candidates: distances.nearest.map((i) => {
      const station = stations[i];
      const { current, recovered } = platforms[i];
      const index = visit.indexOfStation(station);
      // The same platform can be passed before the cursor and served on return.
      const scheduledReturn =
        index >= 0 &&
        index < Math.max(currentIndex, visit.index) &&
        visit.indexOfStation(
          station,
          Math.max(currentIndex, visit.index + 1)
        ) >= 0 &&
        distances.nearest.some((j) => {
          const other = stations[j];
          return (
            other.id === station.id &&
            other.latitude === station.latitude &&
            other.longitude === station.longitude &&
            visit.isScheduledReturn(other, fix.timestamp)
          );
        });
      return {
        index,
        current,
        recovered,
        scheduledReturn,
        next:
          !!next &&
          sameStop(station, next) &&
          (station.id === next.id ||
            (station.latitude === next.latitude &&
              station.longitude === next.longitude)),
      };
    }),
  };
  return engine.query(input, () => rollback(input));
};
