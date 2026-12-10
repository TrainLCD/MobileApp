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
import { hasReachedImuArrivalTime, nextScheduledVisit } from '~/lib/imuShadow';
import { getAccuracyBonus } from '~/utils/accuracyBonus';
import { getIsHoliday } from '~/utils/isHoliday';
import { freshRailSpeed, MAX_STOP_SPEED_MPS } from '~/utils/railStopSpeed';
import { sameStop } from '~/utils/stationVisits';
import {
  lastGpsRecoveryAtom,
  lastUsableRecoveryFixAtom,
  locationAtom,
  type RecoveredVisit,
} from './gpsProgress';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import { autoModeEnabledAtom, stationForHeaderAtom } from './navigation';
import stationState, {
  activeImuDepartureAtom,
  approachingAtom,
  arrivedAtom,
  clearImuDepartureAtom,
  confirmedApproachingStationAtom,
  holdAmbiguousStopAtom,
  holdingGpsRecoveryAtom,
  type ImuLegContext,
  lastImuArrivalAtom,
  observeStationVisitAtom,
  sameRouteStation,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from './station';

const fixCoversStation = (fix: LocationObject, station: Station) => {
  const { latitude, longitude } = station;
  const accuracy = fix.coords?.accuracy;
  return (
    accuracy != null &&
    Number.isFinite(accuracy) &&
    accuracy > 0 &&
    latitude != null &&
    longitude != null &&
    getDistance(fix.coords, { latitude, longitude }) <= accuracy
  );
};

// For an early physical stop, require the entire reported error circle inside
// the smallest arrival radius. Nearby platforms must be outside that circle
// even after allowing for their own arrival radius.
export const fixConfirmsEarlyStop = (
  fix: LocationObject | null,
  ctx: ImuLegContext,
  departureMs: number,
  now: number
) => {
  const accuracy = fix?.coords?.accuracy;
  if (
    !fix ||
    accuracy == null ||
    !Number.isFinite(accuracy) ||
    accuracy <= 0 ||
    accuracy >= ARRIVED_MIN_THRESHOLD ||
    !(
      fix.timestamp > departureMs &&
      fix.timestamp <= now &&
      now - fix.timestamp <= LOCATION_TIME_INTERVAL
    ) ||
    !Number.isFinite(fix.coords.latitude) ||
    !Number.isFinite(fix.coords.longitude)
  )
    return false;
  const distance = (station: Station) =>
    station.latitude == null || station.longitude == null
      ? Number.NaN
      : getDistance(fix.coords, {
          latitude: station.latitude,
          longitude: station.longitude,
        });
  return (
    !sameStop(ctx.origin, ctx.target) &&
    distance(ctx.target) + accuracy < ARRIVED_MIN_THRESHOLD &&
    ctx.stations.every(
      (station) =>
        sameStop(station, ctx.target) ||
        distance(station) >
          ARRIVED_MAX_THRESHOLD + accuracy + getAccuracyBonus(accuracy)
    )
  );
};

// Fresh underground fixes can cover both ends of the active leg.
const coversBothStops = (
  fix: LocationObject | null,
  { origin, target }: Pick<ImuLegContext, 'origin' | 'target'>
) => {
  return (
    !!fix && fixCoversStation(fix, origin) && fixCoversStation(fix, target)
  );
};

// Only the two-station recovery records a visit for subsequent GPS decisions.
type FixDecision = 'hold' | 'use-gps' | RecoveredVisit;

const classifyCoarseFix = (
  fix: LocationObject | null,
  { target, stations, etaRoute }: ImuLegContext,
  recovery: 'target-only' | 'after-arrival' | { targetArrivalMs: number }
): FixDecision => {
  const accuracy = fix?.coords?.accuracy;
  if (!fix || accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0)
    return 'hold';
  if (accuracy < BAD_ACCURACY_THRESHOLD) return 'use-gps';

  const holiday = getIsHoliday(new Date(fix.timestamp));
  const possiblePlatforms: { station: Station; distance: number }[] = [];
  let targetDistance = Number.POSITIVE_INFINITY;
  for (const station of stations) {
    const { latitude, longitude } = station;
    if (latitude == null || longitude == null) return 'hold';
    const distance = getDistance(fix.coords, { latitude, longitude });
    if (!Number.isFinite(distance)) return 'hold';
    if (distance > accuracy) continue;
    if (
      etaRoute
        ? etaRoute.service.matchesAt(station, etaRoute.targetIndex)
        : sameStop(station, target)
    ) {
      targetDistance = Math.min(targetDistance, distance);
      continue;
    }
    if (
      possiblePlatforms.length &&
      !sameStop(possiblePlatforms[0].station, station)
    )
      return 'hold';
    possiblePlatforms.push({ station, distance });
  }
  if (!possiblePlatforms.length)
    return Number.isFinite(targetDistance) ? 'use-gps' : 'hold';
  if (recovery === 'target-only' || !etaRoute) return 'hold';

  // More than one visit inside the error circle is ambiguous. A separate
  // platform of the same group outside the circle cannot explain this fix.
  const visits = etaRoute.service.visits.filter((visit) =>
    visit.some((i) =>
      possiblePlatforms.some(({ station }) =>
        etaRoute.service.matchesAt(station, i)
      )
    )
  );
  const [visit] = visits;
  const serves = (i: number) =>
    etaRoute.stops[i].stopsHere === true &&
    etaRoute.service.servesStop(etaRoute.stops[i], i, holiday);
  if (
    visits.length !== 1 ||
    visit[0] <= etaRoute.targetIndex ||
    !visit.some(serves)
  )
    return 'hold';
  if (Number.isFinite(targetDistance)) {
    // Require an arrival even with the smallest GPS arrival radius, and rule
    // out the old target even with the largest. The error circle can cover both.
    const servesPlatform = (station: Station) =>
      visit.some((i) => etaRoute.service.servesPlatformAt(station, i, holiday));
    const candidate = possiblePlatforms
      .filter(({ station }) => servesPlatform(station))
      .sort((a, b) => a.distance - b.distance)[0];
    const bonus = getAccuracyBonus(accuracy);
    if (
      recovery === 'after-arrival' ||
      !candidate ||
      targetDistance <= ARRIVED_MAX_THRESHOLD + bonus ||
      candidate.distance >= ARRIVED_MIN_THRESHOLD + bonus
    )
      return 'hold';
    const targetHoliday = getIsHoliday(new Date(recovery.targetArrivalMs));
    const retainedVisit =
      targetHoliday === holiday
        ? undefined
        : etaRoute.service.visits.find((rows) =>
            rows.includes(etaRoute.targetIndex)
          );
    const timings = etaRoute.service.timings(holiday, retainedVisit);
    const targetMinutes = timings[etaRoute.targetIndex]?.cumulativeMinutes;
    if (targetMinutes == null) return 'hold';
    // ETA lists weekday- and holiday-only stops on both days. Use the same
    // service-day decision as the GPS arrival, retaining unknown ETA rows.
    const { nextIndex } = nextScheduledVisit(
      etaRoute.stops,
      etaRoute.targetIndex,
      (stop, i) => etaRoute.service.servesStop(stop, i, holiday),
      etaRoute.service.visits
    );
    const servedPlatformRow = (
      station: Station,
      rows: number[],
      day: boolean
    ) => {
      const matches = rows.filter((i) =>
        etaRoute.service.servesPlatformAt(station, i, day)
      );
      // An unlisted alias can match both ends of a transfer. Wait for the later row.
      return (
        matches.find(
          (i) =>
            station.id != null && etaRoute.stops[i].stationId === station.id
        ) ?? matches.at(-1)
      );
    };
    const platformRow = servedPlatformRow(candidate.station, visit, holiday);
    if (platformRow == null || !visit.includes(nextIndex)) return 'hold';
    const platformMinutes = timings[platformRow].platformArrivalMinutes;
    if (platformMinutes == null) return 'hold';
    // Arrival-to-arrival includes the dwell at the missed stop.
    const remainingMs = (platformMinutes - targetMinutes) * 60_000;
    if (
      !Number.isFinite(remainingMs) ||
      remainingMs <= 0 ||
      fix.timestamp < recovery.targetArrivalMs + remainingMs
    )
      return 'hold';
    const nextAfterRecovery = (onHoliday: boolean) =>
      nextScheduledVisit(
        etaRoute.stops,
        nextIndex,
        (stop, i) => etaRoute.service.servesStop(stop, i, onHoliday),
        etaRoute.service.visits
      ).nextIndex;
    return {
      servesPlatform,
      isRecoveredPlatform: (station) =>
        etaRoute.service.matchesAt(station, nextIndex),
      atTimetableEnd: nextAfterRecovery(holiday) < 0,
      isScheduledReturn: (station, atMs) => {
        const day = getIsHoliday(new Date(atMs));
        const next = nextAfterRecovery(day);
        const nextVisit = etaRoute.service.visits.find((rows) =>
          rows.includes(next)
        );
        const returnRow =
          nextVisit && servedPlatformRow(station, nextVisit, day);
        if (returnRow == null) return false;
        const rows = etaRoute.service.timings(
          day,
          day === holiday ? undefined : visit
        );
        const from = rows[platformRow].platformArrivalMinutes;
        const to = rows[returnRow].platformArrivalMinutes;
        return (
          from != null &&
          to != null &&
          to > from &&
          atMs >= fix.timestamp + (to - from) * 60_000
        );
      },
      indexOfStation: etaRoute.service.indexOfStation,
      index: etaRoute.service.indexOfStation(candidate.station),
      arrived: candidate.station,
    };
  }

  return 'use-gps';
};

type Departure = NonNullable<ExtractAtomValue<typeof activeImuDepartureAtom>>;
// Compare the two scheduled arrivals on the same departure clock. Time can
// disqualify a unique station assignment, but never selects the later station.
const couldHaveMissedTarget = (
  departure: Departure,
  elapsedSeconds: number,
  fix: LocationObject | null,
  now: number
) => {
  const { etaRoute, etaDeparture, leg } = departure;
  if (!etaRoute || !etaDeparture || leg.etaSeconds == null) return false;
  const { service, stops, targetIndex } = etaRoute;
  const holiday = getIsHoliday(
    new Date(etaDeparture.observedAtMs + leg.etaSeconds * 1000)
  );
  const { nextIndex } = nextScheduledVisit(
    stops,
    targetIndex,
    (s, i) => service.servesStop(s, i, holiday),
    service.visits
  );
  if (nextIndex < 0) return false;
  const timings = service.timings(holiday);
  const target = timings[targetIndex]?.cumulativeMinutes;
  const following = timings[nextIndex]?.cumulativeMinutes;
  if (target == null || following == null || following <= target) return false;
  const followingEta = leg.etaSeconds + (following - target) * 60;
  const restart = departure.unresolvedRestart;
  const targetDeparture = timings[targetIndex]?.departureCumulativeMinutes;
  // The rejected stop may have been the scheduled target. In that case
  // the following train run starts at the observed restart, excluding dwell.
  const followingRunPossible =
    restart != null &&
    targetDeparture != null &&
    following > targetDeparture &&
    hasReachedImuArrivalTime(
      (following - targetDeparture) * 60,
      elapsedSeconds - restart.elapsedSeconds
    );
  if (
    !followingRunPossible &&
    Math.abs(elapsedSeconds - leg.etaSeconds) <
      Math.abs(elapsedSeconds - followingEta)
  )
    return false;
  const station = service.stationAt(nextIndex);
  if (
    !fix ||
    !station ||
    station.latitude == null ||
    station.longitude == null ||
    fix.timestamp <= (restart?.observedAtMs ?? etaDeparture.observedAtMs) ||
    fix.timestamp > now ||
    now - fix.timestamp > LOCATION_TIME_INTERVAL ||
    fix.coords.accuracy == null ||
    !Number.isFinite(fix.coords.accuracy) ||
    fix.coords.accuracy <= 0
  )
    return true;
  return (
    getDistance(fix.coords, {
      latitude: station.latitude,
      longitude: station.longitude,
    }) <= fix.coords.accuracy
  );
};

const classifyDepartureFix = (
  fix: LocationObject | null,
  departure: Departure
): FixDecision => {
  if (
    departure.ambiguousStopAt != null &&
    (!fix ||
      fix.timestamp <= departure.ambiguousStopAt ||
      fix.timestamp > Date.now() ||
      Date.now() - fix.timestamp > LOCATION_TIME_INTERVAL)
  )
    return 'hold';
  if (
    departure.ambiguousStopAt != null &&
    fix &&
    fix.coords.accuracy != null &&
    fix.coords.accuracy < BAD_ACCURACY_THRESHOLD &&
    fixCoversStation(fix, departure.target) &&
    departure.stations.some(
      (s) => !sameStop(s, departure.target) && fixCoversStation(fix, s)
    )
  )
    return 'hold';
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

export const gpsRecoveryStationAtom = atom((get) => {
  const decision = get(departureFixAtom);
  return typeof decision === 'object' ? decision.arrived : null;
});

export const holdingImuProgressAtom = atom(
  (get) =>
    get(holdingImuArrivalAtom) ||
    get(departureFixAtom) === 'hold' ||
    get(holdingGpsRecoveryAtom)
);

export const applyGpsRecoveryAtom = atom(
  null,
  (get, set, station: Station, fix: LocationObject, nextStation?: Station) => {
    const departure = get(activeImuDepartureAtom);
    const candidate = get(departureFixAtom);
    if (
      departure?.ambiguousStopAt != null &&
      candidate === 'use-gps' &&
      get(locationAtom) === fix &&
      sameRouteStation(station, departure.origin) &&
      fixCoversStation(fix, station) &&
      !departure.stations.some(
        (s) => !sameStop(s, station) && fixCoversStation(fix, s)
      )
    ) {
      set(clearImuDepartureAtom, departure.leg);
      set(observeStationVisitAtom, station, fix.timestamp, 'gps-correction');
    }
    if (
      !departure ||
      get(locationAtom) !== fix ||
      typeof candidate !== 'object' ||
      candidate.arrived !== station
    )
      return false;

    set(stationState, (prev) => ({
      ...prev,
      station,
      arrived: true,
      approaching: false,
    }));
    set(stationForHeaderAtom, station);
    set(lastUsableRecoveryFixAtom, fix);
    set(lastGpsRecoveryAtom, {
      ...candidate,
      // At the timetable boundary the displayed service can wrap to its first row.
      nextStation: candidate.atTimetableEnd ? nextStation : undefined,
      correction: departure.correction,
    });
    return true;
  }
);

export type ImuArrivalHoldReason =
  | 'ambiguous-stop'
  | 'moving'
  | 'auto-mode'
  | 'route-changed'
  | 'manual-correction'
  | 'fresh-location';

// Underground platform Wi-Fi/cell fixes often report 75-199 m accuracy and land
// just outside GPS's arrival radius. Allow an IMU stop arrival when that fix
// uniquely overlaps the target station's minimum arrival radius after departure.
const fixAllowsImuStopArrival = (
  fix: LocationObject,
  ctx: ImuLegContext,
  departure: Departure | null
) => {
  const accuracy = fix.coords?.accuracy;
  if (
    !departure?.etaDeparture ||
    accuracy == null ||
    !Number.isFinite(accuracy) ||
    accuracy < ARRIVED_MIN_THRESHOLD ||
    accuracy >= BAD_ACCURACY_THRESHOLD ||
    fix.timestamp <= departure.etaDeparture.observedAtMs ||
    !Number.isFinite(fix.coords.latitude) ||
    !Number.isFinite(fix.coords.longitude)
  )
    return false;
  const distance = (station: Station) =>
    station.latitude == null || station.longitude == null
      ? Number.NaN
      : getDistance(fix.coords, {
          latitude: station.latitude,
          longitude: station.longitude,
        });
  const targetDistance = distance(ctx.target);
  return (
    !sameStop(ctx.origin, ctx.target) &&
    targetDistance > ARRIVED_MIN_THRESHOLD &&
    targetDistance <= ARRIVED_MIN_THRESHOLD + accuracy &&
    ctx.stations.every(
      (station) =>
        sameStop(station, ctx.target) ||
        distance(station) >
          ARRIVED_MAX_THRESHOLD + accuracy + getAccuracyBonus(accuracy)
    )
  );
};

const getImuArrivalHoldReason = (
  get: Getter,
  ctx: ImuLegContext,
  fixAgeMs: number | null,
  departure: Departure | null,
  fix: LocationObject | null,
  speed: number | null
): ImuArrivalHoldReason | null => {
  const correction = get(manualStationCorrectionAtom);
  if (speed != null && speed > MAX_STOP_SPEED_MPS) return 'moving';
  if (get(autoModeEnabledAtom)) return 'auto-mode';
  if (
    get(stationAtom) !== ctx.origin ||
    get(stationsAtom) !== ctx.stations ||
    get(selectedBoundAtom) !== ctx.bound ||
    get(selectedDirectionAtom) !== ctx.direction
  )
    return 'route-changed';
  if (
    correction &&
    correction.location === fix &&
    correction.stations === ctx.stations
  )
    return 'manual-correction';
  if (
    fix &&
    fixAgeMs != null &&
    fixAgeMs <= LOCATION_TIME_INTERVAL &&
    !coversBothStops(fix, ctx) &&
    !(departure && get(departureFixAtom) === 'hold') &&
    !get(holdingGpsRecoveryAtom) &&
    !fixAllowsImuStopArrival(fix, ctx, departure)
  )
    return 'fresh-location';
  return null;
};

export const applyImuArrivalWithReasonAtom = atom(
  null,
  (
    get,
    set,
    ctx: ImuLegContext,
    elapsedSeconds?: number,
    earlyFix?: LocationObject
  ) => {
    const arrivedAtMs = Date.now();
    const departure = get(activeImuDepartureAtom);
    const matchingDeparture =
      departure && sameRouteStation(departure.target, ctx.target)
        ? departure
        : null;
    const fix = get(locationAtom);
    const fixSpeedMps = freshRailSpeed(fix, arrivedAtMs);
    const fixAgeMs = fix ? arrivedAtMs - fix.timestamp : null;
    let holdReason = getImuArrivalHoldReason(
      get,
      ctx,
      fixAgeMs,
      matchingDeparture,
      fix,
      fixSpeedMps
    );
    if (holdReason === 'fresh-location' && earlyFix && fix === earlyFix)
      holdReason = null;
    if (
      (holdReason == null ||
        (holdReason === 'fresh-location' &&
          fix &&
          fixCoversStation(fix, ctx.target))) &&
      matchingDeparture &&
      (matchingDeparture.ambiguousStopAt != null ||
        (elapsedSeconds != null &&
          couldHaveMissedTarget(
            matchingDeparture,
            elapsedSeconds,
            fix,
            arrivedAtMs
          )))
    ) {
      set(holdAmbiguousStopAtom, arrivedAtMs);
      holdReason ??= 'ambiguous-stop';
    }
    const decision = {
      holdReason,
      fixSpeedMps,
      fixAgeMs,
      fixAccuracy: fix?.coords?.accuracy ?? null,
    };
    if (holdReason) return decision;
    set(lastGpsRecoveryAtom, null);
    set(lastImuArrivalAtom, {
      ...ctx,
      arrivedAtMs,
      usedLegEta: matchingDeparture?.etaDeparture != null,
      correction: get(manualStationCorrectionAtom),
    });
    set(observeStationVisitAtom, ctx.target, arrivedAtMs, 'imu');
    set(stationAtom, ctx.target);
    set(approachingAtom, false);
    set(confirmedApproachingStationAtom, null);
    set(arrivedAtom, true);
    set(stationForHeaderAtom, ctx.target);
    return decision;
  }
);

export const applyImuArrivalAtom = atom(
  null,
  (_get, set, ctx: ImuLegContext) =>
    set(applyImuArrivalWithReasonAtom, ctx).holdReason === null
);
