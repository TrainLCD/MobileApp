import forest from '../../assets/imu/stop-forest.json';
import type { BarometerEvidence, TrialPressure } from './barometerWindow';
import { motionInput, rotationInput } from './imuParity';
import {
  DEPARTURE_ACCEL,
  DEPARTURE_SECONDS,
  hasReachedImuArrivalTime,
  horizontalAcceleration,
  ImuShadowEstimator,
  type Leg,
  MAX_GAP_SECONDS,
  MAX_HANDLING_ROTATION_DEG,
  MAX_HORIZONTAL_ACCEL,
  MAX_ROTATION_DEG_PER_SECOND,
  type MotionSample,
  type Vector,
} from './imuShadow';
import { FIELD_CUTOFF, featureWindowsSeconds } from './imuStopFeatures';

export const STOP_MODEL_ID = forest.sourceSha256;
const floors = [0.04, 0.04, 1, 0.04, 0.04, 0.04, 1, 0.04, 0.04];
type Frame = {
  attitude?: MotionSample['rotation'];
  seconds: number;
  signals: number[];
  horizontal: number[];
  vertical: number;
};
type Field = { timeMs: number; magnitude: number };

// Checkpoints use the Rust detector field names and units. The JSON bridge
// represents a never-observed timestamp (-Infinity) as null.
const xyz = ([x, y, z]: number[]): Vector => ({ x, y, z });
const components = ({ x, y, z }: Vector) => [x, y, z];
const observed = (t: number) => (Number.isFinite(t) ? t : null);

export type StopTrialPhase = 'waiting' | 'running' | 'stop';
export type StopTrialLeg = Pick<Leg, 'distanceM' | 'etaSeconds'> & {
  /** Both sensor owners report the start of their observation on the device clock. */
  onFirstMotion?: (timeMs: number) => void;
  /** First uninterrupted run after subscribing without a departure fix. */
  getMidLegStartMs?: () => number | null;
  /** Departure used by ride guidance, on the motion sensor's clock. */
  getDepartureSensorMs?: () => number | null;
  /** A rejected sample can break a stop without a gap between callbacks. */
  onInvalidMotion?: () => void;
};

// Guidance freezes eligibility at the stop edge. An earlier stop would also
// prevent it from observing a later, eligible edge during the same dwell.
function eligibleDepartureSensorMs(leg: StopTrialLeg | undefined, t: number) {
  if (leg?.etaSeconds == null || leg.etaSeconds <= 0) return null;
  const departureMs = leg.getDepartureSensorMs?.();
  return departureMs != null &&
    hasReachedImuArrivalTime(leg.etaSeconds, (t - departureMs) / 1000)
    ? departureMs
    : null;
}

export type StopTrialObservation = {
  timeMs: number;
  accelerationStartMs?: number;
  vibrationStartMs?: number;
  /** Motion restarted without a departure in the live guidance phase. */
  guardedRestartStartMs?: number;
  baseline: StopTrialPhase;
  magnetic: StopTrialPhase;
  guardedRestart: StopTrialPhase;
  stopProbability: number | null;
  magneticSd: number | null;
  vetoEvidence: boolean;
  // guardedRestart remains the synchronized classifier without pressure.
  assistedPhase?: StopTrialPhase;
  pressureReleaseConfirmed?: boolean;
  /** Evidence at the stop edge used to recheck a held, unlocated stop. */
  tunnelStop?: 'pressureOnly' | 'scoredRebound';
  recoveryStopCandidate?: boolean;
  comparisonChanged?: boolean;
  resumedUnassisted?: boolean;
  pressureAssistEnabled?: boolean;
  barometer?: BarometerEvidence;
  brakeReleaseConfirmed?: boolean;
  /** Strong stop evidence on an unlocated first leg, before the normal ETA window. */
  midLegStopConfirmed?: boolean;
  guardedMagneticVeto?: boolean | null;
};

export type StopScoreDiagnostic =
  | {
      kind: 'calibration';
      sensorMs: number;
      state: 'started' | 'interrupted' | 'confirmed';
    }
  | { kind: 'window'; sensorMs: number; reason: 'start' | 'gap' | 'invalid' }
  | {
      kind: 'score' | 'transition';
      sensorMs: number;
      probability: number | null;
      phase: StopTrialPhase;
      magneticGuidance: boolean;
      magneticObserved: boolean;
      magneticVeto: boolean | null;
      aboveThresholdMs: number | null;
    };

const mean = (values: number[]) =>
  values.reduce((sum, v) => sum + v, 0) / values.length;
const sd = (values: number[]) => {
  const center = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - center) ** 2)));
};
const quantile = (values: number[], fraction: number) => {
  values.sort((a, b) => a - b);
  const i = (values.length - 1) * fraction;
  return (
    values[Math.floor(i)] +
    (i % 1) * (values[Math.ceil(i)] - values[Math.floor(i)])
  );
};

function probability(frames: Frame[], now: number): number | null {
  const chunks: number[][] = [];
  for (const [far, near] of featureWindowsSeconds) {
    const rows = frames.filter(
      (row) => row.seconds >= now - far && row.seconds <= now - near
    );
    if (rows.length < 2) return null;
    const columns = [0, 1, 2, 3].map((i) => rows.map((row) => row.signals[i]));
    chunks.push([
      ...columns.map((column) => quantile([...column], 0.5)),
      ...columns.map(sd),
      Math.hypot(
        ...[0, 1, 2].map((i) => mean(rows.map((row) => row.horizontal[i])))
      ),
    ]);
  }
  const reference = floors.map((_, i) =>
    mean(chunks.slice(2).map((row) => row[i]))
  );
  // sklearn casts the feature matrix to float32 before comparing with each split.
  const features = chunks.flatMap((row) =>
    row.map((value, i) =>
      Math.fround(Math.log((value + floors[i]) / (reference[i] + floors[i])))
    )
  );
  return forestVote(forest.trees, features);
}

function forestVote(trees: number[][][], features: number[]) {
  let sum = 0;
  for (const tree of trees) {
    let index = 0;
    while (tree[index].length > 1) {
      const [feature, threshold, right] = tree[index];
      index = features[feature] <= threshold ? index + 1 : right;
    }
    sum += tree[index][0];
  }
  return sum / trees.length;
}

const releaseWindows = [
  [10, 0],
  [30, 0],
  [80, 30],
  [160, 80],
] as const;

function releaseWindowFeatures(rows: Frame[], stride: number) {
  const columns = [
    rows.map((r) => r.vertical),
    rows.map((r) => r.signals[0]),
    rows.map((r) => r.signals[2]),
    rows.map((r) => Math.hypot(r.vertical, r.signals[0])),
  ];
  return [
    ...columns.map((c) => mean(c.map(Math.abs))),
    ...columns.map(sd),
    ...columns.map((c) =>
      mean(c.slice(stride).map((v, i) => Math.abs(v - c[i])))
    ),
    Math.hypot(...[0, 1, 2].map((i) => mean(rows.map((r) => r.horizontal[i])))),
  ];
}

// The release model was trained on 10 Hz motion in four trailing windows.
// Preserve exact 10 Hz slicing when timestamps match, and fall back to time
// windows for real-device delivery rates (e.g. Android 60 Hz Choreographer
// delivering at ~8.6 Hz or background throttling at ~8.3 Hz).
function releaseProbability(frames: Frame[]): number | null {
  let features: number[] | null = null;
  if (frames.length >= 160) {
    const exact: number[] = [];
    let matched = true;
    for (const [far, near] of releaseWindows) {
      const rows = frames.slice(-far, near ? -near : undefined);
      const span = rows[rows.length - 1].seconds - rows[0].seconds;
      if (Math.abs(span - (rows.length - 1) / 10) > MAX_GAP_SECONDS) {
        matched = false;
        break;
      }
      exact.push(...releaseWindowFeatures(rows, 1));
    }
    if (matched) features = exact;
  }
  if (!features) {
    if (frames.length < 2) return null;
    const now = frames[frames.length - 1].seconds;
    if (now - frames[0].seconds < 16 - MAX_GAP_SECONDS) return null;
    const timed: number[] = [];
    for (const [farSamples, nearSamples] of releaseWindows) {
      const far = farSamples / 10;
      const near = nearSamples / 10;
      const duration = far - near;
      const rows = frames.filter(
        (row) => row.seconds >= now - far && row.seconds <= now - near
      );
      if (
        rows.length < Math.max(2, Math.floor(duration * 4)) ||
        rows.length > duration * 25 + 2
      )
        return null;
      const span = rows[rows.length - 1].seconds - rows[0].seconds;
      if (span <= 0 || duration - span > MAX_GAP_SECONDS) return null;
      const dt = span / (rows.length - 1);
      const stride = Math.max(
        1,
        Math.min(rows.length - 1, Math.round(0.1 / dt))
      );
      timed.push(...releaseWindowFeatures(rows, stride));
    }
    features = timed;
  }
  const { trees } = require('../../assets/imu/brake-release-forest.json') as {
    trees: number[][][];
  };
  return forestVote(trees, features.map(Math.fround));
}

// Only the accelerating phase is used. The distance is a placeholder required
// by the existing departure detector, matching the continuous replay.
const departureDetector = () =>
  new ImuShadowEstimator({
    distanceM: 1500,
    etaSeconds: null,
    fromId: 0,
    toId: 1,
    missingPairs: [],
  });

const STOP_PROBABILITY = 0.65;
const MAX_SCORE_GAP_MS = 800;
const VIBRATION_CONFIRM_MS = 12_000;
const VIBRATION_STOP_EVIDENCE_MS = 2000;
const BRAKE_WINDOW_MS = 2000;
const BRAKE_MEMORY_MS = 24_000;
const POST_TURN_REST_MS = BRAKE_MEMORY_MS / 3;
const REST_WINDOW_MS = 3000;
const RELEASE_WINDOW_MS = 16_000;
const RELEASE_INTERVAL_MS = 500;
// A slow phone tilt (< 15 deg/s) leaks gravity into linear acceleration.
// Reject a departure candidate if gravity direction shifts by >= 10 deg.
const MAX_DEPARTURE_TILT_COS = Math.cos((10 * Math.PI) / 180);

function attitudeChange(
  from: MotionSample['rotation'],
  to: MotionSample['rotation']
) {
  if (!from || !to) return Number.POSITIVE_INFINITY;
  let change = 0;
  for (const axis of ['alpha', 'beta', 'gamma'] as const) {
    const arc = Math.abs(from[axis] - to[axis]) % (2 * Math.PI);
    change += Math.min(arc, 2 * Math.PI - arc);
  }
  return change;
}

const dot = (a: number[], b: number[]) =>
  a.reduce((sum, v, i) => sum + v * b[i], 0);

function meanHorizontal(frames: Frame[]) {
  const sum = [0, 0, 0];
  for (const { horizontal } of frames) {
    // Limit the influence of a single hand movement on the train axis.
    const scale = Math.min(1, MAX_HORIZONTAL_ACCEL / Math.hypot(...horizontal));
    for (let i = 0; i < 3; i++) sum[i] += horizontal[i] * scale;
  }
  return sum.map((value) => value / frames.length);
}

function hasIndependentRebound(
  braking: number[],
  releasing: number[],
  possibleTurn: number,
  minimumAngle = Math.PI / 4
) {
  const cosine =
    dot(braking, releasing) /
    (Math.hypot(...braking) * Math.hypot(...releasing));
  const angle = Math.acos(Math.min(1, Math.max(-1, cosine)));
  // Even if every turn was in the same direction, handling alone cannot
  // account for the observed change of longitudinal force.
  return angle - possibleTurn > minimumAngle;
}

// A brief forest peak can coincide with the release of the brakes. Corroborate
// it only after an opposing acceleration and a diminishing forward response.
// Without a calibrated departure or after a gap the forest keeps its own gate.
class BrakeReleaseEvidence {
  static checkpoint(s: BrakeReleaseEvidence) {
    return {
      axis: xyz(s.axis),
      up: xyz(s.up),
      brake_ms: observed(s.brakeMs),
      high: observed(s.highScoreMs),
      pressure_eligible: s.pressureEligible,
      veto_since: s.vetoedBrakeSince,
      release: s.releaseMs,
      peak: s.peak,
      high_since: s.highScoreSinceMs,
      agreement_at: s.agreementAtMs,
      deferred: s.deferredStop && {
        departure: s.deferredStop.departureMs,
        expires: s.deferredStop.expiresAtMs,
        last: s.deferredStop.lastDeferredMs,
        peak: observed(s.deferredStop.peakMs),
      },
      scored: s.scoredBrake && {
        start: s.scoredBrake.startMs,
        end: s.scoredBrake.endMs,
        last: s.scoredBrake.lastScoreMs,
        peak: s.scoredBrake.peakProbability,
        aligned: s.scoredBrake.axisAligned,
        attitude: rotationInput(s.scoredBrake.attitude),
        turn: s.scoredBrake.turnRadians,
        rebound: s.scoredBrake.reboundMs,
        settled: s.scoredBrake.settledSinceMs,
        direction:
          s.scoredBrake.brakeDirection && xyz(s.scoredBrake.brakeDirection),
      },
      vetoed: s.vetoedBrake && {
        time: s.vetoedBrake.timeMs,
        attitude: rotationInput(s.vetoedBrake.attitude),
        handled: s.vetoedBrake.handlingObserved,
      },
      after_veto: s.releaseAfterVeto && {
        since: s.releaseAfterVeto.since,
        peak: s.releaseAfterVeto.peak,
        settled: s.releaseAfterVeto.settledSince,
      },
    };
  }
  static restore(c: ReturnType<typeof BrakeReleaseEvidence.checkpoint>) {
    const s = new BrakeReleaseEvidence(components(c.axis), components(c.up));
    s.brakeMs = c.brake_ms ?? Number.NEGATIVE_INFINITY;
    s.highScoreMs = c.high ?? Number.NEGATIVE_INFINITY;
    s.pressureEligible = c.pressure_eligible;
    s.vetoedBrakeSince = c.veto_since;
    s.releaseMs = c.release;
    s.peak = c.peak;
    s.highScoreSinceMs = c.high_since;
    s.agreementAtMs = c.agreement_at;
    s.deferredStop = c.deferred && {
      departureMs: c.deferred.departure,
      expiresAtMs: c.deferred.expires,
      lastDeferredMs: c.deferred.last,
      peakMs: c.deferred.peak ?? Number.NEGATIVE_INFINITY,
    };
    s.scoredBrake = c.scored && {
      startMs: c.scored.start,
      endMs: c.scored.end,
      lastScoreMs: c.scored.last,
      peakProbability: c.scored.peak,
      axisAligned: c.scored.aligned,
      attitude: c.scored.attitude,
      turnRadians: c.scored.turn,
      reboundMs: c.scored.rebound,
      settledSinceMs: c.scored.settled,
      brakeDirection: c.scored.direction && components(c.scored.direction),
    };
    s.vetoedBrake = c.vetoed && {
      timeMs: c.vetoed.time,
      attitude: c.vetoed.attitude,
      handlingObserved: c.vetoed.handled,
    };
    s.releaseAfterVeto = c.after_veto && {
      since: c.after_veto.since,
      peak: c.after_veto.peak,
      settledSince: c.after_veto.settled,
    };

    return s;
  }

  pressureEligible = false;
  private brakeMs = Number.NEGATIVE_INFINITY;
  private deferredStop: {
    departureMs: number;
    expiresAtMs: number;
    lastDeferredMs: number;
    peakMs: number;
  } | null = null;

  private scoredBrake: {
    startMs: number;
    endMs: number;
    lastScoreMs: number;
    peakProbability: number;
    axisAligned: boolean;
    attitude?: MotionSample['rotation'];
    brakeDirection: number[] | null;
    turnRadians: number;
    reboundMs: number | null;
    settledSinceMs: number | null;
  } | null = null;
  private vetoedBrake: {
    timeMs: number;
    attitude?: MotionSample['rotation'];
    handlingObserved: boolean;
  } | null = null;
  private vetoedBrakeSince: number | null = null;
  private releaseAfterVeto: {
    since: number;
    peak: number;
    settledSince: number | null;
  } | null = null;
  private releaseMs: number | null = null;
  private peak = 0;
  private highScoreMs = Number.NEGATIVE_INFINITY;
  private highScoreSinceMs: number | null = null;
  private agreementAtMs: number | null = null;

  constructor(
    private readonly axis: number[],
    private readonly up: number[]
  ) {}

  // A score peak during brake easing can precede the platform. Wait only
  // while braking still overlaps the three-second rest window.
  deferStop(t: number, up: number[], frames: Frame[], leg: StopTrialLeg) {
    if (t - this.brakeMs > REST_WINDOW_MS || dot(up, this.up) < 0.85)
      return false;
    const departureMs = eligibleDepartureSensorMs(leg, t);
    if (departureMs == null || departureMs > this.brakeMs) return false;
    const recent = frames.filter(
      (row) => row.seconds >= (t - BRAKE_WINDOW_MS) / 1000
    );
    // Keep the original confirmation time once the force has reversed.
    if (dot(meanHorizontal(recent), this.axis) >= 0) return false;
    // Require another vote after the last deferral. The first deferral
    // still sets the deadline even if the score remains high.
    const previous = this.deferredStop;
    if (previous?.departureMs === departureMs) {
      // Continuing brake force still vetoes a premature stop, but cannot
      // open another window for the lower score after the deadline.
      if (t <= previous.expiresAtMs) {
        previous.lastDeferredMs = t;
        previous.peakMs = Number.NEGATIVE_INFINITY;
      }
      return true;
    }
    this.deferredStop = {
      departureMs,
      expiresAtMs: t + BRAKE_MEMORY_MS,
      lastDeferredMs: t,
      peakMs: Number.NEGATIVE_INFINITY,
    };
    return true;
  }

  private keptBrakeAxes(recent: Frame[]) {
    if (!this.vetoedBrake?.attitude || recent.length < 8) return false;
    let rotation = 0;
    return recent.every((frame, index) => {
      if (index > 0 && frame.signals[2] > MAX_ROTATION_DEG_PER_SECOND) {
        rotation +=
          frame.signals[2] * (frame.seconds - recent[index - 1].seconds);
      }
      return (
        rotation < MAX_HANDLING_ROTATION_DEG &&
        attitudeChange(this.vetoedBrake?.attitude, frame.attitude) <=
          (MAX_HANDLING_ROTATION_DEG * Math.PI) / 180
      );
    });
  }

  private hasSettledRelease(
    t: number,
    along: number,
    releasing: boolean,
    quietField: boolean
  ) {
    if (!releasing || !this.vetoedBrake) {
      this.releaseAfterVeto = null;
      return false;
    }
    this.releaseAfterVeto ??= {
      since: t,
      peak: along,
      settledSince: null,
    };
    const release = this.releaseAfterVeto;
    release.peak = Math.max(release.peak, along);
    release.settledSince =
      quietField && along < release.peak ? (release.settledSince ?? t) : null;
    // Separate the two rolling acceleration windows: one pulse can otherwise
    // appear as braking and release as it moves through the same average.
    return (
      release.since - this.vetoedBrake.timeMs >= BRAKE_WINDOW_MS &&
      t - release.since >= BRAKE_WINDOW_MS &&
      release.peak >= DEPARTURE_ACCEL &&
      release.settledSince != null &&
      t - release.settledSince >= 1000
    );
  }

  private observeRebound(
    recent: Frame[],
    t: number,
    brake: NonNullable<BrakeReleaseEvidence['scoredBrake']>
  ) {
    // Use one second of force for each direction within the two-second braking window.
    const windowStart = t / 1000 - 1;
    let turnSinceWindowStart = 0;
    for (let i = 1; i < recent.length; i++) {
      const { seconds, signals } = recent[i];
      const previous = recent[i - 1].seconds;
      const radiansPerSecond = (signals[2] * Math.PI) / 180;
      if (seconds > brake.lastScoreMs / 1000)
        brake.turnRadians +=
          radiansPerSecond *
          (seconds - Math.max(previous, brake.lastScoreMs / 1000));
      if (seconds > windowStart)
        turnSinceWindowStart +=
          radiansPerSecond * (seconds - Math.max(previous, windowStart));
    }
    if (brake.reboundMs != null) return;
    const directionWindow = recent.filter(
      (frame) => frame.seconds >= windowStart
    );
    if (directionWindow.length < 4) return;
    const force = meanHorizontal(directionWindow);
    const along = dot(force, this.axis);
    const norm = Math.hypot(...force);
    // A force within 45 degrees of the calibrated train axis is longitudinal.
    if (
      Math.abs(along) < DEPARTURE_ACCEL ||
      Math.abs(along) <= norm * Math.SQRT1_2
    )
      return;
    if (along < 0) {
      brake.brakeDirection = force;
      brake.attitude = recent.at(-1)?.attitude;
      brake.turnRadians = turnSinceWindowStart;
      return;
    }
    if (!brake.brakeDirection || t - brake.endMs < BRAKE_WINDOW_MS) return;
    const attitude = recent.at(-1)?.attitude;
    const possibleTurn = brake.attitude
      ? Math.max(brake.turnRadians, attitudeChange(brake.attitude, attitude))
      : brake.turnRadians;
    if (hasIndependentRebound(brake.brakeDirection, force, possibleTurn)) {
      brake.reboundMs = t;
      brake.attitude = attitude;
      brake.turnRadians = 0;
    }
  }

  private hasIndependentRelease(frames: Frame[], releasing: number[]) {
    const brakeEnd = this.brakeMs / 1000;
    const brakeStart = (this.brakeMs - BRAKE_WINDOW_MS) / 1000;
    if (frames[0].seconds > brakeStart) return false;
    const observed = frames.filter((frame) => frame.seconds >= brakeStart);
    const braking = observed.filter((frame) => frame.seconds <= brakeEnd);
    const reference = braking.at(-1);
    if (!reference || reference.seconds !== brakeEnd || braking.length < 8)
      return false;
    // Include rotation during both two-second force averages and in between.
    // A phone turned after braking can make the same force appear to reverse.
    let turn = 0;
    let attitudeExcursion = 0;
    let previous = brakeStart;
    for (const frame of observed) {
      turn += (frame.signals[2] * (frame.seconds - previous) * Math.PI) / 180;
      previous = frame.seconds;
      if (reference.attitude)
        attitudeExcursion = Math.max(
          attitudeExcursion,
          attitudeChange(reference.attitude, frame.attitude)
        );
    }
    return hasIndependentRebound(
      meanHorizontal(braking),
      releasing,
      Math.max(turn, attitudeExcursion)
    );
  }

  // A stop-like score during steady braking cannot itself confirm arrival.
  // On motion-only legs keep the vote until an independent forward rebound
  // subsides on the same calibrated axis.
  private confirmsScoredBrake(
    frames: Frame[],
    recent: Frame[],
    t: number,
    probability: number,
    leg: StopTrialLeg,
    motion: {
      stable: boolean;
      braking: boolean;
      releasing: boolean;
      along: number;
      horizontalMean: number;
      sustainedAccel: boolean;
    }
  ) {
    const {
      stable,
      braking,
      releasing,
      along,
      horizontalMean,
      sustainedAccel,
    } = motion;
    let brake = this.scoredBrake;
    if (
      brake &&
      (t - brake.lastScoreMs > MAX_SCORE_GAP_MS ||
        t - (brake.reboundMs ?? brake.endMs) > BRAKE_MEMORY_MS)
    ) {
      brake = this.scoredBrake = null;
    }
    if (brake) this.observeRebound(recent, t, brake);
    if (stable && sustainedAccel && along < -DEPARTURE_ACCEL) {
      if (!brake || t - brake.endMs > MAX_SCORE_GAP_MS) {
        brake = this.scoredBrake = {
          startMs: t,
          endMs: t,
          lastScoreMs: t,
          peakProbability: probability,
          axisAligned: braking,
          brakeDirection: null,
          turnRadians: 0,
          reboundMs: null,
          settledSinceMs: null,
        };
      }
      brake.endMs = t;
      brake.lastScoreMs = t;
      brake.peakProbability = Math.max(brake.peakProbability, probability);
      brake.axisAligned ||= braking;
      return false;
    }
    if (!brake) return false;
    brake.lastScoreMs = t;
    if (
      !brake.axisAligned ||
      brake.endMs - brake.startMs < BRAKE_WINDOW_MS ||
      brake.peakProbability < 0.5 ||
      t - brake.endMs < BRAKE_WINDOW_MS ||
      brake.reboundMs == null
    )
      return false;

    if (brake.settledSinceMs != null && sustainedAccel) {
      this.scoredBrake = null;
      return false;
    }
    brake.settledSinceMs =
      stable &&
      horizontalMean < DEPARTURE_ACCEL &&
      mean(recent.map((row) => row.signals[0])) < SUSTAINED_ACCEL_MPS2
        ? (brake.settledSinceMs ?? t)
        : null;
    const settled =
      brake.peakProbability >= STOP_PROBABILITY &&
      brake.settledSinceMs != null &&
      t - brake.settledSinceMs >= BRAKE_WINDOW_MS;
    const fadingRelease =
      releasing &&
      this.releaseMs != null &&
      this.releaseMs >= brake.endMs + BRAKE_WINDOW_MS &&
      t - this.releaseMs >= BRAKE_WINDOW_MS &&
      this.peak >= SUSTAINED_ACCEL_MPS2 &&
      brake.turnRadians < Math.PI / 4 &&
      (!brake.attitude ||
        attitudeChange(brake.attitude, recent.at(-1)?.attitude) <
          Math.PI / 4) &&
      along < this.peak;
    if (
      (!settled && !fadingRelease) ||
      !hasSettledHorizontalAcceleration(frames, t / 1000)
    )
      return false;
    const departureMs = eligibleDepartureSensorMs(leg, t);
    return (
      departureMs != null &&
      departureMs <= brake.startMs &&
      (settled || (releaseProbability(frames) ?? 0) >= 0.5)
    );
  }

  confirms(
    frames: Frame[],
    t: number,
    probability: number,
    up: number[],
    veto: boolean | null,
    overdue: boolean,
    quietField: boolean,
    sustainedAccel: boolean,
    rest: number | null,
    leg?: StopTrialLeg
  ) {
    this.pressureEligible = false;
    const recent = frames.filter(
      (frame) => frame.seconds >= (t - BRAKE_WINDOW_MS) / 1000
    );
    const sameTilt = dot(up, this.up) >= 0.85;
    if (!sameTilt || veto) this.brakeMs = Number.NEGATIVE_INFINITY;
    const stable =
      sameTilt &&
      recent.length >= 8 &&
      quantile(
        recent.map((frame) => frame.signals[2]),
        0.9
      ) <= MAX_ROTATION_DEG_PER_SECOND;
    const average = meanHorizontal(recent);
    const along = dot(average, this.axis);
    const lateral = Math.hypot(
      ...average.map((v, i) => v - along * this.axis[i])
    );
    const braking = stable && along < -DEPARTURE_ACCEL && lateral < -along;
    const deferred = this.deferredStop;
    if (deferred) {
      // A new brake outside the previous rest window is independent. Keep
      // the deadline through score dips while the same brake continues.
      if (
        !stable ||
        veto != null ||
        (braking && t - this.brakeMs > REST_WINDOW_MS) ||
        eligibleDepartureSensorMs(leg, t) !== deferred.departureMs
      ) {
        this.deferredStop = null;
      } else if (sustainedAccel || t > deferred.expiresAtMs) {
        deferred.peakMs = Number.NEGATIVE_INFINITY;
      } else {
        // The first peak is spent. Require another majority vote within
        // the quiet window, even if the primary score has since fallen.
        if (t > deferred.lastDeferredMs && probability >= 0.5)
          deferred.peakMs = t;
        if (t - deferred.peakMs <= REST_WINDOW_MS && hasLowVibration(frames))
          return true;
      }
    }
    const releasing = stable && along > 0.2 && lateral < along;
    // A changing field vetoes a stop while the train is braking. Keep a
    // separate history for sustained braking with uninterrupted magnetic data.
    // A short rate spike can occur without changing the calibrated phone axes.
    // Bound the total change of the three Euler angles throughout the window.
    if (this.vetoedBrake && t - this.vetoedBrake.timeMs > BRAKE_MEMORY_MS) {
      this.vetoedBrake = null;
    }
    const rotationSpike = recent.some(
      (frame) => frame.signals[2] > MAX_ROTATION_DEG_PER_SECOND
    );
    if (rotationSpike && this.vetoedBrake) {
      this.vetoedBrake.handlingObserved = true;
    }
    const keepBrake =
      sameTilt &&
      veto != null &&
      recent.length >= 8 &&
      ((!rotationSpike && !this.vetoedBrake?.handlingObserved) ||
        this.keptBrakeAxes(recent));
    if (!keepBrake) {
      this.vetoedBrake = null;
    }
    if (braking && keepBrake) {
      this.vetoedBrakeSince ??= t;
      if (t - this.vetoedBrakeSince >= BRAKE_WINDOW_MS) {
        // Fix the reference at the last verified braking sample before handling.
        // Later braking can extend the time but cannot absorb another rotation.
        if (
          !this.vetoedBrake ||
          (!rotationSpike &&
            this.vetoedBrakeSince - this.vetoedBrake.timeMs >= BRAKE_WINDOW_MS)
        ) {
          // A later sustained brake with a non-overlapping acceleration window
          // supplies its own independent reference.
          this.vetoedBrake = { timeMs: t, handlingObserved: false };
        }
        if (!this.vetoedBrake.handlingObserved) {
          this.vetoedBrake.attitude = recent.at(-1)?.attitude;
        }
        this.vetoedBrake.timeMs = t;
      }
    } else {
      this.vetoedBrakeSince = null;
    }
    if (braking && !veto) this.brakeMs = t;
    if (
      !sameTilt ||
      veto != null ||
      !leg?.getDepartureSensorMs ||
      leg.distanceM != null ||
      leg.etaSeconds == null ||
      !(leg.etaSeconds > 0)
    ) {
      this.scoredBrake = null;
    } else if (
      this.confirmsScoredBrake(frames, recent, t, probability, leg, {
        stable,
        braking,
        releasing,
        along,
        horizontalMean: Math.hypot(...average),
        sustainedAccel,
      })
    ) {
      return true;
    }
    if (
      this.hasSettledRelease(t, along, releasing, quietField) &&
      (probability >= 0.5 || (releaseProbability(frames) ?? 0) >= 0.5)
    )
      return true;
    if (!releasing || veto || t - this.brakeMs > BRAKE_MEMORY_MS) {
      this.releaseMs = null;
      this.peak = 0;
      this.highScoreMs = Number.NEGATIVE_INFINITY;
      this.highScoreSinceMs = null;
      this.agreementAtMs = null;
      return false;
    }
    this.releaseMs ??= t;
    this.peak = Math.max(this.peak, along);
    if (probability >= STOP_PROBABILITY) {
      if (
        this.highScoreSinceMs == null ||
        t - this.highScoreMs > MAX_SCORE_GAP_MS
      ) {
        this.highScoreSinceMs = t;
        this.agreementAtMs = t;
      }
      this.highScoreMs = t;
    } else if (probability < 0.5) {
      this.highScoreSinceMs = null;
    }
    // A short peak needs two high votes and uninterrupted agreement
    // from both models throughout the two-second release window.
    this.agreementAtMs =
      this.agreementAtMs != null &&
      t - this.agreementAtMs <= MAX_SCORE_GAP_MS &&
      probability >= 0.5 &&
      rest != null &&
      rest >= 0.5
        ? t
        : null;
    if (t - this.releaseMs < BRAKE_WINDOW_MS || this.peak < DEPARTURE_ACCEL)
      return false;
    // A strong release can suppress a full second of primary stop scores.
    // Allow the two-second acceleration window to clear while both models
    // still favor a stop and the calibrated forward force is diminishing.
    if (
      this.peak >= SUSTAINED_ACCEL_MPS2 &&
      along < SUSTAINED_ACCEL_MPS2 &&
      this.highScoreSinceMs != null &&
      (this.highScoreMs - this.highScoreSinceMs >= 1000 ||
        (this.highScoreMs > this.highScoreSinceMs &&
          this.agreementAtMs != null &&
          t - this.highScoreSinceMs >= BRAKE_WINDOW_MS)) &&
      t - this.highScoreMs <= BRAKE_WINDOW_MS &&
      probability >= 0.5 &&
      hasSettledHorizontalAcceleration(frames, t / 1000)
    ) {
      const departureMs = eligibleDepartureSensorMs(leg, t);
      if (
        departureMs != null &&
        departureMs <= this.brakeMs &&
        this.hasIndependentRelease(frames, average) &&
        (releaseProbability(frames) ?? 0) >= 0.5
      )
        return true;
    }
    // Stable pressure can corroborate a diminishing brake release at the
    // existing majority-vote floor even when there was no recent score peak.
    this.pressureEligible =
      along < DEPARTURE_ACCEL && along < this.peak && probability >= 0.5;
    if (
      along < DEPARTURE_ACCEL &&
      t - this.highScoreMs <= 1000 &&
      probability >= 0.5
    )
      return true;
    return (
      overdue && along < this.peak && (releaseProbability(frames) ?? 0) >= 0.5
    );
  }
}

const LOW_VIBRATION = 0.0865;

// The low-vibration branch uses the last three seconds of motion. Preserve the
// exact 30-sample 10 Hz path and fall back to a 3-second time window for
// slightly slower or faster real-device rates.
function hasLowVibration(frames: Frame[]) {
  const recent = frames.slice(-30);
  const exactTenHz =
    recent.length === 30 &&
    Math.abs(recent[29].seconds - recent[0].seconds - 2.9) <= MAX_GAP_SECONDS;
  const window = exactTenHz
    ? recent
    : (() => {
        if (frames.length < 12) return null;
        const now = frames[frames.length - 1].seconds;
        const rows = frames.filter((frame) => frame.seconds >= now - 3);
        if (rows.length < 12 || rows.length > 77) return null;
        if (now - rows[0].seconds < 3 - MAX_GAP_SECONDS - 0.1) return null;
        return rows;
      })();
  return (
    !!window &&
    mean(window.map((frame) => frame.signals[0])) < LOW_VIBRATION &&
    sd(window.map((frame) => frame.vertical)) < LOW_VIBRATION
  );
}

function restScore(frames: Frame[]) {
  return hasLowVibration(frames) ? 1 : releaseProbability(frames);
}

// Steady train acceleration or braking produces a coherent unidirectional
// horizontal force that the stop forest can mistake for low-vibration rest.
const SUSTAINED_ACCEL_MPS2 = 0.55;
const SUSTAINED_ACCEL_COHERENCE = 0.85;
// Keep a vibration-confirmed run streak across brief phone rotations while
// magnetic field variation and running vibration scores continue.
const MAX_VIBRATION_ROTATION_BRIDGE_MS = 4_000;
// Stationary phone handling near car metalwork typically creates 1–15 µT of
// field variation, whereas traction-motor variation while running exceeds 20 µT.
const ROTATION_FIELD_CUTOFF = 20;
// Subway tunnel pressure waves routinely exceed 0.7–5.5 hPa (15 s range),
// whereas flat surface lines stay below ~0.6 hPa. Requiring a strong tunnel
// wave before confirming a barometer-assisted stop prevents false stops on
// surface lines while catching subway stops even during phone handling.
const TUNNEL_PRESSURE_WAVE_HPA = 0.65;
const MAGNETIC_VETO_WINDOW_MS = 10_000;
const MAGNETIC_VETO_MAX_GAP_MS = 600;
const TUNNEL_STOP_STABLE_MS = 5_000;
// Match BarometerWindow's non-hysteresis STABLE entry threshold (0.08 hPa) so
// hysteresis drift up to 0.144 hPa cannot accumulate toward the 5 s timer,
// while still accepting platform settling curves (0.06–0.08 -> <= 0.06 hPa).
const TUNNEL_STOP_STABLE_HPA = 0.08;
const TUNNEL_STOP_RANGE_HPA = 0.06;
const TUNNEL_DEPARTURE_WAVE_HPA = 0.3;

type HandlingScore = {
  timeMs: number;
  pressureMs: number;
  rangeHpa: number;
  // Older engine checkpoints only carry the settled flag.
  shortRangeSettled: boolean;
  shortRangeHpa: number | null;
  etaSeconds: number;
  rotating: boolean;
  lowFieldVariation: boolean;
  horizontalMean: number;
  stop: number;
  rest: number;
};

// If a wave still occupies the 15 s window, each new reading must remove
// more of that range than the entire recent pressure variation.
function hasRecedingWave(scores: HandlingScore[]) {
  return (
    scores[0].shortRangeSettled &&
    scores.every(
      (s, i) =>
        s.shortRangeHpa != null &&
        s.shortRangeHpa < TUNNEL_DEPARTURE_WAVE_HPA &&
        (i === 0 ||
          s.pressureMs === scores[i - 1].pressureMs ||
          s.rangeHpa + s.shortRangeHpa < scores[i - 1].rangeHpa)
    )
  );
}

// Compare complete windows. A brief dip in pressure followed by a brief
// dip in the field must not count as sustained agreement from either one.
function corroboratesHandlingStop(
  scores: HandlingScore[],
  departureMs: number,
  frames: Frame[],
  priorForce: number[] | null
) {
  const last = scores.at(-1);
  const previous = scores.at(-2);
  const meanRest = mean(scores.map((s) => s.rest));
  if (
    !last?.rotating ||
    !previous?.rotating ||
    last.timeMs - scores[0].timeMs < BRAKE_WINDOW_MS ||
    last.pressureMs <= scores[0].pressureMs ||
    last.horizontalMean >= SUSTAINED_ACCEL_MPS2 ||
    meanRest < 0.5
  )
    return false;

  // The 15 s range can still include the approach. Require two seconds
  // on both clocks, not repeated scores against one pressure reading.
  if (
    last.pressureMs - scores[0].pressureMs >= BRAKE_WINDOW_MS &&
    scores.every((s) => s.rotating && s.horizontalMean < SUSTAINED_ACCEL_MPS2)
  ) {
    const afterEta =
      (scores[0].pressureMs - departureMs) / 1000 >= last.etaSeconds;
    const shortSettled = scores.every((s) => s.shortRangeSettled);
    // A brief pressure plateau can overlap braking. Both supporting
    // scores must see less horizontal force than a departure requires.
    if (
      shortSettled &&
      afterEta &&
      last.stop >= 0.5 &&
      previous.stop >= 0.5 &&
      last.horizontalMean < DEPARTURE_ACCEL &&
      previous.horizontalMean < DEPARTURE_ACCEL
    )
      return true;

    // Before ETA both models must agree throughout a decline across
    // the departure threshold. The short window alone is insufficient.
    if (
      shortSettled &&
      scores[0].rangeHpa >= TUNNEL_DEPARTURE_WAVE_HPA &&
      last.rangeHpa < TUNNEL_DEPARTURE_WAVE_HPA &&
      scores.every(
        (s, i) =>
          s.stop >= STOP_PROBABILITY &&
          s.rest >= 0.7 &&
          (i === 0 ||
            s.pressureMs === scores[i - 1].pressureMs ||
            s.rangeHpa < scores[i - 1].rangeHpa)
      )
    )
      return true;

    // Rotation can mask the stop score throughout a gradual release.
    if (
      afterEta &&
      priorForce &&
      meanRest >= 0.7 &&
      scores.every(
        (s) => s.rest >= 0.5 && s.horizontalMean < DEPARTURE_ACCEL
      ) &&
      ((shortSettled &&
        scores.every((s) => s.rangeHpa < TUNNEL_DEPARTURE_WAVE_HPA)) ||
        hasRecedingWave(scores)) &&
      hasProjectedRelease(frames, last.timeMs / 1000, { priorForce })
    )
      return true;
  }

  // All other handling paths still require the entire window below the
  // departure threshold, even if only the first reading was above it.
  if (scores.some((s) => s.rangeHpa >= TUNNEL_DEPARTURE_WAVE_HPA)) return false;

  // The field can settle late. Require two complete quiet field readings
  // and weak horizontal force throughout, including before the phone turned.
  if (
    last.lowFieldVariation &&
    previous.lowFieldVariation &&
    scores.every((s) => s.horizontalMean < DEPARTURE_ACCEL)
  )
    return true;

  // With a moving phone the field may never become quiet. Require either
  // settled tunnel pressure or both motion models to support the stop.
  return (
    scores.every((s) => s.rotating) &&
    (scores.every((s) => s.rangeHpa <= TUNNEL_STOP_RANGE_HPA) ||
      (scores.every((s) => s.rest >= 0.7 && s.stop >= 0.5) &&
        mean(scores.map((s) => s.stop)) >= STOP_PROBABILITY))
  );
}

function hasCoherentHorizontalAcceleration(recent: Frame[]): boolean {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let smag = 0;
  for (const row of recent) {
    sx += row.horizontal[0];
    sy += row.horizontal[1];
    sz += row.horizontal[2];
    smag += row.signals[0];
  }
  const vec = Math.hypot(sx, sy, sz) / recent.length;
  const mag = smag / recent.length;
  return (
    vec >= SUSTAINED_ACCEL_MPS2 &&
    mag > 0 &&
    vec / mag >= SUSTAINED_ACCEL_COHERENCE
  );
}

function assessSustainedHorizontalAcceleration(
  frames: Frame[],
  seconds: number
): boolean | null {
  const recent = frames.filter((row) => row.seconds >= seconds - 2);
  return recent.length >= 8 ? hasCoherentHorizontalAcceleration(recent) : null;
}

function hasSettledHorizontalAcceleration(frames: Frame[], seconds: number) {
  // A renewed acceleration can reach the current score before it dominates the
  // two-second mean. Cover the last half-second down to the model's 4 Hz rate.
  const current = frames.filter((row) => row.seconds >= seconds - 0.5);
  const maxSpacingSeconds = 1 / 4;
  return (
    current.length >= 2 &&
    seconds - current[0].seconds >= 0.5 - maxSpacingSeconds &&
    current.every(
      (row, index) =>
        index === 0 ||
        row.seconds - current[index - 1].seconds <= maxSpacingSeconds
    ) &&
    !hasCoherentHorizontalAcceleration(current) &&
    assessSustainedHorizontalAcceleration(frames, seconds) === false
  );
}

// DeviceMotion Z-X-Y angles. Even a pose within the general time limit
// can point in the wrong direction during a fast turn.
function projectHorizontal({ seconds, attitude, horizontal, signals }: Frame) {
  if (
    attitude?.timestamp == null ||
    Math.abs((seconds * 1000 - attitude.timestamp * 1000) * signals[2]) >=
      MAX_HANDLING_ROTATION_DEG * 1000 ||
    ![attitude.alpha, attitude.beta, attitude.gamma].every(Number.isFinite)
  )
    return null;
  const { alpha, beta, gamma } = attitude;
  const [x, y, z] = horizontal;
  const across = Math.cos(gamma) * x + Math.sin(gamma) * z;
  const along =
    Math.sin(beta) * (Math.sin(gamma) * x - Math.cos(gamma) * z) +
    Math.cos(beta) * y;
  return [
    Math.cos(alpha) * across - Math.sin(alpha) * along,
    Math.sin(alpha) * across + Math.cos(alpha) * along,
  ];
}

// A reversal can precede the entire 24 s model window. Summarize frames
// as they leave it. Track the drive direction separately from later
// braking so that easing off the power can't confirm a stop.
type EarlierForce = {
  departure: number;
  block: number;
  last: number;
  x: number;
  y: number;
  total: number;
  rotation: number;
  count: number;
  lastActive: number | null;
  net: {
    x: number;
    y: number;
    total: number;
    rotation: number;
    count: number;
  } | null;
  // Keep the original four-second mean (including its strength) fixed.
  tentative: number[] | null;
  underway: boolean;
  turn: number;
  lateral: number;
  support: { heading: number[]; confirmed: boolean } | null;
  drive: number[] | null;
  braking: boolean;
};

function observeEarlierForce(
  history: EarlierForce | null,
  frame: Frame,
  departure: number,
  runStartMs: number
): EarlierForce | null {
  const { seconds, signals } = frame;
  // A held stop can restart motion without changing the guidance departure.
  // Include the acceleration that confirmed this run, never the previous run.
  const start = Math.max(departure, runStartMs - DEPARTURE_SECONDS * 1000);
  const elapsed = seconds - start / 1000;
  if (elapsed < 0) return null;
  let prior =
    history?.departure === departure && seconds - history.last <= 0.25
      ? history
      : null;
  const width = (2 * BRAKE_WINDOW_MS) / 1000;
  const block = Math.floor(elapsed / width);
  // During a turn, raw vibration can hide a coast. Check the net force
  // over each departure interval, including rotating samples only as a veto.
  if (
    prior?.net &&
    Math.floor((prior.last - start / 1000) / DEPARTURE_SECONDS) !==
      Math.floor(elapsed / DEPARTURE_SECONDS)
  ) {
    const { x, y, total, rotation, count } = prior.net;
    if (
      count >= 4 * DEPARTURE_SECONDS &&
      rotation > MAX_ROTATION_DEG_PER_SECOND * count
    ) {
      const size = Math.hypot(x, y);
      if (size < (DEPARTURE_ACCEL / 2) * count) return null;
      // Compare the opposing component to the full force. Two noisy
      // intervals must never flip the reference for the following brake.
      if (
        prior.tentative &&
        dot(prior.tentative, [x, y]) <=
          -SUSTAINED_ACCEL_COHERENCE * total * Math.hypot(...prior.tentative)
      )
        return null;
    }
    prior.net = null;
  }
  if (!prior || block !== prior.block) {
    // After a gap the next force could be a brake. Don't use it as a new
    // departure. Only the beginning of a run may start this history.
    if ((!prior && block !== 0) || elapsed - block * width > 0.25) return null;
    let drive = prior?.drive ?? null;
    let braking = prior?.braking ?? false;
    let tentative = prior?.tentative ?? null;
    let support: EarlierForce['support'] = null;
    if (prior) {
      const size = Math.hypot(prior.x, prior.y);
      const full = prior.count >= 4 * width;
      const strong = full && size >= DEPARTURE_ACCEL * prior.count;
      // A turn can delay resolving the direction, but the initial force
      // must persist until then. Never pick a brake after coasting.
      if (prior.block === 0 && !strong) return null;
      if (strong && size >= SUSTAINED_ACCEL_COHERENCE * prior.total) {
        const heading = [prior.x / size, prior.y / size];
        // Only a stronger, independently supported force after handling
        // can disambiguate a launch pointing into the other half-plane.
        if (
          tentative &&
          dot(tentative, heading) <= 0 &&
          (!prior.support?.confirmed ||
            dot(prior.support.heading, heading) <= 0 ||
            size <= Math.hypot(...tentative) * prior.count)
        )
          return null;
        tentative = null;
        // Follow curves without letting a brake reverse the axis.
        braking = drive != null && dot(drive, heading) <= 0;
        if (!braking) drive = heading;
      } else if (!drive) {
        // With a quiet phone, check the net force over the full block too.
        const turning =
          prior.rotation > MAX_ROTATION_DEG_PER_SECOND * prior.count;
        const force = turning ? prior.total : size;
        if (force < (DEPARTURE_ACCEL / 2) * prior.count) return null;
        if (!tentative) {
          tentative = [prior.x / prior.count, prior.y / prior.count];
        } else if (
          full &&
          size >= (DEPARTURE_ACCEL / 2) * prior.count &&
          dot(tentative, [prior.x, prior.y]) <= 0
        ) {
          // Require two consecutive, aligned blocks of non-rotating
          // evidence. A reversal along the same axis is insufficient.
          const heading = [prior.x / size, prior.y / size];
          const confirmed =
            !!prior.support &&
            dot(prior.support.heading, heading) >= SUSTAINED_ACCEL_COHERENCE;
          if (
            !prior.underway ||
            (!confirmed &&
              (prior.turn < MAX_HANDLING_ROTATION_DEG ||
                prior.lateral <
                  (DEPARTURE_ACCEL / 2) *
                    prior.count *
                    Math.hypot(...tentative)))
          )
            return null;
          support = { heading, confirmed };
        }
      }
    }
    prior = {
      departure,
      block,
      last: prior?.last ?? seconds,
      x: 0,
      y: 0,
      total: 0,
      rotation: 0,
      count: 0,
      lastActive: drive ? null : (prior?.lastActive ?? null),
      net: null,
      tentative,
      underway: prior?.underway ?? true,
      turn: 0,
      lateral: 0,
      support,
      drive,
      braking,
    };
  }
  const projected = projectHorizontal(frame);
  if (!projected) return null;
  // Only reconsider a tentative axis when the run was already in
  // progress throughout the first departure interval. Protect an
  // observed launch from rest even if the phone is moved later.
  if (elapsed < DEPARTURE_SECONDS && signals[0] < DEPARTURE_ACCEL)
    prior.underway = false;
  // A short coast can straddle two strong four-second means. Once the
  // launch starts, check continuity before accepting another force.
  if (!prior.drive && signals[0] >= DEPARTURE_ACCEL / 2) {
    if (prior.lastActive != null && seconds - prior.lastActive > 0.5)
      return null;
    if (prior.lastActive != null || signals[0] >= DEPARTURE_ACCEL)
      prior.lastActive = seconds;
  }
  const scale = Math.min(1, MAX_HORIZONTAL_ACCEL / signals[0]);
  const x = projected[0] * scale;
  const y = projected[1] * scale;
  if (prior.tentative) {
    if (signals[2] > MAX_ROTATION_DEG_PER_SECOND)
      prior.turn += signals[2] * (seconds - prior.last);
    // Cross product scaled by the initial mean. Normalize once per block.
    prior.lateral += Math.abs(x * prior.tentative[1] - y * prior.tentative[0]);
  }
  if (!prior.drive && prior.lastActive != null) {
    const net = prior.net;
    prior.net = {
      x: (net?.x ?? 0) + x,
      y: (net?.y ?? 0) + y,
      total: (net?.total ?? 0) + signals[0],
      rotation: (net?.rotation ?? 0) + signals[2],
      count: (net?.count ?? 0) + 1,
    };
  }
  // Rotation cannot establish a train axis. Keep the full magnitude in
  // the denominator so a few quiet samples cannot dominate the block.
  if (signals[2] <= MAX_ROTATION_DEG_PER_SECOND) {
    prior.x += x;
    prior.y += y;
  }
  prior.total += signals[0];
  prior.rotation += signals[2];
  prior.count++;
  prior.last = seconds;
  return prior;
}

// #7770 and #7782 compare forces in phone coordinates when the field is
// quiet. While the phone is turning, rotate each sample into a common
// horizontal plane before averaging. No absolute compass heading is needed.
function hasProjectedRelease(
  frames: Frame[],
  now: number,
  pattern:
    | 'quietRebound'
    | 'turningRebound'
    | { priorForce: number[]; afterTurn?: boolean }
) {
  if (!hasSettledHorizontalAcceleration(frames, now)) return false;
  const width = BRAKE_WINDOW_MS / 1000;
  const bins = Array.from(
    { length: BRAKE_MEMORY_MS / BRAKE_WINDOW_MS },
    () => ({
      x: 0,
      y: 0,
      count: 0,
      rotation: 0,
      energy: 0,
    })
  );
  const projected: Frame[] = [];
  let previous = now - BRAKE_MEMORY_MS / 1000;
  for (const frame of frames) {
    const { seconds, signals } = frame;
    const force = projectHorizontal(frame);
    if (!force || seconds - previous > 0.25) return false;
    previous = seconds;
    const bin = bins[Math.floor((now - seconds) / width)];
    if (!bin) continue; // Exactly on the oldest (open) boundary.
    // Keep the full force for the acceleration
    // veto. Only the long-term averages clip impulses as in meanHorizontal.
    const [dx, dy] = force;
    if (seconds >= now - 2)
      projected.push({ ...frame, horizontal: [dx, dy, 0] });
    const scale = Math.min(1, MAX_HORIZONTAL_ACCEL / signals[0]);
    bin.x += dx * scale;
    bin.y += dy * scale;
    bin.count++;
    bin.rotation += signals[2];
    bin.energy += signals[0] ** 2;
  }
  if (
    bins.some((b) => b.count < 8) ||
    bins[0].energy > bins[0].count * MAX_HORIZONTAL_ACCEL ** 2 ||
    !hasSettledHorizontalAcceleration(projected, now)
  )
    return false;
  // A brief turn can exceed the two-second percentile even after the
  // phone has settled. Check the whole release window as well.
  const turning =
    bins[0].rotation + bins[1].rotation >
    (bins[0].count + bins[1].count) * MAX_ROTATION_DEG_PER_SECOND;
  // Adjacent pairs give four-second means at two-second offsets.
  const forces = bins.slice(1).map((b, i) => {
    const a = bins[i];
    const count = a.count + b.count;
    return [(a.x + b.x) / count, (a.y + b.y) / count];
  });
  if (typeof pattern === 'object' && pattern.afterTurn) {
    // Three consecutive eight-second intervals: braking, handling, rest.
    // Don't infer a release from a turn alone or from easing off traction.
    const [brake, fading] = [forces[10], forces[8]];
    const a = Math.hypot(...brake);
    const b = Math.hypot(...fading);
    // Each four-second mean must oppose at least one departure impulse.
    // A nearly perpendicular force can otherwise pass a sign check.
    const minBrake = (DEPARTURE_ACCEL * DEPARTURE_SECONDS) / (2 * width);
    return (
      b >= DEPARTURE_ACCEL / 2 &&
      b < a * 0.85 &&
      dot(brake, fading) >= SUSTAINED_ACCEL_COHERENCE * a * b &&
      dot(pattern.priorForce, brake) <= -minBrake &&
      dot(pattern.priorForce, fading) <= -minBrake &&
      bins
        .slice(4, 8)
        .every(
          (bin) =>
            dot(pattern.priorForce, [bin.x, bin.y]) <
            bin.count * DEPARTURE_ACCEL
        ) &&
      bins
        .slice(4, 8)
        .some(
          (bin) => bin.rotation > bin.count * MAX_ROTATION_DEG_PER_SECOND
        ) &&
      forces
        .slice(4, 7)
        .every((force) => Math.hypot(...force) < DEPARTURE_ACCEL) &&
      bins
        .slice(0, 4)
        .every(
          (bin) =>
            bin.rotation <= bin.count * MAX_ROTATION_DEG_PER_SECOND &&
            bin.energy < bin.count * DEPARTURE_ACCEL ** 2
        )
    );
  }
  if (pattern === 'quietRebound') {
    if (turning) return false;
    // The phone turned under braking, then settled before the rebound.
    // Require two disjoint four-second brakes and the shorter, coherent
    // two-second release windows of #7770. Reject cancellation and shaking.
    const [brake, continuation] = [forces[10], forces[8]];
    const [tail, peak] = bins
      .slice(0, 2)
      .map((b) => [b.x / b.count, b.y / b.count]);
    const a = Math.hypot(...brake);
    const b = Math.hypot(...continuation);
    const force = Math.hypot(...peak);
    const end = Math.hypot(...tail);
    return (
      bins
        .slice(8)
        .some(
          (bin) => bin.rotation > bin.count * MAX_ROTATION_DEG_PER_SECOND
        ) &&
      Math.min(a, b) >= SUSTAINED_ACCEL_MPS2 &&
      dot(brake, continuation) >= SUSTAINED_ACCEL_COHERENCE * a * b &&
      dot(brake, peak) < 0 &&
      dot(continuation, peak) < 0 &&
      dot(brake, tail) < 0 &&
      dot(continuation, tail) < 0 &&
      force < SUSTAINED_ACCEL_MPS2 &&
      end >= DEPARTURE_ACCEL &&
      end <= force * 0.85 &&
      dot(peak, tail) >= SUSTAINED_ACCEL_COHERENCE * force * end &&
      force >=
        SUSTAINED_ACCEL_COHERENCE * Math.sqrt(bins[1].energy / bins[1].count) &&
      end >=
        SUSTAINED_ACCEL_COHERENCE * Math.sqrt(bins[0].energy / bins[0].count)
    );
  }
  if (!turning) return false;
  const first = forces[4];
  const second = forces[2];
  const tail = forces[0];
  const a = Math.hypot(...first);
  const b = Math.hypot(...second);
  const end = Math.hypot(...tail);
  const peak = Math.max(a, b);
  // Require two aligned intervals followed by a drop of more than 15%.
  const aligned =
    peak >= DEPARTURE_ACCEL &&
    Math.min(a, b) >= DEPARTURE_ACCEL / 2 &&
    end > 0 &&
    end < SUSTAINED_ACCEL_MPS2 &&
    end < peak * 0.85 &&
    dot(first, second) >= SUSTAINED_ACCEL_COHERENCE * a * b &&
    dot(a > b ? first : second, tail) >= Math.SQRT1_2 * peak * end;
  if (!aligned) return false;
  if (pattern !== 'turningRebound') {
    // As for the calibrated axis, allow at most 45 degrees off-axis.
    return (
      dot(pattern.priorForce, first) <= -Math.SQRT1_2 * a &&
      dot(pattern.priorForce, second) <= -Math.SQRT1_2 * b &&
      b < a * 0.85 &&
      end < Math.min(b, a / 2, DEPARTURE_ACCEL)
    );
  }
  // The earlier brake may end anywhere in the first half of the history.
  return forces
    .slice(6)
    .some(
      (brake) =>
        Math.hypot(...brake) >= DEPARTURE_ACCEL &&
        dot(brake, first) < 0 &&
        dot(brake, second) < 0
    );
}

const brakeWidth = BRAKE_WINDOW_MS / 1000;
const meanForce = (rows: Frame[]) => mean(rows.map((f) => f.signals[0]));
const steady = (rows: Frame[]) =>
  rows.reduce((sum, f) => sum + f.signals[2], 0) <=
  MAX_ROTATION_DEG_PER_SECOND * rows.length;

function brakeWindow(frames: Frame[], end: number, width = brakeWidth) {
  return frames.filter((f) => f.seconds > end - width && f.seconds <= end);
}

// Look for aligned force and track vibration in the same two seconds
// even when individual samples fall below the departure threshold.
function hasPriorRun(frames: Frame[], now: number) {
  for (let dt = 0; dt < VIBRATION_CONFIRM_MS / 1000; dt += brakeWidth) {
    const rows = brakeWindow(frames, now - dt);
    if (rows.length < 8) continue;
    const force = Math.hypot(...meanHorizontal(rows));
    if (
      force >= DEPARTURE_ACCEL &&
      force >= SUSTAINED_ACCEL_COHERENCE * meanForce(rows) &&
      rows.every(
        (f) =>
          f.signals[2] <= MAX_ROTATION_DEG_PER_SECOND &&
          f.signals[0] <= MAX_HORIZONTAL_ACCEL
      ) &&
      sd(rows.map((f) => f.vertical)) >= LOW_VIBRATION
    )
      return true;
  }
  return false;
}

function smoothAcceleration(frames: Frame[], now: number, tracking: boolean) {
  const rows = brakeWindow(frames, now);
  if (rows.length < 8) return false;
  const force = Math.hypot(...meanHorizontal(rows));
  return (
    force >= (tracking ? DEPARTURE_ACCEL / 2 : DEPARTURE_ACCEL) &&
    force >= SUSTAINED_ACCEL_COHERENCE * meanForce(rows) &&
    sd(rows.map((f) => f.signals[0])) < LOW_VIBRATION
  );
}

// Shaking can hide a continuous acceleration. The first two seconds
// may only reach departure strength before the force becomes sustained.
function continuingAcceleration(frames: Frame[], now: number) {
  const recent = meanHorizontal(brakeWindow(frames, now));
  const force = Math.hypot(...recent);
  if (force < SUSTAINED_ACCEL_MPS2) return false;
  const previous = meanHorizontal(brakeWindow(frames, now - brakeWidth));
  const prior = Math.hypot(...previous);
  return (
    prior >= DEPARTURE_ACCEL &&
    dot(previous, recent) >= SUSTAINED_ACCEL_COHERENCE * prior * force
  );
}

// A sustained primary stop score may follow braking without a visible
// rebound. Look for a separate, coherent acceleration before the score.
function hasPriorAcceleration(frames: Frame[], now: number) {
  const tail = meanHorizontal(brakeWindow(frames, now));
  const end = Math.hypot(...tail);
  for (let dt = brakeWidth; dt < BRAKE_MEMORY_MS / 1000; dt += brakeWidth) {
    const rows = brakeWindow(frames, now - dt);
    if (rows.length < 8) continue;
    const force = meanHorizontal(rows);
    const mag = Math.hypot(...force);
    const reversed =
      mag >= DEPARTURE_ACCEL &&
      end >= DEPARTURE_ACCEL / 2 &&
      dot(force, tail) < -Math.SQRT1_2 * mag * end;
    if (
      (mag >= SUSTAINED_ACCEL_MPS2 || reversed) &&
      mag >= SUSTAINED_ACCEL_COHERENCE * meanForce(rows) &&
      steady(rows)
    )
      return true;
  }
  return false;
}

// A late start has no reliable forward axis. Look for a brake followed
// by an impulse in the opposite direction and a fading residual.
function midLegBrake(
  frames: Frame[],
  now: number,
  primary: number | null,
  lasting: boolean,
  scored: boolean,
  seconds = BRAKE_MEMORY_MS / 1000
): 'rebound' | 'fading' | null {
  if (!hasSettledHorizontalAcceleration(frames, now)) return null;
  let previous = now - seconds;
  let turn = 0;
  for (const frame of frames) {
    const dt = frame.seconds - previous;
    if (dt > 0.25) return null;
    // A single phone turn could reverse the sign even without attitude data.
    const rotation = frame.signals[2];
    turn = rotation > MAX_ROTATION_DEG_PER_SECOND ? turn + dt * rotation : 0;
    if (turn >= 90) return null;
    previous = frame.seconds;
  }
  const block = 2 * brakeWidth;
  const window = (end: number) => brakeWindow(frames, now - end, block);
  const width = scored ? brakeWidth / 2 : brakeWidth;
  const recent = brakeWindow(frames, now - width);
  // Between primary scores, run the release model only when the motion
  // itself shows a brake and a fading rebound.
  const auxiliary = primary == null;
  const weak = primary != null && primary < 0.5;
  // A late subscription may only see one second of braking or the
  // initial impulse. Still require a separate fading tail.
  const onset = brakeWindow(
    frames,
    now - block + DEPARTURE_SECONDS,
    DEPARTURE_SECONDS
  );
  const peak =
    auxiliary && Math.hypot(...meanHorizontal(onset)) >= SUSTAINED_ACCEL_MPS2
      ? onset
      : weak &&
          Math.hypot(...meanHorizontal(window(width))) >
            Math.hypot(...meanHorizontal(recent))
        ? window(width)
        : recent;
  const tail = brakeWindow(frames, now, width);
  const impulse = meanHorizontal(peak);
  const residual = meanHorizontal(tail);
  const force = Math.hypot(...impulse);
  const end = Math.hypot(...residual);
  const tailForce = meanForce(tail);
  if (
    force < DEPARTURE_ACCEL ||
    (scored && force < SUSTAINED_ACCEL_MPS2) ||
    end < DEPARTURE_ACCEL / 2 ||
    end >= SUSTAINED_ACCEL_MPS2 ||
    end > force * 0.85 ||
    dot(impulse, residual) < SUSTAINED_ACCEL_COHERENCE * force * end ||
    (auxiliary ? !steady(peak) || !steady(tail) : !steady(window(0))) ||
    force < Math.SQRT1_2 * meanForce(peak) ||
    (end < Math.SQRT1_2 * tailForce && (weak || tailForce >= DEPARTURE_ACCEL))
  )
    return null;

  const along = (rows: Frame[]) => dot(meanHorizontal(rows), impulse) / force;
  const opposes = (rows: Frame[], minimum: number) => {
    const brake = meanHorizontal(rows);
    const magnitude = Math.hypot(...brake);
    const from = rows.at(-1)?.attitude;
    const to = peak[0].attitude;
    return (
      magnitude >= minimum &&
      steady(rows) &&
      magnitude >= SUSTAINED_ACCEL_COHERENCE * meanForce(rows) &&
      dot(brake, impulse) < -Math.SQRT1_2 * magnitude * force &&
      dot(brake, residual) < -Math.SQRT1_2 * magnitude * end &&
      (!from ||
        !to ||
        hasIndependentRebound(
          brake,
          impulse,
          attitudeChange(from, to),
          Math.PI / 2
        ))
    );
  };
  const brakeEnd = BRAKE_MEMORY_MS / 1000 - block;
  const brake = window(brakeEnd);
  const before = along(window(2 * block));
  if (auxiliary) {
    // A weak, smooth impulse cannot confirm an earlier primary vote
    // between score ticks.
    const peakVibration = sd(peak.map((f) => f.vertical)) >= LOW_VIBRATION;
    if (
      seconds >= BRAKE_MEMORY_MS / 1000 &&
      force < SUSTAINED_ACCEL_MPS2 &&
      !peakVibration
    )
      return null;
    const reversal =
      before < DEPARTURE_ACCEL &&
      [brakeWidth, DEPARTURE_SECONDS].some((span) => {
        const initial = brakeWindow(frames, now - seconds + span, span);
        // A brief movement on the platform must not corroborate a
        // stronger departure impulse.
        const minimum =
          span === DEPARTURE_SECONDS
            ? Math.max(DEPARTURE_ACCEL, force)
            : DEPARTURE_ACCEL;
        return (
          opposes(initial, minimum) &&
          sd(initial.map((f) => f.vertical)) >= LOW_VIBRATION
        );
      }) &&
      (releaseProbability(frames) ?? 0) >= 0.5;
    if (!reversal) return null;
    // A smooth deceleration can resemble a rebound. With over half
    // the peak remaining, defer to the primary score unless there
    // was a distinct impact.
    if (
      smoothAcceleration(frames, now, true) &&
      end > force / 2 &&
      (end >= DEPARTURE_ACCEL ||
        sd(peak.map((f) => f.signals[0])) < LOW_VIBRATION) &&
      !peakVibration
    )
      return 'fading';
    return 'rebound';
  }
  if (
    primary >= 0.5 &&
    (lasting || scored || end < DEPARTURE_ACCEL) &&
    (scored || before < DEPARTURE_ACCEL / 2) &&
    (opposes(brake, DEPARTURE_ACCEL) ||
      opposes(window(brakeEnd - brakeWidth), DEPARTURE_ACCEL))
  )
    return 'rebound';

  // Without a concurrent score, require a vibrating run before braking
  // and sustained force through separate windows of the rebound.
  const easing = along(window(brakeEnd - block));
  const middle = along(window(brakeEnd - 2 * block));
  const prior = along(brakeWindow(frames, now - 2 * brakeWidth));
  const preceding = along(brakeWindow(frames, now - 3 * brakeWidth));
  const braking = Math.hypot(...meanHorizontal(brake));
  // A long, fading impulse can occupy half the window. Require a
  // separate lull after the initial brake and sustained opposite force.
  const initial = brakeWindow(frames, now - brakeEnd - brakeWidth);
  const next = along(brakeWindow(frames, now - brakeEnd));
  if (
    prior >= DEPARTURE_ACCEL &&
    preceding >= DEPARTURE_ACCEL &&
    along(recent) >= DEPARTURE_ACCEL &&
    along(brakeWindow(frames, now - 4 * brakeWidth)) >= DEPARTURE_ACCEL &&
    Math.hypot(...meanHorizontal(initial)) >=
      SUSTAINED_ACCEL_COHERENCE * Math.max(prior, force) &&
    opposes(initial, DEPARTURE_ACCEL) &&
    next >= along(initial) * SUSTAINED_ACCEL_COHERENCE &&
    next < 0 &&
    Math.abs(middle) < DEPARTURE_ACCEL / 2 &&
    sd(initial.map((f) => f.vertical)) >= LOW_VIBRATION
  )
    return 'rebound';
  const strong =
    lasting ||
    (prior >= DEPARTURE_ACCEL &&
      Math.max(prior, force) >= SUSTAINED_ACCEL_MPS2 &&
      braking >= SUSTAINED_ACCEL_COHERENCE * Math.max(prior, force) &&
      sd(brake.map((f) => f.vertical)) >= LOW_VIBRATION);
  return strong &&
    opposes(brake, SUSTAINED_ACCEL_MPS2) &&
    along(brake) < easing &&
    easing < 0 &&
    middle < DEPARTURE_ACCEL / 2 &&
    before < force * 0.85
    ? 'rebound'
    : 'fading';
}

type MidLegEvidence = {
  hold?: boolean;
  moving?: boolean;
  deferred?: boolean;
  longer?: boolean;
  fading?: boolean;
  afterHandling?: boolean;
  rebound?: boolean;
  corroborated?: boolean;
};

function resumeHighScore(
  mid: MidLegEvidence | undefined,
  duration: number,
  fieldSettled: boolean
) {
  return (
    (fieldSettled && duration >= 1000) ||
    ((mid?.afterHandling || mid?.fading) &&
      duration >= VIBRATION_STOP_EVIDENCE_MS)
  );
}

// Only the first unlocated run may use these additional observations.
// This is the replay reference for rust/imu/src/mid_leg.rs.
class MidLeg {
  static checkpoint(s: MidLeg | null) {
    if (!s) return null;
    return {
      start: s.start,
      last_score: observed(s.lastScore),
      smooth_peak: s.smoothPeak && [s.smoothPeak.since, s.smoothPeak.last],
      partial_at: s.partialAt,
      history_start: s.historyStart,
      quiet_since: s.quietSince,
      last_rest: s.lastRest,
      vote: s.vote,
      prior: s.prior,
      accelerating_peak: s.acceleratingPeak,
      held_rebound: s.heldRebound,
      handling: s.handling,
    };
  }
  static restore(c: ReturnType<typeof MidLeg.checkpoint>) {
    if (c?.start == null) return null;
    const s = new MidLeg(c.start);
    s.lastScore = c.last_score ?? Number.NEGATIVE_INFINITY;
    s.smoothPeak = c.smooth_peak && {
      since: c.smooth_peak[0],
      last: c.smooth_peak[1],
    };
    s.partialAt = c.partial_at;
    s.historyStart = c.history_start;
    s.quietSince = c.quiet_since;
    s.lastRest = c.last_rest;
    s.vote = c.vote;
    s.prior = c.prior;
    s.acceleratingPeak = c.accelerating_peak;
    s.heldRebound = c.held_rebound;
    s.handling = c.handling;

    return s;
  }

  private partialAt: number | null = null;
  private historyStart: number | null = null;
  private quietSince: number | null = null;
  private lastRest: number | null = null;
  private lastScore = Number.NEGATIVE_INFINITY;
  private vote: number | null = null;
  private prior = false;
  private acceleratingPeak: number | null = null;
  private heldRebound: number | null = null;
  private smoothPeak: { since: number; last: number } | null = null;
  private handling = false;

  constructor(readonly start: number) {}

  // A full sample can complete repeated callbacks for one known timestamp.
  notePartial(timeMs: number | null, first: boolean) {
    if (first) this.partialAt = timeMs;
    else if (this.partialAt !== timeMs) this.partialAt = null;
  }

  observe(
    frames: Frame[],
    t: number,
    leg: StopTrialLeg | undefined,
    {
      previous,
      p,
      rest,
      due,
      shaking,
      completeMs,
      gapMs,
      sustained,
      veto,
      magneticActive,
      movingField,
    }: {
      previous: StopTrialPhase;
      p: number | null;
      rest: number | null;
      due: boolean;
      shaking: boolean;
      completeMs: number;
      gapMs: number;
      sustained: boolean;
      veto: boolean | null;
      magneticActive: boolean;
      movingField: () => boolean;
    }
  ): MidLegEvidence {
    const elapsed = t - this.start;
    if (completeMs === 0) {
      this.heldRebound = null;
      if (this.partialAt !== t || gapMs > MAX_GAP_SECONDS * 1000)
        this.historyStart = t;
      this.partialAt = null;
    }
    // Evaluate [start, start + 3 s) once, before the first sample
    // rolls out. A later quiet stretch can be coasting.
    if (
      previous === 'waiting' &&
      elapsed >= REST_WINDOW_MS &&
      ((elapsed - gapMs < REST_WINDOW_MS &&
        hasLowVibration(frames.slice(0, -1))) ||
        this.quietSince != null ||
        this.lastRest != null ||
        (due && p != null && p >= 0.5)) &&
      hasLowVibration(frames)
    ) {
      // A single quiet window can occur while coasting. Require
      // two windows or a simultaneous stop vote to infer a platform.
      this.quietSince ??= t;
      if (t - this.quietSince >= REST_WINDOW_MS || (p != null && p >= 0.5))
        this.lastRest = t;
    } else if (previous === 'waiting') {
      this.quietSince = null;
    }
    if (
      leg?.etaSeconds == null ||
      leg.etaSeconds <= 0 ||
      completeMs < RELEASE_WINDOW_MS ||
      elapsed < RELEASE_WINDOW_MS
    )
      return {};
    const departure = leg.getDepartureSensorMs?.();
    const now = t / 1000;
    if (departure == null) {
      // Until the primary model starts at 24 s, sample the release
      // model at half-second intervals, only while waiting.
      const checkRun =
        elapsed < BRAKE_MEMORY_MS
          ? Math.floor(elapsed / RELEASE_INTERVAL_MS) >
            Math.floor((elapsed - gapMs) / RELEASE_INTERVAL_MS)
          : p != null && p < 0.5;
      return {
        moving:
          previous === 'waiting' &&
          this.lastRest == null &&
          checkRun &&
          hasPriorRun(frames, now) &&
          (rest ?? releaseProbability(frames) ?? 1) <= 0.2,
      };
    }
    if (previous !== 'running' || this.start > departure || departure > t)
      return {};
    if (p == null) {
      // A short reversal can fall between score ticks. After warm-up
      // require a current primary stop vote as well as the release.
      const betweenScores =
        completeMs >= BRAKE_MEMORY_MS &&
        !due &&
        this.vote != null &&
        t - this.lastScore <= RELEASE_INTERVAL_MS;
      if (
        (elapsed < BRAKE_MEMORY_MS || betweenScores) &&
        this.lastRest == null
      ) {
        // Only a completed sample can retain the earlier braking impulse.
        const first = Math.max(this.historyStart ?? this.start, this.start);
        const brake = midLegBrake(
          frames[0].seconds < first / 1000
            ? frames.filter((frame) => frame.seconds >= first / 1000)
            : frames,
          now,
          null,
          false,
          false,
          Math.min(t - first, BRAKE_MEMORY_MS) / 1000
        );
        if (brake && !movingField()) {
          if (brake === 'fading') this.heldRebound = t;
          return { rebound: brake === 'rebound' };
        }
      }
      return {};
    }
    // Allow a completed sample in the 24 s history only with a fresh
    // 16 s rest vote and a brake reversal. Handling evidence stays reset.
    const repaired = completeMs < BRAKE_MEMORY_MS;
    if (
      repaired &&
      (this.historyStart == null ||
        t - this.historyStart < BRAKE_MEMORY_MS ||
        p < 0.5 ||
        rest == null ||
        rest < 0.5)
    )
      return {};
    const atRest =
      this.lastRest != null && departure - this.lastRest < VIBRATION_CONFIRM_MS;
    const first = atRest ? departure : (this.lastRest ?? this.start);
    const early = !hasReachedImuArrivalTime(leg.etaSeconds, (t - first) / 1000);
    if (early && atRest) return {};
    const continuous = t - this.lastScore <= MAX_SCORE_GAP_MS;
    this.lastScore = t;
    if (!continuous || magneticActive) {
      this.vote = null;
      this.smoothPeak = null;
      this.acceleratingPeak = null;
      this.handling = false;
    }
    const afterHandling =
      this.handling && !shaking && rest != null && rest >= 0.7 && veto == null;
    if (p < 0.5 || shaking || magneticActive) this.vote = null;
    else this.vote ??= t;

    if (
      shaking ||
      rest == null ||
      rest < 0.5 ||
      (this.acceleratingPeak != null &&
        t - this.acceleratingPeak > BRAKE_WINDOW_MS)
    )
      this.acceleratingPeak = null;
    else if (!magneticActive && sustained && p >= STOP_PROBABILITY)
      this.acceleratingPeak = t;

    if (
      veto != null ||
      shaking ||
      sustained ||
      p < 0.5 ||
      (this.smoothPeak && t - this.smoothPeak.last > REST_WINDOW_MS)
    )
      this.smoothPeak = null;
    // Retain a deferred reversal for at most its peak and tail windows.
    if (
      this.heldRebound != null &&
      (t - this.heldRebound > 2 * BRAKE_WINDOW_MS ||
        p < 0.5 ||
        shaking ||
        sustained ||
        veto != null ||
        repaired)
    )
      this.heldRebound = null;
    const smooth =
      veto == null &&
      smoothAcceleration(
        frames,
        now,
        !!this.smoothPeak || this.heldRebound != null
      );
    if (smooth && !shaking && !sustained && p >= STOP_PROBABILITY) {
      this.smoothPeak ??= { since: t, last: t };
      if (t - this.smoothPeak.last > MAX_SCORE_GAP_MS)
        this.smoothPeak.since = t;
      this.smoothPeak.last = t;
    }
    const deferred =
      this.heldRebound != null ||
      (!!this.smoothPeak &&
        this.smoothPeak.last - this.smoothPeak.since >= 1000);
    const continuing = continuingAcceleration(frames, now);
    const hold = shaking || smooth || continuing;
    // The first clear score can precede the two-second confirmation.
    this.handling =
      shaking ||
      (afterHandling && !hold && !sustained && p >= STOP_PROBABILITY);
    const scored = this.acceleratingPeak != null && p >= 0.5;
    this.prior =
      !shaking &&
      !magneticActive &&
      p >= STOP_PROBABILITY &&
      ((continuous && this.prior) || hasPriorAcceleration(frames, now));
    const eased = hasSettledHorizontalAcceleration(frames, now);
    const weakRest = rest == null || rest < 0.5;
    const longer =
      veto == null &&
      !deferred &&
      ((!this.prior && (early || weakRest)) ||
        (!eased && weakRest) ||
        (early && (rest == null || rest <= 0.2)));
    const evidence: MidLegEvidence = { hold, longer, deferred, afterHandling };
    if (
      magneticActive ||
      shaking ||
      continuing ||
      (early && this.lastRest != null) ||
      (smooth && !scored)
    )
      return evidence;
    const lasting = this.vote != null && t - this.vote >= 1000;
    const brake = midLegBrake(frames, now, p, lasting, scored);
    evidence.rebound = brake === 'rebound';
    if (atRest || repaired) return evidence;
    const quiet =
      Math.hypot(
        ...meanHorizontal(frames.filter((f) => f.seconds >= now - brakeWidth))
      ) <
      DEPARTURE_ACCEL / 2;
    // After a smooth acceleration, wait for the force to die away
    // and for agreement between both models before resuming the streak.
    evidence.fading = brake === 'fading' || (deferred && quiet && !weakRest);
    evidence.corroborated =
      !hold &&
      !sustained &&
      (p >= STOP_PROBABILITY || deferred) &&
      (eased || !weakRest) &&
      ((longer && quiet) ||
        (this.prior && evidence.fading) ||
        ((!early || (rest != null && rest > 0.2)) &&
          (this.prior ||
            (rest != null && rest >= 0.5) ||
            evidence.fading ||
            deferred)));
    return evidence;
  }
}

// A vibration-only departure has no calibrated train axis. Compare the
// oldest four seconds of the model window with two independent two-second
// windows of fading force in the opposite direction. A change of grip must
// not account for the reversal, even if all rotation was in one direction.
function hasFadingRebound(frames: Frame[], seconds: number) {
  const window = BRAKE_WINDOW_MS / 1000;
  const oldest = seconds - BRAKE_MEMORY_MS / 1000;
  const brake = frames.filter((row) => row.seconds < oldest + 2 * window);
  const peak = frames.filter(
    (row) =>
      row.seconds >= seconds - 2 * window && row.seconds < seconds - window
  );
  const tail = frames.filter((row) => row.seconds >= seconds - window);
  if (brake.length < 16 || peak.length < 8 || tail.length < 8) return false;

  const initial = meanHorizontal(brake);
  const braking = Math.hypot(...initial);
  const rebound = meanHorizontal(peak);
  const fading = meanHorizontal(tail);
  const magnitude = Math.hypot(...rebound);
  const current = Math.hypot(...fading);
  if (
    braking < DEPARTURE_ACCEL ||
    magnitude >= SUSTAINED_ACCEL_MPS2 ||
    current < DEPARTURE_ACCEL ||
    // Require a drop of at least 15% between the two complete windows.
    current > magnitude * 0.85 ||
    dot(rebound, fading) < magnitude * current * SUSTAINED_ACCEL_COHERENCE
  )
    return false;

  for (const [rows, force] of [
    [brake, braking],
    [peak, magnitude],
    [tail, current],
  ] as const) {
    if (
      force <
      SUSTAINED_ACCEL_COHERENCE * mean(rows.map((row) => row.signals[0]))
    )
      return false;
  }

  let turn = 0;
  let previous = oldest;
  for (const row of frames) {
    if (row.seconds - previous > 0.25) return false;
    turn += Math.abs(row.signals[2]) * (row.seconds - previous);
    previous = row.seconds;
  }
  // The angle must still exceed 90 degrees after subtracting phone rotation.
  const cosine = dot(initial, rebound) / (braking * magnitude);
  return (
    Math.acos(Math.max(-1, Math.min(1, cosine))) >
      ((90 + turn) * Math.PI) / 180 &&
    hasSettledHorizontalAcceleration(frames, seconds)
  );
}

// The field may settle only after the rebound has decayed below the
// departure threshold. Require a strong brake and a full quiet tail so
// that smooth coasting alone cannot substitute for the earlier reversal.
function hasSettledRebound(frames: Frame[], seconds: number) {
  if (
    !hasLowVibration(frames) ||
    !hasSettledHorizontalAcceleration(frames, seconds)
  )
    return false;

  const minHz = 4;
  const start = seconds - BRAKE_MEMORY_MS / 1000;
  let previous = start;
  for (const row of frames) {
    if (row.seconds - previous > 1 / minHz) return false;
    previous = row.seconds;
  }
  // Compare four-second means, as for the initial brake in hasFadingRebound.
  const span = (2 * BRAKE_WINDOW_MS) / 1000;
  const brake = frames.filter((row) => row.seconds < start + span);
  if (brake.length < minHz * span) return false;
  // Compare clipped vectors to raw magnitudes to reject isolated spikes.
  const coherent = (rows: Frame[], force: number) =>
    force >=
    SUSTAINED_ACCEL_COHERENCE * mean(rows.map((row) => row.signals[0]));
  const initial = meanHorizontal(brake);
  const braking = Math.hypot(...initial);
  if (braking < SUSTAINED_ACCEL_MPS2 || !coherent(brake, braking)) return false;
  const intervals = [3, 2, 1].map((i) =>
    frames.filter(
      (row) =>
        row.seconds > seconds - i * span &&
        row.seconds <= seconds - (i - 1) * span
    )
  );
  if (intervals.some((rows) => rows.length < minHz * span)) return false;
  const [peak, middle, tail] = intervals.map(meanHorizontal);
  const magnitude = Math.hypot(...peak);
  const residual = Math.hypot(...middle);
  const final = Math.hypot(...tail);
  if (
    magnitude < DEPARTURE_ACCEL ||
    magnitude >= SUSTAINED_ACCEL_MPS2 ||
    !coherent(intervals[0], magnitude) ||
    !coherent(intervals[1], residual) ||
    dot(peak, middle) < SUSTAINED_ACCEL_COHERENCE * magnitude * residual ||
    !(magnitude > residual && residual > final && final < magnitude / 2)
  )
    return false;

  // Bound the difference between any two poses in the force averages.
  // Unlike integrated turn, this allows handling between the two windows
  // only if the phone returns to a comparable attitude.
  const reference = brake.at(-1)?.attitude;
  const excursion = (rows: Frame[]) =>
    Math.max(...rows.map((row) => attitudeChange(reference, row.attitude)));
  const angleBudget = excursion(brake) + excursion(intervals[0]);
  const cosine = dot(initial, peak) / (braking * magnitude);
  return (
    Math.acos(Math.max(-1, Math.min(1, cosine))) > Math.PI / 2 + angleBudget
  );
}

// Count full vertical swings, not individual peaks. Five intervals in five
// seconds allow for uneven steps and the nominal 100 ms sampling interval.
// Require sideways/forward motion that cancels, unlike a sustained launch.
function hasWalkingCadence(frames: Frame[], seconds: number) {
  const rows = frames.filter((row) => row.seconds > seconds - 5);
  let trough = false;
  let previous = Number.NEGATIVE_INFINITY;
  let intervals = 0;
  for (const row of rows) {
    if (row.vertical <= -0.5) trough = true;
    if (!trough || row.vertical < 0.5) continue;
    trough = false;
    const period = row.seconds - previous;
    previous = row.seconds;
    intervals = period >= 0.35 && period <= 0.85 ? intervals + 1 : 0;
    if (intervals >= 5)
      return (
        mean(rows.map((r) => r.signals[0])) >= DEPARTURE_ACCEL &&
        Math.hypot(...meanHorizontal(rows)) < DEPARTURE_ACCEL
      );
  }
  return false;
}

// Magnetic changes and vertical vibration can persist on the platform.
// Don't backdate a departure into a fading rebound or the quiet that follows.
function isDwellVibration(frames: Frame[], seconds: number) {
  const span = VIBRATION_CONFIRM_MS / 1000 / 3;
  const forces: number[] = [];
  for (let index = 0; index < 3; index++) {
    const end = seconds - span * index;
    const rows = frames.filter(
      (row) => row.seconds > end - span && row.seconds <= end
    );
    if (rows.length < 4 * span) return false;
    forces.push(Math.hypot(...meanHorizontal(rows)));
  }
  const [last, middle, first] = forces;
  // Below the lower bound for a decaying rebound, also check the raw
  // magnitudes. Strong alternating vibration can have a zero net force.
  if (Math.max(first, middle, last) < DEPARTURE_ACCEL / 2) {
    const recent = frames.filter((row) => row.seconds > seconds - 3 * span);
    return mean(recent.map((row) => row.signals[0])) < DEPARTURE_ACCEL / 2;
  }
  if (
    first < DEPARTURE_ACCEL / 2 ||
    first >= DEPARTURE_ACCEL ||
    first <= middle ||
    middle <= last
  )
    return false;
  if (last < first / 2) return true;
  // A rebound may already be fading when the vibration streak begins.
  // Require continued decay along the original axis over all four windows.
  const prior = brakeWindow(frames, seconds - 3 * span, span);
  if (prior.length < 4 * span) return false;
  const axis = meanHorizontal(prior);
  const peak = Math.hypot(...axis);
  return (
    peak >= DEPARTURE_ACCEL &&
    last < peak / 2 &&
    frames.every(
      (row) =>
        row.seconds <= seconds - 4 * span || dot(row.horizontal, axis) > 0
    )
  );
}

function hasSustainedHorizontalAcceleration(frames: Frame[], seconds: number) {
  return assessSustainedHorizontalAcceleration(frames, seconds) === true;
}

// The two-second restart guard can expire while a weak force from before
// the stop is still present. Look back one calibration interval beyond it.
function residualAcceleration(frames: Frame[], start: number, axis: number[]) {
  const launch = frames.slice(start + 1);
  if (
    launch.length < 4 ||
    launch.some((row) => dot(row.horizontal, axis) >= SUSTAINED_ACCEL_MPS2)
  )
    return false;
  const end = frames[start].seconds;
  let prior = 0;
  for (let i = 0; i < 3; i++) {
    const rows = brakeWindow(
      frames,
      end - i * DEPARTURE_SECONDS,
      DEPARTURE_SECONDS
    );
    if (rows.length < 4 || rows.some((row) => dot(row.horizontal, axis) <= 0))
      return false;
    prior = dot(meanHorizontal(rows), axis);
    if (prior < DEPARTURE_ACCEL) return false;
  }
  // Equal accelerations can round differently across unequal sample counts.
  const toleranceMps2 = 1e-9;
  return prior > dot(meanHorizontal(launch), axis) + toleranceMps2;
}

// Brief dips can reset calibration while the force from a turn is still
// decaying. Require one full calibration interval of decay before a weak
// launch, and look back at most two intervals to avoid unrelated turns.
function delayedTurn(frames: Frame[], start: number, direction: number[]) {
  const launch = frames.slice(start + 1);
  if (
    launch.length < 4 ||
    launch.some((row) => dot(row.horizontal, direction) >= SUSTAINED_ACCEL_MPS2)
  )
    return false;
  const end = frames[start].seconds;
  for (let i = start - 1; i >= 0; i--) {
    const turn = frames[i];
    const elapsed = end - turn.seconds;
    if (elapsed > 2 * DEPARTURE_SECONDS) return false;
    if (turn.signals[2] <= MAX_ROTATION_DEG_PER_SECOND) continue;
    const impulse = dot(turn.horizontal, direction);
    if (elapsed < DEPARTURE_SECONDS || impulse < SUSTAINED_ACCEL_MPS2)
      return false;
    const tail = frames.slice(i + 1, start + 1);
    if (tail.some((row) => dot(row.horizontal, direction) <= 0)) return false;
    const middle = (turn.seconds + end) / 2;
    const split = tail.findIndex((row) => row.seconds > middle);
    if (split < 2 || tail.length - split < 2) return false;
    const first = dot(meanHorizontal(tail.slice(0, split)), direction);
    const second = dot(meanHorizontal(tail.slice(split)), direction);
    return (
      impulse > first &&
      first > second &&
      second > dot(meanHorizontal(launch), direction)
    );
  }
  return false;
}

// Only the delayed turn check also applies to a first departure.
function rejectDeparture(
  frames: Frame[],
  startMs: number,
  axis: Vector,
  restart: boolean
) {
  // Calibration can overshoot one second by a sample. Match its backdated
  // start to the nearest frame, allowing for rounding in the sum of intervals.
  const start = startMs / 1000;
  const index = frames.findLastIndex(
    (row, i) => i === 0 || (frames[i - 1].seconds + row.seconds) / 2 <= start
  );
  const turn = frames[index];
  if (!turn) return false;
  const direction = components(axis);
  if (restart && residualAcceleration(frames, index, direction)) return true;
  if (turn.signals[2] <= MAX_ROTATION_DEG_PER_SECOND)
    return delayedTurn(frames, index, direction);
  if (!restart) return false;

  const middle = (turn.seconds + frames[frames.length - 1].seconds) / 2;
  const split = frames.findLastIndex((row) => row.seconds <= middle);
  // At least two samples per half, as at the model's minimum 4 Hz.
  if (split - index < 2 || frames.length - split - 1 < 2) return false;
  const first = dot(
    meanHorizontal(frames.slice(index + 1, split + 1)),
    direction
  );
  const second = dot(meanHorizontal(frames.slice(split + 1)), direction);
  return (
    dot(turn.horizontal, direction) > first &&
    first >= SUSTAINED_ACCEL_MPS2 &&
    first > second &&
    dot(frames[frames.length - 1].horizontal, direction) < SUSTAINED_ACCEL_MPS2
  );
}

class ConfirmedStop {
  static checkpoint(s: ConfirmedStop) {
    return {
      detector: ImuShadowEstimator.checkpoint(s.detector),
      calibration: s.calibrationUp && xyz(s.calibrationUp),
      brake: s.brakeRelease && BrakeReleaseEvidence.checkpoint(s.brakeRelease),
      score: { high: s.highScoreSince, above: s.aboveSince },
      last_score: observed(s.lastScoreAt),
      phase: s.phase,
      since: s.runningSince,
      above_ms: s.aboveThresholdMs,
      previous_veto: s.previousVeto,
      stopped: s.stoppedAt,
      from_vibration: s.lastStopFromVibration,
      quiet: s.quietSince,
    };
  }
  static restore(
    s: ConfirmedStop,
    c: ReturnType<typeof ConfirmedStop.checkpoint>
  ) {
    ImuShadowEstimator.restore(s.detector, c.detector);
    s.calibrationUp = c.calibration && components(c.calibration);
    s.brakeRelease = c.brake && BrakeReleaseEvidence.restore(c.brake);
    s.highScoreSince = c.score.high;
    s.aboveSince = c.score.above;
    s.lastScoreAt = c.last_score ?? Number.NEGATIVE_INFINITY;
    s.phase = c.phase;
    s.runningSince = c.since;
    s.aboveThresholdMs = c.above_ms;
    s.previousVeto = c.previous_veto;
    s.stoppedAt = c.stopped;
    s.lastStopFromVibration = c.from_vibration;
    s.quietSince = c.quiet;
  }

  phase: StopTrialPhase = 'waiting';
  private detector = departureDetector();
  private calibrationUp: number[] | null = null;
  private brakeRelease: BrakeReleaseEvidence | null = null;
  private runningSince = 0;
  private highScoreSince: number | null = null;
  private previousVeto = false;
  private aboveSince: number | null = null;
  aboveThresholdMs: number | null = null;
  private lastScoreAt = Number.NEGATIVE_INFINITY;
  private stoppedAt: number | null = null;
  protected lastStopFromVibration = false;
  private quietSince: number | null = null;

  constructor(private readonly guardRestart = false) {}

  startFromMovingFix(t: number) {
    this.phase = 'running';
    this.runningSince = t;
  }

  confirmedAccelerationAt(t: number) {
    return this.runningSince === t ? this.detector.departureStartMs : null;
  }

  confirmedVibrationAt(_t: number): number | null {
    return null;
  }

  protected resetDepartureDetector() {
    this.detector = departureDetector();
    this.calibrationUp = null;
  }

  accountForHeldStop(observedMs: number) {
    if (this.stoppedAt != null && observedMs < this.stoppedAt)
      this.stoppedAt = observedMs;
  }

  protected canCheckDeparture(sample: MotionSample, gapMs: number) {
    if (this.stoppedAt == null) return true;
    const t = sample.timeMs;
    // The newest stop feature covers two seconds. Resume departure detection
    // once that window is replaced, even if the passenger keeps moving the phone.
    if (t - this.stoppedAt < featureWindowsSeconds[0][0] * 1000) {
      if (gapMs > MAX_GAP_SECONDS * 1000) this.quietSince = null;
      const horizontal = horizontalAcceleration(sample);
      if (
        !horizontal ||
        sample.rotationDegPerSecond == null ||
        sample.rotationDegPerSecond > MAX_ROTATION_DEG_PER_SECOND ||
        Math.hypot(horizontal.x, horizontal.y, horizontal.z) >= DEPARTURE_ACCEL
      ) {
        this.quietSince = null;
        return false;
      }
      this.quietSince ??= t;
      if (t - this.quietSince < DEPARTURE_SECONDS * 1000) return false;
    }
    this.stoppedAt = null;
    this.quietSince = null;
    return true;
  }

  step(
    sample: MotionSample,
    p: number | null,
    veto: boolean | null,
    gapMs: number,
    up?: number[],
    quietField = false,
    sustainedAccel = false,
    suppressScore = false,
    checkBrake?: { frames: Frame[]; leg: StopTrialLeg },
    mid?: MidLegEvidence,
    departureFrames?: Frame[]
  ) {
    const t = sample.timeMs;
    if (gapMs > MAX_GAP_SECONDS * 1000) {
      this.brakeRelease = null;
      this.calibrationUp = null;
    }
    if (this.phase !== 'running' && this.canCheckDeparture(sample, gapMs)) {
      if (up) {
        const horizontal = horizontalAcceleration(sample);
        const norm = horizontal
          ? Math.hypot(horizontal.x, horizontal.y, horizontal.z)
          : 0;
        const rotation = sample.rotationDegPerSecond;
        if (
          !horizontal ||
          rotation == null ||
          rotation > MAX_ROTATION_DEG_PER_SECOND ||
          norm > MAX_HORIZONTAL_ACCEL ||
          norm < DEPARTURE_ACCEL
        ) {
          this.calibrationUp = null;
        } else if (this.calibrationUp) {
          const alignment = up.reduce(
            (sum, value, i) => sum + value * (this.calibrationUp?.[i] ?? 0),
            0
          );
          if (alignment < MAX_DEPARTURE_TILT_COS) {
            this.detector = departureDetector();
            this.calibrationUp = up;
          }
        } else {
          this.calibrationUp = up;
        }
      }
      const { phase } = this.detector.step(sample);
      const axis = this.detector.departureAxis;
      if (phase === 'invalid') {
        this.resetDepartureDetector();
      } else if (
        phase === 'accelerating' &&
        departureFrames &&
        axis &&
        this.detector.departureStartMs != null &&
        rejectDeparture(
          departureFrames,
          this.detector.departureStartMs,
          axis,
          this.phase === 'stop'
        )
      ) {
        // Re-arm the ordinary guard so the same tail cannot calibrate again.
        this.resetDepartureDetector();
        this.stoppedAt = t;
      } else if (phase === 'accelerating') {
        this.brakeRelease =
          up && axis
            ? new BrakeReleaseEvidence([axis.x, axis.y, axis.z], up)
            : null;
        this.calibrationUp = null;
        this.runningSince = t;
        this.phase = 'running';
      }
    } else {
      this.calibrationUp = null;
    }
    this.aboveThresholdMs = null;
    if (p == null) return null;
    const continuous = t - this.lastScoreAt <= MAX_SCORE_GAP_MS;
    const fieldSettled = continuous && this.previousVeto && quietField;
    this.previousVeto = veto === true || (this.guardRestart && suppressScore);
    if (!continuous) {
      this.highScoreSince = null;
      this.aboveSince = null;
    }
    this.lastScoreAt = t;
    if (
      this.phase !== 'running' ||
      (p < STOP_PROBABILITY && !mid?.deferred) ||
      sustainedAccel
    ) {
      this.highScoreSince = null;
      this.aboveSince = null;
      return null;
    }
    this.highScoreSince ??= t;
    // After a vibration-confirmed stop, a lingering stop score can overlap
    // the next acceleration. Honor the magnetic veto from that departure.
    if (veto && (this.lastStopFromVibration || this.runningSince <= t - 2000)) {
      this.aboveSince = null;
      return true;
    }
    // Handling or an unconfirmed mid-leg score can also suppress a stop
    // without a magnetic observation. Preserve missing evidence in diagnostics.
    if (this.guardRestart && suppressScore) {
      this.aboveSince = null;
      return veto == null ? null : false;
    }
    // A complete quiet field window after a veto corroborates a sustained
    // motion score. Missing field or phone rotation cannot supply this evidence.
    if (resumeHighScore(mid, t - this.highScoreSince, fieldSettled))
      this.aboveSince = this.highScoreSince;
    this.aboveSince ??= t;
    this.aboveThresholdMs = t - this.aboveSince;
    if (
      t - this.aboveSince >=
      (mid?.longer ? VIBRATION_STOP_EVIDENCE_MS : 1000)
    ) {
      if (
        checkBrake &&
        !(mid?.fading && t - this.aboveSince >= VIBRATION_STOP_EVIDENCE_MS) &&
        up &&
        this.brakeRelease?.deferStop(t, up, checkBrake.frames, checkBrake.leg)
      )
        return null;
      this.confirmStop(t);
    }
    return veto == null ? null : false;
  }

  confirmBrakeRelease(
    frames: Frame[],
    t: number,
    p: number | null,
    up: number[],
    veto: boolean | null,
    leg?: StopTrialLeg,
    quietField = false,
    sustainedAccel = false,
    hold = false,
    rest: number | null = null
  ) {
    // Measure from the latest classified departure, including restarts after held stops.
    const overdue =
      leg?.distanceM == null &&
      leg?.etaSeconds != null &&
      leg.etaSeconds > 0 &&
      t - this.runningSince > leg.etaSeconds * 1000 * 1.4;
    if (
      p == null ||
      this.phase !== 'running' ||
      !this.brakeRelease?.confirms(
        frames,
        t,
        p,
        up,
        veto,
        overdue,
        quietField,
        sustainedAccel,
        rest,
        leg
      ) ||
      hold
    )
      return false;
    this.confirmStop(t);
    return true;
  }

  get pressureEligible() {
    return this.phase === 'running' && this.brakeRelease?.pressureEligible;
  }

  hasSustainedPrimaryStopScore(t: number) {
    return (
      this.phase === 'running' &&
      this.highScoreSince != null &&
      t - this.highScoreSince >= 1000
    );
  }

  get runStartMs() {
    return this.runningSince;
  }

  protected setRunning(startedAtMs: number) {
    this.lastStopFromVibration = false;
    this.phase = 'running';
    this.runningSince = startedAtMs;
    this.calibrationUp = null;
    this.brakeRelease = null;
    this.highScoreSince = null;
    this.previousVeto = false;
    this.stoppedAt = null;
    this.quietSince = null;
    this.aboveSince = null;
    this.detector = departureDetector();
  }

  confirmStop(t: number) {
    this.lastStopFromVibration = false;
    this.phase = 'stop';
    this.calibrationUp = null;
    this.brakeRelease = null;
    this.highScoreSince = null;
    this.previousVeto = false;
    if (this.guardRestart) this.stoppedAt = t;
    this.quietSince = null;
    this.aboveSince = null;
    this.detector = departureDetector();
  }

  syncStopped(t: number) {
    this.confirmStop(t);
  }
}

// The departure detector needs a sustained acceleration along one axis. When
// that impulse is missing, sustained running vibration can arm the next stop.
class GuidedStop extends ConfirmedStop {
  static guidanceState(s: GuidedStop) {
    return {
      base: ConfirmedStop.checkpoint(s),
      last: observed(s.lastScore),
      e: {
        peak: observed(s.recentPeak),
        score: { high: s.guidanceHighScoreSince, above: s.guidanceAboveSince },
        vibrating: s.runningVibrationSince,
        stable_at: s.lastStableVibrationAt,
        rest: s.restSince,
        magnetic_run: s.magneticRunSince,
        previous_veto: s.previousGuidanceVeto,
      },
      phase: s.guidancePhase,
      previous: s.lastRawPhase,
      vibration_start: s.vibrationRunningSince,
      vibration_at: s.vibrationConfirmedAt,
      observed: s.observedRun,
    };
  }
  static restoreGuidance(
    c: ReturnType<typeof GuidedStop.guidanceState>,
    s = new GuidedStop()
  ) {
    ConfirmedStop.restore(s, c.base);
    s.lastScore = c.last ?? Number.NEGATIVE_INFINITY;
    s.recentPeak = c.e.peak ?? Number.NEGATIVE_INFINITY;
    s.guidanceHighScoreSince = c.e.score.high;
    s.guidanceAboveSince = c.e.score.above;
    s.guidancePhase = c.phase;
    s.lastRawPhase = c.previous;
    s.vibrationRunningSince = c.vibration_start;
    s.vibrationConfirmedAt = c.vibration_at;
    s.observedRun = c.observed;
    s.runningVibrationSince = c.e.vibrating;
    s.lastStableVibrationAt = c.e.stable_at;
    s.restSince = c.e.rest;
    s.magneticRunSince = c.e.magnetic_run;
    s.previousGuidanceVeto = c.e.previous_veto;

    return s;
  }

  guidancePhase: StopTrialPhase = 'waiting';
  private lastRawPhase: StopTrialPhase = 'waiting';
  private runningVibrationSince: number | null = null;
  private lastStableVibrationAt: number | null = null;
  private vibrationRunningSince: number | null = null;
  private vibrationConfirmedAt: number | null = null;
  private restSince: number | null = null;
  private magneticRunSince: number | null = null;
  private recentPeak = Number.NEGATIVE_INFINITY;
  private lastScore = Number.NEGATIVE_INFINITY;
  private observedRun = false;
  private guidanceHighScoreSince: number | null = null;
  private guidanceAboveSince: number | null = null;
  private previousGuidanceVeto = false;

  constructor() {
    super(true);
  }

  override confirmedVibrationAt(t: number) {
    return this.vibrationConfirmedAt === t ? this.vibrationRunningSince : null;
  }

  protected override canCheckDeparture(sample: MotionSample, gapMs: number) {
    // Once running vibration has confirmed travel, do not let the departure
    // detector mistake braking deceleration for a new forward acceleration.
    if (this.guidancePhase === 'running') return false;
    return super.canCheckDeparture(sample, gapMs);
  }

  private clearEvidence() {
    this.runningVibrationSince = null;
    this.lastStableVibrationAt = null;
    this.restSince = null;
    this.magneticRunSince = null;
    this.recentPeak = Number.NEGATIVE_INFINITY;
    this.guidanceHighScoreSince = null;
    this.guidanceAboveSince = null;
    this.previousGuidanceVeto = false;
  }

  override syncStopped(t: number) {
    super.confirmStop(t);
    this.lastRawPhase = this.phase;
    this.guidancePhase = 'stop';
    this.vibrationConfirmedAt = null;
    this.vibrationRunningSince = null;
    this.clearEvidence();
    this.observedRun = false;
  }

  override get runStartMs() {
    const baseStartMs = super.runStartMs;
    if (this.phase === 'running' && Number.isFinite(baseStartMs)) {
      return baseStartMs;
    }
    return this.vibrationRunningSince ?? baseStartMs;
  }

  syncRunning(t: number, startedAtMs = t) {
    const startMs = Number.isFinite(startedAtMs) ? startedAtMs : t;
    this.setRunning(startMs);
    this.lastRawPhase = this.phase;
    this.guidancePhase = 'running';
    this.vibrationConfirmedAt = t;
    this.vibrationRunningSince = startMs;
    this.clearEvidence();
    this.observedRun = false;
  }

  canPressureConfirmStop(
    t: number,
    sustainedAccel: boolean,
    veto: boolean | null
  ) {
    // Only assist when an active magnetic veto suppresses stop confirmation;
    // do not bypass phone-rotation suppression or post-veto settling guards.
    return !sustainedAccel && veto === true && this.hasSustainedStop(t);
  }

  hasSustainedStop(t: number) {
    if (this.guidancePhase !== 'running') return false;
    if (this.hasSustainedPrimaryStopScore(t)) return true;
    return (
      this.guidanceHighScoreSince != null &&
      t - this.guidanceHighScoreSince >= 1000
    );
  }

  updateGuidance(
    frames: Frame[],
    t: number,
    gapMs: number,
    motion: number | null,
    rest: number | null,
    veto: boolean | null,
    quietField: boolean,
    magneticActive = false,
    sustainedAccel = false,
    rotationSuppressed = false,
    checkDwell = false,
    mid?: MidLegEvidence
  ) {
    if (gapMs > MAX_GAP_SECONDS * 1000) {
      this.clearEvidence();
      this.observedRun = false;
      this.vibrationConfirmedAt = null;
      this.vibrationRunningSince = null;
    }
    const favorsStop = motion != null && motion >= 0.5 && !sustainedAccel;
    let guidanceFieldSettled = false;
    if (motion != null) {
      const continuous = t - this.lastScore <= MAX_SCORE_GAP_MS;
      guidanceFieldSettled =
        continuous && this.previousGuidanceVeto && quietField;
      if (!continuous) this.clearEvidence();
      this.previousGuidanceVeto = veto === true || rotationSuppressed;
      this.lastScore = t;
      if (favorsStop) this.recentPeak = t;
      const magneticRun =
        veto === true && motion < 0.5 && rest != null && rest < 0.5;
      // A quiet stretch can follow a vetoed peak while the train is still
      // moving. Discard that peak only after a full window of contrary votes.
      if (this.phase === 'running' && this.observedRun && magneticRun) {
        this.magneticRunSince ??= t;
        if (t - this.magneticRunSince >= VIBRATION_STOP_EVIDENCE_MS)
          this.recentPeak = Number.NEGATIVE_INFINITY;
      } else {
        this.magneticRunSince = null;
      }
      // With no field samples, don't backdate a new vibration-only
      // departure into the streak that still confirms the stop.
      const residual =
        this.guidancePhase === 'stop' &&
        this.runningVibrationSince == null &&
        veto == null &&
        !sustainedAccel &&
        motion >= STOP_PROBABILITY;
      const directVibrating =
        (!residual && rest != null && rest <= 0.2) || magneticRun;
      const rotationBridged =
        !directVibrating &&
        rest != null &&
        motion < 0.5 &&
        rest < 0.5 &&
        magneticActive &&
        this.runningVibrationSince != null &&
        this.lastStableVibrationAt != null &&
        t - this.lastStableVibrationAt <= MAX_VIBRATION_ROTATION_BRIDGE_MS;
      // Invalidate the streak before it can be backdated into a walk.
      // Never interrupt an established run or block the acceleration detector.
      if (
        this.guidancePhase !== 'running' &&
        (directVibrating || rotationBridged) &&
        hasWalkingCadence(frames, t / 1000)
      ) {
        this.runningVibrationSince = null;
        this.lastStableVibrationAt = null;
      } else if (directVibrating) {
        this.runningVibrationSince ??= t;
        this.lastStableVibrationAt = t;
      } else if (!rotationBridged) {
        this.runningVibrationSince = null;
        this.lastStableVibrationAt = null;
      }
      this.restSince =
        rest != null && rest >= 0.7 && !sustainedAccel
          ? (this.restSince ?? t)
          : null;
    }

    const raw = this.phase;
    if (raw !== this.lastRawPhase) {
      this.guidancePhase = raw;
      this.lastRawPhase = raw;
      // A brief directional acceleration during a dwell must not reuse the
      // previous leg's vibration or stop-score peak.
      this.observedRun = false;
      this.vibrationConfirmedAt = null;
      this.vibrationRunningSince = null;
      this.clearEvidence();
      return;
    }
    if (this.guidancePhase === 'waiting' && mid?.moving) {
      this.syncRunning(t);
      return;
    }
    if (
      motion != null &&
      this.runningVibrationSince != null &&
      t - this.runningVibrationSince >= VIBRATION_CONFIRM_MS
    ) {
      if (
        this.guidancePhase === 'stop' &&
        checkDwell &&
        // A vibration restart backdates departure by the entire streak.
        // Discard it if the stop model still favors a dwell at confirmation.
        (favorsStop || isDwellVibration(frames, t / 1000))
      ) {
        this.runningVibrationSince = null;
        this.lastStableVibrationAt = null;
        return;
      }
      if (this.guidancePhase !== 'running') {
        this.vibrationConfirmedAt = t;
        this.vibrationRunningSince = this.runningVibrationSince;
        this.resetDepartureDetector();
      }
      this.observedRun = true;
      this.guidancePhase = 'running';
    }
    // During a vibration-confirmed run the base phase stays waiting/stop, so
    // ConfirmedStop.step ignores the primary stop model. Allow sustained
    // primary-model stop evidence to confirm the stop here as well.
    let primaryModelStop = false;
    if (
      motion != null &&
      this.guidancePhase === 'running' &&
      this.observedRun &&
      raw !== 'running'
    ) {
      if ((motion < STOP_PROBABILITY && !mid?.deferred) || sustainedAccel) {
        this.guidanceHighScoreSince = null;
        this.guidanceAboveSince = null;
      } else {
        this.guidanceHighScoreSince ??= t;
        if (veto || rotationSuppressed) {
          this.guidanceAboveSince = null;
        } else {
          if (
            resumeHighScore(
              mid,
              t - this.guidanceHighScoreSince,
              guidanceFieldSettled
            )
          )
            this.guidanceAboveSince = this.guidanceHighScoreSince;
          this.guidanceAboveSince ??= t;
          if (
            t - this.guidanceAboveSince >=
              (mid?.longer ? VIBRATION_STOP_EVIDENCE_MS : 1000) &&
            (raw !== 'stop' || veto == null || quietField)
          )
            primaryModelStop = true;
        }
      }
    } else if (motion != null) {
      this.guidanceHighScoreSince = null;
      this.guidanceAboveSince = null;
    }
    // A smooth section can resemble a stop. If the ordinary detector still
    // reports running, require a full quiet magnetic window as corroboration.
    // After a previously confirmed stop, an observed field must also settle
    // while the primary model still favors a stop before emitting another.
    const restConfirmedStop =
      motion != null &&
      this.guidancePhase === 'running' &&
      this.observedRun &&
      this.restSince != null &&
      t - this.restSince >= VIBRATION_STOP_EVIDENCE_MS &&
      t - this.recentPeak <= 10_000 &&
      !veto &&
      !rotationSuppressed &&
      (raw !== 'running' || quietField) &&
      (raw !== 'stop' || veto == null || (quietField && motion >= 0.5));
    if (primaryModelStop || restConfirmedStop) {
      // Always arm the post-stop restart guard and clear partial departure
      // calibration, even when the run was confirmed by vibration alone.
      this.syncStopped(t);
      this.lastStopFromVibration = true;
    }
  }
}

export class ImuStopTrial {
  static checkpoint(s: ImuStopTrial) {
    return {
      frames: s.frames.map((frame) => ({
        ...frame,
        attitude: rotationInput(frame.attitude),
        horizontal: xyz(frame.horizontal),
      })),
      mid_leg: MidLeg.checkpoint(s.midLeg),
      held_shake: s.heldShake && [s.heldShake.departureMs, s.heldShake.timeMs],
      field: {
        quiet_score_ms: s.quietScoreMs,
        samples: s.field.map((f) => [f.timeMs, f.magnitude]),
        scores: s.magneticScores.map((score) => ({
          time: score.timeMs,
          veto: score.veto,
          active: score.active,
          weak_stop: score.weakStop,
          vibrating: score.vibrating,
        })),
      },
      handling_start: s.handlingFieldStartMs,
      earlier_force: s.earlierForce && { ...s.earlierForce },
      previous: s.previous && motionInput(s.previous),
      next_score: observed(s.nextScoreSeconds) ?? 0,
      baseline: ConfirmedStop.checkpoint(s.baseline),
      magnetic: ConfirmedStop.checkpoint(s.magnetic),
      guarded: GuidedStop.guidanceState(s.guardedRestart),
      assisted: s.assisted && GuidedStop.guidanceState(s.assisted),
      committed:
        s.committedGuidance && GuidedStop.guidanceState(s.committedGuidance),
      series: s.pressureSeries ?? null,
      tunnel: {
        handling: s.handlingStop && {
          departure: s.handlingStop.departureMs,
          field_time: s.handlingStop.runningFieldMs,
          scores: s.handlingStop.scores.map((score) => ({
            time: score.timeMs,
            pressure_time: score.pressureMs,
            range: score.rangeHpa,
            short_range_settled: score.shortRangeSettled,
            short_range: score.shortRangeHpa,
            eta_seconds: score.etaSeconds,
            rotating: score.rotating,
            quiet: score.lowFieldVariation,
            horizontal: score.horizontalMean,
            stop: score.stop,
            rest: score.rest,
          })),
        },
        peak: s.tunnelPeakRangeHpa,
        stable_since: s.tunnelStableSinceMs,
        platform: s.platformRest && {
          departure: s.platformRest.departureMs,
          since: s.platformRest.sinceMs,
          pressure_since: s.platformRest.pressureSinceMs,
          last: s.platformRest.lastScoreMs,
        },
        short: s.shortPressureScore && [
          s.shortPressureScore.timeMs,
          s.shortPressureScore.departureSensorMs,
        ],
        stable_stopped: s.baroStableWhileStopped,
        variable_since: s.baroVariableSinceMs,
      },
    };
  }
  static restore(c: ReturnType<typeof ImuStopTrial.checkpoint>) {
    const s = new ImuStopTrial();
    s.frames = c.frames.map((frame) => ({
      ...frame,
      horizontal: components(frame.horizontal),
    }));
    s.midLeg = MidLeg.restore(c.mid_leg);
    s.heldShake = c.held_shake && {
      departureMs: c.held_shake[0],
      timeMs: c.held_shake[1],
    };
    s.quietScoreMs = c.field.quiet_score_ms ?? null;
    s.field = c.field.samples.map(([timeMs, magnitude]) => ({
      timeMs,
      magnitude,
    }));
    s.magneticScores = c.field.scores.map((score) => ({
      timeMs: score.time,
      veto: score.veto,
      active: score.active,
      weakStop: score.weak_stop,
      vibrating: score.vibrating,
    }));
    s.handlingFieldStartMs = c.handling_start;
    const earlier = c.earlier_force;
    s.earlierForce = earlier
      ? {
          ...earlier,
          underway: earlier.underway ?? false,
          turn: earlier.turn ?? 0,
          lateral: earlier.lateral ?? 0,
          support: earlier.support ?? null,
        }
      : null;
    s.previous = c.previous;
    s.nextScoreSeconds = c.next_score;
    ConfirmedStop.restore(s.baseline, c.baseline);
    ConfirmedStop.restore(s.magnetic, c.magnetic);
    GuidedStop.restoreGuidance(c.guarded, s.guardedRestart);
    s.assisted = c.assisted && GuidedStop.restoreGuidance(c.assisted);
    s.committedGuidance =
      c.committed && GuidedStop.restoreGuidance(c.committed);
    s.pressureSeries = c.series ?? undefined;
    const t = c.tunnel;
    s.handlingStop = t.handling && {
      departureMs: t.handling.departure,
      runningFieldMs: t.handling.field_time,
      scores: t.handling.scores.map((score) => ({
        timeMs: score.time,
        pressureMs: score.pressure_time,
        rangeHpa: score.range,
        shortRangeSettled: score.short_range_settled,
        shortRangeHpa: score.short_range ?? null,
        etaSeconds: score.eta_seconds,
        rotating: score.rotating,
        lowFieldVariation: score.quiet,
        horizontalMean: score.horizontal,
        stop: score.stop,
        rest: score.rest,
      })),
    };
    s.tunnelPeakRangeHpa = t.peak;
    s.tunnelStableSinceMs = t.stable_since;
    s.platformRest = t.platform && {
      departureMs: t.platform.departure,
      sinceMs: t.platform.since,
      pressureSinceMs: t.platform.pressure_since,
      lastScoreMs: t.platform.last,
    };
    s.shortPressureScore = t.short && {
      timeMs: t.short[0],
      departureSensorMs: t.short[1],
    };
    s.baroStableWhileStopped = t.stable_stopped;
    s.baroVariableSinceMs = t.variable_since;
    return s;
  }

  guidanceLeg?: StopTrialLeg;
  private recentField(t: number) {
    const field = this.field.filter(
      (f) => f.timeMs >= t - 2000 && f.timeMs <= t
    );
    return field.length >= 4 &&
      t - field[field.length - 1].timeMs <= 500 &&
      field.every(
        (f, i) => f.timeMs - (i ? field[i - 1].timeMs : t - 2000) <= 500
      )
      ? field
      : null;
  }

  private midLeg: MidLeg | null = null;
  private heldShake: { departureMs: number; timeMs: number } | null = null;
  private frames: Frame[] = [];
  private field: Field[] = [];
  private previous: MotionSample | null = null;
  private nextScoreSeconds = Number.NEGATIVE_INFINITY;
  private baseline = new ConfirmedStop();
  private magnetic = new ConfirmedStop();
  private readonly guardedRestart = new GuidedStop();
  // Both trajectories share state until pressure first changes a decision.
  private assisted: GuidedStop | null = null;
  // Guidance may have advanced to a station that the reference never detected.
  // Retain that accepted trajectory as the fallback for subsequent live legs.
  private committedGuidance: GuidedStop | null = null;
  private pressureSeries?: number;
  private tunnelPeakRangeHpa = 0;
  private tunnelStableSinceMs: number | null = null;
  private magneticScores: {
    timeMs: number;
    veto: boolean | null;
    active: boolean;
    weakStop: boolean;
    vibrating: boolean;
  }[] = [];

  private quietScoreMs: number | null = null;

  // The field can settle briefly between two consecutive stop votes.
  // Inspect the same two-second window at their midpoint without changing
  // the magnetic veto used by the other detectors.
  private observeQuietScore(t: number, p: number | null, field: number | null) {
    if (p == null || field == null || field > ROTATION_FIELD_CUTOFF) {
      this.quietScoreMs = null;
      return;
    }
    const previous = this.magneticScores.at(-1);
    if (!previous || t - previous.timeMs > MAX_SCORE_GAP_MS)
      this.quietScoreMs = null;
    if (p < 0.5) return;
    if (field <= FIELD_CUTOFF) {
      this.quietScoreMs = t;
    } else if (
      previous?.veto &&
      !previous.weakStop &&
      t - previous.timeMs <= MAX_SCORE_GAP_MS
    ) {
      const midpoint = (previous.timeMs + t) / 2;
      const samples = this.recentField(midpoint);
      if (samples && sd(samples.map((f) => f.magnitude)) <= FIELD_CUTOFF)
        this.quietScoreMs = midpoint;
    }
  }

  private shouldHoldPressureStop(t: number) {
    const scores = this.magneticScores;
    const last = scores.at(-1);
    if (
      !last ||
      t - last.timeMs > MAGNETIC_VETO_MAX_GAP_MS ||
      t - scores[0].timeMs <
        MAGNETIC_VETO_WINDOW_MS - MAGNETIC_VETO_MAX_GAP_MS ||
      scores.some(
        (s, i) =>
          s.veto == null ||
          (i > 0 && s.timeMs - scores[i - 1].timeMs > MAGNETIC_VETO_MAX_GAP_MS)
      )
    )
      return false;
    if (scores.every((s) => s.veto)) return last.weakStop;

    // A short quiet spell can interrupt the veto at speed. Bridge only
    // weak stop votes, leaving rotation in the last field window to the
    // handling check below. Never carry evidence across departures.
    const leg = this.guidanceLeg;
    const departure = eligibleDepartureSensorMs(leg, t);
    if (
      departure != null &&
      leg?.etaSeconds != null &&
      scores[0].timeMs >= departure &&
      scores.some((s) => !s.active)
    ) {
      const recent = t - featureWindowsSeconds[0][0] * 1000;
      let vetoes = 0;
      let recentVeto = false;
      for (const score of scores) {
        if (score.veto) {
          vetoes++;
          if (score.timeMs >= recent) recentVeto = true;
        } else if (
          !score.weakStop ||
          (score.active && score.timeMs >= recent)
        ) {
          recentVeto = false;
          break;
        }
      }
      if (recentVeto && vetoes > scores.length / 2) {
        if ((t - departure) / 1000 < leg.etaSeconds) return true;
        if (vetoes === scores.length - 1 && last.weakStop) return true;
      }
    }

    // A turn or an isolated quiet reading can interrupt the veto. Before
    // ETA, require recent running evidence on this leg and no pair of
    // quiet readings in the continuous magnetic history.
    const candidate = this.handlingStop;
    return (
      candidate != null &&
      t - candidate.runningFieldMs <= BRAKE_MEMORY_MS &&
      leg?.etaSeconds != null &&
      departure === candidate.departureMs &&
      (t - candidate.departureMs) / 1000 < leg.etaSeconds &&
      last.vibrating &&
      scores.at(-2)?.vibrating === true &&
      scores.every((s, i) => i === 0 || s.active || scores[i - 1].active)
    );
  }

  // A platform pressure drift can outlast the brief entry into STABLE.
  // Require a full rest window in both streams, so repeated motion scores
  // against one pressure reading cannot confirm a stop.
  private platformRest: {
    departureMs: number;
    sinceMs: number;
    pressureSinceMs: number;
    lastScoreMs: number;
  } | null = null;

  private confirmPlatformRest(t: number, range: number, sampleMs: number) {
    const leg = this.guidanceLeg;
    const departureMs = eligibleDepartureSensorMs(leg, t);
    if (
      departureMs == null ||
      leg?.etaSeconds == null ||
      t - departureMs < leg.etaSeconds * 1000 ||
      !hasSettledHorizontalAcceleration(this.frames, t / 1000)
    ) {
      this.platformRest = null;
      return false;
    }

    const prior = this.platformRest;
    if (
      !prior ||
      prior.departureMs !== departureMs ||
      t - prior.lastScoreMs > MAX_SCORE_GAP_MS
    ) {
      this.platformRest =
        range <= TUNNEL_STOP_STABLE_HPA
          ? {
              departureMs,
              sinceMs: t,
              pressureSinceMs: sampleMs,
              lastScoreMs: t,
            }
          : null;
      return false;
    }
    prior.lastScoreMs = t;
    return (
      t - prior.sinceMs >= REST_WINDOW_MS &&
      sampleMs - prior.pressureSinceMs >= REST_WINDOW_MS
    );
  }

  private shortPressureScore: {
    timeMs: number;
    departureSensorMs: number;
  } | null = null;
  private handlingFieldStartMs: number | null = null;
  private earlierForce: EarlierForce | null = null;
  private handlingStop: {
    departureMs: number;
    runningFieldMs: number;
    scores: HandlingScore[];
  } | null = null;
  private baroStableWhileStopped = false;
  private baroVariableSinceMs: number | null = null;

  private priorDrive(departureMs: number) {
    const history = this.earlierForce;
    return history?.departure === departureMs &&
      !history.braking &&
      this.frames[0].seconds - history.last <= 0.25
      ? history.drive
      : null;
  }

  // Flat pressure alone is not evidence of a stop. Require a calibrated
  // brake and a separate quiet interval entirely after the expected arrival.
  private confirmsStopAfterTurn(
    t: number,
    pressureMs: number,
    departure: number
  ) {
    const eta = this.guidanceLeg?.etaSeconds;
    if (
      eta == null ||
      !Number.isFinite(eta) ||
      eta <= 0 ||
      Math.min(pressureMs, t - POST_TURN_REST_MS) - departure < eta * 1000 ||
      t - this.liveDetector.runStartMs < BRAKE_MEMORY_MS ||
      this.quietScoreMs == null ||
      t - this.quietScoreMs > POST_TURN_REST_MS
    )
      return false;
    const priorForce = this.priorDrive(departure);
    return (
      priorForce != null &&
      hasLowVibration(this.frames) &&
      hasProjectedRelease(this.frames, t / 1000, {
        priorForce,
        afterTurn: true,
      })
    );
  }

  // Rotation disables the ordinary magnetic veto. Only consider a stop
  // after the stronger field that suppresses stops even during rotation.
  private confirmsStopDuringHandling(
    t: number,
    magneticSd: number,
    rotating: boolean,
    recent: Frame[] | null,
    stop: number,
    rest: number | null,
    pressure: BarometerEvidence,
    pressureWindow: TrialPressure | null | undefined
  ) {
    const evidence = this.handlingStop;
    if (!evidence && magneticSd <= ROTATION_FIELD_CUTOFF) return false;
    const etaSeconds = this.guidanceLeg?.etaSeconds;
    const departureMs = eligibleDepartureSensorMs(this.guidanceLeg, t);
    if (
      etaSeconds == null ||
      departureMs == null ||
      t - departureMs < BRAKE_MEMORY_MS ||
      t - this.liveDetector.runStartMs < BRAKE_MEMORY_MS
    ) {
      this.handlingStop = null;
      return false;
    }
    if (magneticSd > ROTATION_FIELD_CUTOFF) {
      if (evidence?.departureMs === departureMs) {
        evidence.runningFieldMs = t;
        evidence.scores.length = 0;
      } else {
        this.handlingStop = { departureMs, runningFieldMs: t, scores: [] };
      }
      return false;
    }
    if (
      evidence?.departureMs !== departureMs ||
      t - evidence.runningFieldMs > BRAKE_MEMORY_MS
    ) {
      this.handlingStop = null;
      return false;
    }

    // As in GuidedStop.updateGuidance, a direct vibration score breaks
    // the streak even if the other scores would bring the average up.
    const { scores } = evidence;
    if (
      !recent ||
      rest == null ||
      rest <= 0.2 ||
      pressure.sampleSensorMs == null ||
      pressure.rangeHpa == null ||
      pressure.rangeHpa >= TUNNEL_PRESSURE_WAVE_HPA
    ) {
      scores.length = 0;
      return false;
    }
    const previous = scores.at(-1);
    // A route refresh can change the ETA without changing the departure.
    // Rebuild the two-second window against one timetable.
    if (
      previous &&
      (t - previous.timeMs > MAX_SCORE_GAP_MS ||
        previous.etaSeconds !== etaSeconds)
    )
      scores.length = 0;
    const shortRangeHpa = pressureWindow?.lastDeliveredRangeHpa(t) ?? null;
    scores.push({
      timeMs: t,
      pressureMs: pressure.sampleSensorMs,
      rangeHpa: pressure.rangeHpa,
      etaSeconds,
      shortRangeSettled:
        shortRangeHpa != null && shortRangeHpa <= TUNNEL_STOP_RANGE_HPA,
      shortRangeHpa,
      rotating,
      lowFieldVariation: magneticSd <= FIELD_CUTOFF,
      horizontalMean: Math.hypot(...meanHorizontal(recent)),
      stop,
      rest,
    });
    while (scores.length > 1 && t - scores[1].timeMs >= BRAKE_WINDOW_MS)
      scores.shift();
    // Keep the full 12 s release clear of the strong running field.
    const canProjectRelease =
      t - evidence.runningFieldMs >= BRAKE_MEMORY_MS / 2;
    return (
      corroboratesHandlingStop(
        scores,
        departureMs,
        this.frames,
        canProjectRelease ? this.priorDrive(departureMs) : null
      ) && hasSettledHorizontalAcceleration(this.frames, t / 1000)
    );
  }

  private get liveDetector() {
    return this.assisted ?? this.committedGuidance ?? this.guardedRestart;
  }

  private resetPressureCandidates() {
    this.tunnelStableSinceMs = null;
    this.platformRest = null;
    this.shortPressureScore = null;
    this.handlingStop = null;
  }

  private resetTunnelBarometerState(peakRangeHpa = 0) {
    this.tunnelPeakRangeHpa = peakRangeHpa;
    this.resetPressureCandidates();
    this.baroStableWhileStopped = false;
    this.baroVariableSinceMs = null;
  }

  // Only the live guidance starts from GPS. Reference classifiers observe
  // motion alone, and braking evidence still requires a calibrated axis.
  startFromMovingFix(t: number) {
    if (this.previous == null && this.guardedRestart.phase === 'waiting') {
      this.guardedRestart.startFromMovingFix(t);
    } else if (
      this.previous?.timeMs === t &&
      this.liveDetector.guidancePhase === 'stop'
    ) {
      // Keep the sensor window, but discard evidence for the contradicted stop.
      this.earlierForce = null;
      this.guardedRestart.syncRunning(t);
      this.committedGuidance?.syncRunning(t);
      this.assisted?.syncRunning(t);
      this.resetTunnelBarometerState();
    } else {
      return false;
    }
    return true;
  }

  markArrivalApplied(comparison?: { observedMs: number; acceptedMs: number }) {
    if (comparison) {
      const { observedMs, acceptedMs } = comparison;
      // When a later fix confirms the motion stop, the motion detector has
      // already observed the dwell and possibly part of the next departure.
      // Keep it as the live detector instead of restarting its calibration.
      if (
        observedMs < acceptedMs &&
        this.guardedRestart.guidancePhase === 'stop'
      ) {
        this.assisted = null;
        this.committedGuidance = null;
        this.resetTunnelBarometerState();
        return;
      }
      // Synchronize an immediate or externally supplied stop at the current
      // sample without charging the time spent waiting for its fix again.
      this.syncStopped(acceptedMs);
      if (observedMs < acceptedMs) {
        this.guardedRestart.accountForHeldStop(observedMs);
        if (this.liveDetector !== this.guardedRestart)
          this.liveDetector.accountForHeldStop(observedMs);
      }
    }
    if (this.assisted?.guidancePhase === 'stop') {
      this.committedGuidance = this.assisted;
      this.assisted = null;
    }
  }

  syncStopped(t: number) {
    this.earlierForce = null;
    this.guardedRestart.syncStopped(t);
    this.committedGuidance?.syncStopped(t);
    this.assisted?.syncStopped(t);
    this.resetTunnelBarometerState();
  }

  constructor(
    private readonly diagnose?: (entry: StopScoreDiagnostic) => void
  ) {}

  get lastMotionTimeMs() {
    return this.previous?.timeMs ?? null;
  }

  private resetHandlingMotion() {
    this.handlingStop = null;
    this.quietScoreMs = null;
    this.earlierForce = null;
    this.heldShake = null;
    this.handlingFieldStartMs = null;
  }

  // Partial callbacks filtered before step must break the handling evidence
  // without advancing the motion clock or restarting the 24 s model window.
  // Android can resend an old acceleration event as other sensors update.
  noteIncompleteMotion(timeMs: number | null) {
    if (!this.previous || (timeMs != null && timeMs <= this.previous.timeMs))
      return;
    this.midLeg?.notePartial(timeMs, this.handlingFieldStartMs != null);
    this.resetHandlingMotion();
  }

  // A restart is backdated to the start of acceleration, continuous vibration
  // or the first variable pressure sample. Allow one more sample to confirm it.
  get restartLookbackMs() {
    return Math.max(
      (DEPARTURE_SECONDS + MAX_GAP_SECONDS) * 1000,
      VIBRATION_CONFIRM_MS + MAX_SCORE_GAP_MS,
      this.previous && this.baroVariableSinceMs != null
        ? this.previous.timeMs -
            this.baroVariableSinceMs +
            MAX_GAP_SECONDS * 1000
        : 0
    );
  }

  addField(timeMs: number, magnitude: number) {
    if (
      !Number.isFinite(timeMs) ||
      !Number.isFinite(magnitude) ||
      timeMs <= (this.field.at(-1)?.timeMs ?? Number.NEGATIVE_INFINITY)
    )
      return false;
    this.field.push({ timeMs, magnitude });
    while (this.field.length && this.field[0].timeMs < timeMs - 3000)
      this.field.shift();
    return true;
  }

  step(
    sample: MotionSample,
    useMagneticGuidance = false,
    diagnose = this.diagnose,
    pressureWindow?: TrialPressure | null
  ): StopTrialObservation | null {
    const t = sample.timeMs;
    if (!Number.isFinite(t) || (this.previous && t <= this.previous.timeMs))
      return null;
    pressureWindow?.observeClock(t);
    const a = sample.acceleration;
    const total = sample.accelerationIncludingGravity;
    const rotation = sample.rotationDegPerSecond;
    const gravity = a && [total.x - a.x, total.y - a.y, total.z - a.z];
    const norm = gravity && Math.hypot(...gravity);
    if (
      !a ||
      !gravity ||
      !norm ||
      rotation == null ||
      ![norm, rotation, a.x, a.y, a.z].every(Number.isFinite)
    ) {
      this.frames = [];
      this.magneticScores.length = 0;
      this.resetPressureCandidates();
      this.resetHandlingMotion();
      if (this.previous) {
        this.guidanceLeg?.onInvalidMotion?.();
        diagnose?.({ kind: 'window', sensorMs: t, reason: 'invalid' });
      }
      this.previous = null;
      this.nextScoreSeconds = Number.NEGATIVE_INFINITY;
      return null;
    }
    // Use the training clock's units for feature window boundaries. Converting
    // both sides to milliseconds first can include a different boundary sample.
    const seconds = t / 1000;
    const gapMs = this.previous
      ? t - this.previous.timeMs
      : Number.POSITIVE_INFINITY;
    if (gapMs > MAX_GAP_SECONDS * 1000) {
      // Restart the model window without resetting the confirmed travel phase.
      this.frames = [];
      this.magneticScores.length = 0;
      this.resetPressureCandidates();
      this.resetHandlingMotion();
      diagnose?.({
        kind: 'window',
        sensorMs: t,
        reason: this.previous ? 'gap' : 'start',
      });
      this.nextScoreSeconds = seconds + 24;
    }
    const up = gravity.map((v) => v / norm);
    const vertical = a.x * up[0] + a.y * up[1] + a.z * up[2];
    const horizontal = [a.x, a.y, a.z].map((v, i) => v - vertical * up[i]);
    const last = (this.frames.length && this.previous?.acceleration) || a;
    const change = Math.hypot(a.x - last.x, a.y - last.y, a.z - last.z);
    this.frames.push({
      // Android reports the latest independent orientation and motion events.
      attitude:
        sample.rotation?.timestamp != null &&
        Math.abs(sample.rotation.timestamp - seconds) <= MAX_GAP_SECONDS
          ? sample.rotation
          : undefined,
      seconds,
      horizontal,
      vertical,
      signals: [
        Math.hypot(...horizontal),
        Math.abs(vertical),
        rotation,
        change,
      ],
    });
    this.previous = sample;
    this.handlingFieldStartMs ??= t;
    const departure =
      useMagneticGuidance &&
      pressureWindow &&
      this.liveDetector.guidancePhase === 'running' &&
      t - this.handlingFieldStartMs >= BRAKE_MEMORY_MS
        ? this.guidanceLeg?.getDepartureSensorMs?.()
        : null;
    if (departure == null || this.earlierForce?.departure !== departure)
      this.earlierForce = null;
    while (this.frames.length && this.frames[0].seconds < seconds - 24) {
      const oldest = this.frames.shift();
      if (
        oldest &&
        departure != null &&
        oldest.seconds >= this.handlingFieldStartMs / 1000
      )
        this.earlierForce = observeEarlierForce(
          this.earlierForce,
          oldest,
          departure,
          this.liveDetector.runStartMs
        );
    }

    let p: number | null = null;
    let magneticSd: number | null = null;
    let handlingMagneticSd: number | null = null;
    let stableRotation = true;
    let strongHandling = false;
    let handlingFrames: Frame[] | null = null;
    let veto = false;
    let quietField = false;
    const midLegStart = this.guidanceLeg?.getMidLegStartMs?.();
    const scoreDue = seconds >= this.nextScoreSeconds;
    if (scoreDue) {
      this.nextScoreSeconds = seconds + 0.45;
      p = probability(this.frames, seconds);
      const recent = this.frames.filter((row) => row.seconds >= seconds - 2);
      stableRotation =
        recent.length >= 8 &&
        quantile(
          recent.map((row) => row.signals[2]),
          0.9
        ) <= MAX_ROTATION_DEG_PER_SECOND;
      // Shaking can alternate direction and cancel in the acceleration
      // vector. Compare RMS with the handling limit over the rotation window.
      if (
        (this.handlingStop ||
          ((this.assisted || this.guidanceLeg) && !stableRotation)) &&
        recent.length >= 8
      ) {
        const shaking =
          recent.reduce((sum, row) => sum + row.signals[0] ** 2, 0) >
          recent.length * MAX_HORIZONTAL_ACCEL ** 2;
        strongHandling = !stableRotation && shaking;
        if (!shaking) handlingFrames = recent;
      }
      const field = this.recentField(t);
      if (field) {
        magneticSd = sd(field.map((f) => f.magnitude));
        // The ordinary veto still needs the full magnetic window. Only the
        // handling path must wait until it contains no pre-interruption data.
        if (field[0].timeMs >= this.handlingFieldStartMs)
          handlingMagneticSd = magneticSd;
        veto = stableRotation && magneticSd > FIELD_CUTOFF;
        quietField = stableRotation && magneticSd <= FIELD_CUTOFF;
      }
      this.observeQuietScore(
        t,
        p,
        departure != null && stableRotation ? handlingMagneticSd : null
      );
    }
    const baseline = this.baseline.phase;
    const magnetic = this.magnetic.phase;
    const previousAssisted = this.liveDetector.guidancePhase;
    const priorRunStartMs = this.liveDetector.runStartMs;
    const resumedUnassisted =
      this.assisted != null && pressureWindow === undefined;
    if (resumedUnassisted) this.assisted = null;
    const guardedRestart = this.guardedRestart.guidancePhase;
    this.baseline.step(sample, p, false, gapMs);
    this.magnetic.step(sample, p, veto, gapMs);
    const fieldVeto = useMagneticGuidance && magneticSd != null ? veto : null;
    const magneticActive =
      useMagneticGuidance && magneticSd != null && magneticSd > FIELD_CUTOFF;
    const rotationMagneticSuppressed =
      useMagneticGuidance &&
      magneticSd != null &&
      magneticSd > ROTATION_FIELD_CUTOFF &&
      fieldVeto === false;
    if (this.pressureSeries !== pressureWindow?.seriesId) {
      this.resetTunnelBarometerState();
      this.pressureSeries = pressureWindow?.seriesId;
    }
    const baroEvidence = pressureWindow
      ? pressureWindow.evidence(t)
      : undefined;
    const belowDepartureWave =
      baroEvidence?.rangeHpa != null &&
      (baroEvidence.status === 'STABLE' ||
        baroEvidence.status === 'VARIABLE') &&
      baroEvidence.rangeHpa < TUNNEL_DEPARTURE_WAVE_HPA;
    const baroTunnelRunning =
      baroEvidence?.status === 'VARIABLE' &&
      baroEvidence.rangeHpa != null &&
      (baroEvidence.rangeHpa >= TUNNEL_DEPARTURE_WAVE_HPA ||
        this.tunnelPeakRangeHpa >= TUNNEL_PRESSURE_WAVE_HPA);
    const assistedRotationSuppressed =
      rotationMagneticSuppressed ||
      (strongHandling && baroEvidence?.status === 'VARIABLE') ||
      (p != null && baroTunnelRunning && !stableRotation);
    const sustainedAccel =
      p != null && hasSustainedHorizontalAcceleration(this.frames, seconds);
    const rest = p == null ? null : restScore(this.frames);
    const checkBrake =
      this.guidanceLeg &&
      p != null &&
      p >= STOP_PROBABILITY &&
      fieldVeto == null &&
      stableRotation &&
      rest != null &&
      rest < 0.5
        ? { frames: this.frames, leg: this.guidanceLeg }
        : undefined;
    if (midLegStart == null) this.midLeg = null;
    else if (this.midLeg?.start !== midLegStart)
      this.midLeg = new MidLeg(midLegStart);
    const midLeg = this.midLeg?.observe(this.frames, t, this.guidanceLeg, {
      previous: previousAssisted,
      p,
      rest,
      due: scoreDue,
      shaking: strongHandling,
      completeMs: t - this.handlingFieldStartMs,
      gapMs,
      sustained: sustainedAccel,
      veto: fieldVeto,
      magneticActive,
      movingField: () => {
        const field = useMagneticGuidance ? this.recentField(t) : null;
        return (
          baroTunnelRunning ||
          (field != null && sd(field.map((f) => f.magnitude)) > FIELD_CUTOFF)
        );
      },
    });
    // Ordinary legs keep the 60% requirement. Strong handling without
    // a magnetic observation can itself resemble a stop.
    const eligible =
      midLegStart == null &&
      previousAssisted === 'running' &&
      fieldVeto == null &&
      !baroTunnelRunning &&
      p != null
        ? eligibleDepartureSensorMs(this.guidanceLeg, t)
        : null;
    const holdScore = !!midLeg?.hold || (strongHandling && eligible != null);
    const guardedMagneticVeto = this.guardedRestart.step(
      sample,
      p,
      fieldVeto,
      gapMs,
      up,
      useMagneticGuidance && quietField,
      sustainedAccel,
      rotationMagneticSuppressed || holdScore,
      checkBrake,
      midLeg,
      this.frames
    );
    const brakeReleaseConfirmed = this.guardedRestart.confirmBrakeRelease(
      this.frames,
      t,
      p,
      up,
      fieldVeto,
      this.guidanceLeg,
      useMagneticGuidance && quietField,
      sustainedAccel,
      holdScore,
      rest
    );
    for (const detector of [this.committedGuidance, this.assisted]) {
      if (!detector) continue;
      detector.step(
        sample,
        p,
        fieldVeto,
        gapMs,
        up,
        useMagneticGuidance && quietField,
        sustainedAccel,
        holdScore ||
          (detector === this.assisted
            ? assistedRotationSuppressed
            : rotationMagneticSuppressed),
        checkBrake,
        midLeg,
        this.frames
      );
      detector.confirmBrakeRelease(
        this.frames,
        t,
        p,
        up,
        fieldVeto,
        this.guidanceLeg,
        useMagneticGuidance && quietField,
        sustainedAccel,
        holdScore,
        rest
      );
    }
    for (const detector of [
      this.guardedRestart,
      this.committedGuidance,
      this.assisted,
    ]) {
      detector?.updateGuidance(
        this.frames,
        t,
        gapMs,
        p,
        rest,
        fieldVeto,
        useMagneticGuidance && quietField,
        magneticActive,
        sustainedAccel,
        holdScore ||
          (detector === this.assisted
            ? assistedRotationSuppressed
            : rotationMagneticSuppressed),
        detector !== this.guardedRestart &&
          useMagneticGuidance &&
          magneticSd != null &&
          belowDepartureWave,
        midLeg
      );
    }
    const midLegRebound = !!midLeg?.rebound;
    const scoredStop =
      midLeg?.corroborated && this.liveDetector.guidancePhase === 'stop';
    // A suppressed score must pass the usual streak check. Only a
    // subsequent independent brake release can recover it in the same run.
    let release = midLegRebound;
    if (p != null) {
      if (
        this.heldShake &&
        (this.heldShake.departureMs !== eligible ||
          t - this.heldShake.timeMs > BRAKE_MEMORY_MS)
      )
        this.heldShake = null;
      if (
        eligible != null &&
        strongHandling &&
        this.liveDetector.hasSustainedStop(t)
      ) {
        this.heldShake = { departureMs: eligible, timeMs: t };
      } else if (
        this.heldShake &&
        !strongHandling &&
        t - this.handlingFieldStartMs >= BRAKE_MEMORY_MS &&
        midLegBrake(this.frames, seconds, p, false, false) === 'rebound'
      ) {
        release = true;
        this.heldShake = null;
      }
    }
    const confirmedRelease = release && !baroTunnelRunning;
    if (release && (!this.assisted || confirmedRelease))
      this.liveDetector.syncStopped(t);
    // Keep the unassisted result independent of pressure. The live
    // trajectory stays running during a tunnel wave.
    if (
      this.assisted == null &&
      previousAssisted === 'running' &&
      this.liveDetector.guidancePhase === 'stop' &&
      p != null &&
      baroTunnelRunning &&
      (!stableRotation || midLegRebound)
    ) {
      this.assisted = new GuidedStop();
      this.assisted.syncRunning(t, priorRunStartMs);
    }
    const candidatePressure =
      p != null &&
      (this.liveDetector.pressureEligible ||
        this.liveDetector.canPressureConfirmStop(t, sustainedAccel, fieldVeto))
        ? baroEvidence
        : undefined;
    let tunnelStopConfirmed = false;
    let tunnelStop: StopTrialObservation['tunnelStop'];
    let tunnelDepartureConfirmed = false;
    let tunnelDepartureStartMs: number | null = null;
    if (
      !baroEvidence ||
      baroEvidence.status === 'MISSING' ||
      baroEvidence.status === 'STALE' ||
      baroEvidence.status === 'WARMING'
    ) {
      // A motion gap can interrupt lag compensation without breaking the
      // pressure series. Only the past wave survives, never stability time.
      this.resetTunnelBarometerState(
        baroEvidence?.status === 'STALE' &&
          this.liveDetector.guidancePhase === 'running'
          ? this.tunnelPeakRangeHpa
          : 0
      );
    } else if (this.liveDetector.guidancePhase === 'running') {
      this.baroStableWhileStopped = false;
      this.baroVariableSinceMs = null;
      if (baroEvidence.status === 'VARIABLE' && baroEvidence.rangeHpa != null) {
        this.tunnelPeakRangeHpa = Math.max(
          this.tunnelPeakRangeHpa,
          baroEvidence.rangeHpa
        );
      }
      const observedTunnelWave =
        this.tunnelPeakRangeHpa >= TUNNEL_PRESSURE_WAVE_HPA;
      const stableRange =
        baroEvidence.status === 'STABLE' ? baroEvidence.rangeHpa : null;
      this.tunnelStableSinceMs =
        observedTunnelWave &&
        stableRange != null &&
        stableRange <= TUNNEL_STOP_STABLE_HPA
          ? (this.tunnelStableSinceMs ?? t)
          : null;
      const settled =
        stableRange != null && stableRange <= TUNNEL_STOP_RANGE_HPA;
      if (
        !observedTunnelWave &&
        settled &&
        p != null &&
        departure != null &&
        baroEvidence.sampleSensorMs != null &&
        this.confirmsStopAfterTurn(t, baroEvidence.sampleSensorMs, departure)
      )
        tunnelStopConfirmed = true;
      const stableLongEnough =
        settled &&
        this.tunnelStableSinceMs != null &&
        t - this.tunnelStableSinceMs >= TUNNEL_STOP_STABLE_MS &&
        !(useMagneticGuidance && this.shouldHoldPressureStop(t));
      const departureSensorMs =
        observedTunnelWave &&
        p != null &&
        p >= STOP_PROBABILITY &&
        useMagneticGuidance &&
        quietField
          ? eligibleDepartureSensorMs(this.guidanceLeg, t)
          : null;
      const corroboratedStop =
        departureSensorMs != null &&
        (settled ||
          (pressureWindow?.recentRangeHpa(t) ?? Number.POSITIVE_INFINITY) <=
            TUNNEL_STOP_RANGE_HPA);
      const priorShortScore = this.shortPressureScore;
      // Replace the candidate on model ticks, including unscorable ones.
      if (scoreDue || !useMagneticGuidance) this.shortPressureScore = null;
      if (
        (stableLongEnough || corroboratedStop) &&
        assessSustainedHorizontalAcceleration(this.frames, seconds) === false
      ) {
        if (settled) {
          tunnelStopConfirmed = true;
          if (!corroboratedStop && candidatePressure?.status !== 'STABLE')
            tunnelStop = 'pressureOnly';
        } else if (departureSensorMs != null) {
          // A brief quiet patch in the tunnel can pass the short pressure
          // window once. Require agreement on consecutive scores of this leg.
          tunnelStopConfirmed =
            priorShortScore?.departureSensorMs === departureSensorMs &&
            t - priorShortScore.timeMs <= MAX_SCORE_GAP_MS;
          if (!tunnelStopConfirmed)
            this.shortPressureScore = { timeMs: t, departureSensorMs };
        }
      }
      if (!useMagneticGuidance || stableRange == null || !observedTunnelWave) {
        this.platformRest = null;
      } else if (scoreDue && !tunnelStopConfirmed) {
        if (
          p != null &&
          p >= 0.5 &&
          quietField &&
          baroEvidence.sampleSensorMs != null
        ) {
          tunnelStopConfirmed = this.confirmPlatformRest(
            t,
            stableRange,
            baroEvidence.sampleSensorMs
          );
        } else {
          this.platformRest = null;
        }
      }
      // Keep the pressure-only timer and magnetic veto intact. A fading
      // reversal requires a complete run window and a quiet magnetic field.
      if (
        !tunnelStopConfirmed &&
        observedTunnelWave &&
        p != null &&
        p < 0.5 &&
        useMagneticGuidance &&
        quietField &&
        belowDepartureWave &&
        t - this.liveDetector.runStartMs >= BRAKE_MEMORY_MS &&
        (!this.guidanceLeg ||
          (eligibleDepartureSensorMs(this.guidanceLeg, t) ??
            Number.POSITIVE_INFINITY) <=
            t - BRAKE_MEMORY_MS) &&
        (hasFadingRebound(this.frames, seconds) ||
          hasSettledRebound(this.frames, seconds))
      )
        tunnelStopConfirmed = true;
      if (
        !tunnelStopConfirmed &&
        observedTunnelWave &&
        useMagneticGuidance &&
        p != null &&
        handlingMagneticSd != null
      ) {
        tunnelStopConfirmed = this.confirmsStopDuringHandling(
          t,
          handlingMagneticSd,
          !stableRotation,
          sustainedAccel ? null : handlingFrames,
          p,
          rest,
          baroEvidence,
          pressureWindow
        );
      } else if (scoreDue || !useMagneticGuidance) {
        this.handlingStop = null;
      }
      // A field disturbed by handling is not quiet evidence. Require a
      // separate, pose-corrected reversal wholly within this uninterrupted run.
      if (
        !tunnelStopConfirmed &&
        observedTunnelWave &&
        useMagneticGuidance &&
        p != null &&
        handlingMagneticSd != null &&
        ((!stableRotation &&
          handlingMagneticSd > FIELD_CUTOFF &&
          handlingMagneticSd <= ROTATION_FIELD_CUTOFF) ||
          (quietField && p >= 0.5 && belowDepartureWave)) &&
        baroEvidence.rangeHpa != null &&
        baroEvidence.rangeHpa < TUNNEL_PRESSURE_WAVE_HPA &&
        t - this.handlingFieldStartMs >= BRAKE_MEMORY_MS &&
        t - this.liveDetector.runStartMs >= BRAKE_MEMORY_MS
      ) {
        // A signal stop before the arrival window cannot become eligible
        // simply by spending the next twelve seconds at rest.
        const departure = eligibleDepartureSensorMs(
          this.guidanceLeg,
          t - BRAKE_MEMORY_MS / 2
        );
        if (departure != null && t - departure >= BRAKE_MEMORY_MS) {
          // A short delivered pressure history can only corroborate the
          // motion after the full ETA. Never use it to advance an early stop.
          const pressureSettled =
            (!quietField && belowDepartureWave) ||
            ((t - departure) / 1000 >=
              (this.guidanceLeg?.etaSeconds ?? Number.POSITIVE_INFINITY) &&
              (pressureWindow?.lastDeliveredRangeHpa(t) ??
                Number.POSITIVE_INFINITY) <= TUNNEL_STOP_RANGE_HPA);
          tunnelStopConfirmed =
            pressureSettled &&
            hasProjectedRelease(
              this.frames,
              seconds,
              quietField ? 'quietRebound' : 'turningRebound'
            );
          if (tunnelStopConfirmed && p >= STOP_PROBABILITY)
            tunnelStop = 'scoredRebound';
        }
      }
      if (tunnelStopConfirmed) {
        this.tunnelPeakRangeHpa = 0;
        this.resetPressureCandidates();
      }
    } else {
      this.tunnelPeakRangeHpa = 0;
      this.resetPressureCandidates();
      if (baroEvidence.status === 'STABLE') {
        this.baroStableWhileStopped = true;
        this.baroVariableSinceMs = null;
      } else if (
        baroEvidence.status === 'VARIABLE' &&
        baroEvidence.rangeHpa != null &&
        this.baroStableWhileStopped
      ) {
        this.baroVariableSinceMs ??= t;
        if (baroEvidence.rangeHpa >= TUNNEL_DEPARTURE_WAVE_HPA) {
          tunnelDepartureConfirmed = true;
          tunnelDepartureStartMs = this.baroVariableSinceMs;
          this.baroStableWhileStopped = false;
          this.baroVariableSinceMs = null;
          this.tunnelPeakRangeHpa = baroEvidence.rangeHpa;
        }
      }
    }
    const pressureConfirmed =
      candidatePressure?.status === 'STABLE' || tunnelStopConfirmed;
    if (pressureConfirmed) {
      this.handlingStop = null;
      this.assisted ??= new GuidedStop();
      this.assisted.syncStopped(t);
    } else if (tunnelDepartureConfirmed) {
      this.assisted ??= new GuidedStop();
      this.assisted.syncRunning(t, tunnelDepartureStartMs ?? t);
    }
    // Pressure confirmation uses the preceding completed scores, including
    // between model ticks. An unavailable field breaks the observed streak.
    if (scoreDue) {
      this.magneticScores.push({
        timeMs: t,
        veto: fieldVeto,
        active: magneticActive,
        weakStop: p != null && p < 0.5,
        vibrating:
          magneticActive &&
          p != null &&
          p < STOP_PROBABILITY &&
          rest != null &&
          rest < 0.5,
      });
      while (this.magneticScores[0].timeMs < t - MAGNETIC_VETO_WINDOW_MS)
        this.magneticScores.shift();
    }
    const effectivePhase = this.liveDetector.guidancePhase;
    const guardedPhase = this.guardedRestart.guidancePhase;
    const compare = pressureWindow !== undefined;
    const comparisonChanged =
      compare &&
      (previousAssisted !== effectivePhase || guardedRestart !== guardedPhase);
    if (
      p == null &&
      !resumedUnassisted &&
      previousAssisted === effectivePhase &&
      baseline === this.baseline.phase &&
      magnetic === this.magnetic.phase &&
      guardedRestart === guardedPhase
    )
      return null;
    if (p != null || guardedRestart !== guardedPhase) {
      diagnose?.({
        kind: p != null ? 'score' : 'transition',
        sensorMs: t,
        phase: guardedPhase,
        probability: p,
        magneticGuidance: useMagneticGuidance,
        magneticObserved: magneticSd != null,
        magneticVeto: guardedMagneticVeto,
        aboveThresholdMs: this.guardedRestart.aboveThresholdMs,
      });
    }
    const accelerationStartMs = this.liveDetector.confirmedAccelerationAt(t);
    const vibrationStartMs = this.liveDetector.confirmedVibrationAt(t);
    const guardedRestartStartMs =
      guardedRestart === 'stop' &&
      guardedPhase === 'running' &&
      previousAssisted === 'running' &&
      effectivePhase === 'running'
        ? (this.guardedRestart.confirmedAccelerationAt(t) ??
          this.guardedRestart.confirmedVibrationAt(t))
        : null;
    return {
      timeMs: t,
      ...(previousAssisted !== 'running' &&
        effectivePhase === 'running' &&
        accelerationStartMs != null && { accelerationStartMs }),
      ...(previousAssisted !== 'running' &&
        effectivePhase === 'running' &&
        accelerationStartMs == null &&
        vibrationStartMs != null && { vibrationStartMs }),
      baseline: this.baseline.phase,
      magnetic: this.magnetic.phase,
      guardedRestart: guardedPhase,
      ...(guardedRestartStartMs != null && { guardedRestartStartMs }),
      ...((compare || this.committedGuidance) && {
        assistedPhase: effectivePhase,
      }),
      ...(resumedUnassisted && { resumedUnassisted: true }),
      ...(comparisonChanged && {
        comparisonChanged: true,
        pressureAssistEnabled: pressureWindow !== undefined,
        barometer: candidatePressure ?? baroEvidence,
      }),
      // This signal cannot change the live phase by itself. Guidance can
      // check the adjacent dwell and run against the selected timetable.
      ...(guardedRestart === 'running' &&
        guardedPhase === 'stop' &&
        effectivePhase === 'running' &&
        p != null &&
        p >= STOP_PROBABILITY &&
        fieldVeto === false &&
        !rotationMagneticSuppressed &&
        !sustainedAccel &&
        baroEvidence?.status === 'VARIABLE' &&
        (pressureWindow?.lastDeliveredRangeHpa(t) ??
          Number.POSITIVE_INFINITY) <= TUNNEL_STOP_RANGE_HPA && {
          recoveryStopCandidate: true,
        }),
      ...(pressureConfirmed && { pressureReleaseConfirmed: true }),
      ...(tunnelStop && { tunnelStop }),
      stopProbability: p,
      magneticSd,
      vetoEvidence: veto,
      ...(!baroTunnelRunning &&
        (midLegRebound || scoredStop) &&
        eligibleDepartureSensorMs(this.guidanceLeg, t) == null && {
          midLegStopConfirmed: true,
        }),
      ...((brakeReleaseConfirmed || confirmedRelease) && {
        brakeReleaseConfirmed: true,
      }),
      guardedMagneticVeto,
    };
  }
}
