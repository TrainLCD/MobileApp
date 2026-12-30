/** Experimental only. No access to the production location or arrival atoms. */
export type Vector = { x: number; y: number; z: number };
export type RouteStop = {
  stationId?: number | null;
  stationGroupId?: number | null;
  stopsHere?: boolean | null;
  cumulativeMinutes?: number | null;
  departureCumulativeMinutes?: number | null;
};
type TimetableService = {
  visits?: number[][];
  platformIds?: readonly (readonly number[] | undefined)[];
  servesStop: (stop: RouteStop, index: number) => boolean;
  servedIdsAt?: (index: number) => readonly number[];
};
export type Leg = {
  fromId: number;
  toId: number;
  toAliases?: number[];
  /** Served platform IDs when route aliases also include passing platforms. */
  gpsTargetIds?: number[];
  distanceM: number | null;
  etaSeconds: number | null;
  missingPairs: [number | null, number | null][];
};

export const samePhysicalStop = (a: RouteStop, b: RouteStop): boolean =>
  (a.stationId != null && a.stationId === b.stationId) ||
  (a.stationGroupId != null && a.stationGroupId === b.stationGroupId);

/** Adjacent junction rows describe one visit, even when a later train returns here. */
export const physicalVisitIndices = <T>(
  rows: readonly T[],
  sameStation: (a: T, b: T) => boolean
): number[][] => {
  const visits: number[][] = [];
  let visit: number[] = [];
  for (const [index, row] of rows.entries()) {
    if (!index || !sameStation(rows[index - 1], row)) {
      visit = [];
      visits.push(visit);
    }
    visit.push(index);
  }
  return visits;
};

/** Keep the visit endpoints and each platform's own transfer time.
 * When the service passes a timetable stop, remove its dwell from subsequent times.
 */
export const getVisitTimings = (
  stops: readonly RouteStop[],
  visits: readonly number[][],
  servesStop?: (stop: RouteStop, index: number) => boolean
) => {
  const timings: {
    cumulativeMinutes: number | null;
    departureCumulativeMinutes: number | null;
    platformArrivalMinutes: number | null;
    platformDepartureMinutes: number | null;
  }[] = [];
  let skippedMinutes = 0;
  for (const visit of visits) {
    let arrival: number | undefined;
    let servedArrival: number | undefined;
    let scheduledArrival: number | undefined;
    let scheduledDeparture: number | undefined;
    let served = false;
    let departure: number | undefined;
    for (const i of visit) {
      const row = stops[i];
      arrival ??= row.cumulativeMinutes ?? undefined;
      if (row.stopsHere) {
        scheduledArrival ??= row.cumulativeMinutes ?? undefined;
        scheduledDeparture =
          row.departureCumulativeMinutes ?? scheduledDeparture;
        if (servesStop?.(row, i) ?? true) {
          served = true;
          servedArrival ??= row.cumulativeMinutes ?? undefined;
        }
      }
      if (row.departureCumulativeMinutes != null)
        departure = row.departureCumulativeMinutes;
    }
    arrival = servedArrival ?? arrival;
    const times = {
      cumulativeMinutes: arrival == null ? null : arrival - skippedMinutes,
      departureCumulativeMinutes:
        departure == null ? null : departure - skippedMinutes,
    };
    for (const i of visit) {
      const row = stops[i];
      const platformArrival = row.cumulativeMinutes ?? arrival;
      const platformDeparture =
        row.departureCumulativeMinutes ?? platformArrival;
      timings[i] = {
        ...times,
        platformArrivalMinutes:
          platformArrival == null ? null : platformArrival - skippedMinutes,
        platformDepartureMinutes:
          platformDeparture == null ? null : platformDeparture - skippedMinutes,
      };
    }
    if (!served && scheduledArrival != null && scheduledDeparture != null) {
      const dwell = scheduledDeparture - scheduledArrival;
      if (Number.isFinite(dwell) && dwell > 0) skippedMinutes += dwell;
    }
  }
  return timings;
};

export const findImuOriginIndex = (
  stops: readonly RouteStop[],
  id: number | null | undefined,
  groupId?: number | null,
  service?: TimetableService,
  matchesObservedRow?: (index: number) => boolean
): number | null => {
  const visits =
    service?.visits ?? physicalVisitIndices(stops, samePhysicalStop);
  const exact = visits.filter((visit) =>
    visit.some((i) =>
      matchesObservedRow
        ? matchesObservedRow(i)
        : id != null &&
          (service?.platformIds?.[i]?.includes(id) ?? stops[i].stationId === id)
    )
  );
  const matches =
    matchesObservedRow || exact.length
      ? exact
      : visits.filter(
          (visit) =>
            groupId != null &&
            visit.some((i) => stops[i].stationGroupId === groupId)
        );
  if (matches.length !== 1) return null;
  return (
    matches[0].find(
      (i) =>
        stops[i].stationId != null &&
        stops[i].stopsHere &&
        (service?.servesStop(stops[i], i) ?? true)
    ) ?? null
  );
};

// Only consecutive junction aliases belong to this visit. A later return to
// the same platform is a new visit, even when only passing stations intervene.
export const nextScheduledVisit = (
  stops: readonly RouteStop[],
  fromIndex: number,
  servesStop: ((stop: RouteStop, index: number) => boolean) | undefined,
  visits: number[][]
) => {
  const departureIndex =
    visits.find((rows) => rows.includes(fromIndex))?.at(-1) ?? fromIndex;
  const nextIndex = stops.findIndex(
    (stop, index) =>
      index > departureIndex &&
      stop.stopsHere === true &&
      (servesStop?.(stop, index) ?? true)
  );
  return { departureIndex, nextIndex };
};

/** Use ETA's direction-ordered, unfiltered stops, including passing stations. */
export const buildLeg = (
  stops: readonly RouteStop[],
  fromIndex: number,
  getDistance: (a: number, b: number) => number | null,
  service?: TimetableService
): { leg: Leg; nextIndex: number } | null => {
  const from = stops[fromIndex];
  if (from?.stationId == null || from.stopsHere !== true) {
    return null;
  }
  // A through-service or connected route can list both line-specific IDs of a
  // junction. The outgoing row owns the departure ETA and the next track pair.
  const visits =
    service?.visits ?? physicalVisitIndices(stops, samePhysicalStop);
  const { departureIndex, nextIndex } = nextScheduledVisit(
    stops,
    fromIndex,
    service?.servesStop,
    visits
  );
  const to = stops[nextIndex];
  if (to?.stationId == null) {
    return null;
  }
  const missingPairs: Leg['missingPairs'] = [];
  let sum = 0;
  for (const [i] of visits) {
    if (i <= departureIndex) continue;
    if (i > nextIndex) break;
    const a = stops[i - 1].stationId ?? null;
    const b = stops[i].stationId ?? null;
    const d = a != null && b != null ? getDistance(a, b) : null;
    if (d == null || !Number.isFinite(d) || d <= 0) {
      missingPairs.push([a, b]);
    } else {
      sum += d;
    }
  }
  const timings = getVisitTimings(
    stops,
    visits,
    service && ((stop, i) => i === fromIndex || service.servesStop(stop, i))
  );
  const departure = timings[departureIndex].departureCumulativeMinutes;
  const arrival = timings[nextIndex].cumulativeMinutes;
  const minutes =
    arrival != null && departure != null ? arrival - departure : null;
  const aliases = new Set<number>();
  const gpsTargetIds = new Set<number>();
  for (const i of visits.find((rows) => rows.includes(nextIndex)) ?? []) {
    const stop = stops[i];
    if (stop.stationId != null) aliases.add(stop.stationId);
    const servedIds = service?.servedIdsAt?.(i) ?? [];
    for (const id of servedIds) aliases.add(id);
    if (!stop.stopsHere || (service && !service.servesStop(stop, i))) continue;
    if (servedIds.length) {
      for (const id of servedIds) gpsTargetIds.add(id);
    } else if (stop.stationId != null) gpsTargetIds.add(stop.stationId);
  }
  aliases.delete(to.stationId);
  const toAliases = [...aliases];
  return {
    nextIndex,
    leg: {
      fromId: from.stationId,
      toId: to.stationId,
      ...(toAliases.length ? { toAliases } : {}),
      ...(gpsTargetIds.size < 1 + toAliases.length
        ? { gpsTargetIds: [...gpsTargetIds] }
        : {}),
      distanceM: missingPairs.length === 0 && sum > 0 ? sum : null,
      etaSeconds:
        minutes != null && Number.isFinite(minutes) && minutes > 0
          ? minutes * 60
          : null,
      missingPairs,
    },
  };
};

export type MotionSample = {
  timeMs: number;
  acceleration: Vector | null;
  accelerationIncludingGravity: Vector;
  rotationDegPerSecond: number | null;
  rotation?: { alpha: number; beta: number; gamma: number; timestamp?: number };
};
export type Phase =
  | 'waiting'
  | 'accelerating'
  | 'cruising'
  | 'braking'
  | 'stopped'
  | 'invalid';
export type Estimate = {
  phase: Phase;
  reason: string | null;
  distanceM: number;
  imuDistanceM: number;
  speedMps: number;
  imuSpeedMps: number;
  sigmaM: number;
  elapsedSeconds: number | null;
  arrivalCandidate: boolean;
};

const dot = (a: Vector, b: Vector): number => a.x * b.x + a.y * b.y + a.z * b.z;
const scale = (v: Vector, n: number): Vector => ({
  x: v.x * n,
  y: v.y * n,
  z: v.z * n,
});
const add = (a: Vector, b: Vector): Vector => ({
  x: a.x + b.x,
  y: a.y + b.y,
  z: a.z + b.z,
});
const magnitude = (v: Vector): number => Math.hypot(v.x, v.y, v.z);

/** DeviceMotion provides gravity-free acceleration in m/s². Remove its vertical component. */
export const horizontalAcceleration = (sample: MotionSample): Vector | null => {
  const a = sample.acceleration;
  if (!a) {
    return null;
  }
  const g = add(sample.accelerationIncludingGravity, scale(a, -1));
  const norm = magnitude(g);
  if (
    !Number.isFinite(magnitude(a)) ||
    !Number.isFinite(norm) ||
    norm < 7 ||
    norm > 12
  ) {
    return null;
  }
  const vertical = scale(g, 1 / norm);
  return add(a, scale(vertical, -dot(a, vertical)));
};

// These are deliberately conservative, uncalibrated PoC parameters, not vehicle specifications.
export const MAX_GAP_SECONDS = 0.5;

/** Native acceleration timestamps are seconds on both iOS and Android. */
export const getMotionSampleTimeMs = (
  seconds: number | null | undefined
): number | null => {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return null;
  const ms = seconds * 1000;
  return Number.isFinite(ms) ? ms : null;
};
export const MAX_ROTATION_DEG_PER_SECOND = 15;
export const MAX_HORIZONTAL_ACCEL = 2.5;
export const DEPARTURE_ACCEL = 0.3;
export const DEPARTURE_SECONDS = 1;
const MAX_HANDLING_MS = 500;
export const MAX_HANDLING_ROTATION_DEG = 15;
const STOP_SECONDS = 2;
const ETA_UPDATE_SECONDS = 10;

export const hasReachedImuArrivalTime = (
  etaSeconds: number | null,
  elapsedSeconds: number | null
) =>
  etaSeconds == null ||
  (elapsedSeconds != null && elapsedSeconds >= etaSeconds * 0.6);

/**
 * One-dimensional constant-acceleration Kalman prediction with a deliberately weak ETA
 * position observation. The separate IMU-only distance is never corrected by ETA.
 * A confirmed physical stop is required to construct a new estimator.
 */
export class ImuShadowEstimator {
  // Only detector state crosses the bridge. Keep the caller's station IDs,
  // aliases and route metadata on the original leg.
  static checkpoint(s: ImuShadowEstimator) {
    const { distanceM, etaSeconds } = s.leg;
    return {
      leg: { distanceM, etaSeconds },
      last: s.lastMs,
      received: s.lastReceivedMs,
      pending_gap: s.pendingReceiptGapMs,
      start: s.startMs,
      phase: s.phase,
      reason: s.reason,
      axis: s.axis,
      calibration: s.calibration,
      calibration_seconds: s.calibrationSeconds,
      filtered: s.filteredAccel,
      x: s.x,
      v: s.v,
      imu_x: s.imuX,
      imu_v: s.imuV,
      p00: s.p00,
      p01: s.p01,
      p11: s.p11,
      handling_ms: s.handlingMs,
      turn: s.handlingRotationDeg,
      stopped_seconds: s.stoppedSeconds,
      braking: s.sawBraking,
      moving: s.sawMovement,
      last_eta: s.lastEtaSeconds,
    };
  }
  static restore(
    s: ImuShadowEstimator,
    c: ReturnType<typeof ImuShadowEstimator.checkpoint>
  ) {
    s.lastMs = c.last;
    s.lastReceivedMs = c.received;
    s.pendingReceiptGapMs = c.pending_gap;
    s.startMs = c.start;
    s.phase = c.phase;
    s.reason = c.reason;
    s.axis = c.axis;
    s.calibration = c.calibration;
    s.calibrationSeconds = c.calibration_seconds;
    s.filteredAccel = c.filtered;
    s.x = c.x;
    s.v = c.v;
    s.imuX = c.imu_x;
    s.imuV = c.imu_v;
    s.p00 = c.p00;
    s.p01 = c.p01;
    s.p11 = c.p11;
    s.handlingMs = c.handling_ms;
    s.handlingRotationDeg = c.turn;
    s.stoppedSeconds = c.stopped_seconds;
    s.sawBraking = c.braking;
    s.sawMovement = c.moving;
    s.lastEtaSeconds = c.last_eta;
  }

  private lastMs: number | null = null;
  private lastReceivedMs: number | null;
  private pendingReceiptGapMs: number | null = null;
  private startMs: number | null = null;
  private phase: Phase = 'waiting';
  private reason: string | null = null;
  private axis: Vector | null = null;
  private calibration: Vector = { x: 0, y: 0, z: 0 };
  private calibrationSeconds = 0;
  private filteredAccel = 0;
  private x = 0;
  private v = 0;
  private imuX = 0;
  private imuV = 0;
  private p00 = 4;
  private p01 = 0;
  private p11 = 0.04;
  private handlingMs = 0;
  private handlingRotationDeg = 0;
  private stoppedSeconds = 0;
  private sawBraking = false;
  private sawMovement = false;
  private lastEtaSeconds = 0;

  get departureStartMs(): number | null {
    return this.startMs;
  }

  get departureAxis(): Readonly<Vector> | null {
    return this.axis;
  }

  constructor(
    readonly leg: Leg,
    startedReceivingMs: number | null = null
  ) {
    this.lastReceivedMs = startedReceivingMs;
    if (
      leg.distanceM == null ||
      !Number.isFinite(leg.distanceM) ||
      leg.distanceM <= 0
    ) {
      this.invalidate('missing-distance');
    }
  }

  invalidate(reason: string): Estimate {
    if (this.phase !== 'invalid') {
      this.phase = 'invalid';
      this.reason = reason;
    }
    return this.snapshot();
  }

  snapshot(): Estimate {
    const elapsedSeconds =
      this.startMs != null && this.lastMs != null
        ? Math.max(0, (this.lastMs - this.startMs) / 1000)
        : null;
    // A low-frequency bias can accumulate much faster than white sensor noise.
    // This explicit, heuristic floor prevents the filter reporting false precision.
    const biasSigma = elapsedSeconds == null ? 0 : 0.005 * elapsedSeconds ** 2;
    const sigmaM = Math.hypot(Math.sqrt(Math.max(0, this.p00)), biasSigma);
    const length = this.leg.distanceM;
    const eta = this.leg.etaSeconds;
    const tolerance =
      length == null ? 0 : Math.min(70, Math.max(20, length * 0.08));
    return {
      phase: this.phase,
      reason: this.reason,
      distanceM: this.x,
      imuDistanceM: this.imuX,
      speedMps: this.v,
      imuSpeedMps: this.imuV,
      sigmaM,
      elapsedSeconds,
      arrivalCandidate:
        this.handlingMs === 0 &&
        this.phase === 'stopped' &&
        this.sawMovement &&
        this.sawBraking &&
        length != null &&
        sigmaM <= tolerance &&
        Math.abs(length - this.x) <= tolerance &&
        Math.abs(length - this.imuX) <= tolerance &&
        hasReachedImuArrivalTime(eta, elapsedSeconds),
    };
  }

  // Use a separate monotonic receipt clock; it does not share the native sensor epoch.
  // A stalled sensor (including repeated native timestamps) must not keep a candidate alive.
  snapshotAtReceiptTime(nowMs: number): Estimate {
    if (
      this.lastReceivedMs != null &&
      nowMs - this.lastReceivedMs > MAX_GAP_SECONDS * 1000
    ) {
      return this.invalidate('sample-gap');
    }
    return this.snapshot();
  }

  // A periodic JS timer can run before queued native callbacks after a JS stall.
  // Hide stale estimates immediately, but allow one observation interval for
  // advancing native timestamps to arrive before committing the invalidation.
  snapshotForPeriodicObservation(nowMs: number): Estimate {
    if (
      this.phase === 'invalid' ||
      this.lastReceivedMs == null ||
      nowMs - this.lastReceivedMs <= MAX_GAP_SECONDS * 1000
    ) {
      return this.snapshot();
    }
    if (
      this.pendingReceiptGapMs != null &&
      nowMs - this.pendingReceiptGapMs >= MAX_GAP_SECONDS * 1000
    ) {
      return this.invalidate('sample-gap');
    }
    this.pendingReceiptGapMs ??= nowMs;
    return {
      ...this.snapshot(),
      phase: 'invalid',
      reason: 'sample-gap',
      arrivalCandidate: false,
    };
  }

  step(sample: MotionSample, receivedAtMs?: number): Estimate {
    if (this.phase === 'invalid') {
      return this.snapshot();
    }
    if (!Number.isFinite(sample.timeMs)) {
      return this.invalidate('invalid-time');
    }
    const previous = this.lastMs;
    if (previous != null && sample.timeMs <= previous) {
      return this.snapshot();
    }
    this.lastMs = sample.timeMs;
    if (receivedAtMs != null) {
      this.lastReceivedMs = receivedAtMs;
      this.pendingReceiptGapMs = null;
    }
    if (previous == null) {
      return this.snapshot();
    }
    const dt = (sample.timeMs - previous) / 1000;
    if (dt > MAX_GAP_SECONDS) {
      return this.invalidate('sample-gap');
    }
    const a = horizontalAcceleration(sample);
    const rotation = sample.rotationDegPerSecond;
    if (!a || rotation == null || !Number.isFinite(rotation)) {
      return this.invalidate('missing-motion');
    }
    const deviceMotion =
      rotation > MAX_ROTATION_DEG_PER_SECOND ||
      magnitude(a) > MAX_HORIZONTAL_ACCEL;
    if (this.axis == null) {
      if (deviceMotion) {
        this.calibration = { x: 0, y: 0, z: 0 };
        this.calibrationSeconds = 0;
        return this.snapshot();
      }
      const norm = magnitude(a);
      // Only a sustained, consistently directed departure acceleration defines the sign.
      if (
        norm < DEPARTURE_ACCEL ||
        (this.calibrationSeconds > 0 &&
          dot(a, this.calibration) < 0.85 * norm * magnitude(this.calibration))
      ) {
        this.calibration = { x: 0, y: 0, z: 0 };
        this.calibrationSeconds = 0;
        return this.snapshot();
      }
      this.calibration = add(this.calibration, scale(a, dt));
      this.calibrationSeconds += dt;
      if (this.calibrationSeconds < DEPARTURE_SECONDS) {
        return this.snapshot();
      }
      this.axis = scale(this.calibration, 1 / magnitude(this.calibration));
      this.startMs = sample.timeMs - this.calibrationSeconds * 1000;
      this.v = magnitude(this.calibration);
      this.imuV = this.v;
      this.x = (this.v * this.calibrationSeconds) / 2;
      this.imuX = this.x;
      this.filteredAccel = this.v / this.calibrationSeconds;
      this.phase = 'accelerating';
      return this.snapshot();
    }
    const longitudinal = dot(a, this.axis);
    // Ignore brief disturbances during integration, but retire the axis
    // after sustained handling or a substantial turn.
    if (
      deviceMotion ||
      magnitude(add(a, scale(this.axis, -longitudinal))) > 1.5
    ) {
      this.handlingMs += sample.timeMs - previous;
      this.handlingRotationDeg += rotation * dt;
      this.stoppedSeconds = 0;
      if (
        this.handlingMs >= MAX_HANDLING_MS ||
        this.handlingRotationDeg >= MAX_HANDLING_ROTATION_DEG
      ) {
        return this.invalidate(
          deviceMotion ? 'device-motion' : 'transverse-motion'
        );
      }
      return this.snapshot();
    }
    this.handlingMs = 0;
    this.handlingRotationDeg = 0;
    this.filteredAccel +=
      (longitudinal - this.filteredAccel) * (1 - Math.exp(-dt / 0.35));
    const accel = Math.abs(this.filteredAccel) < 0.04 ? 0 : this.filteredAccel;
    // Filtering the control input delays braking relative to the calibrated departure.
    // Use the measured projection for integration and the smoothed value for phase.
    const control = Math.abs(longitudinal) < 0.04 ? 0 : longitudinal;
    const previousV = this.v;
    const previousImuV = this.imuV;
    this.v = Math.max(0, this.v + control * dt);
    this.imuV = Math.max(0, this.imuV + control * dt);
    this.x += ((previousV + this.v) * dt) / 2;
    this.imuX += ((previousImuV + this.imuV) * dt) / 2;
    // F P Fᵀ + G Q Gᵀ; acceleration noise is a tentative 0.25 m/s².
    const q = 0.25 ** 2;
    this.p00 += 2 * dt * this.p01 + dt ** 2 * this.p11 + (q * dt ** 4) / 4;
    this.p01 += dt * this.p11 + (q * dt ** 3) / 2;
    this.p11 += q * dt ** 2;
    this.sawMovement ||= this.imuV > 3;
    this.sawBraking ||= this.sawMovement && accel < -0.2;
    if (this.imuV < 0.6 && Math.abs(accel) < 0.15 && this.sawBraking) {
      this.stoppedSeconds += dt;
    } else {
      this.stoppedSeconds = 0;
    }
    this.phase =
      this.stoppedSeconds >= STOP_SECONDS
        ? 'stopped'
        : accel > 0.15
          ? 'accelerating'
          : accel < -0.15
            ? 'braking'
            : 'cruising';
    if (this.phase === 'stopped') {
      this.v = 0;
      this.imuV = 0;
    }
    const elapsed = (sample.timeMs - (this.startMs ?? sample.timeMs)) / 1000;
    const length = this.leg.distanceM;
    const eta = this.leg.etaSeconds;
    // Never move the estimate on ETA alone while waiting or stopped. ETA is not a timetable.
    if (
      length != null &&
      eta != null &&
      elapsed < eta &&
      this.imuV > 2 &&
      elapsed - this.lastEtaSeconds >= ETA_UPDATE_SECONDS
    ) {
      this.lastEtaSeconds = elapsed;
      const r = Math.max(100, length * 0.4) ** 2;
      const innovation = (length * elapsed) / eta - this.x;
      const p00 = this.p00;
      const p01 = this.p01;
      const k0 = p00 / (p00 + r);
      const k1 = p01 / (p00 + r);
      this.x = Math.max(0, this.x + k0 * innovation);
      this.v = Math.max(0, this.v + k1 * innovation);
      this.p00 = (1 - k0) * p00;
      this.p01 = (1 - k0) * p01;
      this.p11 -= k1 * p01;
    }
    return this.snapshot();
  }
}
