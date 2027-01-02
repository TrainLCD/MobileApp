import getDistance from 'geolib/es/getDistance';
import { type ExtractAtomValue, useAtomValue, useStore } from 'jotai';
import { useEffect } from 'react';
import { type Station, TransportType } from '~/@types/graphql';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import { ARRIVED_MIN_THRESHOLD } from '~/constants/threshold';
import {
  observation,
  point,
  rideGuidanceAtom,
} from '~/lib/rideGuidance/engine';
import type { VisitFix, VisitResult } from '~/lib/rideGuidance/queries';
import type { LineDirection } from '~/models/Bound';
import { gpsRecoveryStationAtom } from '~/store/atoms/imuArrival';
import { locationAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  activeImuDepartureAtom,
  confirmedGpsRecoveryAtom,
  displayArrivedAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import {
  lastStationVisitFixAtom,
  positionVisitAtom,
} from '~/store/atoms/stationVisitFix';
import { getEffectiveArrivalThreshold } from '~/utils/accuracyBonus';
import { fixConfirmsEarlyStop } from '~/utils/imuStopRecovery';
import getIsPass from '~/utils/isPass';
import { memoizeLastCalls } from '~/utils/memoizeLastCalls';
import { MIN_RAIL_MOVING_SPEED_MPS } from '~/utils/railStopSpeed';
import {
  sameStop,
  stationVisitIndices,
  uniqueVisitIndex,
} from '~/utils/stationVisits';
import { useLoopLine } from './useLoopLine';
import { useNearestStation } from './useNearestStation';
import { useNextStation } from './useNextStation';
import { useThreshold } from './useThreshold';

function evaluateVisit(input: VisitFix): VisitResult {
  const {
    fix,
    source,
    now,
    observed,
    superseded,
    next,
    behind,
    nearest,
    current,
    threshold,
    reference,
  } = input;
  const timestamp = fix.timestamp ?? Number.NaN;
  // A backwards clock starts a new epoch, even while dwelling.
  if (
    superseded ||
    (observed <= now &&
      (timestamp < observed || (source === 'imu' && timestamp === observed)))
  )
    return 'held';
  if (
    next &&
    fix.point &&
    fix.accuracy != null &&
    getDistance(fix.point, next) <= fix.accuracy
  )
    return 'held';
  if (!behind) return 'usable';
  const identifies = (sample: typeof fix, radius: number) =>
    !!(
      nearest &&
      current &&
      sample.point &&
      sample.accuracy != null &&
      sample.accuracy >= 0 &&
      getDistance(sample.point, nearest) <= radius &&
      getDistance(sample.point, current) > sample.accuracy
    );
  const radius = getEffectiveArrivalThreshold(threshold, fix.accuracy, null);
  const independent = source !== 'gps';
  // Repeated positions near the old platform cannot undo an independent visit.
  if (
    independent &&
    reference?.point &&
    fix.point &&
    identifies(reference, radius) &&
    getDistance(reference.point, fix.point) <=
      (reference.accuracy ?? 0) + (fix.accuracy ?? 0)
  )
    return 'held';
  if (
    !(
      now >= timestamp &&
      now - timestamp <= LOCATION_TIME_INTERVAL &&
      identifies(fix, independent ? threshold - (fix.accuracy ?? 0) : radius)
    )
  )
    return 'held';
  return input.previousCandidate &&
    ((input.previousTime != null && input.previousTime < timestamp) ||
      input.confirmed)
    ? 'corrected'
    : 'candidate';
}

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
  const current = useAtomValue(stationAtom);
  const arrived = useAtomValue(displayArrivedAtom);
  const stations = useAtomValue(stationsAtom);
  const direction = useAtomValue(selectedDirectionAtom);
  const simulation = useAtomValue(autoModeEnabledAtom);
  const departure = useAtomValue(activeImuDepartureAtom);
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
    const other = !!(
      !recovery &&
      !recovered &&
      nearest &&
      !sameStop(visit.station, nearest) &&
      !(next && sameStop(next, nearest))
    );
    const reference =
      previous?.visit === visit &&
      previous.usable &&
      previous.usable.timestamp > visit.timestamp
        ? previous.usable
        : visit.referenceFix;
    // The GPS sample that established the visit is already usable. Another
    // sample with the same timestamp can still be superseded. An IMU arrival
    // at that timestamp is independent evidence and must keep its hold.
    const sample =
      superseded ||
      other ||
      fix.timestamp < visit.timestamp ||
      (fix.timestamp === visit.timestamp && visit.source !== 'gps')
        ? observation(fix)
        : null;
    if (arrivedThreshold == null) held = true;
    else if (sample) {
      const departureAt =
        departure?.unresolvedRestart?.observedAtMs ??
        departure?.etaDeparture?.observedAtMs;
      const engine = store.get(rideGuidanceAtom);
      const identifiesAfterDeparture = (
        position: NonNullable<typeof fix>,
        station: Station,
        at: number
      ) =>
        !departure ||
        (position.coords?.accuracy != null &&
          position.coords.accuracy < ARRIVED_MIN_THRESHOLD &&
          fixConfirmsEarlyStop(
            position,
            { ...departure, target: station },
            departureAt ?? visit.timestamp,
            at,
            engine
          ));
      const input: VisitFix = {
        op: 'visitFix',
        now,
        fix: sample,
        source: visit.source,
        observed: visit.timestamp,
        superseded,
        // Do not skip the next scheduled stop when the coarse fix covers it.
        next:
          other &&
          visit.source !== 'manual' &&
          next &&
          !getIsPass(nearest, fix.timestamp) &&
          !getIsPass(next, fix.timestamp)
            ? point(next)
            : null,
        behind: !!(
          other &&
          nearest &&
          direction &&
          isBehindVisit(visit, nearest, stations, direction, isLoopLine)
        ),
        nearest: point(nearest),
        current: point(visit.station),
        reference: reference !== fix ? observation(reference) : null,
        threshold: arrivedThreshold,
        previousCandidate: !!(
          previous?.visit === visit &&
          previous.candidate &&
          nearest &&
          sameStop(previous.candidate, nearest) &&
          // A delayed departure can arrive with the second fix. The first
          // already passed freshness at receipt, but not necessarily geometry.
          identifiesAfterDeparture(
            previous.fix,
            nearest,
            previous.fix.timestamp
          )
        ),
        previousTime: previous?.fix.timestamp ?? null,
        confirmed: previous?.fix === fix && !previous.held,
      };
      const outcome = engine.query(input, () => evaluateVisit(input));
      held = outcome === 'held' || outcome === 'candidate';
      if (nearest && (outcome === 'candidate' || outcome === 'corrected')) {
        if (identifiesAfterDeparture(fix, nearest, now)) candidate = nearest;
        else held = true;
      } else if (
        departure &&
        outcome === 'held' &&
        previous?.fix === fix &&
        previous.held &&
        input.behind &&
        input.previousCandidate &&
        now - fix.timestamp > LOCATION_TIME_INTERVAL
      ) {
        // A delayed departure can re-render the first fix after it expires.
        // Keep the revalidated candidate without counting the same fix twice.
        candidate = previous.candidate;
      }
    }
  }
  // 出発駅ではまだ visit がない。停車中の粗い測位で両駅が誤差内に入り、
  // 精度補正だけで両方の到着圏が重なったときは次駅を確定しない。
  const accuracy = fix?.coords?.accuracy;
  if (
    !held &&
    arrived &&
    !simulation &&
    !departure &&
    !recovery &&
    !recovered &&
    fix &&
    accuracy != null &&
    arrivedThreshold != null &&
    accuracy > arrivedThreshold &&
    (fix.coords.speed ?? 0) < MIN_RAIL_MOVING_SPEED_MPS &&
    current &&
    nearest &&
    next &&
    sameStop(nearest, next) &&
    !sameStop(current, nearest) &&
    (nearest.line?.transportType ?? nearest.transportType) ===
      TransportType.Rail &&
    !getIsPass(current, fix.timestamp) &&
    !getIsPass(nearest, fix.timestamp)
  ) {
    const from = point(current);
    const to = point(nearest);
    if (from && to) {
      const distance = getDistance(fix.coords, to);
      const overlap = Math.min(
        accuracy,
        getEffectiveArrivalThreshold(arrivedThreshold, accuracy, null)
      );
      held =
        distance > arrivedThreshold &&
        distance <= overlap &&
        getDistance(fix.coords, from) <= overlap;
    }
  }
  const usable = held ? (previous?.usable ?? null) : fix;
  useEffect(() => {
    if (
      record &&
      arrivedThreshold != null &&
      !superseded &&
      store.get(locationAtom) === fix &&
      store.get(positionVisitAtom) === visit &&
      fix &&
      (previous?.fix !== fix ||
        previous.visit !== visit ||
        previous.held !== held ||
        (departure && previous.candidate !== candidate))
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
    arrivedThreshold,
    store,
    previous,
    departure,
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
