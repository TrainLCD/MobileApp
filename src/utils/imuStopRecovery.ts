import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import type { ExtractAtomValue } from 'jotai';
import { type Station, TransportType } from '~/@types/graphql';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import {
  ARRIVED_MAX_THRESHOLD,
  ARRIVED_MIN_THRESHOLD,
  BAD_ACCURACY_THRESHOLD,
} from '~/constants/threshold';
import { gpsGeometry } from '~/lib/gpsRust';
import {
  hasReachedImuArrivalTime,
  MAX_GAP_SECONDS,
  nextScheduledVisit,
} from '~/lib/imuShadow';
import { FIELD_CUTOFF, featureWindowsSeconds } from '~/lib/imuStopFeatures';
import type { StopTrialObservation, StopTrialPhase } from '~/lib/imuStopTrial';
import type { RideGuidance } from '~/lib/rideGuidance/engine';
import { matchesStopFix } from '~/lib/rideGuidance/stopFix';
import type { StopInput } from '~/lib/rideGuidance/types';
import type {
  activeImuDepartureAtom,
  ImuEtaDeparture,
  ImuLegContext,
} from '~/store/atoms/station';
import {
  getAccuracyBonus,
  getEffectiveArrivalThreshold,
} from './accuracyBonus';
import { getIsHoliday } from './isHoliday';
import {
  freshRailSpeed,
  MAX_STOP_SPEED_MPS,
  MIN_RAIL_MOVING_SPEED_MPS,
} from './railStopSpeed';
import { sameStop } from './stationVisits';

type Departure = NonNullable<ExtractAtomValue<typeof activeImuDepartureAtom>>;

const hasCoordinates = (
  station: Station
): station is Station & { latitude: number; longitude: number } =>
  Number.isFinite(station.latitude) && Number.isFinite(station.longitude);

export const fixCoversStation = (fix: LocationObject, station: Station) => {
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

// GPS can resume tracking between stations without identifying a visit.
// Require the centre in the arrival radius and rule out other stops in
// the error circle, including on short legs with sub-200 m accuracy.
export const fixIdentifiesStation = (
  fix: LocationObject,
  { origin, target, stations, etaRoute }: ImuLegContext
) => {
  const accuracy = fix.coords?.accuracy;
  if (
    !etaRoute ||
    !Number.isFinite(fix.coords?.latitude) ||
    !Number.isFinite(fix.coords?.longitude) ||
    accuracy == null ||
    !Number.isFinite(accuracy) ||
    accuracy <= 0
  )
    return false;
  let nearest: Station | undefined;
  let minimum = Number.POSITIVE_INFINITY;
  let covered: Station | undefined;
  for (const station of stations) {
    if (!hasCoordinates(station)) return false;
    const distance = getDistance(fix.coords, station);
    if (!Number.isFinite(distance)) return false;
    if (distance <= accuracy) {
      if (covered && !sameStop(station, covered)) return false;
      covered = station;
    }
    if (distance < minimum) {
      minimum = distance;
      nearest = station;
    } else if (distance === minimum && nearest && !sameStop(station, nearest)) {
      nearest = undefined;
    }
  }
  if (!nearest) return false;
  const { arrivedThreshold } = gpsGeometry.threshold(origin, target);
  if (arrivedThreshold == null) return false;
  const radius = getEffectiveArrivalThreshold(
    arrivedThreshold,
    accuracy,
    sameStop(nearest, target) ? fix.coords.speed : null
  );
  return (
    minimum < radius &&
    etaRoute.service.observedOriginIndex(nearest, fix.timestamp) != null
  );
};

export const fixConfirmsEarlyStop = (
  fix: LocationObject | null,
  ctx: ImuLegContext,
  departureMs: number,
  now: number,
  engine?: RideGuidance
) => matchesStopFix(engine, fix, ctx, departureMs, now, true);

type HeldStopRun = {
  kind: 'held-stop';
  motionRun?: MotionRun & { elapsed: number };
  departure: Departure;
  stopFix?: LocationObject;
  restartFix?: LocationObject;
  stopObservedAt: number;
  stopSeconds: number;
  restartSeconds: number;
  restartAt: number;
};

type OriginRun = {
  kind: 'unresolved-restart';
  departure: Departure;
  restartAt: number;
  restartFix?: LocationObject;
  lastFix?: LocationObject;
};

type PressureRestart = {
  kind: 'pressure-restart';
  departure: Departure;
  stopSeconds: number;
  restartSeconds: number;
};

type RestartRun = HeldStopRun | OriginRun | PressureRestart;
type MotionRun = {
  kind: 'motion-run';
  stopObservedAt: number;
  departure: Departure;
  stopSeconds: number;
  restartSeconds: number;
};
export type RecoveryRun = RestartRun | MotionRun;
export type ComparisonStop = {
  departure: Departure;
  elapsed: number;
  sensorMs: number;
};

// A GPS approach replaces the departure object without changing the leg or
// the departure and stop observations that identify this run.
export const matchesRecoveryRun = (
  run: RecoveryRun | ComparisonStop,
  active: Departure,
  ctx: ImuLegContext
) =>
  active.leg === run.departure.leg &&
  active.etaDeparture === run.departure.etaDeparture &&
  active.unresolvedRestart === run.departure.unresolvedRestart &&
  active.ambiguousStopAt === run.departure.ambiguousStopAt &&
  active.etaRoute?.service === run.departure.etaRoute?.service &&
  active.etaRoute?.targetIndex === run.departure.etaRoute?.targetIndex &&
  active.etaRoute?.service === ctx.etaRoute?.service;

// A motion stop may begin before pressure confirms it. Retain only the
// overlapping observation and the immediately following run. These fixes
// are never published as new locations, visits or ETA anchors.
export class ImuStopRecovery {
  private stop?: {
    sensorMs: number;
    observedAt: number;
    fixes: LocationObject[];
    firstSampleAt?: number;
    pressureOnly: boolean;
    motionCandidate?: Departure;
    motionRun?: MotionRun;
    motionAttemptMs?: number;
    movingFixMs?: number;
    motionConfirmed: boolean;
    attempt?: {
      fixTimestamp?: number;
      elapsed: number;
      comparison?: Departure;
    };
  };
  private run?: RestartRun;
  private motionRun?: MotionRun;
  private noisyStopSince?: number;
  private latestSampleAt = Number.NEGATIVE_INFINITY;
  private lastStationFixMs = Number.NEGATIVE_INFINITY;
  private lastFixMs = Number.NEGATIVE_INFINITY;
  private motionStopped = false;
  private pressureGuard?: 'armed' | 'waiting';

  constructor(
    public followingRecovery = false,
    confirmedByMotion = false,
    public afterMotionRecovery = false
  ) {
    if (confirmedByMotion) this.pressureGuard = 'armed';
  }

  // Speed can expire while the magnetic windows refill, before the first
  // arrival attempt. Only a newer, fresh fix can lift that hold.
  private observeMotionSpeed(fix: LocationObject | null, now: number) {
    const stop = this.stop;
    if (!stop?.motionRun || !fix) return;
    const age = now - fix.timestamp;
    if (!(age >= 0 && age <= LOCATION_TIME_INTERVAL)) return;
    if (stop.movingFixMs != null && fix.timestamp <= stop.movingFixMs) return;
    stop.movingFixMs =
      (freshRailSpeed(fix, now) ?? 0) > MAX_STOP_SPEED_MPS
        ? fix.timestamp
        : undefined;
  }

  waitForStopConfirmation(
    observation: StopTrialObservation | null,
    sensorMs: number,
    fix: LocationObject | null
  ) {
    const now = Date.now();
    this.observeMotionSpeed(fix, now);
    if (this.waitForQuietMotion(observation, sensorMs)) return true;
    // While speed is fresh the guidance engine reports the moving hold.
    // After expiry don't submit an arrival or consume this stop's run.
    return (
      !!this.stop?.motionRun &&
      this.stop.movingFixMs != null &&
      (freshRailSpeed(fix, now) ?? 0) <= MAX_STOP_SPEED_MPS
    );
  }

  // After an unlocated recovery, a turn can suppress the normal magnetic
  // veto. Require the three recent model windows (0–2, 2–5, 5–8 s) to
  // refill with stopped motion, or independent evidence of a stop.
  private waitForQuietMotion(
    observation: StopTrialObservation | null,
    sensorMs: number
  ) {
    if (!this.afterMotionRecovery) return false;
    const field = observation?.magneticSd;
    if (
      observation?.pressureReleaseConfirmed ||
      observation?.brakeReleaseConfirmed ||
      (field != null && field <= FIELD_CUTOFF) ||
      (field == null && this.noisyStopSince == null)
    )
      return false;
    if (observation?.guardedRestart !== 'stop') {
      this.noisyStopSince = Number.POSITIVE_INFINITY;
      return true;
    }
    this.noisyStopSince = Math.min(this.noisyStopSince ?? sensorMs, sensorMs);
    return sensorMs - this.noisyStopSince < featureWindowsSeconds[2][0] * 1000;
  }

  waitForMotion(phase: StopTrialPhase | null, motion?: StopTrialPhase) {
    // Motion can restart on the very sample that pressure finally calls a
    // stop. Retire the comparison before acting on that pressure transition.
    // When guidance keeps running, observeStop still needs this dwell to
    // record the restart before retiring the comparison.
    if (
      phase !== 'running' &&
      motion === 'running' &&
      this.stop?.attempt?.comparison
    ) {
      this.motionRun = undefined;
      this.motionStopped = false;
      this.stop = undefined;
      this.run = undefined;
    }
    // After a divergent stop the pressure classifier can still be one
    // transition behind. Only wait for motion on that first disagreement.
    if (!this.pressureGuard) return false;
    if (phase === 'stop' && motion === 'running') {
      this.pressureGuard = 'waiting';
      return true;
    }
    if (phase === 'stop' || this.pressureGuard === 'waiting')
      this.pressureGuard = undefined;
    return false;
  }

  observeStop(
    phase: StopTrialPhase | null,
    observation: StopTrialObservation | null,
    sensorMs: number,
    departure: Departure | null,
    first: (ImuEtaDeparture & { sensorMs: number }) | null
  ) {
    // Pressure may already have restarted while motion still reports the
    // previous stop. Only a new motion transition can precede the live stop.
    const wasStopped = this.motionStopped;
    this.motionStopped = observation?.guardedRestart === 'stop';
    // Keep the preceding run through a motion-first stop. A restart
    // without live confirmation ends that dwell and invalidates the run.
    if (wasStopped && !this.motionStopped) {
      this.motionRun = undefined;
      const candidate = this.stop?.motionCandidate;
      const restartMs = observation?.guardedRestartStartMs ?? sensorMs;
      if (
        phase === 'running' &&
        observation?.guardedRestart === 'running' &&
        this.stop &&
        candidate &&
        candidate.leg === departure?.leg &&
        first &&
        departure.etaDeparture === first &&
        restartMs > this.stop.sensorMs &&
        restartMs <= sensorMs
      ) {
        this.motionRun = {
          kind: 'motion-run',
          stopObservedAt: this.stop.observedAt,
          departure: candidate,
          stopSeconds: (this.stop.sensorMs - first.sensorMs) / 1000,
          restartSeconds: (restartMs - first.sensorMs) / 1000,
        };
      }
    }
    // With no fix at the previous dwell only a live stop can locate us.
    // A motion-only disagreement must neither start nor consume that stop.
    if (
      this.run?.kind === 'held-stop' &&
      !this.run.stopFix &&
      phase === 'running'
    )
      return;
    if (phase === 'stop' || (this.motionStopped && !wasStopped)) {
      // Only the very next stop edge can corroborate a pressure-only hold.
      // Neither a later score in this dwell nor another restart can retry it.
      if (
        this.run?.kind === 'pressure-restart' &&
        (phase !== 'stop' || observation?.tunnelStop !== 'scoredRebound')
      )
        this.run = undefined;
      const observedAt = Date.now();
      // GPS may run first in the same millisecond as this stop edge. A
      // duplicate delivery is not guaranteed to notify subscribers again.
      this.stop ??= {
        sensorMs,
        observedAt,
        firstSampleAt:
          this.latestSampleAt >= observedAt ? this.latestSampleAt : undefined,
        fixes: [],
        motionCandidate:
          phase === 'running' &&
          observation?.recoveryStopCandidate &&
          departure &&
          !departure.unresolvedRestart &&
          departure.ambiguousStopAt == null
            ? departure
            : undefined,
        motionConfirmed: false,
        pressureOnly:
          (phase !== 'stop' || departure?.ambiguousStopAt == null) &&
          observation?.guardedRestart === 'running' &&
          observation.tunnelStop === 'pressureOnly',
      };
      this.latestSampleAt = Number.NEGATIVE_INFINITY;
      if (phase !== 'stop') return;
      // Freeze eligibility at the live edge, even if motion arrived first.
      // Only a confirmed stop can use this run in forArrival.
      this.stop.motionCandidate = undefined;
      this.stop.motionConfirmed =
        this.motionStopped && observation?.tunnelStop !== 'pressureOnly';
      const prior = this.motionRun;
      this.motionRun = undefined;
      if (
        prior &&
        first &&
        observation &&
        prior.departure.etaDeparture === first &&
        this.lastStationFixMs < prior.stopObservedAt - LOCATION_TIME_INTERVAL &&
        (prior.departure.ambiguousStopAt == null ||
          this.stop.motionConfirmed) &&
        (this.motionStopped ||
          observation.pressureReleaseConfirmed ||
          observation.brakeReleaseConfirmed)
      )
        this.stop.motionRun = prior;
    } else if (!this.motionStopped && this.stop) {
      // No pressure confirmation before motion resumed. Do not pair signals
      // from opposite sides of an intervening stop.
      this.stop = undefined;
      this.run = undefined;
    }
  }

  observeDwell(motion?: StopTrialPhase) {
    // A motion restart can precede the live one during noise confirmation.
    if (this.stop && motion === 'running') this.stop.motionRun = undefined;
    // Motion can confirm the stop after the pressure transition. Once it
    // does, a later return to running does not make this a weak stop again.
    if (this.stop && motion !== 'running') this.stop.pressureOnly = false;
  }

  // Even a discarded sample can disprove a missing dwell. Never use its
  // coordinates or advance the clock for accepted positions.
  observeSampleTime(timestamp: number) {
    // Restart confirmation can lag behind the actual restart. Keep the
    // earliest acquisition in case samples arrive out of order.
    if (!Number.isFinite(timestamp)) return;
    if (!this.stop)
      this.latestSampleAt = Math.max(this.latestSampleAt, timestamp);
    else if (timestamp >= this.stop.observedAt)
      this.stop.firstSampleAt = Math.min(
        this.stop.firstSampleAt ?? timestamp,
        timestamp
      );
    if (
      this.run?.kind === 'held-stop' &&
      !this.run.stopFix &&
      timestamp >= this.run.stopObservedAt &&
      timestamp <= this.run.restartAt
    )
      this.run = undefined;
  }

  // A fix can arrive just before the first stop or during a held dwell,
  // before restart creates the run. A later broad fix must not revive it.
  observeStationFix(timestamp: number) {
    this.lastStationFixMs = Math.max(this.lastStationFixMs, timestamp);
    this.afterMotionRecovery = false;
    this.motionRun = undefined;
    if (this.stop) {
      this.stop.motionCandidate = undefined;
      this.stop.motionRun = undefined;
    }
  }

  observeFix(
    fix: LocationObject | null,
    lookbackMs?: number,
    motionMs?: number | null
  ): ComparisonStop | undefined {
    if (!fix) return;
    this.observeSampleTime(fix.timestamp);
    this.lastFixMs = Math.max(this.lastFixMs, fix.timestamp);
    if (
      this.run?.kind === 'pressure-restart' &&
      this.lastFixMs >= (this.run.departure.etaDeparture?.observedAtMs ?? 0)
    )
      this.run = undefined;
    const now = Date.now();
    const age = now - fix.timestamp;
    if (!(age >= 0 && age <= LOCATION_TIME_INTERVAL)) return;
    if (!this.stop && !this.run) return;
    if (this.stop) {
      // The recorder can receive fixes between published stop samples.
      this.observeMotionSpeed(fix, now);
      const { fixes, observedAt, attempt, sensorMs } = this.stop;
      // A fix acquired just before the stop may arrive after it. It can
      // identify this stop, but cannot be evidence for a later restart.
      if (fix.timestamp > (fixes.at(-1)?.timestamp ?? observedAt)) {
        fixes.push(fix);
        // Keep the last fix preceding the earliest possible restart as well.
        if (lookbackMs != null)
          while (fixes.length > 1 && fixes[1].timestamp <= now - lookbackMs)
            fixes.shift();
      }
      // A comparison is emitted only on the motion transition. Check that
      // samples are still arriving even before the next one can report a gap.
      if (
        this.motionStopped &&
        attempt?.comparison?.etaDeparture &&
        fix.timestamp > attempt.comparison.etaDeparture.observedAtMs &&
        (attempt.fixTimestamp == null ||
          fix.timestamp > attempt.fixTimestamp) &&
        motionMs != null &&
        motionMs >= sensorMs &&
        now - observedAt <= motionMs - sensorMs + MAX_GAP_SECONDS * 1000
      )
        return {
          departure: attempt.comparison,
          elapsed: attempt.elapsed,
          sensorMs,
        };
    } else if (
      this.run &&
      this.run.kind !== 'pressure-restart' &&
      fix.timestamp > this.run.restartAt
    ) {
      this.run.restartFix ??= fix;
      if (this.run.kind === 'unresolved-restart') this.run.lastFix = fix;
    }
  }

  restart(
    departure: Departure | null,
    first: (ImuEtaDeparture & { sensorMs: number }) | null,
    fix: LocationObject | null,
    sensorMs: number,
    restartMs: number,
    motion?: StopTrialPhase
  ) {
    const stop = this.stop;
    this.noisyStopSince = undefined;
    this.motionRun = undefined;
    this.motionStopped = motion === 'stop';
    this.stop = undefined;
    this.run = undefined;
    if (first) this.followingRecovery = false;
    if (
      !stop ||
      !first ||
      departure?.etaDeparture !== first ||
      stop.sensorMs >= restartMs
    )
      return;
    const restartSeconds = (restartMs - first.sensorMs) / 1000;
    if (
      stop.motionConfirmed &&
      !departure.unresolvedRestart &&
      motion === 'running' &&
      restartMs < sensorMs &&
      departure.ambiguousStopAt != null
    ) {
      this.motionRun = {
        kind: 'motion-run',
        stopObservedAt: stop.observedAt,
        departure,
        stopSeconds: (stop.sensorMs - first.sensorMs) / 1000,
        restartSeconds,
      };
    }
    const restartAt = Date.now() - (sensorMs - restartMs);
    const restartFix = stop.fixes.find((f) => f.timestamp > restartAt);
    if (departure.ambiguousStopAt == null) {
      const restart = departure.unresolvedRestart;
      if (restart?.elapsedSeconds === restartSeconds)
        this.run = {
          kind: 'unresolved-restart',
          departure,
          restartAt,
          restartFix,
          lastFix: restartFix && stop.fixes.at(-1),
        };
      return;
    }
    if (
      stop.pressureOnly &&
      !departure.unresolvedRestart &&
      departure.etaApproaching &&
      this.lastFixMs < first.observedAtMs &&
      (!fix || fix.timestamp < first.observedAtMs) &&
      motion === 'running' &&
      restartMs < sensorMs
    ) {
      this.run = {
        kind: 'pressure-restart',
        departure,
        stopSeconds: (stop.sensorMs - first.sensorMs) / 1000,
        restartSeconds,
      };
      return;
    }
    const stopFix = stop.fixes.findLast((f) => f.timestamp <= restartAt);
    if (stopFix) {
      if (
        stop.fixes.at(-1) !== fix ||
        (freshRailSpeed(stopFix, stopFix.timestamp) ?? 0) > MAX_STOP_SPEED_MPS
      )
        return;
    } else if (
      // Only bridge a missing dwell after an earlier unresolved stop.
      // Never reinterpret a rejected measurement as a missing one.
      departure.ambiguousStopAt >= stop.observedAt ||
      departure.unresolvedRestart ||
      (stop.firstSampleAt != null && stop.firstSampleAt <= restartAt) ||
      this.lastFixMs >= stop.observedAt ||
      (fix && fix.timestamp >= stop.observedAt)
    )
      return;
    this.run = {
      kind: 'held-stop',
      departure,
      stopFix,
      restartFix,
      stopObservedAt: stop.observedAt,
      stopSeconds: (stop.sensorMs - first.sensorMs) / 1000,
      restartSeconds,
      restartAt,
    };
  }

  get pendingRun() {
    return this.run;
  }

  // A new fix may correct a moving speed at the start of this stop. Waiting
  // for that speed to expire must not qualify it or extend the measured run.
  forArrival(
    elapsed: number,
    fix: LocationObject | null,
    comparison?: Departure
  ) {
    const restart = this.forRestartArrival(elapsed, fix, comparison);
    const stop = this.stop;
    if (comparison || !stop?.motionRun) return restart;
    const { motionRun, motionAttemptMs } = stop;
    const now = Date.now();
    const fresh =
      fix &&
      now >= fix.timestamp &&
      now - fix.timestamp <= LOCATION_TIME_INTERVAL;
    // A position between stations can temporarily block the arrival.
    // Retry once on expiry, keeping the original stop time.
    if (
      motionAttemptMs != null &&
      !(fresh && fix.timestamp > motionAttemptMs) &&
      now - motionAttemptMs <= LOCATION_TIME_INTERVAL
    )
      return restart;
    if (fresh) stop.motionAttemptMs = fix.timestamp;
    else stop.motionRun = undefined;
    // GPS can identify a pair even if neither fix alone located a stop.
    // Only fall back to motion when that independent check fails.
    if (restart?.run?.kind === 'held-stop')
      return {
        run: { ...restart.run, motionRun: { ...motionRun, elapsed } },
        elapsed: restart.elapsed,
      };
    return { run: motionRun, elapsed };
  }

  private forRestartArrival(
    elapsed: number,
    fix: LocationObject | null,
    comparison?: Departure
  ) {
    const { stop, run } = this;
    if (!stop) return;
    if (!run && !comparison) return;
    if (run?.kind === 'pressure-restart') {
      // Use only the time at this stop edge. No retry during the dwell.
      this.run = undefined;
      return { run, elapsed };
    }
    // Without a fix at the last stop, require a new measurement during
    // this live stop. A comparison or an in-transit fix cannot locate it.
    if (
      run?.kind === 'held-stop' &&
      !run.stopFix &&
      (comparison ||
        !fix ||
        fix.timestamp <= stop.observedAt ||
        fix !== stop.fixes.at(-1))
    )
      return;
    const previous = stop.attempt;
    const now = Date.now();
    const observedElapsed = previous?.elapsed ?? elapsed;
    if (
      comparison &&
      !run &&
      (!this.followingRecovery ||
        comparison.ambiguousStopAt != null ||
        comparison.unresolvedRestart ||
        !nearScheduledArrival(comparison, observedElapsed, now))
    )
      return;
    if (
      previous &&
      (!fix ||
        (!comparison && fix !== stop.fixes.at(-1)) ||
        (previous.fixTimestamp != null &&
          fix.timestamp <= previous.fixTimestamp) ||
        fix.timestamp > now ||
        now - fix.timestamp > LOCATION_TIME_INTERVAL)
    )
      return;
    stop.attempt = {
      // Only a timestamp actually evaluated can rule out a delayed fix.
      fixTimestamp: fix && fix.timestamp <= now ? fix.timestamp : undefined,
      elapsed: observedElapsed,
      comparison,
    };
    // The next stop can be on time with no position since departure. Keep
    // the motion observation, but require a matching fix before accepting it.
    if (comparison && !run && !fixMatchesRecoveredLeg(comparison, fix, now))
      return;
    return { run, elapsed: observedElapsed };
  }
}

// A broad error circle may contain several stops. Only use its centre to
// corroborate an IMU stop if just one platform is within even the largest
// GPS arrival radius. At the restart require the smallest radius as well.
const nearPlatform = (
  fix: LocationObject,
  stations: Station[],
  radius: number
) => {
  const bonus = getAccuracyBonus(fix.coords.accuracy);
  let near: Station | undefined;
  for (const station of stations) {
    if (!hasCoordinates(station)) return;
    const distance = getDistance(fix.coords, station);
    if (!Number.isFinite(distance)) return;
    if (distance > ARRIVED_MAX_THRESHOLD + bonus) continue;
    if (near || distance >= radius + bonus) return;
    near = station;
  }
  return near;
};

// The first fix after departure can be outside every arrival radius.
// Use it only to corroborate the run to an independently located stop.
const uniqueNearestPlatform = (fix: LocationObject, stations: Station[]) => {
  let nearest: Station | undefined;
  let minimum = Number.POSITIVE_INFINITY;
  for (const station of stations) {
    if (!hasCoordinates(station)) return;
    const distance = getDistance(fix.coords, station);
    if (!Number.isFinite(distance)) return;
    if (distance > minimum) continue;
    nearest = distance === minimum ? undefined : station;
    minimum = distance;
  }
  return nearest;
};

// A motion stop followed by a real restart identifies a visit only when
// both arrival clocks and the two independent intervals agree. Never
// extrapolate another station from elapsed time alone.
const recoverMotionRun = (
  { departure, stopSeconds, restartSeconds }: MotionRun,
  fix: LocationObject | null,
  elapsed: number,
  now: number
) => {
  const { etaRoute, etaDeparture, stations, leg, bound } = departure;
  const eta = leg.etaSeconds;
  if (
    !etaRoute ||
    !etaDeparture ||
    eta == null ||
    !Number.isFinite(eta) ||
    eta <= 0
  )
    return;
  const holiday = getIsHoliday(new Date(now));
  if (getIsHoliday(new Date(etaDeparture.observedAtMs)) !== holiday) return;
  const { service, stops, targetIndex } = etaRoute;
  const end = service.observedOriginIndex(bound, now);
  if (end == null || end <= targetIndex) return;
  const timings = service.timings(holiday);
  const base = timings[targetIndex]?.cumulativeMinutes;
  if (base == null) return;
  const expected = (minutes: number) =>
    Math.round(eta * 1000 + (minutes - base) * 60_000);
  const stop = Math.round(stopSeconds * 1000);
  const restart = Math.round(restartSeconds * 1000);
  const arrival = Math.round(elapsed * 1000);
  const dwell = restart - stop;
  const duration = arrival - restart;
  // Consider the target and at most one missed visit. With two live
  // stops a delayed train at the original target is a competing explanation.
  let index = targetIndex;
  let earlierRunError = Number.POSITIVE_INFINITY;
  for (let skipped = 0; skipped <= 1; skipped++) {
    const { departureIndex, nextIndex } = nextScheduledVisit(
      stops,
      index,
      (s, i) => service.servesStop(s, i, holiday),
      service.visits
    );
    if (
      departureIndex !== index ||
      nextIndex < 0 ||
      nextIndex > end ||
      stops
        .slice(index, nextIndex + 1)
        .some(
          (s, i) =>
            s.stopsHere == null ||
            (s.stopsHere && service.platformIds[index + i]?.length !== 1)
        )
    )
      return;
    const from = service.platformRowAt(index, holiday);
    const to = service.platformRowAt(nextIndex, holiday);
    const previous = from == null ? undefined : stations[from];
    const target = to == null ? undefined : stations[to];
    if (
      !previous ||
      !target ||
      previous.line?.transportType !== TransportType.Rail ||
      target.line?.transportType !== TransportType.Rail ||
      service.observedOriginIndex(previous, now) !== index ||
      service.observedOriginIndex(target, now) !== nextIndex
    )
      return;
    const { cumulativeMinutes, departureCumulativeMinutes } = timings[index];
    const next = timings[nextIndex].cumulativeMinutes;
    if (
      cumulativeMinutes == null ||
      departureCumulativeMinutes == null ||
      next == null
    )
      return;
    const start = expected(cumulativeMinutes);
    const leave = expected(departureCumulativeMinutes);
    const finish = expected(next);
    const scheduledDwell = leave - start;
    const run = finish - leave;
    const margin = Math.min(scheduledDwell, run) / 2;
    if (!(margin > 0)) return;
    const runError = Math.abs(duration - run);
    const fitsRun = runError < margin;
    if (
      fitsRun &&
      runError < earlierRunError &&
      Math.abs(dwell - scheduledDwell) < margin &&
      Math.abs(stop - start) < (finish - start) / 2 &&
      Math.abs(arrival - finish) < margin &&
      hasReachedImuArrivalTime(eta, stopSeconds) &&
      hasReachedImuArrivalTime(run / 1000, duration / 1000)
    ) {
      // Even an ambiguous position can exclude this particular stop.
      if (
        fix &&
        now - fix.timestamp <= LOCATION_TIME_INTERVAL &&
        (fix.timestamp > now || !fixCoversStation(fix, target))
      )
        return;
      return {
        byMotion: true,
        target,
        etaRoute: { ...etaRoute, targetIndex: nextIndex },
        etaSeconds: finish / 1000,
      };
    }
    if (
      fitsRun ||
      departure.ambiguousStopAt == null ||
      stop - start <= (finish - start) / 2
    )
      return;
    earlierRunError = runError;
    index = nextIndex;
  }
};

export const recoverStopPair = (
  run: RecoveryRun,
  fix: LocationObject | null,
  elapsed: number,
  now: number
) => {
  if (run.kind === 'motion-run')
    return recoverMotionRun(run, fix, elapsed, now);
  if (run.kind !== 'held-stop') return;
  const located = fix && recoverLocatedPair(run, fix, elapsed, now);
  if (located) return located;
  if (run.motionRun)
    return recoverMotionRun(run.motionRun, fix, run.motionRun.elapsed, now);
};

const recoverLocatedPair = (
  run: HeldStopRun,
  fix: LocationObject,
  elapsed: number,
  now: number
) => {
  const {
    departure,
    stopFix,
    restartFix,
    stopSeconds,
    restartSeconds,
    restartAt,
  } = run;
  const { etaRoute, etaDeparture, leg, ambiguousStopAt, stations } = departure;
  const eta = leg.etaSeconds;
  if (
    !etaRoute ||
    !etaDeparture ||
    eta == null ||
    ambiguousStopAt == null ||
    !restartFix ||
    !(restartSeconds < elapsed) ||
    !(
      restartFix.timestamp > ambiguousStopAt &&
      restartFix.timestamp <= fix.timestamp &&
      fix.timestamp <= now
    )
  )
    return;
  // A through service can name the same visit with different platform IDs
  // in the timetable and the station list. Exclude both ends of the old leg,
  // including platforms at different coordinates on the outgoing line.
  const { service, stops, targetIndex } = etaRoute;
  const matchesPlatform = (station: Station, i: number) =>
    (station.id != null && stops[i].stationId === station.id) ||
    service.matchesAt(station, i);
  const originalRows = service.visits
    .filter(
      (visit) =>
        visit.includes(targetIndex) ||
        visit.some((i) => matchesPlatform(departure.origin, i))
    )
    .flat();
  const originalPlatforms = new Set([departure.origin, departure.target]);
  for (const station of stations) {
    if (
      sameStop(station, departure.origin) ||
      sameStop(station, departure.target) ||
      originalRows.some((i) => matchesPlatform(station, i))
    )
      originalPlatforms.add(station);
  }
  for (const sample of stopFix
    ? [stopFix, restartFix, fix]
    : [restartFix, fix]) {
    if (!sample.coords) return;
    const { accuracy, latitude, longitude } = sample.coords;
    if (
      accuracy == null ||
      !Number.isFinite(accuracy) ||
      accuracy < BAD_ACCURACY_THRESHOLD ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    )
      return;
    // After a gap the first in-transit fix is only a consistency check.
    // The new stop fix must independently exclude both original platforms.
    if (!stopFix && sample === restartFix) continue;
    for (const platform of originalPlatforms)
      if (!hasCoordinates(platform) || fixCoversStation(sample, platform))
        return;
  }
  const holiday = getIsHoliday(new Date(now));
  if (getIsHoliday(new Date(etaDeparture.observedAtMs)) !== holiday) return;
  const previous = stopFix
    ? nearPlatform(restartFix, stations, ARRIVED_MIN_THRESHOLD)
    : uniqueNearestPlatform(restartFix, stations);
  if (!previous || !fixCoversStation(stopFix ?? restartFix, previous)) return;
  if (
    !stopFix &&
    (now - fix.timestamp > LOCATION_TIME_INTERVAL ||
      fix.timestamp <= restartFix.timestamp ||
      !fixCoversStation(fix, previous))
  )
    return;
  const from = service.observedOriginIndex(previous, now);
  const end = service.observedOriginIndex(departure.bound, now);
  if (from == null || from <= targetIndex || end == null || from >= end) return;
  const { nextIndex, departureIndex } = nextScheduledVisit(
    stops,
    from,
    (s, i) => service.servesStop(s, i, holiday),
    service.visits
  );
  if (
    nextIndex < 0 ||
    nextIndex > end ||
    departureIndex !== from ||
    stops
      .slice(targetIndex, nextIndex)
      .some(
        (s, i) =>
          s.stopsHere == null ||
          (s.stopsHere && !service.platformIds[targetIndex + i]?.length)
      )
  )
    return;
  const row = service.platformRowAt(nextIndex, holiday);
  const target = row == null ? undefined : stations[row];
  if (
    !target ||
    previous.line?.transportType !== TransportType.Rail ||
    target.line?.transportType !== TransportType.Rail ||
    service.observedOriginIndex(target, now) !== nextIndex ||
    service.platformIds[from]?.length !== 1 ||
    service.platformIds[nextIndex]?.length !== 1 ||
    !fixCoversStation(restartFix, target) ||
    !fixCoversStation(fix, target)
  )
    return;

  const timings = service.timings(holiday);
  const base = timings[targetIndex].cumulativeMinutes;
  const { cumulativeMinutes, departureCumulativeMinutes } = timings[from];
  const next = timings[nextIndex].cumulativeMinutes;
  if (
    base == null ||
    cumulativeMinutes == null ||
    departureCumulativeMinutes == null ||
    next == null ||
    cumulativeMinutes <= base
  )
    return;
  // Compare at millisecond precision: converting fractional timetable minutes
  // back to seconds must not turn an exact tie into a match.
  const expected = (minutes: number) =>
    Math.round(eta * 1000 + (minutes - base) * 60_000) / 1000;
  const stop = expected(cumulativeMinutes);
  const restart = expected(departureCumulativeMinutes);
  const arrival = expected(next);
  // Both the dwell and the run must agree. Use half the shorter interval
  // so a timing window never extends to the next scheduled event.
  const dwell = restart - stop;
  const duration = arrival - restart;
  const tolerance = Math.min(dwell, duration) / 2;
  if (
    !(
      restartFix.timestamp - restartAt < (duration / 2) * 1000 &&
      Math.abs(restartSeconds - stopSeconds - dwell) < tolerance &&
      Math.abs(elapsed - restartSeconds - duration) < tolerance
    )
  )
    return;

  const matchesClock = (margin: number) =>
    Math.abs(stopSeconds - stop) < margin &&
    Math.abs(elapsed - arrival) < margin;
  const recovered = {
    byMotion: false,
    target,
    etaRoute: { ...etaRoute, targetIndex: nextIndex },
    etaSeconds: arrival,
  };
  if (!stopFix) {
    // Require the current arrival within half the shorter interval as well
    // as both observed durations. Waiting for GPS cannot shift the stop.
    if (
      nearPlatform(fix, stations, ARRIVED_MIN_THRESHOLD) !== target ||
      !matchesClock((arrival - stop) / 2) ||
      Math.abs(elapsed - arrival) >= tolerance
    )
      return;
    return recovered;
  }
  // A position moving into the previous stop's radius can identify the
  // visit in retrospect, even if the next stop has no new position.
  const lastNear = nearPlatform(fix, stations, ARRIVED_MAX_THRESHOLD);
  const enteredStation =
    (lastNear === previous || lastNear === target) &&
    !fixCoversStation(stopFix, target) &&
    hasCoordinates(previous) &&
    getDistance(stopFix.coords, previous) >
      ARRIVED_MAX_THRESHOLD + getAccuracyBonus(stopFix.coords.accuracy) &&
    matchesClock(tolerance) &&
    Math.abs(restartSeconds - restart) < tolerance;
  // After several missed stops the original ETA may have drifted. Allow
  // at most half the arrival interval, only with new positions at BOTH ends.
  const bothStations =
    matchesClock((arrival - stop) / 2) &&
    now - fix.timestamp <= LOCATION_TIME_INTERVAL &&
    fix.timestamp > restartFix.timestamp &&
    nearPlatform(stopFix, stations, ARRIVED_MIN_THRESHOLD) === previous &&
    lastNear === target;
  if (enteredStation || bothStations) return recovered;
};

// A short stop immediately after departure can last through the arrival
// window. Recheck that the train left the original platform, not the target.
// Only use fixes that were fresh when observed, before this new stop.
export const restartedFromOrigin = (
  run: OriginRun,
  fix: LocationObject | null,
  elapsed: number,
  now: number,
  engine: RideGuidance
) => {
  const { departure, restartAt, restartFix } = run;
  const { origin, target, unresolvedRestart } = departure;
  const accuracy = fix?.coords?.accuracy;
  if (
    !unresolvedRestart ||
    departure.ambiguousStopAt != null ||
    !restartFix ||
    !fix ||
    fix !== run.lastFix ||
    restartFix.timestamp - restartAt > LOCATION_TIME_INTERVAL ||
    !fixConfirmsEarlyStop(
      restartFix,
      { ...departure, origin: target, target: origin },
      restartAt,
      restartFix.timestamp,
      engine
    ) ||
    fix.timestamp <= restartFix.timestamp ||
    fix.timestamp > now ||
    !hasCoordinates(origin) ||
    !hasCoordinates(target) ||
    !Number.isFinite(fix.coords.latitude) ||
    !Number.isFinite(fix.coords.longitude) ||
    accuracy == null ||
    !(accuracy > 0 && accuracy < ARRIVED_MIN_THRESHOLD) ||
    (freshRailSpeed(fix, fix.timestamp) ?? 0) < MIN_RAIL_MOVING_SPEED_MPS ||
    !nearScheduledArrival(
      departure,
      elapsed - unresolvedRestart.elapsedSeconds,
      now
    )
  )
    return false;
  // Require progress beyond the midpoint on the segment to this target.
  // A single jump to a different line, or a fix at the origin, cannot do it.
  const from = getDistance(fix.coords, origin);
  const to = getDistance(fix.coords, target);
  return (
    to > ARRIVED_MAX_THRESHOLD + accuracy &&
    from - to > 2 * accuracy &&
    from + to <= getDistance(origin, target) + 2 * accuracy
  );
};

const nearScheduledArrival = (
  departure: Departure,
  elapsed: number,
  now: number,
  observedDwell?: number
) => {
  const { etaRoute, etaDeparture, leg } = departure;
  const eta = leg.etaSeconds;
  if (
    !etaRoute ||
    !etaDeparture ||
    eta == null ||
    !hasReachedImuArrivalTime(eta, elapsed)
  )
    return false;
  const holiday = getIsHoliday(new Date(now));
  if (getIsHoliday(new Date(etaDeparture.observedAtMs)) !== holiday)
    return false;
  const { service, targetIndex } = etaRoute;
  const { cumulativeMinutes, departureCumulativeMinutes } =
    service.timings(holiday)[targetIndex];
  if (cumulativeMinutes == null) return false;
  // A terminus may omit departure or repeat arrival. With no dwell to
  // compare, stay within one fresh fix and half the run, only on the last visit.
  if (
    departureCumulativeMinutes == null ||
    departureCumulativeMinutes === cumulativeMinutes
  )
    return (
      observedDwell == null &&
      service.visits.at(-1)?.includes(targetIndex) === true &&
      Math.abs(Math.round((elapsed - eta) * 1000)) <
        Math.min(Math.round(eta * 1000) / 2, LOCATION_TIME_INTERVAL)
    );
  const dwell = (departureCumulativeMinutes - cumulativeMinutes) * 60;
  // Timetable minutes can represent a millisecond tie just above or below
  // the boundary. Compare both intervals on the same clock for a restart.
  if (observedDwell != null) {
    const toleranceMs = Math.round(Math.min(eta, dwell) * 1000) / 2;
    return (
      Math.abs(Math.round((elapsed - eta) * 1000)) < toleranceMs &&
      Math.abs(Math.round((observedDwell - dwell) * 1000)) < toleranceMs
    );
  }
  return Math.abs(elapsed - eta) < Math.min(eta, dwell) / 2;
};

// A pressure-only stop may have preceded the actual platform. Only recheck
// the original target if both the dwell and the new run fit its timetable.
export const canRecheckPressureStop = (
  run: PressureRestart,
  fix: LocationObject | null,
  missed: NonNullable<StopInput['missed']>,
  now: number
) => {
  const { departure, stopSeconds, restartSeconds } = run;
  return (
    departure.ambiguousStopAt != null &&
    departure.etaDeparture != null &&
    (!fix || fix.timestamp < departure.etaDeparture.observedAtMs) &&
    Math.round(stopSeconds * 1000) < Math.round(missed.following * 1000) &&
    nearScheduledArrival(
      departure,
      missed.elapsed - restartSeconds,
      now,
      restartSeconds - stopSeconds
    )
  );
};

// The next visit is already fixed by the recovered departure. A measurement
// spanning more than this pair needs a new centre at the target itself.
const fixMatchesRecoveredLeg = (
  departure: Departure,
  fix: LocationObject | null,
  now: number
) => {
  const { etaDeparture } = departure;
  if (
    !etaDeparture ||
    !fix ||
    !Number.isFinite(fix.coords?.latitude) ||
    !Number.isFinite(fix.coords?.longitude) ||
    !(
      fix.timestamp > etaDeparture.observedAtMs &&
      fix.timestamp <= now &&
      now - fix.timestamp <= LOCATION_TIME_INTERVAL
    ) ||
    !fixCoversStation(fix, departure.origin) ||
    !fixCoversStation(fix, departure.target)
  )
    return false;
  const pairOnly = departure.stations.every(
    (s) =>
      s === departure.origin ||
      s === departure.target ||
      (hasCoordinates(s) && !fixCoversStation(fix, s))
  );
  return (
    pairOnly ||
    (hasReachedImuArrivalTime(
      departure.leg.etaSeconds,
      (fix.timestamp - etaDeparture.observedAtMs) / 1000
    ) &&
      nearPlatform(fix, departure.stations, ARRIVED_MAX_THRESHOLD) ===
        departure.target)
  );
};
