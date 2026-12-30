import type { DeviceMotionMeasurement } from 'expo-sensors';

export type GradualBrakeOptions = {
  forces?: readonly [number, number, number];
  fieldUntil?: number;
  phase?: 'braking' | 'traction';
  intermediate?: 'brake' | 'longBrake' | 'resume';
  launch?: number;
  inMotion?: boolean;
  launchTurn?: 'coast' | 'continue';
  disturbance?: 'reversal' | 'noisy' | 'lateral' | 'longitudinal';
  extraTurn?: readonly [from: number, until: number];
  afterTurn?: {
    tick: number;
    force: number;
    vibration?: number;
    halfPeriod?: number;
  };
};

// At 53 s the pressure clock reads 50.3 s. Over the last two seconds
// the 15 s range sheds the observations delivered at 38 and 39 s.
export function gradualBrakeSample(
  i: number,
  wave: 'settled' | 'shrinking' | 'plateau' | 'drift',
  {
    forces = [0.4, 0.23, 0.05],
    fieldUntil = 390,
    phase = 'braking',
    intermediate,
    launch = 0.8,
    inMotion,
    launchTurn,
    disturbance,
    extraTurn,
    afterTurn,
  }: GradualBrakeOptions = {}
) {
  const timestamp = i / 10;
  const turn = launchTurn ? Math.min(9, Math.max(i - 25, 0)) : 0;
  const extra = extraTurn
    ? Math.max(0, Math.min(i + 1, extraTurn[1]) - extraTurn[0])
    : 0;
  const yaw = ((turn + extra + Math.max(i - 510, 0)) * Math.PI) / 30;
  const rotating =
    (launchTurn && i > 25 && i < 35) ||
    (extraTurn && i >= extraTurn[0] && i < extraTurn[1]) ||
    i > 510;
  // Accelerate, coast, then brake. A second turn accompanies release.
  let force = 0;
  if (inMotion && i < 10) force = -0.55;
  if (i >= 10 && i < 35) force = -launch;
  if (launchTurn === 'continue' && i >= 35 && i < 100) force = -0.55;
  if (i > 350) force = 0.48;
  if (i > 430) force = forces[0];
  if (i > 470) force = forces[1];
  if (i > 510) force = forces[2];
  force += 0.05 * Math.sin(i * 1.1);
  // Keep the turn, pressure, magnetic field and initial departure identical.
  if (i > 350 && phase === 'traction') force = -force;
  // A temporary brake before renewed traction must not reverse the train axis.
  if (
    intermediate &&
    i >= 160 &&
    i < (intermediate === 'longBrake' ? 240 : 200)
  )
    force = 0.55;
  if (intermediate === 'resume' && i >= 240 && i < 280) force = -0.55;
  // Vary the end of coasting relative to the four-second boundary.
  if (afterTurn?.vibration && i >= 35 && i < afterTurn.tick)
    force =
      afterTurn.vibration * (-1) ** Math.floor(i / (afterTurn.halfPeriod ?? 1));
  let lateral = 0;
  if (disturbance && i >= 40 && i < 120) {
    if (disturbance === 'reversal' || disturbance === 'noisy') {
      // Two opposite one-second means, each with coherence 2/3.
      force = (i < 50 ? -0.2 : 0.2) + 0.3 * (-1) ** i;
      if (disturbance === 'reversal' && i >= 60) force = 0.55;
    } else {
      // The first two seconds of the turn either disturb the axis or
      // merely shake the phone along it. The quieter samples are identical.
      force = i < 80 ? 0.4 : 0.2;
      if (i < 60) {
        if (disturbance === 'lateral') lateral = 0.5 * (-1) ** i;
        else force += 0.55 * (-1) ** i;
      }
    }
  }
  if (afterTurn && i >= afterTurn.tick && i < afterTurn.tick + 40)
    force = afterTurn.force;
  const x = force * Math.cos(yaw) + lateral * Math.sin(yaw);
  const y = -force * Math.sin(yaw) + lateral * Math.cos(yaw);
  const z = 0.05 * Math.sin(i * 2.4);
  const motion = {
    acceleration: { x, y, z, timestamp },
    accelerationIncludingGravity: { x, y, z: z + 9.81, timestamp },
    rotationRate: { alpha: rotating ? 60 : 0, beta: 0, gamma: 0, timestamp },
    rotation: { alpha: yaw, beta: 0, gamma: 0, timestamp },
  } as DeviceMotionMeasurement;
  const field = 50 + (i % 2) * (i <= fieldUntil ? 60 : 10);
  let hpa = 1020;
  if (i < 380) hpa += 1.5;
  else if (i < 500) {
    if (wave === 'settled') hpa += 0.2;
    else if (i === 380) hpa += 0.6;
    else if (i === 390 && wave !== 'plateau') hpa += 0.48;
    else hpa += 0.35;
  } else if (i >= 540 && wave !== 'settled')
    hpa += wave === 'drift' ? 0.15 : 0.08;
  const pressure =
    i >= 30 && i % 10 === 0 ? { timeMs: i * 100 - 2700, hpa } : null;
  return { motion, field, pressure };
}

// On a short run the pressure can stay flat throughout. Brake for eight
// seconds, turn the phone, then let the vibration subside. The magnetic
// field is quiet only briefly after the turn.
export function postTurnSample(i: number, traction = false) {
  const timestamp = i / 10;
  const turning = i > 440 && i <= 520;
  const yaw = (Math.min(80, Math.max(0, i - 440)) * Math.PI) / 30;
  const vibration = Math.sin(i * 1.1);
  let force = 0.3 * vibration;
  if (i < 10) force = 0;
  else if (i <= 70) force = -0.65;
  else if (i > 520) force = (i <= 560 ? 0.12 : 0.04) * vibration;
  else if (turning) force = 1.4 * vibration;
  else if (i > 360) force = (i <= 400 ? 0.43 : 0.25) * (traction ? -1 : 1);
  const x = force * Math.cos(yaw);
  const y = -force * Math.sin(yaw);
  const vertical = turning ? 1.8 : i <= 440 ? 0.32 : i <= 560 ? 0.12 : 0.04;
  const z = vertical * Math.sin(i * 2.4);
  const motion = {
    acceleration: { x, y, z, timestamp },
    accelerationIncludingGravity: { x, y, z: z + 9.81, timestamp },
    rotationRate: { alpha: turning ? 60 : 0, beta: 0, gamma: 0, timestamp },
    rotation: { alpha: yaw, beta: 0, gamma: 0, timestamp },
  } as DeviceMotionMeasurement;
  const field = 50 + (i % 2) * (i <= 520 ? 60 : i <= 550 ? 0 : 12);
  return { motion, field };
}

export const handlingStopCases = [
  ['rest after turning', true],
  ['traction before turning', false],
  ['gradual release', true],
  ['gradual release with pressure drift', false],
  ['gradual release of traction', false],
  ['gradual release of renewed traction', false],
  ['gradual release after short coasting', false],
  ['stale gravity', false],
  ['missing rotation', false],
  ['missing acceleration', false],
  ['missing acceleration just after strong field', false],
  ['fresh strong field after missing acceleration', true],
  ['incomplete startup', true],
  ['duplicate', true],
  ['out of order', true],
  ['complete', true],
] as const;

export function feedHandlingStop(
  scenario: (typeof handlingStopCases)[number][0],
  motion: (data: DeviceMotionMeasurement) => void,
  field: (timeMs: number, magnitude: number) => void,
  pressure: (timeMs: number, hpa: number) => void
) {
  if (
    scenario === 'rest after turning' ||
    scenario === 'traction before turning'
  ) {
    for (let i = 0; i <= 600; i++) {
      const row = postTurnSample(i, scenario === 'traction before turning');
      field(i * 100, row.field);
      if (i % 10 === 0) pressure(i * 100, 1020);
      motion(row.motion);
    }
    return;
  }
  if (scenario.startsWith('gradual release')) {
    const wave =
      scenario === 'gradual release with pressure drift'
        ? 'drift'
        : 'shrinking';
    const options: GradualBrakeOptions = {};
    if (scenario === 'gradual release of traction') options.phase = 'traction';
    if (scenario === 'gradual release of renewed traction') {
      options.phase = 'traction';
      options.intermediate = 'brake';
    }
    if (scenario === 'gradual release after short coasting') {
      options.phase = 'traction';
      options.launchTurn = 'coast';
      options.afterTurn = { tick: 55, force: 0.55 };
    }
    for (let i = 0; i <= 550; i++) {
      const row = gradualBrakeSample(i, wave, options);
      field(i * 100, row.field);
      if (row.pressure) pressure(row.pressure.timeMs, row.pressure.hpa);
      motion(row.motion);
    }
    return;
  }
  // The field settles before the pressure window clears at 33 s. Only the
  // handling path can confirm a stop by 35 s, before the five-second timer.
  const primary = jest.replaceProperty(
    jest.requireActual<typeof import('../../../assets/imu/stop-forest.json')>(
      '../../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.24]]]
  );
  const release = jest.replaceProperty(
    jest.requireActual<
      typeof import('../../../assets/imu/brake-release-forest.json')
    >('../../../assets/imu/brake-release-forest.json'),
    'trees',
    [[[0.5]]]
  );
  try {
    if (scenario === 'incomplete startup')
      motion({ acceleration: null } as DeviceMotionMeasurement);
    for (let i = 0; i <= 350; i++) {
      const timestamp = i / 10;
      const x = i >= 10 && i < 35 ? 0.6 : 0.2 * (-1) ** i;
      field(i * 100, 50 + (i % 2) * (i <= 300 ? 60 : 10));
      if (i % 10 === 0) pressure(i * 100, i < 180 ? 1021 : 1020);
      const sample = {
        acceleration: { x, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
        rotationRate: {
          alpha: i >= 310 ? 60 : 0,
          beta: 0,
          gamma: 0,
          timestamp,
        },
      } as DeviceMotionMeasurement;
      // At 30.2 s the next two-second field window still includes the
      // strong variation that ended at 30 s. At 27.2 s it can build anew.
      if (
        (i === 302 &&
          scenario === 'missing acceleration just after strong field') ||
        (i === 272 &&
          scenario === 'fresh strong field after missing acceleration')
      )
        sample.acceleration = null;
      if (i === 342) {
        if (scenario === 'missing rotation') sample.rotationRate = null;
        if (scenario === 'missing acceleration') sample.acceleration = null;
        if (scenario === 'stale gravity') {
          sample.accelerationIncludingGravity.timestamp = timestamp - 1;
        }
        if (scenario === 'duplicate' || scenario === 'out of order') {
          motion({
            acceleration: {
              x,
              y: 0,
              z: 0,
              timestamp: scenario === 'duplicate' ? 34.1 : 34,
            },
          } as DeviceMotionMeasurement);
        }
      }
      motion(sample);
    }
  } finally {
    primary.restore();
    release.restore();
  }
}
