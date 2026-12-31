import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BarometerWindow } from '../src/lib/barometerWindow';
import {
  type CompareImu,
  compareEstimator,
  compareTrial,
  eventTimeMs,
  type ImuEvent,
  type ImuResult,
  imuDifference,
} from '../src/lib/imuParity';
import { profileInput, profileTypeScript } from '../src/lib/imuProfile';
import {
  ImuShadowEstimator,
  type Leg,
  type MotionSample,
} from '../src/lib/imuShadow';
import type { Recording } from '../src/lib/imuShadowRecording';
import { readMotionSample } from '../src/lib/imuShadowSensor';
import { ImuStopTrial } from '../src/lib/imuStopTrial';
import {
  type GradualBrakeOptions,
  gradualBrakeSample,
  postTurnSample,
} from '../src/utils/test/handlingStop';
import { walkingMotion } from '../src/utils/test/walkingMotion';
import { profileScenario } from './imu-profile-scenario';

const binary = resolve(
  process.env.CARGO_TARGET_DIR ?? 'rust/imu/target',
  'debug',
  process.platform === 'win32' ? 'trainlcd-imu.exe' : 'trainlcd-imu'
);

function replay() {
  const stream: { event: ImuEvent; expected: ImuResult }[] = [];
  const compare: CompareImu = (event, expected) =>
    stream.push({ event, expected });
  return {
    trial: (trial = new ImuStopTrial()) => compareTrial(trial, compare),
    restoreTrial: (state: ReturnType<typeof ImuStopTrial.checkpoint>) =>
      compareTrial(ImuStopTrial.restore(state), compare, { trial: state }),
    estimator: (leg: Leg, start?: number) =>
      compareEstimator(new ImuShadowEstimator(leg, start), compare, start),
    verify() {
      expect(stream.length).toBeGreaterThan(0);
      const { status, stderr, stdout, error } = spawnSync(binary, [], {
        input: `${stream.map(({ event }) => JSON.stringify(event)).join('\n')}\n`,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      if (error) throw error;
      if (status !== 0) throw new Error(stderr);
      const rows = stdout.trimEnd().split('\n');
      expect(rows).toHaveLength(stream.length);
      const counts = {
        motion: 0,
        deviceMotion: 0,
        estimate: 0,
        scores: 0,
        arrivals: 0,
      };
      for (const [index, { event, expected }] of stream.entries()) {
        if (
          event.kind === 'motion' ||
          event.kind === 'deviceMotion' ||
          event.kind === 'estimate'
        )
          counts[event.kind]++;
        if (event.kind === 'applied') counts.arrivals++;
        if (
          expected &&
          typeof expected === 'object' &&
          'decision' in expected &&
          expected.decision?.stopProbability != null
        )
          counts.scores++;
        const actual = JSON.parse(rows[index]);
        const field = imuDifference(expected, actual);
        if (field) {
          const t = eventTimeMs(event) ?? '-';
          throw new Error(
            `#${index} ${event.kind} at ${t} ms: ${field}\nTS ${JSON.stringify(expected)}\nRust ${rows[index]}`
          );
        }
      }
      return counts;
    },
  };
}
const leg: Leg = {
  fromId: 1,
  toId: 2,
  distanceM: 300,
  etaSeconds: 40,
  missingPairs: [],
};
function sample(
  timeMs: number,
  x = 0,
  rotation = 0,
  y = 0,
  z = 0
): MotionSample {
  return {
    timeMs,
    acceleration: { x, y, z },
    accelerationIncludingGravity: { x, y, z: z + 9.81 },
    rotationDegPerSecond: rotation,
    rotation: { alpha: 0, beta: 0, gamma: 0, timestamp: timeMs / 1000 },
  };
}

// A completed observation at 5.4 s can support the first vote at 29 s.
// After a real loss, 24 s of full samples are available at the 29.5 s vote.
const partialMotion = new Map<
  string,
  {
    timestamps: (number | null)[];
    skipSample?: boolean;
    nextPartialMs?: number;
    stopMs: number;
  }
>([
  [
    'complete window after partial input',
    { timestamps: [5400], skipSample: true, stopMs: 29500 },
  ],
  ['completed at the same timestamp', { timestamps: [5400], stopMs: 29000 }],
  [
    'repeated partial at the same timestamp',
    { timestamps: [5400, 5400], stopMs: 29000 },
  ],
  [
    'two distinct partial timestamps',
    { timestamps: [5350, 5400], stopMs: 29500 },
  ],
  ['missing partial timestamp', { timestamps: [null], stopMs: 29500 }],
  [
    'matched after a real loss',
    {
      timestamps: [5400],
      skipSample: true,
      nextPartialMs: 6000,
      stopMs: 29500,
    },
  ],
]);

test.each([
  'release',
  'station start',
  'quiet stretch while coasting',
  'waiting at rest',
  'departed after rest',
  'missing departure',
  'missing ETA',
  'before window',
  'weak reversal',
  'smooth departure',
  'no reversal',
  'still accelerating',
  'phone turn',
  'turn without attitude',
  'motion interrupted',
  ...partialMotion.keys(),
  'active field',
  'tunnel wave',
])('mid-leg braking after a missed departure (%s)', (scenario) => {
  const run = replay();
  const trial = run.trial();
  const pressure = new BarometerWindow();
  const partial = partialMotion.get(scenario);
  let departure: number | null = null;
  const initiallyStill =
    scenario === 'waiting at rest' || scenario === 'departed after rest';
  const etaSeconds = scenario === 'departed after rest' ? 40 : 50;
  trial.guidanceLeg = {
    distanceM: null,
    etaSeconds:
      scenario === 'missing ETA'
        ? null
        : scenario === 'before window'
          ? 50.001
          : etaSeconds,
    getDepartureSensorMs: () =>
      scenario === 'missing departure' ? null : departure,
    getMidLegStartMs: () => (scenario === 'station start' ? null : 0),
  };
  const releases = [];
  let last: ReturnType<typeof trial.step> = null;
  for (let i = 0; i <= 300; i++) {
    // The first detectable acceleration is braking. Even the entire
    // observation is shorter than 60% of ETA in "before window".
    const t = i * 100;
    let x = 0.25;
    const quiet = scenario === 'quiet stretch while coasting' && i <= 40;
    if (i <= 60) x = initiallyStill || quiet ? 0 : 0.2 * (-1) ** i;
    else if (i <= 100) x = -0.9;
    else if (i <= 140) x = -0.45;
    else if (i <= 240) x = -0.1;
    else if (i <= 260) x = scenario === 'weak reversal' ? -0.1 : 0.45;
    else if (i <= 280) x = scenario === 'weak reversal' ? 0.5 : 0.7;
    else if (scenario === 'still accelerating') x = 0.7;
    if (scenario === 'no reversal' && i > 240) x = -Math.abs(x);
    const vibration = i > 60 && i <= 100 && scenario !== 'smooth departure';
    const motion = sample(t, x, 0, 0, vibration ? 0.2 * (-1) ** i : 0);
    if (scenario === 'phone turn' && motion.rotation && i >= 160)
      motion.rotation.alpha = Math.PI;
    if (scenario === 'turn without attitude') {
      motion.rotation = undefined;
      if (i > 150 && i <= 160) motion.rotationDegPerSecond = 180;
    }
    if (scenario === 'motion interrupted' && i === 170)
      trial.noteIncompleteMotion(t);
    if (partial && t === 5400) {
      for (const stamp of partial.timestamps) trial.noteIncompleteMotion(stamp);
      if (partial.skipSample) continue;
    }
    if (t === partial?.nextPartialMs) trial.noteIncompleteMotion(t);
    if (scenario === 'active field') trial.addField(t, 40 + 8 * (i % 2));
    if (i % 10 === 0 && scenario === 'tunnel wave')
      pressure.add(t, i < 220 ? 1020 : 1020.5);
    const decision = trial.step(motion, true, undefined, pressure);
    if (decision?.guardedRestart === 'running')
      departure ??= decision.accelerationStartMs ?? t;
    if (decision?.midLegStopConfirmed) releases.push(t);
    if (decision) last = decision;
  }
  expect(departure).toBeGreaterThan(0);
  if (partial) {
    expect(releases).toEqual([partial.stopMs]);
  } else {
    expect(releases).toEqual(
      ['release', 'before window', 'quiet stretch while coasting'].includes(
        scenario
      )
        ? [29000]
        : []
    );
  }
  if (scenario === 'release') expect(last?.assistedPhase).toBe('stop');
  if (scenario === 'departed after rest') {
    expect(last?.brakeReleaseConfirmed).toBe(true);
    expect(last?.assistedPhase).toBe('stop');
  }
  if (scenario === 'tunnel wave') {
    expect(last?.guardedRestart).toBe('stop');
    expect(last?.assistedPhase).toBe('running');
  }
  run.verify();
});

test.each([
  ['completed sample after braking', 18200],
  ['lost sample after braking', null],
  ['unknown timestamp after braking', null],
  ['braking after a lost sample', 18300],
] as const)(
  'brake history before the first score (%s)',
  (scenario, expected) => {
    const run = replay();
    const trial = run.trial();
    let departure: number | null = null;
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds: 90,
      getDepartureSensorMs: () => departure,
      getMidLegStartMs: () => 0,
    };
    const stops = [];
    for (let i = 0; i <= 185; i++) {
      const t = i * 100;
      if (i === 22) {
        trial.noteIncompleteMotion(
          scenario === 'unknown timestamp after braking' ? null : t
        );
        if (
          scenario === 'lost sample after braking' ||
          scenario === 'braking after a lost sample'
        )
          continue;
      }
      // Keep the rebound fixed. Only the position of the brake relative
      // to the incomplete notification changes.
      const braking =
        scenario === 'braking after a lost sample'
          ? i >= 23 && i <= 43
          : i <= 20;
      const x = braking ? -0.8 : i <= 145 ? -0.1 : i <= 165 ? 0.6 : 0.25;
      const z = braking ? 0.2 * (-1) ** i : 0;
      const decision = trial.step(sample(t, x, 3, 0, z), true);
      if (decision?.guardedRestart === 'running')
        departure ??= decision.accelerationStartMs ?? t;
      if (decision?.midLegStopConfirmed) stops.push(t);
    }
    expect(departure).not.toBeNull();
    expect(stops).toEqual(expected == null ? [] : [expected]);
    run.verify();
  }
);

test.each([
  ['moving', 16000, 100],
  ['thinned updates', 16080, 120],
  ['coasting after motion', 16000, 100],
  ['moving after warm-up', 25000, 100],
  ['station start', null, 100],
  ['missing ETA', null, 100],
  ['platform wait', null, 100],
  ['no vibration', null, 100],
  ['alternating direction', null, 100],
  ['phone rotation', null, 100],
  ['interrupted', null, 100],
] as const)(
  'recognizes a run without a continuous departure impulse (%s)',
  (scenario, expected, intervalMs) => {
    const run = replay();
    const trial = run.trial();
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds: scenario === 'missing ETA' ? null : 90,
      getDepartureSensorMs: () => null,
      getMidLegStartMs: () => (scenario === 'station start' ? null : 0),
    };
    const late = scenario === 'moving after warm-up';
    const starts = [];
    for (let i = 0; i * intervalMs <= (late ? 25000 : 16080); i++) {
      const t = i * intervalMs;
      const sign = (-1) ** i;
      // Every other sample is below the departure threshold. Look for
      // consistent mean direction and vibration over the whole interval.
      const alternating =
        scenario === 'alternating direction' || (late && i < 230);
      let x = alternating ? 0.45 * sign : 0.42 + 0.18 * sign;
      let z = scenario === 'no vibration' ? 0 : 0.18 * sign;
      if (
        i <= 65 &&
        ['platform wait', 'coasting after motion'].includes(scenario)
      ) {
        // The initial three-second window includes the first sample.
        x = scenario === 'coasting after motion' && i < 3 ? 0.9 : 0;
        z = 0;
      }
      if (scenario === 'interrupted' && i === 80) trial.noteIncompleteMotion(t);
      const motion = sample(t, x, scenario === 'phone rotation' ? 20 : 3, 0, z);
      const decision = trial.step(motion, true);
      if (decision?.guardedRestart === 'running') {
        expect(decision.accelerationStartMs).toBeUndefined();
        expect(decision.vibrationStartMs).toBe(motion.timeMs);
        starts.push(motion.timeMs);
      }
    }
    expect(starts).toEqual(expected == null ? [] : [expected]);
    run.verify();
  }
);

test('continued running invalidates the stop score before a smooth section', () => {
  const run = replay();
  const trial = run.trial();
  const phases: string[] = [];
  let vetoedPeak = false;
  for (let i = 0; i <= 680; i++) {
    // The first quiet patch raises the stop score. Vibration returns while
    // the field still varies, then both settle without a new stop score.
    const smooth = i >= 590 || (i >= 420 && i < 470);
    const amplitude = smooth ? 0.01 : i < 420 ? 0.48 : 0.3;
    const x = i < 10 ? 0 : i < 35 ? 0.6 : amplitude * Math.sin(i * 2.4);
    const z = i < 40 ? 0 : (smooth ? 0.01 : 0.3) * Math.sin(i * 1.67);
    trial.addField(i * 100, 40 + (i < 590 ? 10 * (i % 2) : 0));
    const obs = trial.step(sample(i * 100, x, smooth ? 0.1 : 4, 0, z), true);
    if (!obs) continue;
    if (obs.vetoEvidence && (obs.stopProbability ?? 0) >= 0.5)
      vetoedPeak = true;
    if (obs.guardedRestart !== phases.at(-1)) phases.push(obs.guardedRestart);
  }
  expect(vetoedPeak).toBe(true);
  expect(phases).toEqual(['running']);
  run.verify();
});

test.each([
  ['weak tail', 30, 0.9, 0.2, 0.4, 7000],
  ['rotation at limit', 15, 0.9, 0.2, 0.4, 4400],
  ['opposite turn', 30, -0.9, 0.2, 0.4, 4400],
  ['intervening rest', 30, 0.9, 0, 0.4, 4400],
  ['growing acceleration', 30, 0.9, 0.2, 0.5, 4400],
  ['sustained acceleration', 30, 0.9, 0.2, 0.55, 4400],
] as const)(
  'first launch after interrupted calibration: %s',
  (_, rate, turn, dip, launch, expected) => {
    const run = replay();
    const trial = run.trial();
    const starts: number[] = [];
    for (let i = 0; i <= 85; i++) {
      let x = 0;
      if (i === 30) x = turn;
      if (i > 30 && i <= 44)
        x = i === 37 || i === 44 ? dip : i < 37 ? 0.65 : 0.5;
      if (i > 44 && i <= 56) x = launch;
      if (i > 70) x = 0.7;
      const obs = trial.step(sample(i * 100, x, i === 30 ? rate : 0));
      if (obs?.accelerationStartMs != null)
        starts.push(obs.accelerationStartMs);
    }
    run.verify();
    expect(starts).toEqual([expected]);
  }
);

test.each([
  ['fading force after a turn', 30, 0.9, 0.7, 0.4, 7000],
  ['rotation at limit', 15, 0.9, 0.7, 0.4, 2900],
  ['opposite force during turn', 30, -0.9, 0.7, 0.4, 3000],
  ['steady weak departure', 30, 0.9, 0.4, 0.4, 3000],
  ['growing departure', 30, 0.9, 0.4, 0.7, 3000],
  ['sustained departure', 30, 0.9, 0.8, 0.6, 3000],
] as const)(
  'restart after a synchronized stop: %s',
  (_, rate, turn, early, late, expected) => {
    const run = replay();
    const trial = run.trial();
    const starts: number[] = [];
    trial.syncStopped(0);
    for (let i = 1; i <= 85; i++) {
      let x = 0;
      if (i === 30) x = turn;
      if (i > 30 && i <= 45) x = i <= 35 ? early : late;
      if (i > 70) x = 0.7;
      const obs = trial.step(sample(i * 100, x, i === 30 ? rate : 0));
      if (obs?.accelerationStartMs != null)
        starts.push(obs.accelerationStartMs);
    }
    run.verify();
    expect(starts).toEqual([expected]);
  }
);

test.each([
  ['first departure', false, 5000],
  ['restart', true, 8000],
] as const)(
  'residual force without a turn only delays a restart: %s',
  (_, restart, expected) => {
    const run = replay();
    const trial = run.trial();
    const starts: number[] = [];
    for (let i = 0; i <= 95; i++) {
      // Brief dips interrupt calibration but keep each one-second mean high.
      let x = i % 10 === 0 ? 0.2 : 0.5;
      if (i > 50) x = i <= 65 ? 0.4 : 0;
      if (i > 80) x = 0.7;
      const obs = trial.step(sample(i * 100, x, 0));
      if (restart && i === 30) trial.syncStopped(3000);
      if (obs?.accelerationStartMs != null)
        starts.push(obs.accelerationStartMs);
    }
    run.verify();
    expect(starts).toEqual([expected]);
  }
);

test.each([
  ['residual force', 0.5, 0.4, 8000],
  ['residual force with rotation', 0.5, 0.4, 8000],
  ['new weak acceleration', 0, 0.4, 5000],
  ['opposite direction', 0.5, -0.4, 5000],
  ['strong acceleration', 0.65, 0.55, 5000],
  ['growing acceleration', 0.5, 0.53, 5000],
  // Even a constant 0.42 rounds differently over 10 and 11 samples.
  ['constant acceleration', 0.42, 0.42, 5000],
  ['decay within tolerance', 0.42, 0.42 - 5e-10, 5000],
  ['decay beyond tolerance', 0.42, 0.42 - 2e-9, 8000],
  ['gap before calibration', 0.5, 0.4, 5000],
] as const)(
  'distinguishes a restart from acceleration spanning the stop: %s',
  (scenario, prior, launch, expected) => {
    const run = replay();
    const trial = run.trial();
    const starts: number[] = [];
    for (let i = 0; i <= 95; i++) {
      if (scenario === 'gap before calibration' && i > 31 && i < 38) continue;
      let x: number = i <= 30 ? prior : 0.42;
      if (i > 50) x = i <= 65 ? launch : 0;
      if (i > 80) x = 0.7;
      const turn = scenario === 'residual force with rotation' && i === 49;
      const obs = trial.step(sample(i * 100, x, turn ? 30 : 0));
      if (i === 30) trial.syncStopped(3000);
      if (i > 30 && obs?.accelerationStartMs != null)
        starts.push(obs.accelerationStartMs);
    }
    run.verify();
    expect(starts).toEqual([expected]);
  }
);

test('departure, coast, braking, stop and a new leg preserve the classifier but restart integration', () => {
  const run = replay();
  const trial = run.trial();
  let estimator = run.estimator(leg);
  const phases: string[] = [];
  let candidate = false;
  let departure: number | null = null;
  trial.guidanceLeg = { ...leg, getDepartureSensorMs: () => departure };
  for (let i = 0; i <= 650; i++) {
    const t = i * 100;
    if (i === 490) {
      trial.syncStopped(t - 100);
      estimator = run.estimator({
        ...leg,
        fromId: 2,
        toId: 3,
        distanceM: null,
      });
      trial.guidanceLeg = {
        distanceM: null,
        etaSeconds: 60,
        getDepartureSensorMs: () => departure,
      };
      departure = null;
    }
    const x =
      i === 0
        ? 0
        : i <= 100
          ? 1
          : i <= 300
            ? 0
            : i <= 400
              ? -1
              : i < 520
                ? 0
                : 0.5;
    const s = sample(t, x);
    trial.addField(t, 42);
    const obs = trial.step(s, true);
    if (obs && phases.at(-1) !== obs.guardedRestart) {
      phases.push(obs.guardedRestart);
      if (obs.guardedRestart === 'running')
        departure = obs.accelerationStartMs ?? t;
    }
    const value = estimator.step(s, t + 10000);
    if (value.arrivalCandidate) candidate = true;
  }
  run.verify();
  expect(candidate).toBe(true);
  expect(phases).toEqual(['running', 'stop', 'running']);
});

test('a missing recorder callback invalidates only the current distance estimate', () => {
  const run = replay();
  const trial = run.trial();
  const first = run.estimator(leg, 0);
  // Incomplete callbacks are not in recording.motion. Replay the recorder's
  // explicit invalidation before any valid sample or receipt timeout.
  first.invalidate('missing-motion');
  let departed = false;
  for (let t = 0; t <= 2000; t += 100) {
    const s = sample(t, 1);
    if (trial.step(s)?.guardedRestart === 'running') departed = true;
    first.step(s, t + 100);
  }
  expect(departed).toBe(true);
  expect(first.snapshotForPeriodicObservation(2200)).toMatchObject({
    phase: 'invalid',
    reason: 'missing-motion',
    arrivalCandidate: false,
  });
  const next = run.estimator({ ...leg, fromId: 2, toId: 3 }, 2300);
  for (let t = 2300; t <= 4300; t += 100) next.step(sample(t, 1), t);
  const recovered = next.snapshotForPeriodicObservation(4400);
  expect(recovered.reason).toBeNull();
  expect(recovered.distanceM).toBeGreaterThan(0);
  run.verify();
});

test('only a current moving fix can release a stopped detector with history', () => {
  const run = replay();
  const trial = run.trial();
  for (let i = 0; i < 250; i++) trial.step(sample(i * 100), true);
  trial.syncStopped(24900);
  expect(trial.startFromMovingFix(24800)).toBe(false);
  expect(trial.step(sample(25000), true)?.guardedRestart).toBe('stop');
  expect(trial.startFromMovingFix(25000)).toBe(true);
  for (let i = 251; i < 255; i++) trial.step(sample(i * 100), true);
  expect(trial.step(sample(25500), true)?.guardedRestart).toBe('running');
  run.verify();
});

test('duplicate, stale receipt, gap, invalid motion, handoff, held stop and moving fix', () => {
  const run = replay();
  const estimator = run.estimator(leg, 10000);
  const trial = run.trial();
  trial.startFromMovingFix(0);
  for (const t of [0, 100, 100, 50, 600, 1101]) {
    trial.addField(t, 50);
    const s = sample(t, 0.5);
    estimator.step(s, t + 10000);
    trial.step(s, true);
    if (t === 600) estimator.snapshotForPeriodicObservation(11101);
  }
  estimator.snapshotAtReceiptTime(13000);
  trial.step({ ...sample(1200), rotationDegPerSecond: null });
  trial.step({ ...sample(1300), acceleration: null });
  trial.step({ ...sample(1400), acceleration: { x: Number.NaN, y: 0, z: 0 } });
  trial.step({
    ...sample(1500),
    rotationDegPerSecond: Number.POSITIVE_INFINITY,
  });
  const badTime = run.estimator(leg);
  badTime.step(sample(Number.NaN));
  // The recorder hands the same object to the background listener. Refill only the score window.
  for (let i = 0; i <= 280; i++) {
    const t = 18000 + i * 100;
    const obs = trial.step(
      sample(t, Math.sin(i * 1.1) * 0.7),
      true,
      undefined,
      null
    );
    if (i === 240) expect(obs?.guardedRestart).toBe('running');
  }
  trial.markArrivalApplied({ observedMs: 43500, acceptedMs: 46000 });
  for (let t = 46100; t < 49000; t += 100) trial.step(sample(t, 0.6));
  const fresh = run.trial();
  fresh.step(sample(0));
  const stalled = run.estimator(leg, 0);
  stalled.snapshotForPeriodicObservation(501);
  stalled.snapshotForPeriodicObservation(1001);
  stalled.invalidate('missing-motion');
  run.verify();
});

test.each([
  { hz: 1.5, interval: 100, stopped: false },
  { hz: 1.8, interval: 100, stopped: true },
  { hz: 2.2, interval: 117, stopped: false },
  { hz: 1.8, interval: 100, stopped: false, gap: true },
])(
  'walking at $hz Hz before a real departure, stopped=$stopped',
  ({ hz, interval, stopped, gap }) => {
    const run = replay();
    const trial = run.trial();
    const pressure = new BarometerWindow();
    trial.guidanceLeg = {
      ...leg,
      getMidLegStartMs: () => (stopped ? null : 0),
    };
    let launch: number | undefined;
    for (let t = 0; t <= 63000; t += interval) {
      if (gap && t >= 12000 && t < 13000) continue;
      if (stopped) {
        if (t === 1000) trial.syncStopped(t);
        if (t % 1000 === 0) pressure.add(t, 1013);
        trial.addField(t, 45);
      }
      const seconds = t / 1000;
      const { x, y, z, alpha } = walkingMotion(
        gap ? seconds + 0.08 * Math.sin(seconds) : seconds,
        hz
      );
      const walking = t >= 10000 && t < 55000;
      const motion = walking
        ? sample(t, x, Math.abs(alpha), y, z)
        : sample(t, t >= 60000 ? 0.7 : 0);
      const d = trial.step(motion, true, undefined, pressure);
      if (!d) continue;
      if (t < 60000) {
        expect(d.guardedRestart).not.toBe('running');
        expect(d.assistedPhase).not.toBe('running');
      } else if (d.guardedRestart === 'running') {
        expect(d.assistedPhase).toBe('running');
        launch ??= t;
      }
    }
    expect(launch).toBeGreaterThanOrEqual(61000 - interval);
    expect(launch).toBeLessThanOrEqual(61000 + interval);
    run.verify();
  }
);

test.each([
  { hz: 1.8, verticalScale: 0.25 },
  { hz: 3.5, verticalScale: 1 },
])(
  'keeps vibration departures outside the walking pattern ($hz Hz, scale $verticalScale)',
  ({ hz, verticalScale }) => {
    const run = replay();
    const trial = run.trial();
    let departure: number | undefined;
    for (let t = 0; t <= 45000; t += 100) {
      const { x, y, z, alpha } = walkingMotion(t / 1000, hz);
      const d = trial.step(
        sample(t, x, Math.abs(alpha), y, z * verticalScale),
        true
      );
      if (d?.vibrationStartMs != null) departure ??= t;
    }
    expect(departure).toBe(36000);
    run.verify();
  }
);

test.each([100, 117, 250, 50])(
  'handling, irregular delivery and field dropout at %i ms',
  (interval) => {
    const run = replay();
    const estimator = run.estimator(leg);
    const trial = run.trial();
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds: 32,
      getDepartureSensorMs: () => 0,
    };
    for (let i = 0; i <= 60000 / interval; i++) {
      const t = i * interval;
      const x =
        t < 5000
          ? 0.6
          : t < 30000
            ? Math.sin(i * 0.7) * 0.7
            : t < 36500
              ? -0.75
              : t < 40000
                ? 0.45
                : 0;
      const s = sample(
        t,
        x,
        t >= 11100 && t < 11800 ? 45 : 0,
        Math.cos(i) * 0.03,
        Math.sin(i) * 0.04
      );
      if (t < 33000 || t > 48000)
        trial.addField(t, 50 + (t < 32000 ? (i % 2) * 12 : 0));
      trial.step(s, true);
      estimator.step(s, t);
    }
    expect(estimator.snapshot().reason).toBe('device-motion');
    run.verify();
  }
);

test.each(['acceleration', 'vibration'])(
  'backdates a motion-only restart from %s without a second live departure',
  (kind) => {
    const run = replay();
    const source = new ImuStopTrial();
    const pressure = new BarometerWindow();
    for (let i = 0; i <= 250; i++) {
      const t = i * 100;
      source.addField(t, 50 + 10 * (i % 2));
      source.step(
        sample(t, i >= 40 && i < 65 ? 0.6 : 0),
        true,
        undefined,
        pressure
      );
    }
    // Restore the divergent state after motion stopped while the assisted
    // detector kept running. Both engines receive the same checkpoint.
    const running = ImuStopTrial.checkpoint(source).guarded;
    source.syncStopped(25000);
    const trial = run.restoreTrial({
      ...ImuStopTrial.checkpoint(source),
      assisted: running,
    });
    const starts: number[] = [];
    for (let i = 251; i <= 550; i++) {
      const t = i * 100;
      trial.addField(t, 50 + 10 * (i % 2));
      const x = i < 300 ? 0 : kind === 'acceleration' ? 0.65 : 0.25 * (-1) ** i;
      const obs = trial.step(
        sample(
          t,
          x,
          2,
          0,
          i >= 300 && kind === 'vibration' ? 0.2 * Math.sin(i * 1.3) : 0
        ),
        true,
        undefined,
        pressure
      );
      if (obs?.guardedRestartStartMs == null) continue;
      expect(obs.guardedRestart).toBe('running');
      expect(obs.assistedPhase).toBe('running');
      expect(obs.accelerationStartMs).toBeUndefined();
      expect(obs.vibrationStartMs).toBeUndefined();
      starts.push(t - obs.guardedRestartStartMs);
    }
    run.verify();
    expect(starts).toEqual([kind === 'acceleration' ? 1100 : 12000]);
  }
);

test('pressure series, vibration departure, commit and resume without assistance', () => {
  const run = replay();
  const trial = run.trial();
  let pressure = new BarometerWindow();
  let departure = false;
  let stop = false;
  for (let i = 0; i <= 900; i++) {
    const t = i * 100;
    if (i === 250) trial.syncStopped(t);
    if (i === 810) pressure = new BarometerWindow();
    if (i % 10 === 0)
      pressure.add(
        t,
        1020 +
          (i >= 300 && i < 500
            ? Math.sin(((i - 300) / 200) * Math.PI) * 1.1
            : 0)
      );
    const obs = trial.step(
      sample(t, 0, i > 250 ? 60 : 0),
      true,
      undefined,
      i >= 820 ? undefined : pressure
    );
    if (obs?.vibrationStartMs != null) departure = true;
    if (obs?.pressureReleaseConfirmed) {
      stop = true;
      trial.markArrivalApplied();
    }
  }
  run.verify();
  expect(departure).toBe(true);
  expect(stop).toBe(true);
});

test.each([0.149, 0.15, 0.2])(
  'checks horizontal vibration of %s m/s² before backdating a restart',
  (vibration) => {
    const run = replay();
    const trial = run.trial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = {
      ...leg,
      etaSeconds: 60,
      getDepartureSensorMs: () => 0,
    };
    let stopped = false;
    let restart: ReturnType<typeof trial.step> = null;
    for (let i = 0; i <= 700; i++) {
      const t = i * 100;
      trial.addField(t, 50 + (stopped ? 10 * (i % 2) : 0));
      if (i % 10 === 0) pressure.add(t, i < 180 ? 1021 : 1020);
      // The alternating horizontal acceleration averages to zero even
      // during a real vibration-only departure. Acceleration resumes at 68 s.
      const x = !stopped
        ? 0.18 * Math.sin(i * 1.5)
        : i >= 680
          ? 0.65
          : vibration * (-1) ** i;
      const decision = trial.step(
        sample(t, x, 2, 0, 0.2 * Math.sin(i * 1.3)),
        true,
        undefined,
        pressure
      );
      if (!stopped && decision?.assistedPhase === 'stop') {
        expect(decision.tunnelStop).toBe('pressureOnly');
        trial.markArrivalApplied();
        stopped = true;
      }
      if (stopped && decision?.assistedPhase === 'running')
        restart ??= decision;
    }
    run.verify();
    if (vibration < 0.15)
      expect(restart?.accelerationStartMs).toBeGreaterThanOrEqual(67900);
    else expect(restart?.vibrationStartMs).toBe(38500);
  }
);

test.each(['decay', 'reversal', 'steady', 'weak prior'])(
  'checks the force before a vibration-only restart: %s',
  (scenario) => {
    const run = replay();
    const trial = run.trial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = {
      ...leg,
      etaSeconds: 60,
      getDepartureSensorMs: () => 0,
    };
    let stopped = false;
    let restart: ReturnType<typeof trial.step> = null;
    for (let i = 0; i <= 560; i++) {
      const t = i * 100;
      trial.addField(t, 50 + (stopped ? 10 * (i % 2) : 0));
      if (i % 10 === 0) pressure.add(t, i < 180 ? 1021 : 1020);
      let x = 0.18 * Math.sin(i * 1.5);
      if (i > 345) x = scenario === 'weak prior' ? 0.28 : 0.4;
      if (i > 385) x = 0.26;
      if (i > 425) x = scenario === 'steady' ? 0.26 : 0.2;
      if (i > 465) x = 0.14;
      if (scenario === 'reversal' && i === 365) x = -0.4;
      if (i >= 530) x = 0.7;
      const obs = trial.step(
        sample(t, x, 2, 0, 0.2 * Math.sin(i * 1.3)),
        true,
        undefined,
        pressure
      );
      if (!stopped && obs?.assistedPhase === 'stop') {
        trial.markArrivalApplied();
        stopped = true;
      }
      if (stopped && obs?.assistedPhase === 'running') restart ??= obs;
    }
    run.verify();
    if (scenario === 'decay') expect(restart?.accelerationStartMs).toBe(52900);
    else expect(restart?.vibrationStartMs).toBe(38500);
  }
);

test('training clock boundaries use seconds and the frozen stop forest', () => {
  const run = replay();
  const trial = run.trial();
  for (let i = 0; i <= 240; i++) {
    const seconds =
      i === 190 ? 255.37180300000003 : 260.371803 + (i - 240) * 0.1;
    const x = i === 190 ? 2 : (((i * 13) % 17) / 17) * (i <= 190 ? 1 : 0.2);
    const obs = trial.step(sample(seconds * 1000, x));
    if (i === 240)
      expect(obs?.stopProbability).toBeCloseTo(0.19436220501187185, 12);
  }
  run.verify();
});

function compareProfiles(recording: ReturnType<typeof profileInput>) {
  const ts = profileTypeScript(recording);
  const { status, stdout, stderr } = spawnSync(binary, [], {
    encoding: 'utf8',
    input: JSON.stringify({ kind: 'profile', recording }),
  });
  if (status !== 0) throw new Error(stderr);
  const rust = JSON.parse(stdout);
  expect(rust).toEqual({
    ...ts,
    computeMs: expect.any(Number),
    p95SampleMs: expect.any(Number),
  });
  return ts;
}

test('standalone profile returns the same decision times and candidates without ride callbacks', () => {
  // A distance candidate on the first leg is independent of the classifier.
  // The second leg supplies a full vibration window before the next dwell.
  const result = compareProfiles(profileScenario());
  expect(result.transitions.map(([, phase]) => phase)).toEqual([
    'running',
    'stop',
    'running',
  ]);
  expect(result.candidates).toHaveLength(1);
});

const recordingPath = process.env.IMU_RECORDING;
if (recordingPath)
  test('replays the supplied IMU recording', () => {
    const recording: Recording = JSON.parse(
      readFileSync(recordingPath, 'utf8')
    );
    if (
      recording.schemaVersion !== 1 ||
      recording.mode !== 'imu' ||
      !recording.motion.length
    )
      throw new Error('Expected a nonempty IMU recording (schemaVersion 1)');
    compareProfiles(profileInput(recording));
    const run = replay();
    const trial = run.trial();
    const field = recording.stopTrial?.field ?? [];
    let nextField = 0;
    let current = -1;
    let estimator: ReturnType<typeof run.estimator> | undefined;
    for (const { legIndex, sample, observedAtMs } of recording.motion) {
      if (current !== legIndex) {
        const { leg } = recording.legs[legIndex];
        estimator = run.estimator(leg);
        current = legIndex;
      }
      while (
        nextField < field.length &&
        field[nextField].timeMs <= sample.timeMs
      ) {
        const f = field[nextField++];
        trial.addField(f.timeMs, f.magnitude);
      }
      trial.step(sample, recording.stopTrial?.magneticGuidanceEnabled);
      estimator?.step(sample, observedAtMs);
    }
    run.verify();
  });

// Exercise the actual owners, including guidance leg callbacks and arrival
// acknowledgements. The existing suite keeps all station and header assertions.
if (process.env.TRAINLCD_REPLAY_ROOT) {
  describe('guidance with Rust comparisons', () => {
    const factories: typeof import('../src/lib/imuRust') = require('../src/lib/imuRust');
    const totals = { deviceMotion: 0, estimate: 0, scores: 0, arrivals: 0 };
    let runs: ReturnType<typeof replay>[];
    beforeEach(() => {
      runs = [];
      jest.spyOn(factories, 'rideTrial').mockImplementation((trial) => {
        const run = replay();
        runs.push(run);
        return run.trial(new ImuStopTrial(trial));
      });
      jest
        .spyOn(factories, 'rideEstimator')
        .mockImplementation((leg, receipt) => {
          const run = replay();
          runs.push(run);
          return run.estimator(leg, receipt);
        });
    });
    afterEach(() => {
      for (const run of runs) {
        const counts = run.verify();
        totals.deviceMotion += counts.deviceMotion;
        totals.estimate += counts.estimate;
        totals.scores += counts.scores;
        totals.arrivals += counts.arrivals;
      }
    });
    afterAll(() => {
      for (const count of Object.values(totals))
        expect(count).toBeGreaterThan(0);
      process.stdout.write(
        `Rust guidance comparisons ${JSON.stringify(totals)}\n`
      );
    });
    require('./imu-guidance.replay');
  });
}

// Additional TrainTrack sets use [seconds, linear xyz, gravity xyz, rotation deg/s].
if (process.env.IMU_VALIDATION_ROOT) {
  const root = process.env.IMU_VALIDATION_ROOT;
  test.each([
    'magnetic-stop',
    'restart',
    'stop-release',
    'recovery',
    'recovery-diagnostic',
  ])('%s validation recordings', (name) => {
    const { sets }: { sets: Record<string, { samples: number[][] }> } =
      JSON.parse(
        readFileSync(resolve(root, `${name}-validation`, 'input.json'), 'utf8')
      );
    expect(Object.keys(sets).length).toBeGreaterThan(0);
    for (const [id, { samples }] of Object.entries(sets)) {
      const run = replay();
      const trial = run.trial();
      const estimator = run.estimator(leg);
      // Reconstruct the device packet from this recording's scalar rotation
      // norm. Keep the trial across gaps, as on a background handoff.
      const live = [
        JSON.stringify({
          kind: 'live',
          input: {
            op: 'configure',
            magnetic: false,
            keepGap: true,
            moving: false,
          },
        }),
      ];
      const expected: ReturnType<typeof trial.step>[] = [];
      for (const [
        seconds,
        x,
        y,
        z,
        gx,
        gy,
        gz,
        rotationDegPerSecond,
      ] of samples) {
        const s = {
          timeMs: seconds * 1000,
          acceleration: { x, y, z },
          accelerationIncludingGravity: { x: x + gx, y: y + gy, z: z + gz },
          rotationDegPerSecond,
        };
        expected.push(trial.step(s));
        estimator.step(s);
        live.push(
          JSON.stringify({
            kind: 'live',
            input: {
              op: 'motion',
              distance: false,
              data: {
                acceleration: { ...s.acceleration, timestamp: seconds },
                accelerationIncludingGravity: {
                  ...s.accelerationIncludingGravity,
                  timestamp: seconds,
                },
                rotationRate: {
                  alpha: rotationDegPerSecond,
                  beta: 0,
                  gamma: 0,
                  timestamp: seconds,
                },
              },
            },
          })
        );
      }
      const counts = run.verify();
      expect(counts.motion).toBe(samples.length);
      const result = spawnSync(binary, [], {
        input: live.join('\n') + '\n',
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      expect(result.status).toBe(0);
      const updates = result.stdout.trimEnd().split('\n').slice(1);
      expect(updates).toHaveLength(expected.length);
      for (const [index, row] of updates.entries()) {
        const field = imuDifference(
          expected[index],
          JSON.parse(row)?.decision ?? null
        );
        if (field) throw new Error(`live frame ${index} differs at ${field}`);
      }
      // This diagnostic recording has only three short bursts (longest 1.07 s).
      if (name === 'recovery-diagnostic' && id === '89843682') {
        expect(samples).toHaveLength(24);
        expect(counts.scores).toBe(0);
      } else expect(counts.scores).toBeGreaterThan(0);
    }
  });
}

test('native feed filters per-sensor clocks and reports only decisions or distance candidates', () => {
  const { readMotionSample } =
    require('../src/lib/imuShadowSensor') as typeof import('../src/lib/imuShadowSensor');
  const trial = new ImuStopTrial();
  const estimator = new ImuShadowEstimator(leg, 500);
  const events: unknown[] = [{ kind: 'leg', leg, receivedAtMs: 500 }];
  const expected: unknown[] = [null];
  let last: number | null = null;
  function feed(timeMs: number, x: number, gravityOffset = 0, rateOffset = 0) {
    const timestamp = timeMs / 1000;
    const data = {
      acceleration: { x, y: 0, z: 0, timestamp },
      accelerationIncludingGravity: {
        x,
        y: 0,
        z: 9.81,
        timestamp: timestamp + gravityOffset,
      },
      rotationRate: {
        alpha: 3,
        beta: 4,
        gamma: 0,
        timestamp: timestamp + rateOffset,
      },
      rotation: { alpha: 0, beta: 0, gamma: 0, timestamp },
    } as import('expo-sensors').DeviceMotionMeasurement;
    const receivedAtMs = 500 + events.length * 90;
    events.push({ kind: 'deviceMotion', data, magnetic: false, receivedAtMs });
    const s = readMotionSample(data);
    if (
      !s ||
      s.rotationDegPerSecond == null ||
      (last != null && s.timeMs <= last)
    ) {
      expected.push(null);
      return;
    }
    last = s.timeMs;
    const decision = trial.step(s);
    const { arrivalCandidate } = estimator.step(s, receivedAtMs);
    expected.push(
      decision || arrivalCandidate
        ? { timeMs: s.timeMs, decision, arrivalCandidate }
        : null
    );
  }
  feed(-10, 0);
  feed(8000, 0, 0.501);
  feed(9000, 0, 0, -0.501);
  feed(10000, 0, -0.5, 0.5);
  for (let i = 1; i <= 450; i++) {
    const t = 10000 + i * 100;
    if (i === 3) feed(t, -1, 0, 1);
    if (i === 7) feed(t, -1, -1);
    feed(t, i <= 100 ? 1 : i <= 300 ? 0 : i <= 400 ? -1 : 0);
    if (i === 45) feed(t, -1);
  }
  const receipt = 500 + (events.length - 1) * 90;
  feed(55000, 0); // Same acceleration timestamp.
  feed(55100, 0, 1); // Incomplete gravity packet.
  for (const nowMs of [receipt + 500, receipt + 501]) {
    events.push({ kind: 'observe', nowMs, periodic: false });
    expected.push(estimator.snapshotAtReceiptTime(nowMs));
  }
  const { status, stdout, stderr } = spawnSync(binary, [], {
    encoding: 'utf8',
    input: events.map((e) => JSON.stringify(e)).join('\n'),
  });
  if (status !== 0) throw new Error(stderr);
  const actual = stdout
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(actual.length).toBe(expected.length);
  for (const [i, value] of expected.entries())
    expect(imuDifference(value, actual[i])).toBeNull();
  expect(actual.some((r) => r?.arrivalCandidate)).toBe(true);
  expect(actual.at(-2).reason).toBeNull();
  expect(actual.at(-1).reason).toBe('sample-gap');
  expect(actual.find((r) => r?.decision)?.decision.guardedRestart).toBe(
    'running'
  );
});

test.each([
  [null, true],
  [302, false],
  [342, false],
  [272, true],
] as const)(
  'phone rotation with incomplete motion at tick %s',
  (missing, expected) => {
    const run = replay();
    const trial = run.trial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = {
      ...leg,
      etaSeconds: 50,
      getDepartureSensorMs: () => 0,
    };
    const stops: number[] = [];
    for (let i = 0; i <= 350; i++) {
      const t = i * 100;
      trial.addField(t, 50 + (i % 2) * (i <= 300 ? 60 : 10));
      if (i % 10 === 0) pressure.add(t, i < 180 ? 1021 : 1020);
      if (i === missing) {
        trial.noteIncompleteMotion(null);
        continue;
      }
      const obs = trial.step(
        sample(t, 0, i >= 310 ? 60 : 0),
        true,
        undefined,
        pressure
      );
      if (obs?.pressureReleaseConfirmed) stops.push(t);
    }
    run.verify();
    expect(stops).toEqual(expected ? [35000] : []);
  }
);

test.each([
  [30.3, null, [0.35, 0.35, 0.35], 35000],
  // A slightly stronger force leaves the penultimate mean above 0.30.
  [30.3, null, [0.35, 0.35, 0.35], null, 0.31],
  [30.301, null, [0.35, 0.35, 0.35], null],
  [40, null, [0.55, 0.4, 0.2], 35000],
  [40, null, [0.55, 0.2, 0.2], null],
  [30.3, 32.3, [0.35, 0.35, 0.35], 37000],
  [30.3, 30.2, [0.35, 0.35, 0.35], 37000],
  [30.3, 30.3, [0.35, 0.35, 0.35], 35000],
] as const)(
  'phone handling with delayed pressure, ETA %s s, refresh %s and ranges %j',
  (
    etaSeconds,
    refreshedEta,
    ranges,
    expectedMs,
    turningForce: number = 0.3
  ) => {
    const run = replay();
    const trial = run.trial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = { ...leg, etaSeconds, getDepartureSensorMs: () => 0 };
    const stops: number[] = [];
    let yaw = 0;
    for (let i = 0; i <= (expectedMs ?? 35000) / 100; i++) {
      const t = i * 100;
      if (i === 350 && refreshedEta != null) {
        trial.guidanceLeg = {
          ...leg,
          etaSeconds: refreshedEta,
          getDepartureSensorMs: () => 0,
        };
      }
      trial.addField(t, 50 + (i % 2) * (i <= 300 ? 60 : 10));
      // At 33 s, the latest delivered pressure is from 30.3 s. Earlier
      // samples set the 15 s ranges at 33, 34 and 35 s, with flat last 3 s.
      if (i >= 30 && i % 10 === 0) {
        let hpa = 1020;
        if (i < 180) hpa++;
        else if (i < 300) hpa += ranges[Math.min(2, i / 10 - 18)];
        pressure.add(t - 2700, hpa);
      }
      const turning = i >= 290;
      const rate = (turning ? 45 : 3) * (1 + Math.cos(i));
      yaw += (rate * Math.PI) / 1800;
      const force =
        (turning ? turningForce : 0.05) +
        (turning ? 0.6 : 0.1) * Math.sin(i * 1.1);
      const motion = sample(
        t,
        force * Math.cos(yaw),
        rate,
        -force * Math.sin(yaw),
        (turning ? 0.8 : 0.08) * Math.sin(i * 2.4)
      );
      if (motion.rotation) motion.rotation.alpha = yaw;
      const decision = trial.step(motion, true, undefined, pressure);
      if (decision?.pressureReleaseConfirmed) stops.push(t);
    }
    run.verify();
    expect(stops).toEqual(expectedMs == null ? [] : [expectedMs]);
  }
);

// The last >20 µT vote falls at 43 s (exactly 12 s before release)
// with the stronger field through tick 417, and at 43.5 s through 421.
type GradualBrakeCase = GradualBrakeOptions & {
  name: string;
  expected: boolean;
  wave?: Parameters<typeof gradualBrakeSample>[1];
  etaSeconds?: number;
  moving?: boolean;
  gap?: boolean;
  held?: boolean;
};
// The terminal force has the sign of the initial, unresolved launch.
// A mistake in the launch direction turns easing traction into a brake.
const disturbedLaunch = {
  launchTurn: 'continue',
  inMotion: true,
  phase: 'traction',
  disturbance: 'lateral',
  extraTurn: [35, 60],
  afterTurn: { tick: 120, force: 0.55 },
} as const;
test.each<GradualBrakeCase>([
  { name: 'settled pressure', wave: 'settled', expected: true },
  { name: 'shrinking wave', expected: true },
  { name: 'late field', fieldUntil: 421, expected: false },
  { name: 'before ETA', etaSeconds: 50.301, expected: false },
  { name: 'plateau', wave: 'plateau', expected: false },
  { name: 'reversed tail', forces: [0.4, 0.23, -0.05], expected: false },
  { name: 'acceleration departure', moving: false, expected: true },
  { name: 'traction', phase: 'traction', expected: false },
  {
    name: 'traction after acceleration departure',
    phase: 'traction',
    moving: false,
    expected: false,
  },
  {
    name: 'reacceleration after braking',
    phase: 'traction',
    intermediate: 'brake',
    expected: false,
  },
  {
    name: 'reacceleration after braking with acceleration departure',
    phase: 'traction',
    intermediate: 'brake',
    moving: false,
    expected: false,
  },
  {
    name: 'reacceleration after prolonged braking',
    phase: 'traction',
    intermediate: 'longBrake',
    expected: false,
  },
  {
    name: 'braking after resuming traction',
    intermediate: 'resume',
    expected: true,
  },
  {
    name: 'intermediate brake after a weak departure',
    phase: 'traction',
    intermediate: 'brake',
    launch: 0.35,
    moving: false,
    expected: false,
  },
  {
    name: 'intermediate brake with no departure force',
    phase: 'traction',
    intermediate: 'longBrake',
    launch: 0,
    expected: false,
  },
  {
    name: 'coasting after turning during departure',
    launchTurn: 'coast',
    phase: 'traction',
    intermediate: 'brake',
    expected: false,
  },
  {
    name: 'continued drive after turning during departure',
    launchTurn: 'continue',
    expected: true,
  },
  {
    name: 'coasting across the first block before braking',
    launchTurn: 'coast',
    phase: 'traction',
    afterTurn: { tick: 45, force: 0.55 },
    expected: false,
  },
  {
    name: 'coasting before braking after an acceleration departure',
    launchTurn: 'coast',
    phase: 'traction',
    moving: false,
    afterTurn: { tick: 55, force: 0.55 },
    expected: false,
  },
  {
    name: 'an immediate reversal of the tentative direction',
    launchTurn: 'coast',
    phase: 'traction',
    afterTurn: { tick: 39, force: 0.55 },
    expected: false,
  },
  {
    name: 'a brief dip while still accelerating',
    launchTurn: 'coast',
    afterTurn: { tick: 39, force: -0.55 },
    expected: true,
  },
  {
    name: 'unresolved direction after half a second of coasting',
    launchTurn: 'coast',
    afterTurn: { tick: 40, force: -0.55 },
    expected: false,
  },
  {
    name: 'vibration during coasting before a brake',
    launchTurn: 'coast',
    phase: 'traction',
    afterTurn: { tick: 65, force: 0.55, vibration: 0.18 },
    expected: false,
  },
  {
    name: 'vibration alone between two bursts of acceleration',
    launchTurn: 'coast',
    afterTurn: { tick: 80, force: -0.55, vibration: 0.18 },
    expected: false,
  },
  {
    name: 'alternating vibration while turning from 4 to 8 seconds',
    launchTurn: 'coast',
    phase: 'traction',
    extraTurn: [40, 80],
    afterTurn: { tick: 80, force: 0.55, vibration: 0.18 },
    expected: false,
  },
  {
    name: 'slower vibration while turning after an acceleration departure',
    moving: false,
    launchTurn: 'coast',
    phase: 'traction',
    extraTurn: [35, 80],
    afterTurn: { tick: 80, force: 0.55, vibration: 0.18, halfPeriod: 3 },
    expected: false,
  },
  {
    name: 'uninterrupted acceleration through a longer turn',
    launchTurn: 'continue',
    extraTurn: [35, 80],
    afterTurn: { tick: 80, force: -0.55 },
    expected: true,
  },
  {
    name: 'reacceleration after a brake immediately following a longer turn',
    launchTurn: 'continue',
    phase: 'traction',
    extraTurn: [35, 80],
    afterTurn: { tick: 80, force: 0.55 },
    expected: false,
  },
  {
    name: 'a reversal within the last second of a turn',
    launchTurn: 'continue',
    phase: 'traction',
    extraTurn: [35, 80],
    afterTurn: { tick: 72, force: 0.55 },
    expected: false,
  },
  {
    ...disturbedLaunch,
    name: 'two noisy opposite means followed by a brake during a turn',
    inMotion: false,
    extraTurn: [35, 80],
    disturbance: 'reversal',
    afterTurn: { tick: 80, force: 0.55 },
    expected: false,
  },
  {
    ...disturbedLaunch,
    name: 'opposing vibration throughout the turn before a brake',
    extraTurn: [35, 80],
    disturbance: 'noisy',
    afterTurn: { tick: 80, force: 0.55 },
    expected: false,
  },
  {
    ...disturbedLaunch,
    name: 'sustained drive after a turn with lateral motion',
    expected: true,
  },
  {
    ...disturbedLaunch,
    name: 'a launch from rest followed by a turn with lateral motion',
    inMotion: false,
    expected: false,
  },
  {
    ...disturbedLaunch,
    name: 'a turn with only longitudinal vibration',
    disturbance: 'longitudinal',
    expected: false,
  },
  {
    ...disturbedLaunch,
    name: 'lateral vibration without a turn',
    extraTurn: [35, 40],
    expected: false,
  },
  {
    ...disturbedLaunch,
    name: 'only one preceding block after handling',
    afterTurn: { tick: 80, force: 0.55 },
    expected: false,
  },
  {
    ...disturbedLaunch,
    name: 'a weaker opposite force after handling',
    afterTurn: { tick: 120, force: 0.31 },
    expected: false,
  },
  { name: 'gap at model boundary', gap: true, expected: false },
  { name: 'force before a held stop', held: true, expected: false },
])(
  'gradual release with $name',
  ({
    expected,
    wave = 'shrinking',
    etaSeconds = 50.3,
    moving = true,
    gap,
    held,
    ...options
  }) => {
    const run = replay();
    const trial = run.trial();
    const pressure = new BarometerWindow();
    if (moving) trial.startFromMovingFix(0);
    trial.guidanceLeg = { ...leg, etaSeconds, getDepartureSensorMs: () => 0 };
    const stops: number[] = [];
    for (let i = 0; i <= 550; i++) {
      const row = gradualBrakeSample(i, wave, {
        fieldUntil: 417,
        ...options,
      });
      trial.addField(i * 100, row.field);
      if (row.pressure) pressure.add(row.pressure.timeMs, row.pressure.hpa);
      if (gap && (i === 308 || i === 309)) continue;
      if (held && i === 40) trial.syncStopped(i * 100);
      if (held && i >= 100 && i < 113 && row.motion.acceleration) {
        row.motion.acceleration.x = -0.6;
        row.motion.accelerationIncludingGravity.x = -0.6;
      }
      const motion = readMotionSample(row.motion);
      if (!motion) throw new Error('Incomplete synthetic motion');
      const obs = trial.step(motion, true, undefined, pressure, row.motion);
      if (obs?.assistedPhase === 'stop' && (!held || i > 130)) {
        expect(obs.pressureReleaseConfirmed).toBe(true);
        expect(obs.stopProbability).toBeLessThan(0.5);
        expect(obs.guardedRestart).toBe('running');
        stops.push(obs.timeMs);
      }
    }
    run.verify();
    expect(stops).toEqual(expected ? [55000] : []);
  }
);

test.each([
  'complete',
  'earlier_force',
  'short_range',
  'legacy',
  'earlier brake',
  'coast across blocks',
  'disturbed launch',
])(
  'checkpoints preserve the earlier force and fail closed on missing data (%s)',
  (scenario) => {
    let trial = new ImuStopTrial();
    trial.startFromMovingFix(0);
    const pressure = new BarometerWindow();
    const guidance = {
      ...leg,
      etaSeconds: 50.3,
      getDepartureSensorMs: () => 0,
    };
    trial.guidanceLeg = guidance;
    const stops: number[] = [];
    for (let i = 0; i <= 550; i++) {
      const row = gradualBrakeSample(i, 'shrinking', {
        ...(scenario === 'disturbed launch' && disturbedLaunch),
        intermediate: scenario === 'earlier brake' ? 'brake' : undefined,
        ...(scenario === 'coast across blocks' && {
          launchTurn: 'coast',
          afterTurn: { tick: 45, force: -0.55 },
        }),
      });
      if (row.pressure) pressure.add(row.pressure.timeMs, row.pressure.hpa);
      trial.addField(i * 100, row.field);
      const motion = readMotionSample(row.motion);
      if (!motion) throw new Error('Incomplete synthetic motion');
      if (
        trial.step(motion, true, undefined, pressure)?.pressureReleaseConfirmed
      )
        stops.push(i * 100);
      // Within the first block, during the coast and one vote before release.
      if (
        i !== 260 &&
        i !== 545 &&
        !(scenario === 'disturbed launch' && [303, 330, 370].includes(i)) &&
        !(i === 282 && scenario === 'coast across blocks')
      )
        continue;
      const state = JSON.parse(
        JSON.stringify(
          { trial: ImuStopTrial.checkpoint(trial) },
          (key, value) =>
            i === 545 &&
            (key === scenario ||
              (scenario === 'legacy' &&
                (key === 'earlier_force' || key === 'short_range')))
              ? undefined
              : value
        )
      );
      const roundTrip = spawnSync(binary, [], {
        input: [
          JSON.stringify({ kind: 'restoreImu', state }),
          JSON.stringify({ kind: 'live', input: { op: 'checkpoint' } }),
        ].join('\n'),
        encoding: 'utf8',
      });
      if (roundTrip.status !== 0) throw new Error(roundTrip.stderr);
      const saved = JSON.parse(roundTrip.stdout.split('\n')[1]).trial;
      expect(saved.earlier_force).toEqual(state.trial.earlier_force ?? null);
      if (i === 282) {
        expect(saved.earlier_force.lastActive).toBeCloseTo(3.4);
        expect(saved.earlier_force.net.count).toBe(2);
        expect(saved.earlier_force.tentative[0]).toBeLessThan(0);
        expect(saved.earlier_force.drive).toBeNull();
      }
      if (scenario === 'earlier brake' && i === 545) {
        expect(saved.earlier_force.braking).toBe(true);
        expect(saved.earlier_force.drive[0]).toBeLessThan(0);
      }
      if (scenario === 'disturbed launch' && i >= 303 && i <= 370) {
        expect(saved.earlier_force.tentative[0]).toBeLessThan(0);
        expect(saved.earlier_force.drive).toBeNull();
        if (i === 303) {
          expect(saved.earlier_force.lateral).toBeGreaterThan(0);
          expect(saved.earlier_force.turn).toBeGreaterThan(15);
        } else {
          expect(saved.earlier_force.support.confirmed).toBe(i === 370);
        }
      }
      const restored = ImuStopTrial.checkpoint(
        ImuStopTrial.restore(state.trial)
      );
      expect(saved.tunnel.handling).toEqual(restored.tunnel.handling);
      trial = ImuStopTrial.restore(saved);
      trial.guidanceLeg = guidance;
    }
    expect(stops).toEqual(
      scenario === 'complete' || scenario === 'disturbed launch' ? [55000] : []
    );
  }
);

test.each([
  'rest',
  'quiet between scores',
  'restored',
  'legacy checkpoint',
  'traction',
  'lateral force',
  'traction during turn',
  'new leg',
  'no turn',
  'no attitude',
  'partial motion',
  'no departure',
  'missing ETA',
  'before ETA',
  'field never quiet',
  'field gap',
  'strong field',
  'strong field subsides',
  'stale pressure',
  'pressure drift',
  'renewed acceleration',
  'continued vibration',
] as const)(
  'rest following a turn without a tunnel pressure wave: %s',
  (scenario) => {
    const run = replay();
    const source = new ImuStopTrial();
    let trial = run.trial(source);
    const pressure = new BarometerWindow();
    let departureMs = scenario === 'no departure' ? null : 1000;
    trial.guidanceLeg = {
      ...leg,
      // The final eight seconds start exactly at ETA in the positive case.
      etaSeconds:
        scenario === 'missing ETA'
          ? null
          : scenario === 'before ETA'
            ? 51.001
            : 51,
      getDepartureSensorMs: () => departureMs,
    };
    const stops: number[] = [];
    for (let i = 0; i <= 600; i++) {
      const t = i * 100;
      const row = postTurnSample(i, scenario === 'traction');
      const motion = readMotionSample(row.motion);
      if (!motion) throw new Error('Incomplete synthetic motion');
      if (scenario === 'partial motion' && i === 510)
        trial.noteIncompleteMotion(t);
      // The ETA would still be satisfied, but the drive belongs to another leg.
      if (scenario === 'new leg' && i === 580) departureMs = 500;
      if (scenario === 'lateral force' && i > 360 && i <= 440) {
        if (!motion.acceleration) throw new Error('Missing acceleration');
        const { x: y, z } = motion.acceleration;
        motion.acceleration = { x: 0.01, y, z };
        motion.accelerationIncludingGravity = { x: 0.01, y, z: z + 9.81 };
      }
      if (scenario === 'traction during turn' && i > 460 && i <= 480) {
        if (!motion.rotation) throw new Error('Missing rotation');
        const yaw = motion.rotation.alpha;
        const x = -0.5 * Math.cos(yaw);
        const y = 0.5 * Math.sin(yaw);
        motion.acceleration = { x, y, z: 0 };
        motion.accelerationIncludingGravity = { x, y, z: 9.81 };
      }
      if (scenario === 'no turn') motion.rotationDegPerSecond = 0;
      if (scenario === 'no attitude' && i === 480) motion.rotation = undefined;
      if (scenario === 'renewed acceleration' && i > 550 && i <= 570) {
        motion.acceleration = { x: 0.6, y: 0, z: 0 };
        motion.accelerationIncludingGravity = { x: 0.6, y: 0, z: 9.81 };
      }
      if (scenario === 'continued vibration' && i > 570) {
        const z = 0.2 * (-1) ** i;
        motion.acceleration = { x: 0, y: 0, z };
        motion.accelerationIncludingGravity = { x: 0, y: 0, z: z + 9.81 };
      }
      if (scenario !== 'field gap' || i < 560 || i > 570) {
        const strong =
          (scenario === 'strong field' && i >= 580) ||
          (scenario === 'strong field subsides' && i >= 560 && i <= 570);
        // The window at 57.75 s is quiet. The two-second windows ending
        // at the consecutive 57.5 and 58.0 s scores are both noisy.
        const disturbed =
          i > 520 &&
          (scenario === 'field never quiet' ||
            scenario === 'quiet between scores');
        const quiet = scenario === 'quiet between scores' && i > 555 && i < 579;
        trial.addField(
          t,
          quiet
            ? 50
            : strong || disturbed
              ? 50 + (i % 2) * (strong ? 60 : 12)
              : row.field
        );
      }
      if (i % 10 === 0 && (scenario !== 'stale pressure' || i < 550))
        pressure.add(
          t,
          scenario === 'pressure drift' && i > 560 ? 1020.1 : 1020
        );
      const result = trial.step(motion, true, undefined, pressure);
      if (
        i === 580 &&
        (scenario === 'restored' || scenario === 'legacy checkpoint')
      ) {
        const state = ImuStopTrial.checkpoint(source);
        expect(state.field.quiet_score_ms).toBe(54500);
        if (scenario === 'legacy checkpoint')
          Reflect.deleteProperty(state.field, 'quiet_score_ms');
        trial = run.restoreTrial(state);
        trial.guidanceLeg = source.guidanceLeg;
      }
      if (result?.assistedPhase === 'stop') {
        expect(result.guardedRestart).toBe('running');
        expect(result.pressureReleaseConfirmed).toBe(true);
        stops.push(t);
      }
    }
    run.verify();
    expect(stops).toEqual(
      ['rest', 'quiet between scores', 'restored'].includes(scenario)
        ? [60000]
        : []
    );
  }
);

test('a short quiet field without a stop vote does not end a run before ETA', () => {
  const run = replay();
  const trial = run.trial();
  const pressure = new BarometerWindow();
  trial.startFromMovingFix(0);
  trial.guidanceLeg = { ...leg, etaSeconds: 42, getDepartureSensorMs: () => 0 };
  const stops: number[] = [];
  for (let i = 0; i <= 420; i++) {
    const t = i * 100;
    const quiet = i >= 350 && i <= 375;
    trial.addField(t, 50 + (quiet ? 0 : (i % 2) * 10));
    if (i % 10 === 0) pressure.add(t, i < 200 ? 1021 : 1020);
    const motion = sample(
      t,
      0.18 * Math.sin(i * 1.5),
      2,
      0,
      0.2 * Math.sin(i * 1.3)
    );
    if (trial.step(motion, true, undefined, pressure)?.pressureReleaseConfirmed)
      stops.push(t);
  }
  run.verify();
  expect(stops).toEqual([42000]);
});

test('a turn cannot release a pressure-only stop early during continued vibration', () => {
  const run = replay();
  const trial = run.trial();
  const pressure = new BarometerWindow();
  trial.startFromMovingFix(0);
  trial.guidanceLeg = { ...leg, etaSeconds: 42, getDepartureSensorMs: () => 0 };
  const stops: number[] = [];
  let yaw = 0;
  for (let i = 0; i <= 420; i++) {
    const t = i * 100;
    trial.addField(t, 50 + (i % 2) * (i < 370 ? 60 : 10));
    if (i % 10 === 0) pressure.add(t, i < 200 ? 1021 : 1020);
    const rate = i >= 380 ? 20 : 2;
    yaw += (rate * Math.PI) / 1800;
    const motion = sample(
      t,
      0.18 * Math.sin(i * 1.5),
      rate,
      0,
      0.2 * Math.sin(i * 1.3)
    );
    if (motion.rotation) motion.rotation.alpha = yaw;
    if (trial.step(motion, true, undefined, pressure)?.pressureReleaseConfirmed)
      stops.push(t);
  }
  run.verify();
  expect(stops).toEqual([42000]);
});

test('distance candidates recheck the ETA gate while stopped with both tracks near the station', () => {
  const run = replay();
  const estimator = run.estimator({ ...leg, etaSeconds: 80 });
  for (let i = 0; i <= 480; i++) {
    const x = i <= 100 ? 1 : i <= 300 ? 0 : i <= 400 ? -1 : 0;
    const value = estimator.step(sample(i * 100, x));
    if (i >= 440) expect(value.phase).toBe('stopped');
    expect(value.arrivalCandidate).toBe(i === 480);
  }
  run.verify();
});

test('the native stream and normalized Android input agree on calibration and short departures', () => {
  const { readMotionSample } = jest.requireActual<
    typeof import('../src/lib/imuShadowSensor')
  >('../src/lib/imuShadowSensor');
  const events: ImuEvent[] = [];
  const run = replay();
  const trial = run.trial();
  for (let i = 0; i <= 15; i++) {
    const timestamp = i / 10;
    const data = {
      interval: 100,
      orientation: 0 as const,
      acceleration: { x: 0.55, y: 0, z: 0, timestamp },
      accelerationIncludingGravity: {
        x: 0.55,
        y: 0,
        z: i === 7 ? -13 : -9.81,
        timestamp: i === 7 ? 0.6 : timestamp,
      },
      rawGravity: { x: 0, y: 0, z: 9.81, timestamp },
      rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      rotation: { alpha: 0, beta: 0, gamma: 0, timestamp },
    };
    const input = readMotionSample(data);
    if (!input) throw new Error('expected a complete frame');
    trial.step(input, false, undefined, undefined, data);
    events.push({
      kind: 'motion',
      sample: input,
      magnetic: false,
      diagnostics: true,
    });
  }
  expect(run.verify().deviceMotion).toBe(16);
  const { stdout, status } = spawnSync(binary, [], {
    input: `${events.map((e) => JSON.stringify(e)).join('\n')}\n`,
    encoding: 'utf8',
  });
  expect(status).toBe(0);
  const frames = stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(frames[1].calibrating).toBe(true);
  expect(frames[7].calibrating).toBe(true);
  expect(frames[11]).toMatchObject({
    calibrating: false,
    decision: { guardedRestart: 'running' },
  });
});

test.each([
  'turn during braking',
  'turn ended',
  'brief final turn',
  'turn without reversal',
  'coasting',
  'brake then coast',
  'reaccelerating',
  'missing attitude',
  'stale attitude',
  'invalid attitude',
  'sparse motion',
  'no fading',
  'incomplete motion',
  'new departure',
  'early stop',
  'strong field',
  'no tunnel wave',
  'pressure still varying',
  'settled before ETA',
  'late release',
] as const)('turning phone in a tunnel: %s', (scenario) => {
  const run = replay();
  const trial = run.trial();
  const pressure = new BarometerWindow();
  trial.startFromMovingFix(0);
  trial.guidanceLeg = {
    ...leg,
    etaSeconds:
      scenario === 'early stop'
        ? 50
        : scenario === 'settled before ETA'
          ? 45
          : 40,
    getDepartureSensorMs: () => (scenario === 'new departure' ? 20000 : 0),
  };
  const stops: number[] = [];
  for (let i = 0; i <= 400; i++) {
    const t = i * 100;
    trial.addField(t, 50 + (i % 2) * (scenario === 'strong field' ? 60 : 10));
    if (i % 10 === 0) {
      const drop = scenario === 'no tunnel wave' ? 0 : 1;
      const residual =
        scenario === 'pressure still varying'
          ? i % 20 === 0
            ? 0.4
            : 0.3
          : scenario === 'settled before ETA' || scenario === 'late release'
            ? 0.4
            : 0.18;
      pressure.add(t, i < 180 ? 1020 + drop : i < 300 ? 1020 : 1020 - residual);
    }
    if (scenario === 'sparse motion' && (i === 275 || i === 276)) continue;
    if (scenario === 'incomplete motion' && i === 275) {
      trial.noteIncompleteMotion(t);
      continue;
    }
    // Half a turn would reverse the sign in phone coordinates even on
    // a moving train. Only a real reversal should survive the projection.
    const finalTurn =
      scenario === 'turn ended'
        ? Number.POSITIVE_INFINITY
        : scenario === 'brief final turn'
          ? 390
          : 360;
    const yaw =
      Math.PI *
      (Math.max(0, Math.min(1, (i - 240) / 40)) +
        Math.max(0, (i - finalTurn) / 40));
    let force = i < 280 ? -0.6 : i < 360 ? 0.5 : 0.2;
    if (scenario === 'turn without reversal') force = Math.abs(force);
    if (
      scenario === 'coasting' ||
      (scenario === 'brake then coast' && i >= 280)
    )
      force = 0;
    if (scenario === 'no fading' && i >= 360) force = 0.5;
    if (scenario === 'reaccelerating' && i >= 360) force = 0.8;
    const motion = sample(
      t,
      force * Math.cos(yaw),
      (i >= 240 && i < 280) || i > finalTurn ? 45 : 0,
      -force * Math.sin(yaw)
    );
    if (scenario === 'missing attitude' && i === 260)
      motion.rotation = undefined;
    else if (motion.rotation) {
      motion.rotation.alpha =
        scenario === 'invalid attitude' && i === 220 ? Number.NaN : yaw;
      if (scenario === 'stale attitude' && i === 260)
        motion.rotation.timestamp = 0;
    }
    const obs = trial.step(motion, true, undefined, pressure);
    if (obs?.pressureReleaseConfirmed) stops.push(t);
  }
  run.verify();
  if (scenario === 'turn during braking' || scenario === 'late release') {
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBeGreaterThanOrEqual(36000);
    if (scenario === 'late release') expect(stops[0]).toBe(40000);
  } else expect(stops).toEqual([]);
});

test.each([
  'quiet release',
  'scored release',
  'before ETA',
  'no tunnel wave',
  'pressure still changing',
  'field still changing',
  'missing attitude',
  'interrupted brake',
  'no turn during braking',
  'turn without reversal',
  'rebound drifts sideways',
  'short brake',
  'no decay',
  'reaccelerating',
] as const)('phone settles between braking and release: %s', (scenario) => {
  const run = replay();
  const trial = run.trial();
  const pressure = new BarometerWindow();
  trial.startFromMovingFix(0);
  trial.guidanceLeg = {
    ...leg,
    etaSeconds: scenario === 'before ETA' ? 40.001 : 40,
    getDepartureSensorMs: () => 0,
  };
  const stops = [];
  let yaw = 0;
  for (let i = 0; i <= 400; i++) {
    const t = i * 100;
    const noisy = i < 380 || scenario === 'field still changing';
    trial.addField(t, 50 + (i % 2) * (noisy ? 10 : 1));
    if (i % 10 === 0) {
      const wave = i < 180 && scenario !== 'no tunnel wave';
      const drift = scenario === 'pressure still changing' && i >= 390;
      pressure.add(t, wave ? 1021 : i < 300 || drift ? 1020 : 1019.84);
    }
    // Rotate through 180 degrees during the first half of the brake.
    // Compute both phone axes from the same rate as the measured attitude.
    const turning =
      i > 160 && i <= 200 && scenario !== 'no turn during braking';
    const rate = turning ? 45 : (i <= 320 ? 4 : 2) * (1 + Math.cos(i));
    yaw += (rate * Math.PI) / 1800;
    if (scenario === 'interrupted brake' && i === 185) {
      trial.noteIncompleteMotion(t);
      continue;
    }
    const brakeEnds = scenario === 'short brake' ? 200 : 240;
    let force =
      i <= brakeEnds ? -0.8 : i <= 360 ? -0.1 : i <= 380 ? 0.48 : 0.34;
    if (scenario === 'turn without reversal') force = Math.abs(force);
    if (scenario === 'no decay' && i > 380) force = 0.48;
    if (scenario === 'reaccelerating' && i > 395) force = 0.8;
    force += 0.1 * Math.sin(i * 1.5);
    const vibration = scenario === 'scored release' ? 0.6 : 0.3;
    // Two aligned release windows can straddle the perpendicular to braking.
    const direction =
      scenario === 'rebound drifts sideways' && i > 360
        ? yaw - ((i <= 380 ? 78 : 102) * Math.PI) / 180
        : yaw;
    const motion = sample(
      t,
      force * Math.cos(direction),
      rate,
      -force * Math.sin(direction),
      (i <= 320 ? vibration : 0.15) * Math.sin(i * 2.4)
    );
    if (scenario === 'missing attitude' && i === 185)
      motion.rotation = undefined;
    else if (motion.rotation) motion.rotation.alpha = yaw;
    const decision = trial.step(motion, true, undefined, pressure);
    if (decision?.pressureReleaseConfirmed)
      stops.push([t, decision.tunnelStop]);
  }
  run.verify();
  if (scenario === 'quiet release') expect(stops).toEqual([[40000, undefined]]);
  else if (scenario === 'scored release')
    expect(stops).toEqual([[40000, 'scoredRebound']]);
  else expect(stops).toEqual([]);
});

// Drive both horizontal components, angular speed and attitude from the
// same turn. Only the attitude sensor can lag the motion sample.
const spin = {
  reversal: true,
  turn: 45,
  finalTurn: 300,
  recent: 0.2,
  current: 0.2,
  delay: 0,
};
const turnBack = { ...spin, turn: -135, finalTurn: 135 };
test.each([
  { ...spin, stop: true },
  { ...spin, current: 0.8, stop: false },
  { ...spin, finalTurn: 45, current: 0.8, stop: false },
  // Six quiet samples end both runs. The preceding 15 samples put the
  // two-second mean just below or above 0.55 m/s².
  { ...turnBack, recent: 0.68, stop: true },
  { ...turnBack, recent: 0.7, stop: false },
  { ...turnBack, reversal: false, stop: false },
  { ...turnBack, reversal: false, delay: 4, stop: false },
  { ...turnBack, delay: 1, stop: true },
  { ...turnBack, turn: -149, finalTurn: 149, delay: 1, stop: true },
  { ...turnBack, turn: -150, finalTurn: 150, delay: 1, stop: false },
])(
  'reversal=$reversal, turn=$turn to $finalTurn deg/s, force=$recent to $current, attitude delay=$delay ticks',
  ({ reversal, turn, finalTurn, recent, current, delay, stop }) => {
    const run = replay();
    const trial = run.trial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = { ...leg, getDepartureSensorMs: () => 0 };
    const stops: number[] = [];
    const angles: number[] = [];
    for (let i = 0; i <= 400; i++) {
      const t = i * 100;
      trial.addField(t, 50 + (i % 2) * 10);
      if (i % 10 === 0) {
        pressure.add(t, i < 180 ? 1021 : i < 300 ? 1020 : 1019.6);
      }
      // Turn back throughout release, or spin only as acceleration resumes.
      let rate = i > 240 && i <= 280 ? turn : 0;
      if (turn < 0 && i > 280) rate = finalTurn;
      if (turn > 0 && i > 360) rate = i > 395 ? finalTurn : turn;
      const yaw = (angles[i - 1] ?? 0) + (rate * Math.PI) / 1800;
      angles.push(yaw);
      let force = i < 360 ? 0.5 : 0.2;
      if (i < 280) force = reversal ? -0.6 : 0.6;
      if (i >= 380) force = i < 395 ? recent : current;
      const motion = sample(
        t,
        force * Math.cos(yaw),
        Math.abs(rate),
        -force * Math.sin(yaw)
      );
      const pose = Math.max(0, i - delay);
      motion.rotation = {
        alpha: angles[pose],
        beta: 0,
        gamma: 0,
        timestamp: pose / 10,
      };
      if (
        trial.step(motion, true, undefined, pressure)?.pressureReleaseConfirmed
      )
        stops.push(t);
    }
    run.verify();
    expect(stops).toEqual(stop ? [40000] : []);
  }
);

test.each([
  0.25,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
])('trial checkpoints keep only complete finite attitudes (%s)', (angle) => {
  const trial = new ImuStopTrial();
  for (let i = 0; i <= 20; i++) trial.step(sample(i * 100, 1));
  const rotation = { alpha: 0, beta: angle, gamma: -1, timestamp: 2.1 };
  trial.step({ ...sample(2100), rotation });
  const state = ImuStopTrial.checkpoint(trial);
  const brake = state.guarded.base.brake;
  if (!brake) throw new Error('Expected a calibrated departure');
  // Both kinds of brake evidence can outlive their source frames.
  brake.scored = {
    start: 2000,
    end: 2100,
    last: 2100,
    peak: 0.8,
    aligned: true,
    attitude: rotation,
    turn: 0,
    rebound: null,
    settled: null,
    direction: null,
  };
  brake.vetoed = { time: 2100, attitude: rotation, handled: false };
  const saved = ImuStopTrial.checkpoint(ImuStopTrial.restore(state));
  const expected = Number.isFinite(angle) ? rotation : undefined;
  expect(saved.previous?.rotation).toEqual(expected);
  expect(saved.frames.at(-1)?.attitude).toEqual(expected);
  expect(saved.guarded.base.brake?.scored?.attitude).toEqual(expected);
  expect(saved.guarded.base.brake?.vetoed?.attitude).toEqual(expected);
  const restored = spawnSync(binary, [], {
    input: JSON.stringify({ kind: 'restoreImu', state: { trial: saved } }),
    encoding: 'utf8',
  });
  if (restored.status !== 0) throw new Error(restored.stderr);
  expect(JSON.parse(restored.stdout)).toBeNull();
});

test('checkpoints carry calibration, braking and restart across both engines', () => {
  const { motion } = profileScenario();
  const trial = new ImuStopTrial();
  const pressure = new BarometerWindow();
  const times = [6, 15, 300, 388, 494, 1000, 1120, 1205];
  const inputs: string[] = [];
  const states = new Map<number, number>();
  const expected: ReturnType<typeof trial.step>[] = [];
  const compare: CompareImu = (event) => inputs.push(JSON.stringify(event));
  const reference = compareTrial(trial, compare);
  reference.guidanceLeg = {
    ...leg,
    getDepartureSensorMs: () => 100,
    getMidLegStartMs: () => 0,
  };
  for (const [i, { sample }] of motion.entries()) {
    if (i % 10 === 0) pressure.add(sample.timeMs, 1010 + i / 1000);
    reference.addField(sample.timeMs, 42);
    expected.push(reference.step(sample, true, undefined, pressure));
    if (times.includes(i)) {
      states.set(inputs.length, i);
      inputs.push(
        JSON.stringify({ kind: 'live', input: { op: 'checkpoint' } })
      );
    }
  }
  const output = spawnSync(binary, [], {
    input: inputs.join('\n'),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (output.status !== 0) throw new Error(output.stderr);
  const rows = output.stdout.trimEnd().split('\n');
  for (const [index, i] of states) {
    const state = JSON.parse(rows[index]);
    const copy = ImuStopTrial.restore(state.trial);
    copy.guidanceLeg = reference.guidanceLeg;
    expect(copy.lastMotionTimeMs).toBe(i * 100);
    const next = ImuStopTrial.checkpoint(copy);
    const resumed = spawnSync(binary, [], {
      input: [
        JSON.stringify({ kind: 'restoreImu', state: { trial: next } }),
        JSON.stringify({ kind: 'live', input: { op: 'checkpoint' } }),
      ].join('\n'),
      encoding: 'utf8',
    });
    if (resumed.status !== 0) throw new Error(resumed.stderr);
    expect(JSON.parse(resumed.stdout.split('\n')[1])).toEqual(state);
    const window = new BarometerWindow();
    for (let j = 0; j <= i; j += 10) window.add(j * 100, 1010 + j / 1000);
    const series = {
      ...window,
      seriesId: state.trial.series,
      observeClock: (t: number) => window.observeClock(t),
      evidence: (t: number) => window.evidence(t),
      recentRangeHpa: (t: number) => window.recentRangeHpa(t),
      lastDeliveredRangeHpa: (t: number) => window.lastDeliveredRangeHpa(t),
    };
    for (let j = i + 1; j < Math.min(i + 151, motion.length); j++) {
      const { sample } = motion[j];
      if (j % 10 === 0) window.add(sample.timeMs, 1010 + j / 1000);
      copy.addField(sample.timeMs, 42);
      const actual = copy.step(sample, true, undefined, series);
      expect(imuDifference(expected[j], actual)).toBeNull();
    }
  }
});
