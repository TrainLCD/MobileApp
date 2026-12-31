import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom, type ExtractAtomValue } from 'jotai';
import type { Station } from '~/@types/graphql';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import {
  ARRIVED_MAX_THRESHOLD,
  ARRIVED_MIN_THRESHOLD,
  BAD_ACCURACY_THRESHOLD,
} from '~/constants/threshold';
import { hasReachedImuArrivalTime, nextScheduledVisit } from '~/lib/imuShadow';
import {
  observation,
  point,
  type RideGuidance,
  rideGuidanceAtom,
  stopRef,
} from '~/lib/rideGuidance/engine';
import type {
  Answers,
  Coverage,
  Progress,
  Recovery,
} from '~/lib/rideGuidance/queries';
import { matchesStopFix } from '~/lib/rideGuidance/stopFix';
import type { HoldReason, StopInput } from '~/lib/rideGuidance/types';
import { getAccuracyBonus } from '~/utils/accuracyBonus';
import {
  canRecheckPressureStop,
  fixCoversStation,
  matchesRecoveryRun,
  type RecoveryRun,
  recoverStopPair,
  restartedFromOrigin,
} from '~/utils/imuStopRecovery';
import { getIsHoliday } from '~/utils/isHoliday';
import { memoizeWeak } from '~/utils/memoizeLastCalls';
import { freshRailSpeed } from '~/utils/railStopSpeed';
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
  guidanceFor,
  holdAmbiguousStopAtom,
  holdingGpsRecoveryAtom,
  type ImuLegContext,
  lastImuArrivalAtom,
  observeStationVisitAtom,
  rideKeyAtom,
  sameRouteStation,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from './station';

export { fixConfirmsEarlyStop } from '~/utils/imuStopRecovery';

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

const stationPoints = memoizeWeak((stations: Station[]) => stations.map(point));

function recoveryDecision(input: Recovery) {
  if (!input.uniqueForwardVisit) return 'hold';
  if (input.targetDistance == null) return 'use-gps';
  const bonus = getAccuracyBonus(input.accuracy);
  if (
    !input.nextVisit ||
    input.targetDistance <= ARRIVED_MAX_THRESHOLD + bonus ||
    input.platformDistance == null ||
    input.platformDistance >= ARRIVED_MIN_THRESHOLD + bonus ||
    input.targetArrivalMs == null ||
    input.remainingMs == null ||
    input.remainingMs <= 0 ||
    input.timestamp < input.targetArrivalMs + input.remainingMs
  )
    return 'hold';
  return 'recover';
}

const classifyCoarseFix = (
  engine: RideGuidance,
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
  const center = point(fix.coords);
  if (!center) return 'hold';
  const platforms = stationPoints(stations);
  const covered = engine.query(
    { op: 'coverage', point: center, accuracy, stations: platforms },
    () => {
      const matches: Coverage = [];
      for (const [index, coords] of platforms.entries()) {
        if (!coords) return null;
        const distance = getDistance(center, coords);
        if (!Number.isFinite(distance)) return null;
        if (distance <= accuracy) matches.push({ index, distance });
      }
      return matches;
    }
  );
  if (!covered) return 'hold';
  for (const { index, distance } of covered) {
    const station = stations[index];
    if (
      sameStop(station, target) ||
      etaRoute?.service.matchesAt(station, etaRoute.targetIndex)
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
  const uniqueForwardVisit =
    visits.length === 1 &&
    visit[0] > etaRoute.targetIndex &&
    visit.some(serves);
  const input: Recovery = {
    op: 'recovery',
    accuracy,
    targetDistance: Number.isFinite(targetDistance) ? targetDistance : null,
    platformDistance: null,
    targetArrivalMs: null,
    remainingMs: null,
    timestamp: fix.timestamp,
    uniqueForwardVisit,
    nextVisit: false,
  };
  const evaluate = () => engine.query(input, () => recoveryDecision(input));
  if (
    !uniqueForwardVisit ||
    !Number.isFinite(targetDistance) ||
    recovery === 'after-arrival'
  )
    return evaluate() === 'use-gps' ? 'use-gps' : 'hold';
  // Both the ETA row and the physical platform must be served on this day.
  const servesPlatform = (station: Station) =>
    visit.some((i) => etaRoute.service.servesPlatformAt(station, i, holiday));
  const candidate = possiblePlatforms
    .filter(({ station }) => servesPlatform(station))
    .sort((a, b) => a.distance - b.distance)[0];
  if (!candidate) return 'hold';
  input.platformDistance = candidate.distance;
  input.targetArrivalMs = recovery.targetArrivalMs;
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
        (i) => station.id != null && etaRoute.stops[i].stationId === station.id
      ) ?? matches.at(-1)
    );
  };
  const platformRow = servedPlatformRow(candidate.station, visit, holiday);
  if (platformRow == null) return 'hold';
  input.nextVisit = visit.includes(nextIndex);
  const platformMinutes = timings[platformRow].platformArrivalMinutes;
  if (platformMinutes == null) return 'hold';
  // Arrival-to-arrival includes the dwell at the missed stop.
  const remainingMs = (platformMinutes - targetMinutes) * 60_000;
  input.remainingMs = Number.isFinite(remainingMs) ? remainingMs : null;
  if (evaluate() !== 'recover') return 'hold';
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
      const returnRow = nextVisit && servedPlatformRow(station, nextVisit, day);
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
};

type Departure = NonNullable<ExtractAtomValue<typeof activeImuDepartureAtom>>;

// Compare the two scheduled arrivals on the same departure clock. Time can
// disqualify a unique station assignment, but never selects the later station.
const followingStopEvidence = (
  departure: Departure,
  elapsedSeconds: number,
  fix: LocationObject | null,
  now: number
): StopInput['missed'] => {
  const { etaRoute, etaDeparture, leg } = departure;
  if (!etaRoute || !etaDeparture || leg.etaSeconds == null) return null;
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
  if (nextIndex < 0) return null;
  const timings = service.timings(holiday);
  const target = timings[targetIndex]?.cumulativeMinutes;
  const following = timings[nextIndex]?.cumulativeMinutes;
  if (target == null || following == null || following <= target) return null;
  const followingEta = leg.etaSeconds + (following - target) * 60;
  const restart = departure.unresolvedRestart;
  const targetDeparture = timings[targetIndex]?.departureCumulativeMinutes;
  const station = service.stationAt(nextIndex);
  const excludesFollowing = !!(
    fix &&
    station &&
    station.latitude != null &&
    station.longitude != null &&
    fix.timestamp > (restart?.observedAtMs ?? etaDeparture.observedAtMs) &&
    fix.timestamp <= now &&
    now - fix.timestamp <= LOCATION_TIME_INTERVAL &&
    fix.coords.accuracy != null &&
    Number.isFinite(fix.coords.accuracy) &&
    fix.coords.accuracy > 0 &&
    getDistance(fix.coords, {
      latitude: station.latitude,
      longitude: station.longitude,
    }) > fix.coords.accuracy
  );
  return {
    elapsed: elapsedSeconds,
    target: leg.etaSeconds,
    following: followingEta,
    restartElapsed: restart?.elapsedSeconds ?? null,
    followingRun:
      targetDeparture == null ? null : (following - targetDeparture) * 60,
    excludesFollowing,
  };
};

// Decide whether this observation can move the cursor at all before doing
// any timetable lookups. The same test applies during a leg and at its end.
function progressDecision(input: Progress): Answers['progress'] {
  const { fix, now, ambiguousAt, arrivedAt, departureAt } = input;
  const timestamp = fix?.timestamp;
  const accuracy = fix?.accuracy;
  const covers = (center: Progress['origin']) =>
    !!(
      fix?.point &&
      center &&
      accuracy != null &&
      accuracy > 0 &&
      getDistance(fix.point, center) <= accuracy
    );
  if (
    ambiguousAt != null &&
    (timestamp == null ||
      timestamp <= ambiguousAt ||
      timestamp > now ||
      now - timestamp > LOCATION_TIME_INTERVAL ||
      (accuracy != null &&
        accuracy < BAD_ACCURACY_THRESHOLD &&
        input.competing &&
        covers(input.target)))
  )
    return 'hold';
  if (covers(input.origin) && covers(input.target)) return 'hold';
  if (arrivedAt != null && (timestamp == null || timestamp <= arrivedAt))
    return 'hold';
  if (!input.usesEta) return 'use-gps';
  if (
    timestamp == null ||
    (departureAt != null && timestamp <= departureAt) ||
    accuracy == null ||
    accuracy <= 0
  )
    return 'hold';
  if (accuracy < BAD_ACCURACY_THRESHOLD) return 'use-gps';
  if (arrivedAt != null) return 'after-arrival';
  return input.targetAt != null && timestamp >= input.targetAt
    ? 'overdue'
    : 'target-only';
}

function classifyProgress(
  engine: RideGuidance,
  fix: LocationObject | null,
  leg: Departure | NonNullable<ExtractAtomValue<typeof lastImuArrivalAtom>>
): FixDecision {
  const departure = 'arrivedAtMs' in leg ? null : leg;
  const ambiguousAt = departure?.ambiguousStopAt ?? null;
  const departureAt = departure?.etaDeparture?.observedAtMs ?? null;
  const seconds = departure?.leg.etaSeconds;
  const targetAt =
    departureAt == null || seconds == null
      ? null
      : departureAt + seconds * 1000;
  const input: Progress = {
    op: 'progress',
    fix: observation(fix),
    now: Date.now(),
    origin: point(leg.origin),
    target: point(leg.target),
    ambiguousAt,
    competing: !!(
      ambiguousAt != null &&
      fix &&
      fix.coords.accuracy != null &&
      fix.coords.accuracy < BAD_ACCURACY_THRESHOLD &&
      fixCoversStation(fix, leg.target) &&
      leg.stations.some(
        (s) => !sameStop(s, leg.target) && fixCoversStation(fix, s)
      )
    ),
    arrivedAt: 'arrivedAtMs' in leg ? leg.arrivedAtMs : null,
    departureAt,
    targetAt,
    usesEta: 'usedLegEta' in leg ? leg.usedLegEta : !!leg.etaDeparture,
  };
  const result = engine.query(input, () => progressDecision(input));
  if (result === 'hold' || result === 'use-gps') return result;
  if (result === 'overdue')
    return targetAt == null
      ? 'hold'
      : classifyCoarseFix(engine, fix, leg, { targetArrivalMs: targetAt });
  return classifyCoarseFix(engine, fix, leg, result);
}

// Delayed fixes observed before arrival can still be delivered during the same ride.
export const holdingImuArrivalAtom = atom((get) => {
  const last = get(lastImuArrivalAtom);
  return (
    !!last &&
    last.rideKey === get(rideKeyAtom) &&
    sameRouteStation(last.target, get(stationAtom)) &&
    !get(autoModeEnabledAtom) &&
    classifyProgress(get(rideGuidanceAtom), get(locationAtom), last) === 'hold'
  );
});

export const heldEtaArrivalStationAtom = atom((get) => {
  const last = get(lastImuArrivalAtom);
  return last?.usedLegEta && get(holdingImuArrivalAtom) ? last.target : null;
});

const departureFixAtom = atom((get): FixDecision => {
  const departure = get(activeImuDepartureAtom);
  return departure
    ? classifyProgress(get(rideGuidanceAtom), get(locationAtom), departure)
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
      rideKey: get(rideKeyAtom),
    });
    return true;
  }
);

export type ImuArrivalHoldReason = HoldReason;

export const applyImuArrivalWithReasonAtom = atom(
  null,
  (
    get,
    set,
    ctx: ImuLegContext,
    elapsedSeconds?: number,
    earlyFix?: LocationObject,
    run?: RecoveryRun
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
    const correction = get(manualStationCorrectionAtom);
    const sameRun =
      run &&
      matchingDeparture &&
      matchesRecoveryRun(run, matchingDeparture, ctx);
    const candidate =
      sameRun && elapsedSeconds != null
        ? recoverStopPair(run, fix, elapsedSeconds, arrivedAtMs)
        : undefined;
    const missed =
      matchingDeparture && elapsedSeconds != null
        ? followingStopEvidence(
            matchingDeparture,
            elapsedSeconds,
            fix,
            arrivedAtMs
          )
        : null;
    const recheckedTarget = !!(
      sameRun &&
      run.kind === 'pressure-restart' &&
      missed &&
      canRecheckPressureStop(run, fix, missed, arrivedAtMs)
    );
    const fresh =
      !!fix && fixAgeMs != null && fixAgeMs <= LOCATION_TIME_INTERVAL;
    // The fix saved at manual selection can remain unchanged for several
    // underground stops. Only a new run on this visit can supersede it.
    const departedAfterCorrection =
      !fresh &&
      correction?.guidance != null &&
      matchingDeparture?.etaDeparture != null &&
      matchingDeparture.rideKey === ctx.rideKey &&
      matchingDeparture.etaDeparture.observedAtMs >
        correction.guidance.timestamp &&
      matchingDeparture.leg.etaSeconds != null &&
      hasReachedImuArrivalTime(
        matchingDeparture.leg.etaSeconds,
        elapsedSeconds ?? null
      );
    const engine = guidanceFor(get);
    const result = engine.send(
      {
        op: 'stop',
        target: stopRef(ctx.stations, ctx.target),
        fix: observation(fix),
        auto: get(autoModeEnabledAtom),
        sameRoute:
          (ctx.rideKey == null || ctx.rideKey === get(rideKeyAtom)) &&
          get(stationAtom) === ctx.origin &&
          get(stationsAtom) === ctx.stations &&
          get(selectedBoundAtom) === ctx.bound &&
          get(selectedDirectionAtom) === ctx.direction,
        corrected:
          !!correction &&
          correction.location === fix &&
          correction.stations === ctx.stations &&
          !departedAfterCorrection,
        coversBoth: fresh && coversBothStops(fix, ctx),
        held:
          fresh &&
          ((!!matchingDeparture && get(departureFixAtom) === 'hold') ||
            get(holdingGpsRecoveryAtom)),
        overlapsTarget:
          fresh &&
          !!matchingDeparture?.etaDeparture &&
          matchesStopFix(
            engine,
            fix,
            ctx,
            matchingDeparture.etaDeparture.observedAtMs,
            arrivedAtMs,
            false
          ),
        early: !!earlyFix && fix === earlyFix,
        coversTarget: !!fix && fixCoversStation(fix, ctx.target),
        ambiguous:
          matchingDeparture?.ambiguousStopAt != null && !recheckedTarget,
        missed,
        restarted:
          recheckedTarget ||
          !!(
            sameRun &&
            run.kind === 'unresolved-restart' &&
            matchingDeparture.etaApproaching &&
            elapsedSeconds != null &&
            restartedFromOrigin(run, fix, elapsedSeconds, arrivedAtMs, engine)
          ),
        recovered: candidate ? stopRef(ctx.stations, candidate.target) : null,
      },
      arrivedAtMs
    );
    const holdReason =
      result.reason === 'stale' ? ('route-changed' as const) : result.hold;
    if (
      result.state.departure?.ambiguous &&
      matchingDeparture?.ambiguousStopAt == null
    )
      set(holdAmbiguousStopAtom, arrivedAtMs);
    const recovered = result.reason === 'stop-pair' ? candidate : undefined;
    const decision = {
      ...(recovered && { recovered }),
      holdReason,
      fixSpeedMps,
      fixAgeMs,
      fixAccuracy: fix?.coords?.accuracy ?? null,
    };
    if (holdReason) return decision;
    const arrival = recovered
      ? { ...ctx, target: recovered.target, etaRoute: recovered.etaRoute }
      : ctx;
    set(lastGpsRecoveryAtom, null);
    set(lastImuArrivalAtom, {
      ...arrival,
      rideKey: get(rideKeyAtom),
      arrivedAtMs,
      usedLegEta: matchingDeparture?.etaDeparture != null,
      correction: get(manualStationCorrectionAtom),
    });
    set(observeStationVisitAtom, arrival.target, arrivedAtMs, 'imu');
    set(stationAtom, arrival.target);
    set(approachingAtom, false);
    set(confirmedApproachingStationAtom, null);
    set(arrivedAtom, true);
    set(stationForHeaderAtom, arrival.target);
    return decision;
  }
);

export const applyImuArrivalAtom = atom(
  null,
  (_get, set, ctx: ImuLegContext) =>
    set(applyImuArrivalWithReasonAtom, ctx).holdReason === null
);
