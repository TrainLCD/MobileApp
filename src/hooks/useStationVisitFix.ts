import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { type ExtractAtomValue, useAtomValue, useStore } from 'jotai';
import { useEffect } from 'react';
import { type Station, TransportType } from '~/@types/graphql';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import type { LineDirection } from '~/models/Bound';
import { gpsRecoveryStationAtom } from '~/store/atoms/imuArrival';
import { locationAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  confirmedGpsRecoveryAtom,
  selectedDirectionAtom,
  stationsAtom,
} from '~/store/atoms/station';
import {
  lastStationVisitFixAtom,
  positionVisitAtom,
} from '~/store/atoms/stationVisitFix';
import { getEffectiveArrivalThreshold } from '~/utils/accuracyBonus';
import getIsPass from '~/utils/isPass';
import { memoizeLastCalls } from '~/utils/memoizeLastCalls';
import {
  sameStop,
  stationVisitIndices,
  uniqueVisitIndex,
} from '~/utils/stationVisits';
import { useLoopLine } from './useLoopLine';
import { useNearestStation } from './useNearestStation';
import { useNextStation } from './useNextStation';
import { useThreshold } from './useThreshold';

const identifiesStop = (
  fix: LocationObject,
  station: Station,
  current: Station,
  radius: number
) => {
  const { accuracy } = fix.coords;
  if (
    accuracy == null ||
    !Number.isFinite(accuracy) ||
    accuracy < 0 ||
    station.latitude == null ||
    station.longitude == null ||
    current.latitude == null ||
    current.longitude == null
  )
    return false;
  return (
    getDistance(fix.coords, {
      latitude: station.latitude,
      longitude: station.longitude,
    }) <= radius &&
    getDistance(fix.coords, {
      latitude: current.latitude,
      longitude: current.longitude,
    }) > accuracy
  );
};

type Visit = ExtractAtomValue<typeof positionVisitAtom>;
// On a loop, only the arc travelled from the origin of this visit is known to
// be behind the train. The rest of the circle can legitimately be ahead.
const isBehindVisit = memoizeLastCalls(
  (
    visit: NonNullable<Visit>,
    station: Station,
    stations: Station[],
    direction: LineDirection,
    loop: boolean
  ) => {
    const visits = stationVisitIndices(stations);
    const indexOf = (target: Station) =>
      uniqueVisitIndex(visits, (rows) =>
        rows.some((i) => sameStop(stations[i], target))
      );
    const current = indexOf(visit.station);
    const candidate = indexOf(station);
    if (current < 0 || candidate < 0 || current === candidate) return false;
    if (!loop)
      return direction === 'INBOUND'
        ? candidate < current
        : candidate > current;
    if (!visit.origin) return false;
    const origin = indexOf(visit.origin);
    if (origin < 0) return false;
    const stepsToCurrent = (index: number) =>
      ((current - index) * (direction === 'INBOUND' ? -1 : 1) + visits.length) %
      visits.length;
    return stepsToCurrent(candidate) <= stepsToCurrent(origin);
  },
  4
);

// All display surfaces use the decision made by the station updater, including
// surfaces mounted between the first and second observation of a possible return.
// A second render of the same observation cannot confirm a return to an earlier stop.
export const useStationVisitFix = (record = false) => {
  const store = useStore();
  const fix = useAtomValue(locationAtom);
  const visit = useAtomValue(positionVisitAtom);
  const stations = useAtomValue(stationsAtom);
  const direction = useAtomValue(selectedDirectionAtom);
  const simulation = useAtomValue(autoModeEnabledAtom);
  const recovery = useAtomValue(gpsRecoveryStationAtom);
  const recovered = useAtomValue(confirmedGpsRecoveryAtom);
  const nearest = useNearestStation();
  const next = useNextStation();
  const { isLoopLine } = useLoopLine();
  const { arrivedThreshold } = useThreshold();
  const previous = store.get(lastStationVisitFixAtom);
  const now = Date.now();
  const superseded = !!(
    fix &&
    previous &&
    previous.visit === visit &&
    previous.fix !== fix &&
    previous.fix.timestamp <= now &&
    fix.timestamp <= previous.fix.timestamp
  );
  let candidate: Station | undefined;
  let held = false;
  if (
    visit &&
    fix &&
    !simulation &&
    !getIsPass(visit.station, visit.timestamp) &&
    (visit.station.line?.transportType ?? visit.station.transportType) ===
      TransportType.Rail
  ) {
    // When the system clock moves backwards the tracking pipeline starts a new epoch.
    held =
      visit.timestamp <= now &&
      (fix.timestamp < visit.timestamp ||
        (visit.source === 'imu' && fix.timestamp === visit.timestamp));
    if (superseded) held = true;
    // A coarse fix near a later station can still cover the next scheduled
    // stop. Keep the visit until a fix distinguishes them.
    if (
      visit.source !== 'manual' &&
      !recovery &&
      !recovered &&
      next &&
      nearest &&
      !sameStop(nearest, visit.station) &&
      !sameStop(nearest, next) &&
      !getIsPass(nearest, fix.timestamp) &&
      next.latitude != null &&
      next.longitude != null &&
      fix.coords.accuracy != null &&
      Number.isFinite(fix.coords.accuracy) &&
      getDistance(fix.coords, {
        latitude: next.latitude,
        longitude: next.longitude,
      }) <= fix.coords.accuracy &&
      !getIsPass(next, fix.timestamp)
    )
      held = true;
    if (
      !held &&
      !recovery &&
      !recovered &&
      nearest &&
      direction &&
      !sameStop(visit.station, nearest) &&
      !(next && sameStop(next, nearest)) &&
      isBehindVisit(visit, nearest, stations, direction, isLoopLine)
    ) {
      const age = now - fix.timestamp;
      const accuracy = fix.coords.accuracy;
      const radius = getEffectiveArrivalThreshold(
        arrivedThreshold,
        accuracy,
        null
      );
      // A position still clustered around the old platform is not evidence
      // of a return after an independent IMU arrival or manual correction.
      const reference =
        previous?.visit === visit &&
        previous.usable &&
        previous.usable.timestamp > visit.timestamp
          ? previous.usable
          : visit.referenceFix;
      const independent = visit.source !== 'gps';
      const repeatsOldPosition =
        independent &&
        reference &&
        reference !== fix &&
        identifiesStop(reference, nearest, visit.station, radius) &&
        getDistance(reference.coords, fix.coords) <=
          (reference.coords.accuracy ?? 0) + (fix.coords.accuracy ?? 0);
      if (
        !repeatsOldPosition &&
        age >= 0 &&
        age <= LOCATION_TIME_INTERVAL &&
        identifiesStop(
          fix,
          nearest,
          visit.station,
          independent ? arrivedThreshold - (accuracy ?? 0) : radius
        )
      )
        candidate = nearest;

      held = !(
        candidate &&
        previous?.visit === visit &&
        previous.candidate &&
        sameStop(previous.candidate, candidate) &&
        (previous.fix.timestamp < fix.timestamp ||
          (previous.fix === fix && !previous.held))
      );
    }
  }
  const usable = held ? (previous?.usable ?? null) : fix;
  useEffect(() => {
    if (
      record &&
      !superseded &&
      store.get(locationAtom) === fix &&
      store.get(positionVisitAtom) === visit &&
      fix &&
      (previous?.fix !== fix ||
        previous.visit !== visit ||
        previous.held !== held)
    ) {
      store.set(lastStationVisitFixAtom, {
        fix,
        visit,
        candidate,
        held,
        usable,
      });
    }
  }, [
    record,
    store,
    previous,
    fix,
    visit,
    candidate,
    held,
    usable,
    superseded,
  ]);
  return {
    held,
    location: usable,
    correctedStation: held ? undefined : candidate,
  };
};
