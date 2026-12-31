import {
  type GradualBrakeOptions,
  gradualBrakeSample,
} from '../utils/test/handlingStop';
import { BarometerWindow } from './barometerWindow';
import { readMotionSample } from './imuShadowSensor';
import {
  ImuStopTrial,
  type StopScoreDiagnostic,
  type StopTrialPhase,
} from './imuStopTrial';

const sample = (i: number) => {
  const x = i < 40 ? 0 : i < 60 ? 0.5 : Math.sin(i * 1.1) * 0.7;
  return {
    timeMs: i * 100,
    acceleration: { x, y: 0, z: 0 },
    accelerationIncludingGravity: { x, y: 0, z: 9.81 },
    rotationDegPerSecond: 0,
  };
};

test('frozen stop score uses only trailing samples and keeps the missing-field reference', () => {
  const trial = new ImuStopTrial();
  for (let i = 0; i < 240; i++) trial.step(sample(i));
  trial.addField(24500, 50); // Delivered before the motion callback but acquired later.
  const score = trial.step(sample(240));
  expect(score?.stopProbability).toBeCloseTo(0.1337398884185849, 12);
  expect(score).toMatchObject({
    baseline: 'running',
    magnetic: 'running',
    magneticSd: null,
    vetoEvidence: false,
  });
  expect(trial.step(sample(240))).toBeNull();
  expect(trial.step(sample(251))).toBeNull(); // missing 1 s of motion
});

test('keeps the independent magnetic veto across an incomplete motion callback', () => {
  const trial = new ImuStopTrial();
  for (let i = 0; i < 240; i++) {
    trial.addField(i * 100, 20 + 12 * (i % 2));
    if (i === 238) {
      trial.noteIncompleteMotion(23_800);
      expect(trial.lastMotionTimeMs).toBe(23_700);
      expect(trial.addField(23_800, 50)).toBe(false);
    } else {
      trial.step(sample(i), true);
    }
  }
  trial.addField(24_000, 20);
  const score = trial.step(sample(240), true);
  expect(score?.magneticSd).toBeCloseTo((12 * Math.sqrt(110)) / 21, 10);
  expect(score?.vetoEvidence).toBe(true);
});

test.each([true, false])(
  'magnetic suppression in guidance follows the toggle (%s)',
  (enabled) => {
    jest.isolateModules(() => {
      jest.doMock('../../assets/imu/stop-forest.json', () => ({
        sourceSha256: 'test',
        trees: [[[1]]],
      }));
      try {
        const { ImuStopTrial: Trial } =
          jest.requireActual<typeof import('./imuStopTrial')>('./imuStopTrial');
        const entries: StopScoreDiagnostic[] = [];
        const trial = new Trial((entry) => entries.push(entry));
        for (let i = 0; i < 250; i++) {
          trial.addField(i * 100, 20 + 12 * (i % 2));
          trial.step(sample(i), enabled);
        }
        trial.addField(25000, 20);
        const scored = trial.step(sample(250), enabled);
        expect(scored?.magneticSd).toBeCloseTo((12 * Math.sqrt(110)) / 21, 10);
        expect(scored).toMatchObject({
          baseline: 'stop',
          magnetic: 'running',
          guardedRestart: enabled ? 'running' : 'stop',
          vetoEvidence: true,
          guardedMagneticVeto: enabled ? true : null,
        });
        expect(entries.at(-1)).toMatchObject({
          kind: 'score',
          sensorMs: 25000,
          probability: 1,
          magneticVeto: enabled ? true : null,
          aboveThresholdMs: enabled ? null : 1000,
        });
        // After field updates cease, the same frozen score can confirm both arms.
        let last: ReturnType<ImuStopTrial['step']> = null;
        for (let i = 251; i <= 275; i++)
          last = trial.step(sample(i), enabled) ?? last;
        expect(last).toMatchObject({
          magnetic: 'stop',
          magneticSd: null,
          guardedMagneticVeto: null,
          vetoEvidence: false,
        });
      } finally {
        jest.dontMock('../../assets/imu/stop-forest.json');
      }
    });
  }
);

test.each([
  'release',
  'release between score ticks',
  'smooth residual',
  'weak vote',
  'missing motion',
  'no vibration',
  'jolt before departure',
  'active field',
  'tunnel wave',
  'platform start',
] as const)(
  'checks a brake release before the primary model is ready (%s)',
  (scenario) => {
    const auxiliary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[scenario === 'weak vote' ? 0.49 : 0.8]]]
    );
    try {
      const trial = new ImuStopTrial();
      const pressure = new BarometerWindow();
      let departure: number | null = null;
      trial.guidanceLeg = {
        distanceM: null,
        etaSeconds: 90,
        getDepartureSensorMs: () => departure,
        getMidLegStartMs: () => (scenario === 'platform start' ? null : 0),
      };
      const stops: number[] = [];
      // The residual drops below 85% of the impulse at 16.2 s, between
      // the 16 s and 16.5 s checks used by the original warm-up path.
      const between = scenario === 'release between score ticks';
      const peakEnd = between ? 156 : 140;
      for (let i = 0; i <= (between ? 164 : 160); i++) {
        const t = i * 100;
        const initial =
          scenario === 'jolt before departure' ? (i <= 10 ? -0.4 : -0.1) : -0.8;
        const residual = scenario === 'smooth residual' ? 0.4 : 0.25;
        const x =
          i <= 20 ? initial : i <= 120 ? -0.1 : i <= peakEnd ? 0.6 : residual;
        const z = i <= 20 && scenario !== 'no vibration' ? 0.2 * (-1) ** i : 0;
        if (scenario === 'missing motion' && i === 80)
          trial.noteIncompleteMotion(t);
        if (scenario === 'active field') trial.addField(t, 40 + 8 * (i % 2));
        if (scenario === 'tunnel wave' && i % 10 === 0)
          pressure.add(t, i < 120 ? 1020 : 1020.5);
        const obs = trial.step(
          {
            timeMs: t,
            acceleration: { x, y: 0, z },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 + z },
            rotationDegPerSecond: 3,
          },
          true,
          undefined,
          pressure
        );
        if (!obs) continue;
        expect(obs.stopProbability).toBeNull();
        if (obs.guardedRestart === 'running')
          departure ??= obs.accelerationStartMs ?? t;
        if (obs.guardedRestart === 'stop') {
          expect(obs.midLegStopConfirmed).toBe(true);
          stops.push(t);
        }
      }
      expect(departure).not.toBeNull();
      expect(stops).toEqual(
        between ? [16200] : scenario === 'release' ? [16000] : []
      );
    } finally {
      auxiliary.restore();
    }
  }
);

test.each([
  'braking',
  'coasting',
  'sustained',
  'braking with vibration',
  'shaking',
  'smooth',
  'smooth release',
  'smooth release without agreement',
  'noisy departure',
  'rising acceleration during handling',
] as const)(
  'checks the motion behind a sustained mid-leg stop score (%s)',
  (scenario) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.1]]]
    );
    const rest = [
      'shaking',
      'smooth',
      'smooth release',
      'noisy departure',
      'rising acceleration during handling',
    ].includes(scenario)
      ? 0.9
      : scenario === 'braking with vibration'
        ? 0.2
        : 0.4;
    const auxiliary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[rest]]]
    );
    try {
      const trial = new ImuStopTrial();
      let departure: number | null = null;
      trial.guidanceLeg = {
        distanceM: null,
        etaSeconds: scenario === 'braking with vibration' ? 60 : 50,
        getDepartureSensorMs: () => departure,
        getMidLegStartMs: () => 0,
      };
      const stops: number[] = [];
      const longer =
        scenario === 'sustained' || scenario === 'braking with vibration';
      const tail = scenario.startsWith('smooth release');
      const end = tail ? 325 : longer ? 310 : 300;
      for (let i = 0; i <= end; i++) {
        const motion = sample(i);
        // A late start can miss the initial acceleration. At the same
        // primary score a sustained brake is stronger evidence than coasting.
        const shaking = scenario === 'shaking' && i >= 275;
        const x = shaking
          ? 4 * (-1) ** i
          : i >= 140 && i < 230
            ? scenario === 'coasting' || scenario === 'sustained'
              ? -0.35
              : -0.9
            : 0.2 * (-1) ** i;
        // Low vibration during a gentle, uninterrupted acceleration is
        // not evidence that the train has stopped.
        motion.acceleration.x = motion.accelerationIncludingGravity.x =
          scenario === 'smooth' && i >= 260 ? -0.4 : x;
        if (tail && i >= 260) {
          // The high stop score is held during a slow decrease in force.
          // It may resume at rest only while both models still agree.
          motion.acceleration.x = motion.accelerationIncludingGravity.x =
            -0.39 + Math.max(0, i - 290) * 0.01;
          if (i === 320) primary.replaceValue([[[0.58]]]);
        }
        const rising = scenario === 'rising acceleration during handling';
        if ((scenario === 'noisy departure' || rising) && i >= 250) {
          // A lateral shake breaks short-term coherence but the mean
          // acceleration still points forward in both two-second windows.
          motion.acceleration.x = motion.accelerationIncludingGravity.x =
            rising && i < 280 ? 0.4 : 0.9;
          motion.acceleration.y = motion.accelerationIncludingGravity.y =
            (-1) ** i;
        }
        motion.rotationDegPerSecond = shaking ? 60 : 3;
        if (i === 290) primary.replaceValue([[[0.8]]]);
        const obs = trial.step(motion, true);
        if (!obs) continue;
        if (obs.guardedRestart === 'running')
          departure ??= obs.accelerationStartMs ?? i * 100;
        expect(obs.guardedMagneticVeto).toBeNull();
        if (obs.guardedRestart === 'stop') {
          expect(obs.midLegStopConfirmed).toBe(true);
          stops.push(i * 100);
        }
      }
      expect(departure).toBeGreaterThan(0);
      const accepted =
        scenario === 'braking' || longer || scenario === 'smooth release';
      expect(stops).toEqual(accepted ? [end * 100] : []);
    } finally {
      auxiliary.restore();
      primary.restore();
    }
  }
);

test.each(['agreed', 'weak rest', 'broken streak', 'still shaking'] as const)(
  'waits for two seconds of stop evidence across phone handling (%s)',
  (scenario) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.1]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[scenario === 'weak rest' ? 0.69 : 0.9]]]
    );
    try {
      const trial = new ImuStopTrial();
      let departure: number | null = null;
      trial.guidanceLeg = {
        distanceM: null,
        etaSeconds: 90,
        getDepartureSensorMs: () => departure,
        getMidLegStartMs: () => 0,
      };
      const stops = [];
      for (let i = 0; i <= 310; i++) {
        // The first clear score at 30.5 s has only 1.5 s of support.
        // The next score must still agree before the stop can be confirmed.
        const shaking = i >= 268 && (i <= 289 || scenario === 'still shaking');
        const motion = sample(i);
        const x = shaking ? 4 * (-1) ** i : i <= 20 ? -0.8 : 0.2 * (-1) ** i;
        motion.acceleration.x = motion.accelerationIncludingGravity.x = x;
        motion.rotationDegPerSecond = shaking ? 60 : 3;
        if (i >= 290)
          primary.replaceValue([
            [[scenario === 'broken streak' && i === 305 ? 0.4 : 0.8]],
          ]);
        const obs = trial.step(motion, true);
        if (obs?.guardedRestart === 'running')
          departure ??= obs.accelerationStartMs ?? motion.timeMs;
        if (obs?.midLegStopConfirmed) stops.push(motion.timeMs);
      }
      expect(departure).not.toBeNull();
      expect(stops).toEqual(scenario === 'agreed' ? [31000] : []);
    } finally {
      auxiliary.restore();
      primary.restore();
    }
  }
);

test.each([
  'release',
  'short score',
  'interruption',
  'different run',
  'no release',
])('rechecks a stop score withheld during phone handling (%s)', (scenario) => {
  const primary = jest.replaceProperty(
    jest.requireActual('../../assets/imu/stop-forest.json'),
    'trees',
    [[[0.1]]]
  );
  try {
    const trial = new ImuStopTrial();
    let departure = 900;
    trial.guidanceLeg = {
      etaSeconds: 30,
      distanceM: 600,
      getDepartureSensorMs: () => departure,
    };
    let stop: number | null = null;
    for (let i = 0; i <= 340; i++) {
      const shaking = i > 225 && i <= 250;
      let x = -0.1;
      if (i <= 100) x = i > 10 ? 0.6 : 0;
      else if (i <= 140) x = -0.9;
      else if (i <= 180) x = -0.45;
      else if (shaking) x = 4 * (-1) ** i;
      else if (i > 280 && scenario !== 'no release')
        x = i <= 300 ? 0.45 : i <= 320 ? 0.7 : 0.25;
      const z = i > 100 && i <= 140 ? 0.2 * (-1) ** i : 0;
      if (i === 240) primary.replaceValue([[[0.8]]]);
      if (i === (scenario === 'short score' ? 246 : 251))
        primary.replaceValue([[[0.1]]]);
      if (i === 255 && scenario === 'interruption')
        trial.noteIncompleteMotion(i * 100);
      if (i === 255 && scenario === 'different run') departure = 3100;
      const obs = trial.step({
        timeMs: i * 100,
        acceleration: { x, y: 0, z },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 + z },
        rotationDegPerSecond: shaking ? 30 : 0,
      });
      if (obs?.guardedRestart === 'stop' && stop == null) {
        expect(obs.brakeReleaseConfirmed).toBe(true);
        expect(obs.midLegStopConfirmed).toBeUndefined();
        stop = obs.timeMs;
      }
    }
    expect(stop).toBe(scenario === 'release' ? 34000 : null);
  } finally {
    primary.restore();
  }
});

test.each([0.65, 0.64])(
  'does not backdate renewed vibration into a strong stop score without field samples (%s)',
  (score) => {
    const primary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[score]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[0.1]]]
    );
    try {
      const trial = new ImuStopTrial();
      trial.syncStopped(0);
      let departure: number | undefined;
      for (let i = 0; i <= 420; i++) {
        if (i === 300) primary.replaceValue([[[0.1]]]);
        const x = 0.2 * (-1) ** i;
        const obs = trial.step({
          timeMs: i * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        });
        departure ??= obs?.vibrationStartMs;
      }
      expect(departure).toBe(score === 0.65 ? 30000 : 24000);
    } finally {
      auxiliary.restore();
      primary.restore();
    }
  }
);

test.each(['quiet', 'rotating', 'missing'] as const)(
  'retains sustained motion evidence only when a vetoed field settles (%s)',
  (field) => {
    const forest = jest.requireActual('../../assets/imu/stop-forest.json');
    const trees = jest.replaceProperty(forest, 'trees', [[[1]]]);
    try {
      const trial = new ImuStopTrial();
      let observation: ReturnType<ImuStopTrial['step']> = null;
      for (let i = 0; i <= 270; i++) {
        const motion = sample(i);
        if (i < 250 || field !== 'missing')
          trial.addField(i * 100, i < 250 ? 20 + 12 * (i % 2) : 20);
        if (field === 'rotating' && i >= 250) motion.rotationDegPerSecond = 30;
        const current = trial.step(motion, true);
        if (
          i >= 250 &&
          current?.stopProbability != null &&
          !current.vetoEvidence
        ) {
          observation = current;
          break;
        }
      }
      expect(observation?.guardedRestart).toBe(
        field === 'quiet' ? 'stop' : 'running'
      );
    } finally {
      trees.restore();
    }
  }
);

test('a sample just beyond the upper edge of a feature window follows the training clock', () => {
  const trial = new ImuStopTrial();
  let last: ReturnType<ImuStopTrial['step']> = null;
  const now = 260.371803;
  for (let i = 0; i <= 240; i++) {
    // Multiplying the observation and the cutoff by 1000 before subtracting
    // rounds them onto the same side of the five-second boundary.
    const seconds = i === 190 ? 255.37180300000003 : now + (i - 240) * 0.1;
    const amplitude = i <= 190 ? 1 : 0.2;
    const x = i === 190 ? 2 : (((i * 13) % 17) / 17) * amplitude;
    last = trial.step({
      timeMs: seconds * 1000,
      acceleration: { x, y: 0, z: 0 },
      accelerationIncludingGravity: { x, y: 0, z: 9.81 },
      rotationDegPerSecond: 0,
    });
  }
  // Frozen scikit-learn forest applied to the same native timestamps.
  expect(last?.stopProbability).toBeCloseTo(0.19436220501187185, 12);
});

test.each([false, true])(
  'waits for a new launch when a turn decays before calibration (restart=%s)',
  (restart) => {
    const trial = new ImuStopTrial();
    if (restart) trial.syncStopped(0);
    const starts: number[] = [];
    for (let i = 0; i <= 85; i++) {
      // Two dips interrupt calibration while the force continues to decay.
      let x = 0;
      if (i === 30) x = 0.9;
      if (i > 30 && i <= 44)
        x = i === 37 || i === 44 ? 0.2 : i < 37 ? 0.65 : 0.5;
      if (i > 44 && i <= 56) x = 0.4;
      if (i > 70) x = 0.7;
      const obs = trial.step({
        timeMs: i * 100,
        acceleration: { x, y: 0, z: 0 },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
        rotationDegPerSecond: i === 30 ? 30 : 0,
      });
      if (obs?.accelerationStartMs != null)
        starts.push(obs.accelerationStartMs);
    }
    expect(starts).toEqual([7000]);
  }
);

test.each([
  ['first departure', 250, 3000],
  ['restart at 4 Hz', 250, 7000],
  ['sparse restart', 500, 3000],
] as const)(
  'checks the turning sample at the start of calibration: %s',
  (scenario, interval, expected) => {
    const trial = new ImuStopTrial();
    if (scenario !== 'first departure') trial.syncStopped(0);
    const starts: number[] = [];
    for (let t = 0; t <= 8500; t += interval) {
      // The tail lasts long enough to calibrate a second time without the guard.
      let x = 0;
      if (t === 3000) x = 0.9;
      if (t > 3000 && t <= 5500) x = t <= 3500 ? 0.7 : 0.4;
      if (t > 7000) x = 0.7;
      const obs = trial.step({
        timeMs: t,
        acceleration: { x, y: 0, z: 0 },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
        rotationDegPerSecond: t === 3000 ? 30 : 0,
      });
      if (obs?.accelerationStartMs != null)
        starts.push(obs.accelerationStartMs);
    }
    expect(starts).toEqual([expected]);
  }
);

test.each([
  { quietUntil: 250, referenceAt: 26200, guardedAt: 28100 },
  { quietUntil: 262, referenceAt: 27300, guardedAt: 27300 },
])(
  'restart after a stop with the phone quiet until tick $quietUntil',
  ({ quietUntil, referenceAt, guardedAt }) => {
    jest.isolateModules(() => {
      jest.doMock('../../assets/imu/stop-forest.json', () => ({
        sourceSha256: 'test',
        trees: [[[1]]],
      }));
      try {
        const { ImuStopTrial: Trial } =
          jest.requireActual<typeof import('./imuStopTrial')>('./imuStopTrial');
        const trial = new Trial();
        let referenceRestart: number | null = null;
        let guardedRestart: number | null = null;
        for (let i = 0; i <= 285; i++) {
          const x = (i >= 5 && i <= 22) || i > quietUntil ? 0.6 : 0;
          const outcome = trial.step({
            ...sample(i),
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          });
          if (i === 250)
            expect(outcome).toMatchObject({
              baseline: 'stop',
              guardedRestart: 'stop',
            });
          if (i <= 250 || !outcome) continue;
          if (outcome.baseline === 'running')
            referenceRestart ??= outcome.timeMs;
          if (outcome.guardedRestart === 'running')
            guardedRestart ??= outcome.timeMs;
        }
        expect(referenceRestart).toBe(referenceAt);
        expect(guardedRestart).toBe(guardedAt);
      } finally {
        jest.dontMock('../../assets/imu/stop-forest.json');
      }
    });
  }
);

test.each([
  'settled',
  'no second vote',
  'still vibrating',
  'changed departure',
  'expired',
  'repeated deferral expires',
  'repeated deferral at deadline',
  'repeated deferral without new vote',
  'gap',
  'field returns',
  'phone turns',
  'quiet field',
  'before arrival window',
  'forward force',
  'rest agrees',
] as const)('a stop score during brake easing (%s)', (scenario) => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.1]]]
  );
  const auxiliary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/brake-release-forest.json'
    ),
    'trees',
    [[[scenario === 'rest agrees' ? 0.5 : 0.4]]]
  );
  const trial = new ImuStopTrial();
  let departure = 1000;
  trial.guidanceLeg = {
    etaSeconds: scenario === 'before arrival window' ? 90 : 50,
    distanceM: 1000,
    getDepartureSensorMs: () => departure,
  };
  const early = [
    'quiet field',
    'before arrival window',
    'forward force',
    'rest agrees',
  ].includes(scenario);
  // First deferred at 35.5 s, condition still holds at 36 s. Rest takes
  // another 2.5 s after the second vote. The original deadline is 59.5 s.
  const repeated = scenario.startsWith('repeated deferral');
  const secondByScenario: Partial<Record<typeof scenario, number>> = {
    expired: 620,
    'repeated deferral expires': 575,
    'repeated deferral at deadline': 570,
    'repeated deferral without new vote': 360,
  };
  const second = secondByScenario[scenario] ?? 400;
  let firstStop: number | undefined;
  try {
    for (let i = 0; i <= second + 40; i++) {
      if (scenario === 'gap' && i >= 370 && i < 380) continue;
      if (i === 370 && scenario === 'changed departure') departure = 2000;
      if (i === 345) primary.replaceValue([[[0.7]]]);
      if (i === (repeated ? 361 : 356)) primary.replaceValue([[[0.1]]]);
      if (
        i === second &&
        scenario !== 'no second vote' &&
        scenario !== 'repeated deferral without new vote'
      )
        primary.replaceValue([[[0.5]]]);
      if (i === second + 1) primary.replaceValue([[[0.1]]]);
      if (
        scenario === 'quiet field' ||
        (scenario === 'field returns' && i >= 370)
      )
        trial.addField(i * 100, 45);
      let x = 0;
      if (i >= 10 && i < 35) x = 0.6;
      if (i >= 290 && i < 340) x = -0.5;
      if (i >= 340 && i < 360) x = scenario === 'forward force' ? 0.25 : -0.15;
      const z =
        i < second || scenario === 'still vibrating' ? (i % 2 ? 0.2 : -0.2) : 0;
      const observation = trial.step(
        {
          timeMs: i * 100,
          acceleration: { x, y: 0, z },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 + z },
          rotationDegPerSecond:
            scenario === 'phone turns' && i >= 370 && i < 380 ? 60 : 0,
        },
        true
      );
      if (i === 355) {
        expect(observation?.baseline).toBe('stop');
        expect(observation?.guardedRestart).toBe(early ? 'stop' : 'running');
      }
      if (observation?.guardedRestart === 'stop') firstStop ??= i;
    }
    if (early) expect(firstStop).toBe(355);
    else if (
      scenario === 'settled' ||
      scenario === 'repeated deferral at deadline'
    )
      expect(firstStop).toBe(second + 25);
    else expect(firstStop).toBeUndefined();
  } finally {
    primary.restore();
    auxiliary.restore();
  }
});

test.each([
  'same brake',
  'same brake after a score dip',
  'second brake',
  'different departure',
] as const)(
  'keeps the first deadline during continuous braking (%s)',
  (scenario) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.1]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[0.4]]]
    );
    try {
      const trial = new ImuStopTrial();
      let departure = 1000;
      trial.guidanceLeg = {
        etaSeconds: 50,
        distanceM: 1000,
        getDepartureSensorMs: () => departure,
      };
      let firstStop: number | undefined;
      for (let i = 0; i <= 750; i++) {
        // The first deferral is at 35.5 s and expires at 59.5 s. Braking
        // continues through 61 s, including a high score after expiry.
        const second = scenario === 'second brake';
        const dip = scenario === 'same brake after a score dip';
        if (i === 345) primary.replaceValue([[[0.7]]]);
        if (i === 601 && (second || dip)) primary.replaceValue([[[0.1]]]);
        if (i === 610 && scenario === 'different departure') departure = 2000;
        if (i === 685 && (second || dip)) primary.replaceValue([[[0.7]]]);
        if (i === 701) primary.replaceValue([[[0.1]]]);
        if (i === 710) primary.replaceValue([[[0.5]]]);
        if (i === 711) primary.replaceValue([[[0.1]]]);
        let x = 0;
        if (i >= 10 && i < 35) x = 0.6;
        if (i >= 290 && i <= 700 && !(second && i > 610 && i < 660)) x = -0.35;
        const z = i < 710 ? (i % 2 ? 0.2 : -0.2) : 0;
        const observation = trial.step(
          {
            timeMs: i * 100,
            acceleration: { x, y: 0, z },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 + z },
            rotationDegPerSecond: 0,
          },
          true
        );
        if (i === 355) {
          expect(observation?.baseline).toBe('stop');
          expect(observation?.guardedRestart).toBe('running');
        }
        if (observation?.guardedRestart === 'stop') firstStop ??= i;
      }
      if (scenario === 'second brake' || scenario === 'different departure')
        expect(firstStop).toBe(735);
      else expect(firstStop).toBeUndefined();
    } finally {
      primary.restore();
      auxiliary.restore();
    }
  }
);

test.each([
  'release',
  'curve',
  'gap',
  'rotation',
  'veto',
  'tilt',
  'sustained-acceleration',
  'no-brake',
  'no-score',
  'overdue',
  'within-eta-window',
  'known-distance',
  'no-eta',
  'no-release-vote',
] as const)(
  'checks a short stop-score peak against directional braking (%s)',
  (scenario) => {
    const model = jest.requireActual<
      typeof import('../../assets/imu/stop-forest.json')
    >('../../assets/imu/stop-forest.json');
    const original = jest.replaceProperty(model, 'trees', [[[0.1]]]);
    const auxiliary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[scenario === 'no-release-vote' ? 0.49 : 0.51]]]
    );
    const checkOverdue = [
      'overdue',
      'within-eta-window',
      'known-distance',
      'no-eta',
      'no-release-vote',
    ].includes(scenario);
    const trial = new ImuStopTrial();
    if (checkOverdue) {
      trial.guidanceLeg = {
        etaSeconds:
          scenario === 'no-eta'
            ? null
            : scenario === 'within-eta-window'
              ? 40
              : 25,
        distanceM: scenario === 'known-distance' ? 900 : null,
      };
    }
    let last: ReturnType<ImuStopTrial['step']> = null;
    let releaseConfirmed = false;
    try {
      for (let i = 0; i <= 480; i++) {
        if (scenario === 'gap' && i >= 335 && i < 345) continue;
        // All scores except a single peak fall below the usual stop threshold.
        if (i === 400) original.replaceValue([[[0.56]]]);
        if (i === 450 && !checkOverdue && scenario !== 'no-score')
          original.replaceValue([[[0.7]]]);
        if (i === 451) original.replaceValue([[[0.56]]]);
        let x = 0;
        if (i >= 10 && i < 35) x = 0.6;
        if (i >= 290 && i < 340 && scenario !== 'no-brake') x = -0.6;
        if (i >= 400)
          x = i < 425 || scenario === 'sustained-acceleration' ? 0.45 : 0.25;
        const y = scenario === 'curve' && i >= 400 ? 0.7 : 0;
        const rotation = scenario === 'rotation' && i >= 400 ? 30 : 0;
        if (scenario === 'veto') trial.addField(i * 100, 50 + (i % 2) * 10);
        const result = trial.step(
          {
            timeMs: i * 100,
            acceleration: { x, y, z: 0 },
            accelerationIncludingGravity:
              scenario === 'tilt' && i >= 400
                ? { x, y: y + 9.81, z: 0 }
                : { x, y, z: 9.81 },
            rotationDegPerSecond: rotation,
          },
          scenario === 'veto'
        );
        if (result) last = result;
        releaseConfirmed ||= result?.brakeReleaseConfirmed === true;
      }
      const expected = scenario === 'release' || scenario === 'overdue';
      expect(releaseConfirmed).toBe(expected);
      expect(last?.baseline).toBe('running');
      expect(last?.guardedRestart).toBe(expected ? 'stop' : 'running');
    } finally {
      auxiliary.restore();
      original.restore();
    }
  }
);

test.each([
  'settling release',
  'settling release with distance',
  'phone turns after braking with attitude',
  'phone turns after braking without attitude',
  'attitude changes between gyro observations',
  'acceleration resumes briefly',
  'gap in current observations',
  'arrival window opens during the release',
  'unknown guidance departure',
  'guidance restarts after the brake',
  'still accelerating',
  'no preceding brake',
  'interrupted strong scores',
  'stop score drops before release settles',
  'two high scores then agreement',
  'only one high score',
  'interrupted agreement',
  'agreement before arrival window',
  'expired stop scores',
  'weak current stop score',
  'weak release model',
] as const)(
  'recovers a sustained stop score after a strong brake release (%s)',
  (scenario) => {
    const primary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[0.2]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[scenario === 'weak release model' ? 0.49 : 0.51]]]
    );
    try {
      const phoneTurns =
        scenario === 'phone turns after braking with attitude' ||
        scenario === 'phone turns after braking without attitude' ||
        scenario === 'attitude changes between gyro observations';
      const trial = new ImuStopTrial();
      trial.guidanceLeg = {
        distanceM:
          phoneTurns ||
          scenario === 'settling release with distance' ||
          scenario === 'guidance restarts after the brake'
            ? 600
            : null,
        etaSeconds:
          scenario === 'guidance restarts after the brake'
            ? 10
            : scenario === 'agreement before arrival window'
              ? 100
              : 60,
        getDepartureSensorMs() {
          if (scenario === 'unknown guidance departure') return null;
          if (scenario === 'guidance restarts after the brake') return 35000;
          if (scenario === 'arrival window opens during the release')
            return 9500;
          return 900;
        },
      };
      const expectLater =
        scenario === 'acceleration resumes briefly' ||
        scenario === 'gap in current observations' ||
        scenario === 'arrival window opens during the release';
      const expectedMs =
        scenario === 'settling release' ||
        scenario === 'two high scores then agreement' ||
        scenario === 'settling release with distance'
          ? 45000
          : expectLater
            ? 45500
            : null;
      // The last high score must still be within the two-second release
      // window at 45 s. Vary the duration of the peak, keeping its end fixed.
      const peakStart =
        scenario === 'only one high score'
          ? 430
          : scenario === 'two high scores then agreement' ||
              scenario === 'interrupted agreement' ||
              scenario === 'agreement before arrival window'
            ? 425
            : 420;
      let confirmationMs: number | null = null;
      for (let tick = 0; tick <= 480; tick++) {
        if (
          scenario === 'gap in current observations' &&
          tick >= 447 &&
          tick < 450
        )
          continue;
        let x = 0;
        if (tick >= 10 && tick < 35) x = 0.6;
        if (tick >= 290 && tick < 340 && scenario !== 'no preceding brake')
          x = -0.6;
        if (tick >= 400) {
          const easingAt = scenario === 'expired stop scores' ? 455 : 435;
          x = tick < easingAt || scenario === 'still accelerating' ? 0.8 : 0.4;
          if (
            scenario === 'acceleration resumes briefly' &&
            tick >= 448 &&
            tick <= 450
          )
            x = 0.72;
        }
        if (
          tick === peakStart ||
          (tick === 430 && scenario === 'interrupted strong scores')
        )
          primary.replaceValue([[[0.7]]]);
        if (tick === 425 && scenario === 'interrupted strong scores')
          primary.replaceValue([[[0.3]]]);
        if (scenario === 'interrupted agreement') {
          if (tick === 435) auxiliary.replaceValue([[[0.49]]]);
          if (tick === 440) auxiliary.replaceValue([[[0.51]]]);
        }
        if (tick === (expectLater ? 441 : 431))
          primary.replaceValue([
            [[scenario === 'weak current stop score' ? 0.49 : 0.56]],
          ]);
        if (scenario === 'stop score drops before release settles') {
          if (tick === 435) primary.replaceValue([[[0.3]]]);
          if (tick === 440) primary.replaceValue([[[0.56]]]);
        }
        const turning = phoneTurns && tick >= 340 && tick < 360;
        const observation = trial.step({
          timeMs: tick * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotation:
            phoneTurns &&
            scenario !== 'phone turns after braking without attitude'
              ? {
                  alpha: Math.max(0, Math.min(1, (tick - 340) / 20)) * Math.PI,
                  beta: 0,
                  gamma: 0,
                  timestamp: tick / 10,
                }
              : undefined,
          rotationDegPerSecond:
            turning && scenario !== 'attitude changes between gyro observations'
              ? 90
              : 0,
        });
        if (observation?.brakeReleaseConfirmed)
          confirmationMs = observation.timeMs;
        if (expectedMs == null || tick * 100 < expectedMs) {
          expect(observation?.guardedRestart).not.toBe('stop');
        }
      }
      expect(confirmationMs).toBe(expectedMs);
    } finally {
      primary.restore();
      auxiliary.restore();
    }
  }
);

test.each([
  ['motion vote', true],
  ['release vote', true],
  ['no vote', false],
  ['field still changing', false],
  ['magnetic guidance disabled', false],
  ['missing field between braking and release', false],
  ['rotation after braking', false],
  [
    'brief rotation with observed attitude',
    true,
    { end: 364, excursion: 0, age: 0 },
  ],
  [
    'changed attitude during rotation',
    false,
    { end: 364, excursion: 0.5, age: 0 },
  ],
  [
    'sustained rotation with observed attitude',
    false,
    { end: 380, excursion: 0, age: 0 },
  ],
  ['stale attitude during rotation', false, { end: 364, excursion: 0, age: 1 }],
  [
    'isolated rotation after the brief rotation',
    false,
    { end: 364, excursion: 0, age: 0 },
  ],
  ['two separate twelve-degree turns', false, { end: 0, excursion: 0, age: 0 }],
  ['lateral release', false],
  ['acceleration still rising', false],
  ['overlapping braking and release windows', false],
  ['brief braking', false],
] as const)('braking during a magnetic veto with %s', (...args) => {
  const [scenario, expected, attitude] = args;
  const rotationEnd =
    attitude?.end ?? (scenario === 'rotation after braking' ? 380 : 0);
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[scenario === 'motion vote' ? 0.56 : 0.4]]]
  );
  const auxiliary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/brake-release-forest.json'
    ),
    'trees',
    [[[scenario === 'no vote' || scenario === 'motion vote' ? 0.49 : 0.51]]]
  );
  const trial = new ImuStopTrial();
  const release =
    scenario === 'overlapping braking and release windows' ? 340 : 400;
  let confirmed = false;
  try {
    for (let i = 0; i <= 485; i++) {
      const braking =
        i >= (scenario === 'brief braking' ? 330 : 290) && i < 340;
      let x = 0;
      if (i >= 10 && i < 35) x = 0.6;
      if (braking) x = -0.6;
      if (i >= release) {
        x =
          scenario === 'acceleration still rising'
            ? 0.3 + (i - release) * 0.005
            : i < release + 25
              ? 0.45
              : 0.25;
      }
      const y = scenario === 'lateral release' && i >= release ? 0.7 : 0;
      if (
        scenario !== 'missing field between braking and release' ||
        i < 361 ||
        i > 380
      ) {
        const changing =
          (i >= 260 && i <= 360) || scenario === 'field still changing';
        trial.addField(i * 100, 50 + (changing ? (i % 2) * 10 : 0));
      }
      const isolatedRotation =
        scenario === 'isolated rotation after the brief rotation';
      let alpha: number = i === 363 ? (attitude?.excursion ?? 0) : 0;
      let rotationRate = i >= 361 && i <= rotationEnd ? 30 : 0;
      if (isolatedRotation && i >= 391) {
        alpha = 0.35;
        if (i === 391) rotationRate = 200;
      }
      if (scenario === 'two separate twelve-degree turns') {
        const turn = (12 * Math.PI) / 180;
        if (i >= 326) alpha += turn;
        if (i >= 356) alpha += turn;
        if (i === 326 || i === 356) rotationRate = 120;
      }
      const sample = trial.step(
        {
          timeMs: i * 100,
          acceleration: { x, y, z: 0 },
          accelerationIncludingGravity: { x, y, z: 9.81 },
          rotation: attitude
            ? { alpha, beta: 0, gamma: 0, timestamp: i / 10 - attitude.age }
            : undefined,
          rotationDegPerSecond: rotationRate,
        },
        scenario !== 'magnetic guidance disabled'
      );
      if (sample?.brakeReleaseConfirmed) {
        expect(sample.guardedRestart).toBe('stop');
        expect(i).toBeGreaterThanOrEqual(release);
        confirmed = true;
      }
    }
    expect(confirmed).toBe(expected);
  } finally {
    auxiliary.restore();
    primary.restore();
  }
});

test('an intermediate stop restarts the overdue clock even when the route ETA is unchanged', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.1]]]
  );
  const auxiliary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/brake-release-forest.json'
    ),
    'trees',
    [[[1]]]
  );
  const trial = new ImuStopTrial();
  trial.guidanceLeg = { distanceM: null, etaSeconds: 30 };
  const stops: number[] = [];
  let previous = 'waiting';
  try {
    for (let i = 0; i < 950; i++) {
      if (i === 240) primary.replaceValue([[[1]]]);
      if (i === 251) primary.replaceValue([[[0.1]]]);
      let x = 0;
      if ((i >= 10 && i < 35) || (i >= 350 && i < 375)) x = 0.6;
      if ((i >= 480 && i < 515) || (i >= 790 && i < 825)) x = -0.6;
      if ((i >= 560 && i < 585) || (i >= 870 && i < 895)) x = 0.45;
      if ((i >= 585 && i < 630) || (i >= 895 && i < 940)) x = 0.25;
      const result = trial.step({
        ...sample(i),
        acceleration: { x, y: 0, z: 0 },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
      });
      if (!result) continue;
      if (result.guardedRestart === 'stop' && previous !== 'stop')
        stops.push(i);
      previous = result.guardedRestart;
    }
    expect(stops).toHaveLength(2);
    expect(stops[0]).toBe(250);
    expect(stops[1]).toBeGreaterThan(895);
  } finally {
    primary.restore();
    auxiliary.restore();
  }
});

test('waits for a complete new motion window after a gap and preserves the departure', () => {
  const entries: StopScoreDiagnostic[] = [];
  const trial = new ImuStopTrial((entry) => entries.push(entry));
  for (let i = 0; i <= 240; i++) trial.step(sample(i));
  for (let i = 500; i < 740; i++) {
    expect(trial.step(sample(i))?.stopProbability ?? null).toBeNull();
  }
  expect(entries.at(-1)).toEqual({
    kind: 'window',
    reason: 'gap',
    sensorMs: 50000,
  });
  expect(trial.step(sample(740))).toMatchObject({
    baseline: 'running',
    stopProbability: expect.any(Number),
  });
});

test('keeps only the most recent local diagnostic samples across restarts', () => {
  const { recordStopScore, getImuDecisionDiagnostics } =
    require('~/utils/imuDecisionDiagnostics') as typeof import('~/utils/imuDecisionDiagnostics');
  const { scoreHistoryLimit } = getImuDecisionDiagnostics();
  for (let sensorMs = 0; sensorMs <= scoreHistoryLimit; sensorMs++) {
    recordStopScore('sensor', { kind: 'window', reason: 'start', sensorMs });
  }
  const { scores } = getImuDecisionDiagnostics();
  expect(scores).toHaveLength(scoreHistoryLimit);
  expect(scores[0]).toMatchObject({
    source: 'sensor',
    sensorMs: 1,
    atMs: expect.any(Number),
  });
});

describe('stop detection after sustained running vibration', () => {
  afterEach(() => jest.restoreAllMocks());

  const ride = {
    directionalDeparture: false,
    restartPulse: false,
    vetoAtRestart: false,
    vibrationTicks: 175,
    gap: false,
    field: 'missing',
    runningVote: 0.1,
    stopPeak: 0.55,
  };
  const stop = ['running', 'stop'];
  test.each([
    ['missed directional departure', ride, stop],
    ['short vibration', { ...ride, vibrationTicks: 105 }, []],
    ['interrupted vibration', { ...ride, gap: true }, []],
    ['magnetic veto during rest', { ...ride, field: 'variable' }, ['running']],
    ['no primary stop peak', { ...ride, stopPeak: 0.4 }, ['running']],
    ['weak running vote alone', { ...ride, runningVote: 0.4 }, []],
    [
      'weak vote with magnetic motion',
      { ...ride, runningVote: 0.4, field: 'moving' },
      stop,
    ],
    [
      'coasting without field coverage',
      { ...ride, directionalDeparture: true },
      ['running'],
    ],
    [
      'coasting followed by a quiet field',
      { ...ride, directionalDeparture: true, field: 'quiet' },
      stop,
    ],
    [
      'directional departure after a stop confirmed by a quiet field',
      {
        ...ride,
        directionalDeparture: true,
        field: 'quiet',
        restartPulse: true,
      },
      ['running', 'stop', 'running'],
    ],
    [
      'magnetic veto while the old stop score overlaps a directional restart',
      {
        ...ride,
        directionalDeparture: true,
        field: 'quiet',
        restartPulse: true,
        vetoAtRestart: true,
      },
      ['running', 'stop', 'running'],
    ],
    [
      'magnetic veto on restart after a vibration-only departure and stop',
      { ...ride, field: 'quiet', restartPulse: true, vetoAtRestart: true },
      ['running', 'stop', 'running'],
    ],
    [
      'brief acceleration in a long dwell',
      {
        ...ride,
        directionalDeparture: true,
        vibrationTicks: 0,
        field: 'quiet',
      },
      ['running'],
    ],
  ] as const)('%s', (_, config, expected) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.3]]]
    );
    jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[config.runningVote]]]
    );
    const trial = new ImuStopTrial();
    let previous = 'waiting';
    let reference = 'waiting';
    const phases: string[] = [];
    const end = 260 + config.vibrationTicks;
    for (let tick = 0; tick < 800; tick++) {
      if (config.gap && tick >= 345 && tick < 365) continue;
      if (tick === end) primary.replaceValue([[[config.stopPeak]]]);
      const vibrating = tick >= 260 && tick < end;
      // Train vibration has no sustained direction. Only the initial pulse can
      // also start the reference detector, which provides an independent check.
      let x = vibrating ? 0.3 * (-1) ** tick : 0;
      if (config.directionalDeparture && tick >= 10 && tick < 35) x = 0.6;
      // No running vibration after this stop: only the directional pulse can restart guidance.
      if (config.restartPulse && tick >= 600 && tick < 625) x = 0.6;
      if (config.vetoAtRestart && tick === 600) primary.replaceValue([[[0.8]]]);
      if (config.vetoAtRestart && tick === 625) primary.replaceValue([[[0.3]]]);
      if (config.field !== 'missing') {
        const variable =
          (config.vetoAtRestart && tick >= 600 && tick < 625) ||
          config.field === 'variable' ||
          (config.field === 'moving' && vibrating);
        trial.addField(tick * 100, 40 + (variable ? 10 * (tick % 2) : 0));
      }
      const result = trial.step(
        {
          timeMs: tick * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true
      );
      if (!result) continue;
      // Compare the reference up to the added restart stimulus.
      if (!config.restartPulse || tick < 600) reference = result.baseline;
      if (previous !== result.guardedRestart) {
        if (result.guardedRestart === 'running') {
          if (config.restartPulse && tick >= 600) {
            expect(result.accelerationStartMs).toBeCloseTo(59900, 6);
          } else if (config.directionalDeparture) {
            expect(result.accelerationStartMs).toBeCloseTo(900, 6);
          } else {
            expect(result.accelerationStartMs).toBeUndefined();
          }
        }
        if (config.restartPulse && phases.at(-1) === 'stop') {
          expect(tick).toBeGreaterThanOrEqual(600);
          expect(tick).toBeLessThan(625);
        }
        phases.push(result.guardedRestart);
      }
      previous = result.guardedRestart;
    }
    expect(reference).toBe(config.directionalDeparture ? 'running' : 'waiting');
    expect(phases).toEqual(expected);
  });

  test.each([
    ['two seconds of magnetic and motion agreement', false],
    ['short agreement', true],
    ['interrupted agreement', true],
    ['missing field', true],
    ['rotating phone', true],
    ['vibration departure only', true],
  ] as const)('rechecks a stop score after %s', (scenario, reusePeak) => {
    const primary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[0.3]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[0.4]]]
    );
    const trial = new ImuStopTrial();
    const transitions: [StopTrialPhase, number][] = [];
    let previous: StopTrialPhase = 'waiting';
    for (let tick = 0; tick <= 485; tick++) {
      // A vetoed peak at 40 s is followed by continued travel, a smooth
      // section and then independent stop evidence at 48 s.
      if (tick === 400 || tick === 480) primary.replaceValue([[[0.55]]]);
      if (tick === 405) primary.replaceValue([[[0.3]]]);
      if (tick === 415 && scenario === 'interrupted agreement')
        auxiliary.replaceValue([[[0.5]]]);
      if (tick === 420) auxiliary.replaceValue([[[0.4]]]);
      if (tick === (scenario === 'short agreement' ? 425 : 430))
        auxiliary.replaceValue([[[0.5]]]);
      if (scenario !== 'missing field' || tick < 400 || tick >= 430)
        trial.addField(tick * 100, 40 + (tick < 430 ? 10 * (tick % 2) : 0));
      const rotating =
        scenario === 'rotating phone' && tick >= 410 && tick < 420;
      const depart =
        scenario !== 'vibration departure only' && tick >= 10 && tick < 35;
      const x = depart
        ? 0.6
        : tick >= 260 && tick < 430
          ? 0.3 * (-1) ** tick
          : 0;
      const result = trial.step(
        {
          timeMs: tick * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: rotating ? 30 : 0,
        },
        true
      );
      if (!result || result.guardedRestart === previous) continue;
      previous = result.guardedRestart;
      transitions.push([previous, tick]);
    }
    expect(transitions).toEqual([
      ['running', expect.any(Number)],
      ['stop', reusePeak ? 475 : 480],
    ]);
  });

  test('does not mistake braking during a vibration-confirmed run for a new departure', () => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.3]]]
    );
    jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[0.1]]]
    );
    const trial = new ImuStopTrial();
    let previous = 'waiting';
    let vibrationStartMs: number | undefined;
    const phases: string[] = [];
    for (let tick = 0; tick < 600; tick++) {
      if (tick === 435) primary.replaceValue([[[0.55]]]);
      const vibrating = tick >= 260 && tick < 415;
      const braking = tick >= 415 && tick < 435;
      const x = vibrating ? 0.3 * (-1) ** tick : braking ? -0.6 : 0;
      const result = trial.step(
        {
          timeMs: tick * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        false
      );
      if (!result) continue;
      if (previous !== result.guardedRestart) {
        if (result.guardedRestart === 'running') {
          expect(result.accelerationStartMs).toBeUndefined();
          vibrationStartMs = result.vibrationStartMs;
        }
        phases.push(result.guardedRestart);
        previous = result.guardedRestart;
      }
    }
    expect(phases).toEqual(['running', 'stop']);
    expect(vibrationStartMs).toBeGreaterThanOrEqual(26000);
    expect(vibrationStartMs).toBeLessThanOrEqual(27000);
  });

  test('uses the observed vibration departure for an early pressure-assisted stop', () => {
    const primary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[0.3]]]
    );
    jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[0.1]]]
    );
    const trial = new ImuStopTrial();
    const barometer = new BarometerWindow();
    let departureSensorMs: number | null = null;
    for (let tick = 0; tick <= 750; tick++) {
      const t = tick * 100;
      if (tick % 10 === 0)
        barometer.add(t, tick >= 470 && tick < 600 ? 1021 : 1020);
      trial.addField(t, 50);
      if (tick === 750) primary.replaceValue([[[0.7]]]);
      const x = tick >= 260 && tick < 750 ? 0.3 * (-1) ** tick : 0;
      const observation = trial.step(
        {
          timeMs: t,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        barometer
      );
      if (observation?.vibrationStartMs != null) {
        departureSensorMs = observation.vibrationStartMs;
        trial.guidanceLeg = {
          distanceM: null,
          etaSeconds: 60,
          getDepartureSensorMs: () => departureSensorMs,
        };
      }
      if (tick < 750) expect(observation?.assistedPhase).not.toBe('stop');
      else
        expect(observation).toMatchObject({
          baseline: 'waiting',
          guardedRestart: 'running',
          assistedPhase: 'stop',
          pressureReleaseConfirmed: true,
        });
    }
    expect(departureSensorMs).toBeGreaterThanOrEqual(26000);
    expect(departureSensorMs).toBeLessThanOrEqual(27000);
  });

  test.each([
    'fading rebound',
    'constant vibration after stop',
    'no reversal',
    'no decay',
    'phone turn',
    'renewed acceleration',
    'magnetic veto',
    'missing field',
    'no tunnel wave',
    'departure wave',
    'stale pressure',
    'early arrival',
    'changed departure',
    'sparse motion',
  ])(
    'checks a low-score tunnel stop after vibration departure: %s',
    (scenario) => {
      for (const model of [
        jest.requireActual('../../assets/imu/stop-forest.json'),
        jest.requireActual('../../assets/imu/brake-release-forest.json'),
      ])
        jest.replaceProperty(model, 'trees', [[[0.1]]]);
      const trial = new ImuStopTrial();
      const barometer = new BarometerWindow();
      const stops: number[] = [];
      const runs: number[] = [];
      let phase = 'waiting';
      for (let i = 0; i <= 920; i++) {
        if (scenario === 'sparse motion' && (i === 650 || i === 651)) continue;
        const t = i * 100;
        if (i % 10 === 0 && !(scenario === 'stale pressure' && i >= 700)) {
          let value = 1020;
          if (i >= 450 && i < 550 && scenario !== 'no tunnel wave') value++;
          if (i >= 550 && i % 20 === 0)
            value += scenario === 'departure wave' ? 0.4 : 0.2;
          barometer.add(t, value);
        }
        if (i < 710 || scenario !== 'missing field')
          trial.addField(
            t,
            scenario === 'magnetic veto' ? 50 + 10 * (i % 2) : 50
          );

        // The initial vibration supplies no train axis. The oldest four
        // seconds at t=75s are braking, the newest four are the rebound.
        let x = i >= 260 ? 0.2 * (-1) ** i : 0;
        if (i >= 510 && i < 550) x = scenario === 'no reversal' ? 0.7 : -0.7;
        if (i >= 710) x = i < 730 || scenario === 'no decay' ? 0.48 : 0.36;
        if (scenario === 'renewed acceleration' && i >= 745) x = 0.8;
        if (
          i > 750 &&
          scenario !== 'no decay' &&
          scenario !== 'renewed acceleration'
        ) {
          const residual =
            scenario === 'constant vibration after stop'
              ? 0
              : 0.24 * Math.exp(-(i - 750) / 70);
          x = residual + 0.2 * (-1) ** i;
        }
        if (i >= 900) x = 0.7;
        const decision = trial.step(
          {
            ...sample(i),
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond:
              scenario === 'phone turn' && i >= 600 && i < 620 ? 60 : 0,
          },
          true,
          undefined,
          barometer
        );
        if (!decision) continue;
        if (decision.vibrationStartMs != null && !trial.guidanceLeg) {
          const departure = decision.vibrationStartMs;
          trial.guidanceLeg = {
            distanceM: null,
            etaSeconds: scenario === 'early arrival' ? 100 : 60,
            getDepartureSensorMs: () =>
              scenario === 'changed departure' ? null : departure,
          };
        }
        if (phase === decision.assistedPhase) continue;
        phase = decision.assistedPhase ?? 'waiting';
        if (phase === 'running') runs.push(t);
        if (phase === 'stop') {
          stops.push(t);
          expect(decision.guardedRestart).toBe('running');
          trial.markArrivalApplied();
        }
      }
      expect(runs[0]).toBeLessThan(51_000);
      if (
        scenario === 'fading rebound' ||
        scenario === 'constant vibration after stop'
      ) {
        expect(stops).toHaveLength(1);
        expect(stops[0]).toBeGreaterThanOrEqual(74_500);
        expect(stops[0]).toBeLessThanOrEqual(75_000);
        expect(runs).toHaveLength(2);
        if (scenario === 'fading rebound')
          expect(runs[1]).toBeGreaterThanOrEqual(90_000);
        else expect(runs[1]).toBeLessThan(90_000);
      } else expect(stops).toEqual([]);
    }
  );

  test.each([
    'settled rebound',
    'settled rebound at 4 Hz',
    'no braking',
    'isolated spike',
    'no reversal',
    'no decay',
    'oscillating residual',
    'still vibrating',
    'renewed acceleration',
    'phone turned',
    'missing attitude',
    'sparse motion',
    'no tunnel wave',
    'magnetic veto',
    'missing field',
    'missing departure',
    'too early',
  ])('checks a rebound that faded before the field settled: %s', (scenario) => {
    for (const model of [
      jest.requireActual('../../assets/imu/stop-forest.json'),
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
    ])
      jest.replaceProperty(model, 'trees', [[[0.24]]]);

    const trial = new ImuStopTrial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds: scenario === 'too early' ? 60 : 50,
      getDepartureSensorMs: () => (scenario === 'missing departure' ? null : 0),
    };
    const stops: number[] = [];
    const hz = scenario === 'settled rebound at 4 Hz' ? 4 : 10;
    for (let i = 0; i <= 30 * hz; i++) {
      const seconds = i / hz;
      const t = seconds * 1000;
      if (Number.isInteger(seconds)) {
        const wave = seconds < 15 && scenario !== 'no tunnel wave';
        pressure.add(t, 1020 + (wave ? 1 : seconds % 2 === 0 ? 0.15 : 0));
      }
      if (scenario === 'sparse motion' && (i === 130 || i === 131)) continue;
      if (scenario !== 'missing field')
        trial.addField(
          t,
          50 + (scenario === 'magnetic veto' || seconds < 28 ? 10 * (i % 2) : 0)
        );

      // At 30 s the initial brake occupies 6–10 s. The field stays
      // variable throughout the rebound, until the phone is nearly still.
      let x = 0.2 * (-1) ** i;
      if (seconds >= 6 && seconds < 10 && scenario !== 'no braking') {
        x = scenario === 'no reversal' ? 0.8 : -0.8;
        if (scenario === 'isolated spike') x = i === 80 ? -30 : 0;
      }
      if (seconds > 18) x = 0.35;
      if (seconds > 22 && scenario !== 'no decay')
        x = scenario === 'oscillating residual' ? 0.2 + 0.5 * (-1) ** i : 0.2;
      if (seconds > 26)
        x = scenario === 'still vibrating' ? 0.2 * (-1) ** i : 0.05;
      if (scenario === 'renewed acceleration' && seconds >= 29.5) x = 0.8;
      const decision = trial.step(
        {
          timeMs: t,
          rotationDegPerSecond: 0,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotation: {
            alpha: scenario === 'phone turned' && seconds > 15 ? Math.PI : 0,
            beta: 0,
            gamma: 0,
            timestamp:
              scenario === 'missing attitude' && seconds > 18 ? 0 : seconds,
          },
        },
        true,
        undefined,
        pressure
      );
      if (decision?.assistedPhase === 'stop') {
        stops.push(t);
        expect(decision.guardedRestart).toBe('running');
        expect(decision.pressureReleaseConfirmed).toBe(true);
      }
    }
    expect(stops).toEqual(
      scenario.startsWith('settled rebound') ? [30_000] : []
    );
  });

  test('arms the post-stop restart guard after a vibration-only stop', () => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.3]]]
    );
    jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[0.1]]]
    );
    const trial = new ImuStopTrial();
    let previous = 'waiting';
    let stoppedAtTick: number | null = null;
    const phases: string[] = [];
    for (let tick = 0; tick < 600; tick++) {
      if (tick === 435) primary.replaceValue([[[0.55]]]);
      const vibrating = tick >= 260 && tick < 435;
      // Brief 1.5 s brake-release recoil right after the vibration stop must
      // be suppressed by the post-stop restart guard.
      const recoil =
        stoppedAtTick != null &&
        tick > stoppedAtTick &&
        tick <= stoppedAtTick + 15;
      const x = vibrating ? 0.3 * (-1) ** tick : recoil ? 0.6 : 0;
      const result = trial.step(
        {
          timeMs: tick * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        false
      );
      if (!result) continue;
      if (previous !== result.guardedRestart) {
        if (result.guardedRestart === 'stop') stoppedAtTick = tick;
        phases.push(result.guardedRestart);
        previous = result.guardedRestart;
      }
    }
    expect(stoppedAtTick).not.toBeNull();
    expect(phases).toEqual(['running', 'stop']);
  });

  test.each([
    ['Android 60 Hz Choreographer (~8.57 Hz)', 116.7, ['running', 'stop']],
    ['Android background (~8.33 Hz)', 120, ['running', 'stop']],
    ['too slow (2 Hz)', 500, []],
  ] as const)(
    'handles real-device sample interval: %s',
    (_, intervalMs, expected) => {
      const primary = jest.replaceProperty(
        jest.requireActual<{ trees: number[][][] }>(
          '../../assets/imu/stop-forest.json'
        ),
        'trees',
        [[[0.3]]]
      );
      jest.replaceProperty(
        jest.requireActual<{ trees: number[][][] }>(
          '../../assets/imu/brake-release-forest.json'
        ),
        'trees',
        [[[0.1]]]
      );
      const trial = new ImuStopTrial();
      let previous = 'waiting';
      const phases: string[] = [];
      for (let i = 0; i * intervalMs <= 60_000; i++) {
        const timeMs = i * intervalMs;
        if (timeMs >= 43_500) primary.replaceValue([[[0.55]]]);
        const vibrating = timeMs >= 26_000 && timeMs < 43_500;
        const x = vibrating ? 0.3 * (-1) ** i : 0;
        const result = trial.step(
          {
            timeMs,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond: 0,
          },
          false
        );
        if (!result) continue;
        if (previous !== result.guardedRestart) {
          phases.push(result.guardedRestart);
          previous = result.guardedRestart;
        }
      }
      expect(phases).toEqual(expected);
    }
  );

  test('confirms stop via primary model during a vibration-confirmed run even when rest score stays below 0.7', () => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.3]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[0.1]]]
    );
    const trial = new ImuStopTrial();
    let previous = 'waiting';
    const phases: string[] = [];
    for (let tick = 0; tick < 520; tick++) {
      // Switch to primary stop probability >= 0.65 while keeping light
      // platform vibration so restScore stays at auxiliary (0.5 < 0.7).
      if (tick === 435) {
        primary.replaceValue([[[0.8]]]);
        auxiliary.replaceValue([[[0.5]]]);
      }
      const vibrating = tick >= 260 && tick < 435;
      const x = vibrating
        ? 0.3 * (-1) ** tick
        : tick >= 435
          ? 0.15 * (-1) ** tick
          : 0;
      const result = trial.step(
        {
          timeMs: tick * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        false
      );
      if (!result) continue;
      if (previous !== result.guardedRestart) {
        phases.push(result.guardedRestart);
        previous = result.guardedRestart;
      }
    }
    expect(phases).toEqual(['running', 'stop']);
  });

  test('honors magnetic veto on primary stop model during a vibration-confirmed run', () => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.3]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[0.1]]]
    );
    const trial = new ImuStopTrial();
    let previous = 'waiting';
    const phases: string[] = [];
    for (let tick = 0; tick < 520; tick++) {
      if (tick === 435) {
        primary.replaceValue([[[0.8]]]);
        auxiliary.replaceValue([[[0.5]]]);
      }
      const vibrating = tick >= 260 && tick < 435;
      const x = vibrating
        ? 0.3 * (-1) ** tick
        : tick >= 435
          ? 0.15 * (-1) ** tick
          : 0;
      trial.addField(tick * 100, 40 + 10 * (tick % 2));
      const result = trial.step(
        {
          timeMs: tick * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true
      );
      if (!result) continue;
      if (previous !== result.guardedRestart) {
        phases.push(result.guardedRestart);
        previous = result.guardedRestart;
      }
    }
    expect(phases).toEqual(['running']);
  });
});

test('keeps braking history across magnetic veto fluctuations during deceleration', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.56]]]
  );
  const auxiliary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/brake-release-forest.json'
    ),
    'trees',
    [[[0.49]]]
  );
  const trial = new ImuStopTrial();
  let confirmed = false;
  try {
    for (let i = 0; i <= 485; i++) {
      let x = 0;
      if (i >= 10 && i < 35) x = 0.6;
      if (i >= 290 && i < 340) x = -0.6;
      if (i >= 400) x = i < 425 ? 0.45 : 0.25;
      // Magnetic variation flickers on and off across the 2 s braking window,
      // then spikes briefly after braking before settling during release.
      const changing = (i >= 285 && i < 305) || (i >= 325 && i < 360);
      trial.addField(i * 100, 50 + (changing ? (i % 2) * 10 : 0));
      const result = trial.step(
        {
          timeMs: i * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true
      );
      if (result?.brakeReleaseConfirmed) {
        expect(result.guardedRestart).toBe('stop');
        confirmed = true;
      }
    }
    expect(confirmed).toBe(true);
  } finally {
    auxiliary.restore();
    primary.restore();
  }
});

test.each([
  ['slow phone tilt (12 deg over 1 s)', true, 'waiting'],
  ['steady phone orientation', false, 'running'],
] as const)(
  'rejects false departure during %s',
  (_, tilting, expectedPhase) => {
    const trial = new ImuStopTrial();
    let phase = 'waiting';
    for (let tick = 0; tick <= 30; tick++) {
      const active = tick >= 5 && tick <= 20;
      const angle = tilting && active ? ((tick - 5) * 1.2 * Math.PI) / 180 : 0;
      const gX = 9.81 * Math.sin(angle);
      const gZ = 9.81 * Math.cos(angle);
      const aX = active ? 0.5 : 0;
      const result = trial.step({
        timeMs: tick * 100,
        acceleration: { x: aX, y: 0, z: 0 },
        accelerationIncludingGravity: { x: aX + gX, y: 0, z: gZ },
        rotationDegPerSecond: tilting && active ? 12 : 0,
      });
      if (result) phase = result.guardedRestart;
    }
    expect(phase).toBe(expectedPhase);
  }
);

test('blocks premature stop confirmation during sustained unidirectional acceleration or braking', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.8]]]
  );
  const trial = new ImuStopTrial();
  const guardedPhases: StopTrialPhase[] = [];
  let baselineStopped = false;
  try {
    let previous: StopTrialPhase = 'waiting';
    for (let i = 0; i <= 320; i++) {
      // Depart at 1–3.5 s, cruise until 22 s, then sustain 0.8 m/s² braking
      // from 22–28 s before actually coming to rest at 28–32 s.
      let x = 0;
      if (i >= 10 && i < 35) x = 0.6;
      else if (i >= 220 && i < 280) x = -0.8;
      const result = trial.step(
        {
          timeMs: i * 100,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        false
      );
      if (result?.baseline === 'stop' && i < 280) baselineStopped = true;
      if (result && result.guardedRestart !== previous) {
        guardedPhases.push(result.guardedRestart);
        // Must not stop while sustained -0.8 m/s² braking is still active.
        if (result.guardedRestart === 'stop') {
          expect(i).toBeGreaterThanOrEqual(280);
        }
        previous = result.guardedRestart;
      }
    }
    expect(baselineStopped).toBe(true);
    expect(guardedPhases).toEqual(['running', 'stop']);
  } finally {
    primary.restore();
  }
});

test('corroborates a magnetic-vetoed primary stop with STABLE barometer evidence', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.75]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const stableWindow = new BarometerWindow();
  const variableWindow = new BarometerWindow();
  const trialStable = new ImuStopTrial();
  const trialVariable = new ImuStopTrial();
  let assistedStop = false;
  let guardedStop = false;
  let variableAssistedStop = false;
  try {
    for (let i = 0; i <= 290; i++) {
      const t = i * 100;
      const x = i >= 10 && i < 35 ? 0.6 : 0;
      if (i % 10 === 0) {
        stableWindow.add(t, 1020);
        variableWindow.add(t, 1020 + i / 200);
      }
      // Persistent linear-motor magnetic variation even while stopped.
      const field = 50 + (i % 2) * 12;
      trialStable.addField(t, field);
      trialVariable.addField(t, field);
      const sample = {
        timeMs: t,
        acceleration: { x, y: 0, z: 0 },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
        rotationDegPerSecond: 0,
      };
      const rStable = trialStable.step(sample, true, undefined, stableWindow);
      const rVar = trialVariable.step(sample, true, undefined, variableWindow);
      if (rStable?.guardedRestart === 'stop') guardedStop = true;
      if (rStable?.assistedPhase === 'stop' && rStable.pressureReleaseConfirmed)
        assistedStop = true;
      if (rVar?.assistedPhase === 'stop') variableAssistedStop = true;
    }
    expect(guardedStop).toBe(false);
    expect(assistedStop).toBe(true);
    expect(variableAssistedStop).toBe(false);
  } finally {
    primary.restore();
  }
});

test('bridges brief phone rotation during magnetic-guided running vibration', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.3]]]
  );
  const auxiliary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/brake-release-forest.json'
    ),
    'trees',
    [[[0.35]]]
  );
  const trial = new ImuStopTrial();
  let vibrationStartMs: number | undefined;
  try {
    for (let i = 0; i <= 390; i++) {
      const t = i * 100;
      trial.addField(t, 50 + (i % 2) * 15);
      // 2 s phone turn mid-run (29–31 s) while magnetic variation and running vibration persist.
      const rot = i >= 290 && i < 310 ? 35 : 0;
      const result = trial.step(
        {
          timeMs: t,
          acceleration: { x: (i % 2 ? 1 : -1) * 0.2, y: 0, z: 0 },
          accelerationIncludingGravity: {
            x: (i % 2 ? 1 : -1) * 0.2,
            y: 0,
            z: 9.81,
          },
          rotationDegPerSecond: rot,
        },
        true
      );
      if (result?.vibrationStartMs != null)
        vibrationStartMs = result.vibrationStartMs;
    }
    expect(vibrationStartMs).toBe(24_000);
  } finally {
    auxiliary.restore();
    primary.restore();
  }
});

test('syncStopped retains the 24-second sensor buffer while resetting live phase to stop', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.3]]]
  );
  const trial = new ImuStopTrial();
  try {
    for (let i = 0; i <= 250; i++) {
      const x = i >= 10 && i < 35 ? 0.6 : 0;
      trial.step({
        timeMs: i * 100,
        acceleration: { x, y: 0, z: 0 },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
        rotationDegPerSecond: 0,
      });
    }
    trial.syncStopped(25_000);
    // Immediate next score tick (within 1 s, not after a 24 s warmup) should emit a score in 'stop' phase.
    let scoredInStop = false;
    for (let i = 251; i <= 260; i++) {
      const obs = trial.step({
        timeMs: i * 100,
        acceleration: { x: 0, y: 0, z: 0 },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
        rotationDegPerSecond: 0,
      });
      if (obs?.stopProbability != null) {
        expect(obs.guardedRestart).toBe('stop');
        scoredInStop = true;
      }
    }
    expect(scoredInStop).toBe(true);
  } finally {
    primary.restore();
  }
});

test('does not let barometer stop confirmation bypass phone-rotation suppression after a vibration run', () => {
  const primaryTrees = [[[0.3]]];
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    primaryTrees
  );
  const auxiliary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/brake-release-forest.json'
    ),
    'trees',
    [[[0.15]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const stableWindow = new BarometerWindow();
  const trial = new ImuStopTrial();
  let vibrationRunning = false;
  let stoppedWhileRotating = false;
  let guardedStop = false;
  let assistedStopAfterRotation = false;
  try {
    // Seed 24 s buffer, then syncStopped so raw phase is 'stop'.
    for (let i = 0; i <= 240; i++) {
      const t = i * 100;
      if (i % 10 === 0) stableWindow.add(t, 1020);
      trial.addField(t, 50 + (i % 2) * 12);
      trial.step(
        {
          timeMs: t,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        stableWindow
      );
    }
    trial.syncStopped(24_000);
    // Confirm a vibration-only run (raw remains 'stop', guidancePhase becomes 'running').
    for (let i = 241; i <= 380; i++) {
      const t = i * 100;
      if (i % 10 === 0) stableWindow.add(t, 1020);
      trial.addField(t, 50 + (i % 2) * 12);
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x: (i % 2 ? 1 : -1) * 0.2, y: 0, z: 0 },
          accelerationIncludingGravity: {
            x: (i % 2 ? 1 : -1) * 0.2,
            y: 0,
            z: 9.81,
          },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        stableWindow
      );
      if (obs?.assistedPhase === 'running') vibrationRunning = true;
    }
    expect(vibrationRunning).toBe(true);
    // Raise primary stop probability above 0.65 while rotating the phone (35 deg/s),
    // which makes stableRotation false so both fieldVeto and quietField are false.
    primaryTrees[0][0][0] = 0.75;
    for (let i = 381; i <= 420; i++) {
      const t = i * 100;
      if (i % 10 === 0) stableWindow.add(t, 1020);
      trial.addField(t, 50 + (i % 2) * 12);
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 35,
        },
        true,
        undefined,
        stableWindow
      );
      if (obs?.assistedPhase === 'stop') stoppedWhileRotating = true;
    }
    expect(stoppedWhileRotating).toBe(false);
    // Once rotation settles while magnetic variation persists (fieldVeto === true),
    // STABLE barometer evidence should corroborate the magnetic-vetoed stop.
    for (let i = 421; i <= 460; i++) {
      const t = i * 100;
      if (i % 10 === 0) stableWindow.add(t, 1020);
      trial.addField(t, 50 + (i % 2) * 12);
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        stableWindow
      );
      if (obs?.guardedRestart === 'stop') guardedStop = true;
      if (obs?.assistedPhase === 'stop' && obs.pressureReleaseConfirmed)
        assistedStopAfterRotation = true;
    }
    expect(guardedStop).toBe(false);
    expect(assistedStopAfterRotation).toBe(true);
  } finally {
    auxiliary.restore();
    primary.restore();
  }
});

test('suppresses guided mid-run stop during phone rotation only above strong traction-field threshold', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.8]]]
  );
  const strongFieldTrial = new ImuStopTrial();
  const surfaceNoiseTrial = new ImuStopTrial();
  let strongGuardedStopped = false;
  let strongMagneticRefStopped = false;
  let surfaceGuardedStopped = false;
  try {
    for (let i = 0; i <= 320; i++) {
      const t = i * 100;
      // Depart cleanly at 1–3.5 s, then rotate the phone while scoring begins (24–32 s).
      const x = i >= 10 && i < 35 ? 0.6 : 0;
      const rot = i >= 220 ? 45 : 0;
      // 25 µT SD (traction motor) vs 10 µT SD (stationary rotation noise near car metalwork).
      strongFieldTrial.addField(t, 50 + (i % 2) * 50);
      surfaceNoiseTrial.addField(t, 50 + (i % 2) * 20);
      const sample = {
        timeMs: t,
        acceleration: { x, y: 0, z: 0 },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
        rotationDegPerSecond: rot,
      };
      const rStrong = strongFieldTrial.step(sample, true);
      const rSurface = surfaceNoiseTrial.step(sample, true);
      if (rStrong?.guardedRestart === 'stop') strongGuardedStopped = true;
      if (rStrong?.magnetic === 'stop') strongMagneticRefStopped = true;
      if (rSurface?.guardedRestart === 'stop') surfaceGuardedStopped = true;
    }
    expect(strongGuardedStopped).toBe(false);
    // Reference magnetic classifier remains unchanged (guardRestart = false).
    expect(strongMagneticRefStopped).toBe(true);
    // Surface-level rotation noise (<= 20 µT) still allows stop confirmation.
    expect(surfaceGuardedStopped).toBe(true);
  } finally {
    primary.restore();
  }
});

test('keeps pressure-assisted trajectory running during mid-tunnel phone rotation when barometer is variable', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.8]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const tunnelWindow = new BarometerWindow();
  const trial = new ImuStopTrial();
  let guardedStopped = false;
  let assistedStopped = false;
  try {
    for (let i = 0; i <= 320; i++) {
      const t = i * 100;
      const x = i >= 10 && i < 35 ? 0.6 : 0;
      const rot = i >= 220 ? 45 : 0;
      // Moderate magnetic variation (10 µT <= 20 µT), but active tunnel pressure wave (>= 0.30 hPa).
      trial.addField(t, 50 + (i % 2) * 20);
      if (i % 10 === 0) {
        const pressure = 1020 + Math.sin(i / 40) * 0.4;
        tunnelWindow.add(t, pressure);
      }
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: rot,
        },
        true,
        undefined,
        tunnelWindow
      );
      if (obs?.guardedRestart === 'stop') guardedStopped = true;
      if (obs?.assistedPhase === 'stop') assistedStopped = true;
    }
    expect(guardedStopped).toBe(true);
    expect(assistedStopped).toBe(false);
  } finally {
    primary.restore();
  }
});

test.each([true, false])(
  'only flags a divergent motion stop for recovery when the latest pressure readings agree (quiet: %s)',
  (quiet) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.8]]]
    );
    const pressure = new BarometerWindow();
    const trial = new ImuStopTrial();
    let candidates = 0;
    try {
      for (let i = 0; i <= 280; i++) {
        const timeMs = i * 100;
        const x = i >= 10 && i < 35 ? 0.6 : 0;
        trial.addField(timeMs, 50 + (i % 2) * 20);
        if (i % 10 === 0)
          pressure.add(timeMs, 1020 + (quiet && i >= 200 ? 0 : (i % 20) / 10));
        const obs = trial.step(
          {
            timeMs,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond: i >= 220 ? 45 : 0,
          },
          true,
          undefined,
          pressure
        );
        if (obs?.recoveryStopCandidate) {
          candidates++;
          expect(obs.guardedRestart).toBe('stop');
          expect(obs.comparisonChanged).toBe(true);
        }
        expect(obs?.assistedPhase).not.toBe('stop');
      }
      expect(candidates).toBe(quiet ? 1 : 0);
    } finally {
      primary.restore();
    }
  }
);

test.each([
  { delay: 100, lead: 0, restarts: false },
  { delay: 1200, lead: 0, restarts: true },
  { delay: 3000, lead: 700, restarts: true },
])(
  'preserves the motion restart guard and acceleration across a delayed comparison ($delay ms, lead $lead ms)',
  ({ delay, lead, restarts }) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.8]]]
    );
    const pressure = new BarometerWindow();
    const trial = new ImuStopTrial();
    let observedMs: number | undefined;
    const starts: number[] = [];
    try {
      for (let i = 0; i <= 360; i++) {
        const timeMs = i * 100;
        const elapsed = observedMs != null ? timeMs - observedMs : null;
        // Keep pressure running past a motion stop. Follow it with a
        // 1.5-second pulse, possibly already underway when the fix arrives.
        const accelerating =
          elapsed != null &&
          elapsed > delay - lead &&
          elapsed <= delay - lead + 1500;
        const x = accelerating ? 0.8 : i >= 10 && i < 35 ? 0.6 : 0;
        trial.addField(timeMs, 50 + (i % 2) * 20);
        if (i % 10 === 0)
          pressure.add(timeMs, 1020 + (i >= 200 ? 0 : (i % 20) / 10));
        const obs = trial.step(
          {
            timeMs,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond: i >= 220 && observedMs == null ? 45 : 0,
          },
          true,
          undefined,
          pressure
        );
        if (obs?.recoveryStopCandidate) observedMs ??= timeMs;
        if (elapsed === delay && observedMs != null) {
          trial.markArrivalApplied({ observedMs, acceptedMs: timeMs });
        }
        if (
          elapsed != null &&
          elapsed > delay &&
          obs?.accelerationStartMs != null
        ) {
          expect(obs.assistedPhase ?? obs.guardedRestart).toBe('running');
          starts.push(Math.round(obs.accelerationStartMs - (observedMs ?? 0)));
        }
        if (elapsed != null && elapsed >= delay + 1600) break;
      }
      expect(observedMs).toBeDefined();
      // The first acceleration sample covers the interval from the previous
      // sample, just as it does for a departure without a pending fix.
      expect(starts).toEqual(restarts ? [delay - lead] : []);
    } finally {
      primary.restore();
    }
  }
);

test('confirms subway station stop from tunnel pressure wave settling even when phone handling suppresses IMU stop probability', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.2]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const subwayWindow = new BarometerWindow();
  const surfaceWindow = new BarometerWindow();
  const subwayTrial = new ImuStopTrial();
  const surfaceTrial = new ImuStopTrial();
  let subwayAssistedStopAt: number | null = null;
  let subwayPressureRelease = false;
  let subwayGuardedStopped = false;
  let surfaceAssistedStopped = false;
  try {
    for (let i = 0; i <= 600; i++) {
      const t = i * 100;
      const x = i >= 10 && i < 35 ? 0.6 : 0;
      // Continuous phone handling keeps stop-forest probability low (0.2) and rotation high.
      const rot = i >= 250 ? 60 : 0;
      if (i % 10 === 0) {
        // Subway: 1.2 hPa tunnel wave between 10–30 s, then flat 1020.0 hPa at platform (30–60 s).
        const subwayP =
          i >= 100 && i < 300
            ? 1020 + Math.sin(((i - 100) / 200) * Math.PI) * 1.2
            : 1020;
        subwayWindow.add(t, subwayP);
        // Surface: mild 0.35 hPa drift (< 0.65 hPa) then flat 1020.0 hPa.
        const surfaceP =
          i >= 100 && i < 300
            ? 1020 + Math.sin(((i - 100) / 200) * Math.PI) * 0.35
            : 1020;
        surfaceWindow.add(t, surfaceP);
      }
      const sample = {
        timeMs: t,
        acceleration: { x, y: 0, z: 0 },
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
        rotationDegPerSecond: rot,
      };
      const rSubway = subwayTrial.step(sample, true, undefined, subwayWindow);
      const rSurface = surfaceTrial.step(
        sample,
        true,
        undefined,
        surfaceWindow
      );
      if (rSubway?.guardedRestart === 'stop') subwayGuardedStopped = true;
      if (rSubway?.assistedPhase === 'stop' && subwayAssistedStopAt == null) {
        subwayAssistedStopAt = t;
        subwayPressureRelease = Boolean(rSubway.pressureReleaseConfirmed);
      }
      if (rSurface?.assistedPhase === 'stop') surfaceAssistedStopped = true;
    }
    expect(subwayGuardedStopped).toBe(false);
    expect(subwayAssistedStopAt).not.toBeNull();
    // Must wait for the 15 s barometer window to settle after 30 s plus 5 s stable confirmation.
    expect(subwayAssistedStopAt).toBeGreaterThanOrEqual(45_000);
    expect(subwayPressureRelease).toBe(true);
    // Surface rides (< 0.65 hPa wave) must not trigger tunnel stop confirmation.
    expect(surfaceAssistedStopped).toBe(false);
  } finally {
    primary.restore();
  }
});

test.each([
  'stable through drift',
  'missing ETA',
  'missing departure',
  'motion gap',
  'phone turns',
  'missing field',
  'before ETA',
  'new departure',
  'weak wave',
  'pressure changes',
  'no new pressure',
  'field changes',
  'score drops',
  'renewed acceleration',
  'disabled assistance',
])('checks sustained stop evidence after ETA (%s)', (scenario) => {
  const model = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.2]]]
  );
  const trial = new ImuStopTrial();
  const pressure = new BarometerWindow();
  let departure = 2000;
  trial.guidanceLeg = {
    distanceM: null,
    etaSeconds:
      scenario === 'missing ETA' ? null : scenario === 'before ETA' ? 40 : 33,
    getDepartureSensorMs: () =>
      scenario === 'missing departure' ? null : departure,
  };
  try {
    let stop = null;
    for (let t = 0; t <= 38_000; t += 100) {
      if (scenario === 'motion gap' && t >= 36_000 && t < 37_000) continue;
      if (t % 1000 === 0 && !(scenario === 'no new pressure' && t > 35_000)) {
        const wave = t >= 10_000 && t < 20_000;
        const drift = t < 35_000 ? 0 : 0.07 + (t - 35_000) / 100_000;
        pressure.add(
          t,
          1020 +
            (wave && scenario !== 'weak wave' ? 1 : drift) +
            (scenario === 'pressure changes' && t === 37_000 ? 0.2 : 0)
        );
      }
      if (t === 35_000) model.replaceValue([[[0.55]]]);
      if (t === 37_000) {
        if (scenario === 'new departure') departure = 3000;
        if (scenario === 'score drops') model.replaceValue([[[0.49]]]);
      }
      if (t === 37_500) model.replaceValue([[[0.55]]]);
      if (scenario !== 'missing field')
        trial.addField(
          t,
          scenario === 'field changes' && t === 37_000 ? 80 : 50
        );
      const x =
        scenario === 'renewed acceleration' && t >= 37_500
          ? 0.8
          : t >= 1000 && t < 3500
            ? 0.6
            : 0;
      const z = t % 200 === 0 ? 0.2 : -0.2;
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x, y: 0, z },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 + z },
          rotationDegPerSecond:
            scenario === 'phone turns' && t >= 37_000 ? 60 : 0,
        },
        scenario !== 'disabled assistance',
        undefined,
        pressure
      );
      if (obs?.assistedPhase === 'stop') {
        stop = obs;
        break;
      }
    }
    if (scenario === 'stable through drift') {
      expect(stop).toMatchObject({
        timeMs: 38_000,
        guardedRestart: 'running',
        pressureReleaseConfirmed: true,
      });
    } else expect(stop).toBeNull();
  } finally {
    model.restore();
  }
});

test.each<[string, number, boolean]>([
  ['all sensors agree', 35_000, true],
  ['fresh short pressure window', 35_500, true],
  ['interrupted score in short pressure window', 36_500, true],
  ['braking onset in short pressure window', 35_500, false],
  ['changed departure in short pressure window', 35_500, false],
  ['lagged short pressure window', 35_500, false],
  ['gap in short pressure window', 35_500, false],
  ['missing magnetic samples', 35_000, false],
  ['changing magnetic field', 35_000, false],
  ['phone rotation', 35_000, false],
  ['braking', 35_000, false],
  ['weak pressure wave', 35_000, false],
  ['pressure still settling', 35_000, false],
  ['before the arrival window', 35_000, false],
  ['before the corrected arrival window', 35_500, true],
  ['missing guidance departure', 35_000, false],
  ['missing ETA', 35_000, false],
])(
  'only skips the tunnel pressure timer with corroboration (%s)',
  (scenario, lastTickMs, expectedStop) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.2]]]
    );
    const barometer = new BarometerWindow();
    const trial = new ImuStopTrial();
    trial.guidanceLeg = {
      distanceM: null,
      getDepartureSensorMs: () => {
        if (scenario === 'missing guidance departure') return null;
        if (scenario === 'before the corrected arrival window') return 5500;
        return 2000;
      },
      etaSeconds:
        scenario === 'missing ETA'
          ? null
          : scenario === 'before the arrival window'
            ? 60
            : 50,
    };
    const shortWindow = scenario.endsWith('short pressure window');
    let decision: ReturnType<ImuStopTrial['step']> = null;
    try {
      for (let t = 0; t <= lastTickMs; t += 100) {
        if (
          t % 1000 === 0 &&
          !(scenario === 'lagged short pressure window' && t >= 34_000) &&
          !(scenario === 'gap in short pressure window' && t === 33_000)
        ) {
          let pressure = 1020;
          const waveEnd = shortWindow
            ? scenario === 'lagged short pressure window'
              ? 30_000
              : 32_000
            : 20_000;
          if (t >= 10_000 && t < waveEnd) {
            pressure += scenario === 'weak pressure wave' ? 0.3 : 1;
            if (shortWindow && t % 2000 === 0) pressure += 0.2;
          }
          if (t === 35_000 && scenario === 'pressure still settling')
            pressure += 0.07;
          barometer.add(t, pressure);
        }
        if (scenario !== 'missing magnetic samples') {
          trial.addField(
            t,
            scenario === 'changing magnetic field' && t % 200 === 0 ? 70 : 50
          );
        }
        let x = t >= 1000 && t < 3500 ? 0.6 : 0;
        if (scenario === 'braking' && t >= 33_000) x = -0.7;
        if (
          scenario === 'braking onset in short pressure window' &&
          t >= 34_000
        )
          x = -0.9;
        if (t === 35_000) primary.replaceValue([[[0.7]]]);
        if (scenario === 'interrupted score in short pressure window') {
          if (t === 35_500) primary.replaceValue([[[0.2]]]);
          if (t === 36_000) primary.replaceValue([[[0.7]]]);
        }
        if (
          scenario === 'changed departure in short pressure window' &&
          t === 35_500
        ) {
          trial.guidanceLeg = {
            ...trial.guidanceLeg,
            getDepartureSensorMs: () => 3000,
          };
        }
        decision = trial.step(
          {
            timeMs: t,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond:
              scenario === 'phone rotation' && t >= 33_000 ? 60 : 0,
          },
          true,
          undefined,
          barometer
        );
        if (t < lastTickMs) expect(decision?.assistedPhase).not.toBe('stop');
      }
      expect(decision).toMatchObject({
        timeMs: lastTickMs,
        guardedRestart: 'running',
        assistedPhase: expectedStop ? 'stop' : 'running',
      });
      expect(decision?.pressureReleaseConfirmed).toBe(
        expectedStop ? true : undefined
      );
    } finally {
      primary.restore();
    }
  }
);

test.each(['missing field', 'rotation', 'probability boundary'] as const)(
  'retains the settled pressure wave until magnetic evidence changes (%s)',
  (release) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.2]]]
    );
    const barometer = new BarometerWindow();
    const trial = new ImuStopTrial();
    let stopMs: number | null = null;
    try {
      for (let t = 0; t <= 43_000; t += 100) {
        if (t % 1000 === 0)
          barometer.add(t, t >= 10_000 && t < 20_000 ? 1021 : 1020);
        if (release !== 'missing field' || t < 41_000)
          trial.addField(t, t % 200 === 0 ? 70 : 50);
        if (release === 'probability boundary' && t === 41_000)
          primary.replaceValue([[[0.5]]]);
        const x = t >= 1000 && t < 3500 ? 0.6 : 0;
        const decision = trial.step(
          {
            timeMs: t,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond:
              release === 'rotation' && t >= 41_000 ? 60 : 0,
          },
          true,
          undefined,
          barometer
        );
        if (decision?.assistedPhase === 'stop') {
          expect(decision.pressureReleaseConfirmed).toBe(true);
          stopMs = t;
          break;
        }
      }
      expect(stopMs).toBe(release === 'probability boundary' ? 41_100 : 41_600);
    } finally {
      primary.restore();
    }
  }
);

test.each([
  ['brief lull before ETA', 42, 37500, 42000],
  ['same lull at ETA', 40, 37500, 40000],
  // The second quiet vote at 42 s is available on the next motion tick.
  ['single quiet vote after ETA', 39, 37000, 42100],
  ['field stays quiet', 42, 42000, 40000],
  ['no ETA', null, 37500, 40000],
  ['rotation without a quiet field', 42, 0, 40000],
] as const)(
  'pressure after weak stop votes: %s',
  (scenario, etaSeconds, quietUntil, expected) => {
    const primary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[0.3]]]
    );
    const trial = new ImuStopTrial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds,
      getDepartureSensorMs: () => 0,
    };
    let stop: number | null = null;
    try {
      for (let t = 0; t <= 43000; t += 100) {
        if (t % 1000 === 0) pressure.add(t, t < 20000 ? 1021 : 1020);
        const quiet = (t >= 35000 && t <= quietUntil) || t >= 40000;
        trial.addField(t, 50 + (quiet ? 0 : 10 * ((t / 100) % 2)));
        const x = 0.2 * (-1) ** (t / 100);
        const decision = trial.step(
          {
            timeMs: t,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond:
              scenario === 'rotation without a quiet field' &&
              t >= 34000 &&
              t <= 35000
                ? 30
                : 0,
          },
          true,
          undefined,
          pressure
        );
        if (decision?.assistedPhase === 'stop') {
          stop = t;
          break;
        }
      }
      expect(stop).toBe(expected);
    } finally {
      primary.restore();
    }
  }
);

test.each([
  ['before ETA', 42_000],
  ['no strong field', 40_000],
  ['quiet field during rotation', 40_000],
  ['one quiet score', 42_000],
  ['two quiet scores', 40_000],
  ['field gap', 40_000],
  ['stop score recovers', 40_600],
  ['release score recovers', 40_600],
  ['changed departure', 40_100],
] as const)(
  'pressure alone during a turn with continuing vibration: %s',
  (scenario, expected) => {
    const primary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[0.3]]]
    );
    const release = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[0.3]]]
    );
    const pressure = new BarometerWindow();
    const trial = new ImuStopTrial();
    trial.startFromMovingFix(0);
    let departure = 0;
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds: 42,
      getDepartureSensorMs: () => departure,
    };
    let stop: number | null = null;
    try {
      for (let t = 0; t <= 42_000; t += 100) {
        if (t === 40_100 && scenario === 'changed departure') departure = 1000;
        if (t === 40_500 && scenario === 'release score recovers')
          release.replaceValue([[[0.5]]]);
        if (t === 40_500 && scenario === 'stop score recovers')
          primary.replaceValue([[[0.65]]]);
        // Pressure has been stable for five seconds at 40 s. Rotation
        // interrupts the ordinary magnetic veto without settling the field.
        if (t % 1000 === 0) pressure.add(t, t < 20_000 ? 1021 : 1020);
        const strong = scenario !== 'no strong field' && t < 37_000;
        const quiet =
          (scenario === 'quiet field during rotation' && t >= 37_000) ||
          (scenario === 'one quiet score' && t >= 35_000 && t <= 37_000) ||
          (scenario === 'two quiet scores' && t >= 35_000 && t <= 37_500);
        if (scenario !== 'field gap' || t < 31_000 || t >= 32_000)
          trial.addField(
            t,
            50 + ((t / 100) % 2) * (quiet ? 0 : strong ? 60 : 10)
          );
        const x = 0.2 * (-1) ** (t / 100);
        const decision = trial.step(
          {
            timeMs: t,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond: t >= 38_000 ? 60 : 0,
          },
          true,
          undefined,
          pressure
        );
        if (decision?.assistedPhase === 'stop') {
          expect(decision.tunnelStop).toBe('pressureOnly');
          stop = t;
          break;
        }
      }
      expect(stop).toBe(expected);
    } finally {
      primary.restore();
      release.restore();
    }
  }
);

test('does not confirm tunnel barometer stop while sustained horizontal acceleration is active', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.2]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const subwayWindow = new BarometerWindow();
  const trial = new ImuStopTrial();
  let stoppedDuringAccel = false;
  let stoppedAfterAccel = false;
  try {
    for (let i = 0; i <= 560; i++) {
      const t = i * 100;
      let x = 0;
      if (i >= 10 && i < 35) x = 0.6;
      // Sustained braking (-0.7 m/s²) between 43–52 s while barometer settles.
      else if (i >= 430 && i < 520) x = -0.7;
      if (i % 10 === 0) {
        const p =
          i >= 100 && i < 300
            ? 1020 + Math.sin(((i - 100) / 200) * Math.PI) * 1.2
            : 1020;
        subwayWindow.add(t, p);
      }
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        subwayWindow
      );
      if (obs?.assistedPhase === 'stop') {
        if (i < 520) stoppedDuringAccel = true;
        else stoppedAfterAccel = true;
      }
    }
    expect(stoppedDuringAccel).toBe(false);
    expect(stoppedAfterAccel).toBe(true);
  } finally {
    primary.restore();
  }
});

test('recovers tunnel departure from barometer wave when phone rotation blocks IMU departure', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.2]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const subwayWindow = new BarometerWindow();
  const trial = new ImuStopTrial();
  let departureAt: number | null = null;
  let departureVibrationStartMs: number | null = null;
  let nextStopAt: number | null = null;
  let guardedRestarted = false;
  try {
    // Dwell at platform (0–25 s) with stable barometer, then syncStopped.
    for (let i = 0; i <= 250; i++) {
      const t = i * 100;
      if (i % 10 === 0) subwayWindow.add(t, 1020);
      trial.step(
        {
          timeMs: t,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        subwayWindow
      );
    }
    trial.syncStopped(25_000);
    // Keep stopped with stable barometer for 5 s, then depart into tunnel (30–50 s)
    // while continuously rotating the phone (60 deg/s) with no clean axial acceleration.
    // Finally arrive at the next station (50–80 s) with flat barometer.
    for (let i = 251; i <= 800; i++) {
      const t = i * 100;
      if (i % 10 === 0) {
        const p =
          i >= 300 && i < 500
            ? 1020 + Math.sin(((i - 300) / 200) * Math.PI) * 1.1
            : 1020;
        subwayWindow.add(t, p);
      }
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 60,
        },
        true,
        undefined,
        subwayWindow
      );
      if (obs?.guardedRestart === 'running') guardedRestarted = true;
      if (obs?.assistedPhase === 'running' && departureAt == null) {
        departureAt = t;
        departureVibrationStartMs = obs.vibrationStartMs ?? null;
      }
      if (
        departureAt != null &&
        obs?.assistedPhase === 'stop' &&
        nextStopAt == null
      ) {
        nextStopAt = t;
      }
    }
    expect(guardedRestarted).toBe(false);
    expect(departureAt).not.toBeNull();
    expect(departureVibrationStartMs).not.toBeNull();
    expect(departureVibrationStartMs).toBeLessThanOrEqual(
      departureAt as number
    );
    expect(nextStopAt).not.toBeNull();
    expect(nextStopAt).toBeGreaterThanOrEqual(65_000);
  } finally {
    primary.restore();
  }
});

describe('pressure-assisted stops and restarts', () => {
  afterEach(() => jest.restoreAllMocks());

  test.each([
    'settled pressure',
    'settled field',
    'settled field at 4 Hz',
    'settled field after rotation begins',
    'both motion models agree',
    'high stop score only',
    'high rest score only',
    'low mean stop score',
    'vibration during high scores',
    'no prior running field',
    'expired running field',
    'no tunnel wave',
    'missing departure',
    'changed departure',
    'before arrival window',
    'no rotation',
    'magnetic guidance disabled',
    'missing field',
    'field still changing',
    'quiet field with directional force',
    'pressure still changing',
    'pressure stream replaced',
    'mixed evidence',
    'one pressure sample',
    'low rest score',
    'sustained braking',
    'renewed acceleration',
    'shaking',
    'motion gap',
    'manual stop',
  ])('checks for a tunnel stop during phone handling: %s', (scenario) => {
    const primary = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/stop-forest.json'
      ),
      'trees',
      [[[0.24]]]
    );
    const both = scenario === 'both motion models agree';
    const vibration = scenario === 'vibration during high scores';
    const lowMean = scenario === 'low mean stop score';
    const highStop = both || vibration || scenario === 'high stop score only';
    const highRest =
      both || vibration || lowMean || scenario === 'high rest score only';
    const release = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[highRest ? 0.7 : scenario === 'low rest score' ? 0.49 : 0.5]]]
    );
    const trial = new ImuStopTrial();
    let barometer = new BarometerWindow();
    trial.startFromMovingFix(0);
    let departure = scenario === 'missing departure' ? null : 0;
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds: scenario === 'before arrival window' ? 60 : 50,
      getDepartureSensorMs: () => departure,
    };
    const step = scenario === 'settled field at 4 Hz' ? 250 : 100;
    const lateField = scenario === 'settled field after rotation begins';
    const directional = scenario === 'quiet field with directional force';
    const quietField = scenario.startsWith('settled field') || directional;
    const expired = scenario === 'expired running field';
    const stops: number[] = [];
    for (let t = 0; t <= (expired ? 60_000 : 35_000); t += step) {
      if (scenario === 'motion gap' && t > 33_000 && t < 34_000) continue;
      if (scenario === 'changed departure' && t === 34_000) departure = 1000;
      if (scenario === 'manual stop' && t === 34_000) trial.syncStopped(t);
      if (highStop && t === 33_000) primary.replaceValue([[[0.7]]]);
      // A single weaker score is common while rotating the phone.
      if (both && t === 35_000) primary.replaceValue([[[0.55]]]);
      if (lowMean && t === 33_000) primary.replaceValue([[[0.64]]]);
      if (vibration && t === 34_000) release.replaceValue([[[0.2]]]);
      if (vibration && t === 34_500) release.replaceValue([[[0.9]]]);
      if (scenario === 'pressure stream replaced' && t === 34_000) {
        barometer = new BarometerWindow();
        for (let i = 19_000; i < t; i += 1000) barometer.add(i, 1020);
      }
      // The 15 s range drops below the departure threshold at 33 s
      // (58 s when the prior field variation is too old).
      // The pressure-only timer cannot finish before the end of the ride.
      if (
        t % 1000 === 0 &&
        !(scenario === 'one pressure sample' && t > 33_000)
      ) {
        let pressure = 1020;
        if (t < 18_000 && scenario !== 'no tunnel wave') pressure++;
        if (expired && t >= 28_000 && t < 43_000) pressure++;
        if ((quietField || highStop || highRest) && t % 2000 === 0)
          pressure += 0.15;
        if (scenario === 'pressure still changing' && t === 34_000)
          pressure += 0.3;
        if (scenario === 'mixed evidence' && t === 35_000) pressure += 0.15;
        barometer.add(t, pressure);
      }
      const activeField =
        (t <= 30_000 && scenario !== 'no prior running field') ||
        scenario === 'field still changing';
      const settledField =
        (quietField && (!lateField || t >= 32_500)) ||
        (scenario === 'mixed evidence' && t >= 33_000);
      const variation = activeField ? 60 : settledField ? 0 : 10;
      if (scenario !== 'missing field' || t < 33_500)
        trial.addField(t, 50 + ((t / step) % 2) * variation);
      let x = 0.2 * (-1) ** (t / step);
      if (directional && t >= 31_000) x = 0.4;
      if (scenario === 'sustained braking' && t >= 31_000) x = -0.8;
      if (scenario === 'renewed acceleration' && t >= 34_500) x = 0.9;
      if (scenario === 'shaking' && t >= 31_000) x *= 20;
      const decision = trial.step(
        {
          timeMs: t,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond:
            t >= (lateField ? 29_000 : 31_000) && scenario !== 'no rotation'
              ? 60
              : 0,
        },
        scenario !== 'magnetic guidance disabled',
        undefined,
        barometer
      );
      if (decision?.pressureReleaseConfirmed) {
        expect(decision.guardedRestart).toBe(highStop ? 'stop' : 'running');
        expect(decision.assistedPhase).toBe('stop');
        stops.push(t);
      }
    }
    expect(stops).toEqual(
      scenario.startsWith('settled') || both ? [35_000] : []
    );
  });

  test.each([
    ['settled after ETA', true],
    ['smaller residual wave', true],
    ['force on penultimate score', false],
    ['force on last score', false],
    ['force just below departure', true],
    ['force subsides', true],
    ['delayed pressure', true],
    ['before ETA', false],
    ['pressure clock before ETA', false],
    ['ETA extended', true],
    ['ETA shortened', true],
    ['same ETA refreshed', true],
    ['falling range before ETA', true],
    ['falling range with changed ETA', false],
    ['falling range before arrival window', false],
    ['falling range with excessive delivery lag', false],
    ['falling range with weak release', false],
    ['falling range with weak stop', false],
    ['falling range then plateau', false],
    ['falling range still above departure threshold', false],
    ['falling range with new pressure drift', false],
    ['changed departure', false],
    ['no strong field', false],
    ['still in tunnel wave', false],
    ['recent pressure drift', false],
    ['gap in recent pressure', false],
    ['only one second of new pressure', false],
    ['one high stop score', false],
    ['renewed vibration', false],
    ['renewed acceleration', false],
    ['rotation ended', false],
  ] as const)(
    'short pressure window during phone handling: %s',
    (scenario, expected) => {
      const primary = jest.replaceProperty(
        jest.requireActual<{ trees: number[][][] }>(
          '../../assets/imu/stop-forest.json'
        ),
        'trees',
        [[[0.4]]]
      );
      const release = jest.replaceProperty(
        jest.requireActual<{ trees: number[][][] }>(
          '../../assets/imu/brake-release-forest.json'
        ),
        'trees',
        [[[0.5]]]
      );
      const trial = new ImuStopTrial();
      const pressure = new BarometerWindow();
      trial.startFromMovingFix(0);
      let departure = 0;
      const delayed =
        scenario === 'delayed pressure' ||
        scenario === 'pressure clock before ETA';
      // The last motion clock is 100 ms behind delivery. A 3.2 s delay
      // exceeds the maximum 3 s compensation even after that offset.
      const lag =
        scenario === 'falling range with excessive delivery lag'
          ? 3200
          : delayed
            ? 2700
            : 0;
      const falling = scenario.startsWith('falling range');
      const fallingEta =
        scenario === 'falling range before arrival window' ? 60 : 40;
      const early =
        scenario === 'before ETA' || scenario === 'pressure clock before ETA';
      trial.guidanceLeg = {
        distanceM: null,
        etaSeconds: falling
          ? fallingEta
          : (33_000 - lag + (early ? 1 : 0)) / 1000,
        getDepartureSensorMs: () => departure,
      };
      const refreshAt35s = new Map<string, number>([
        ['ETA extended', 35],
        ['ETA shortened', 32],
        ['same ETA refreshed', 33],
        ['falling range with changed ETA', 41],
      ]).get(scenario);
      const end =
        scenario === 'ETA extended' || scenario === 'ETA shortened'
          ? 37_000
          : scenario === 'force subsides'
            ? 35_500
            : 35_000;
      const stops: number[] = [];
      for (let t = 0; t <= end; t += 100) {
        if (t === 35_000 && refreshAt35s != null)
          trial.guidanceLeg = {
            ...trial.guidanceLeg,
            etaSeconds: refreshAt35s,
          };
        if (t === 34_000 && scenario === 'changed departure') departure = 1000;
        if (falling && t === 33_000) {
          primary.replaceValue([
            [[scenario === 'falling range with weak stop' ? 0.64 : 0.65]],
          ]);
          release.replaceValue([
            [[scenario === 'falling range with weak release' ? 0.69 : 0.7]],
          ]);
        }
        if (
          !falling &&
          t === (scenario === 'one high stop score' ? 35_000 : 34_500)
        )
          primary.replaceValue([[[0.5]]]);
        if (t === 34_000 && scenario === 'renewed vibration')
          release.replaceValue([[[0.2]]]);
        if (t === 34_500 && scenario === 'renewed vibration')
          release.replaceValue([[[0.5]]]);
        const strong = t <= 30_000 && scenario !== 'no strong field';
        trial.addField(t, 50 + ((t / 100) % 2) * (strong ? 60 : 10));
        // The 15 s window still contains the earlier pressure drop at 35 s.
        // Starting at 33 s, only the delivered 3 s window is settled.
        if (
          t >= lag &&
          t % 1000 === 0 &&
          !(t === 34_000 && scenario === 'gap in recent pressure') &&
          !(t === 35_000 && scenario === 'only one second of new pressure')
        ) {
          let hpa = 1020;
          if (t < 18_000) hpa++;
          else if (falling && t < 30_000) {
            // The 15 s range at 33, 34 and 35 s falls from 0.55 to
            // 0.4 to 0.2 hPa as each earlier sample expires.
            if (t === 18_000) hpa += 0.55;
            else if (t === 19_000 && scenario !== 'falling range then plateau')
              hpa += 0.4;
            else
              hpa +=
                scenario === 'falling range still above departure threshold'
                  ? 0.35
                  : 0.2;
          } else if (t < 30_000) {
            hpa +=
              scenario === 'still in tunnel wave'
                ? 0.7
                : scenario === 'smaller residual wave'
                  ? 0.15
                  : 0.35;
          } else if (
            t === 34_000 &&
            (scenario === 'recent pressure drift' ||
              scenario === 'falling range with new pressure drift')
          )
            hpa += 0.07;
          pressure.add(t - lag, hpa);
        }
        let x = 0.2 * (-1) ** (t / 100);
        if (t >= 34_500 && scenario === 'renewed acceleration') x = 0.9;
        // The two supporting scores at 34.5 and 35 s each average 21 samples.
        // Keep the force below the sustained acceleration veto throughout.
        if (
          scenario === 'force on penultimate score' ||
          scenario === 'force subsides'
        )
          x = t <= 34_500 ? 0.38 : 0;
        if (scenario === 'force on last score') x = t >= 33_500 ? 0.4 : 0;
        if (scenario === 'force just below departure') x = 0.299;
        const rotating =
          t >= 31_000 && !(t >= 33_000 && scenario === 'rotation ended');
        const decision = trial.step(
          {
            timeMs: t,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond: rotating ? 60 : 0,
          },
          true,
          undefined,
          pressure
        );
        if (decision?.pressureReleaseConfirmed) {
          expect(decision.assistedPhase).toBe('stop');
          expect(decision.guardedRestart).toBe(falling ? 'stop' : 'running');
          stops.push(t);
        }
      }
      expect(stops).toEqual(expected ? [end] : []);
    }
  );

  test.each([
    'settled short range',
    'shrinking approach wave',
    'before ETA on pressure clock',
    'no preceding field',
    'weak release',
    'one vibration score',
    'turn ended',
    'plateau in approach wave',
    'new pressure wave',
    'pressure gap',
    'only one second of pressure progress',
    'stale attitude during the turn',
    'field settles during release',
    'field rises again',
    'motion gap',
    'unchanged force',
    'turn mimics force drop',
    'traction fades',
    'no prior force',
    'prior force is lateral',
    'prior force is a phone turn',
    'earlier brake without renewed drive evidence',
    'reacceleration after braking',
    'reacceleration after prolonged braking',
    'reacceleration after a gap and braking',
    'reacceleration after a weak departure and braking',
    'braking after resuming traction',
    'only force during rotation',
    'prior force has a stale attitude',
    'prior force lacks attitude',
    'prior motion gap',
    'gap at history boundary',
    'prior force before a held stop',
    'prior motion interrupted',
    'departure changes',
    'force reverses',
    'renewed acceleration',
    'missing attitude',
    'incomplete motion',
    'ETA changed',
  ])('checks a gradual brake release while turning: %s', (scenario) => {
    jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[0.25]]]
    );
    const release = jest.replaceProperty(
      jest.requireActual<{ trees: number[][][] }>(
        '../../assets/imu/brake-release-forest.json'
      ),
      'trees',
      [[[scenario === 'weak release' ? 0.69 : 0.75]]]
    );
    const trial = new ImuStopTrial();
    const pressure = new BarometerWindow();
    trial.startFromMovingFix(0);
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds: scenario === 'before ETA on pressure clock' ? 50.301 : 50.3,
      getDepartureSensorMs: () => 0,
    };
    const wave =
      scenario === 'settled short range'
        ? 'settled'
        : scenario === 'plateau in approach wave'
          ? 'plateau'
          : scenario === 'new pressure wave'
            ? 'drift'
            : 'shrinking';
    const forces: [number, number, number] = [0.4, 0.23, 0.1];
    if (scenario === 'unchanged force') forces.fill(0.2);
    if (scenario === 'turn mimics force drop') forces[2] = 0.25;
    if (scenario === 'force reverses') forces[2] = -0.1;
    const options: GradualBrakeOptions = { forces };
    if (
      scenario === 'traction fades' ||
      scenario.startsWith('reacceleration after')
    )
      options.phase = 'traction';
    if (scenario === 'reacceleration after a weak departure and braking')
      options.launch = 0.35;
    if (scenario === 'braking after resuming traction')
      options.intermediate = 'resume';
    else if (scenario === 'reacceleration after prolonged braking')
      options.intermediate = 'longBrake';
    else if (
      scenario.startsWith('reacceleration after') ||
      scenario === 'earlier brake without renewed drive evidence'
    )
      options.intermediate = 'brake';
    const stops: number[] = [];
    for (let i = 0; i <= 550; i++) {
      const t = i * 100;
      const row = gradualBrakeSample(i, wave, options);
      if (scenario === 'departure changes' && i === 300)
        trial.guidanceLeg = {
          ...trial.guidanceLeg,
          etaSeconds: 40.3,
          getDepartureSensorMs: () => 10000,
        };
      if (scenario === 'ETA changed' && i === 540)
        trial.guidanceLeg = { ...trial.guidanceLeg, etaSeconds: 50 };
      if (scenario === 'one vibration score' && i === 540)
        release.replaceValue([[[0.49]]]);
      if (scenario === 'one vibration score' && i === 545)
        release.replaceValue([[[0.9]]]);
      if (scenario === 'no preceding field') row.field = 50 + (i % 2) * 10;
      if (
        (scenario === 'field settles during release' && i <= 500) ||
        (scenario === 'field rises again' && i >= 540)
      )
        row.field = 50 + (i % 2) * 60;
      trial.addField(t, row.field);
      if (
        row.pressure &&
        !(scenario === 'pressure gap' && i === 520) &&
        !(scenario === 'only one second of pressure progress' && i === 550)
      )
        pressure.add(row.pressure.timeMs, row.pressure.hpa);
      if (
        (scenario === 'incomplete motion' && i === 401) ||
        (scenario === 'prior motion interrupted' && i === 290)
      ) {
        trial.noteIncompleteMotion(t);
        continue;
      }
      if (scenario === 'gap at history boundary' && (i === 308 || i === 309))
        continue;
      if (scenario === 'prior force before a held stop' && i === 40)
        trial.syncStopped(t);
      if (scenario === 'motion gap' && (i === 401 || i === 402)) continue;
      if (
        (scenario === 'prior motion gap' ||
          scenario === 'reacceleration after a gap and braking') &&
        (i === 51 || i === 52)
      )
        continue;
      const motion = readMotionSample(row.motion);
      if (!motion) throw new Error('Incomplete synthetic motion');
      if (i < 35 && motion.acceleration) {
        if (
          scenario === 'no prior force' ||
          scenario === 'prior force is lateral'
        ) {
          const y = scenario === 'no prior force' ? 0 : motion.acceleration.x;
          motion.acceleration = { ...motion.acceleration, x: 0, y };
          motion.accelerationIncludingGravity = {
            ...motion.accelerationIncludingGravity,
            x: 0,
            y,
          };
        }
        if (scenario === 'prior force is a phone turn' && motion.rotation)
          motion.rotation.alpha = Math.PI;
        if (scenario === 'prior force lacks attitude' && i === 15)
          motion.rotation = undefined;
        if (
          scenario === 'prior force has a stale attitude' &&
          i === 15 &&
          motion.rotation
        ) {
          motion.rotationDegPerSecond = 60;
          motion.rotation.timestamp = t / 1000 - 0.25;
        }
      }
      if (scenario === 'only force during rotation' && i < 35)
        motion.rotationDegPerSecond = 60;
      // Enough to restart after a held stop, too short for a new reference.
      if (
        scenario === 'prior force before a held stop' &&
        i >= 100 &&
        i < 113
      ) {
        motion.acceleration = { x: -0.6, y: 0, z: 0 };
        motion.accelerationIncludingGravity = { x: -0.6, y: 0, z: 9.81 };
      }
      if (scenario === 'turn ended' && i >= 530)
        motion.rotationDegPerSecond = 0;
      if (scenario === 'missing attitude' && i === 400)
        motion.rotation = undefined;
      if (
        scenario === 'stale attitude during the turn' &&
        i === 540 &&
        motion.rotation
      )
        motion.rotation.timestamp = t / 1000 - 0.25;
      if (scenario === 'renewed acceleration' && i >= 545) {
        motion.acceleration = { x: 0.9, y: 0, z: 0 };
        motion.accelerationIncludingGravity = { x: 0.9, y: 0, z: 9.81 };
      }
      const decision = trial.step(motion, true, undefined, pressure);
      if (decision?.pressureReleaseConfirmed) {
        expect(decision.guardedRestart).toBe('running');
        expect(decision.assistedPhase).toBe('stop');
        stops.push(t);
      }
    }
    expect(stops).toEqual(
      scenario === 'settled short range' ||
        scenario === 'braking after resuming traction' ||
        scenario === 'shrinking approach wave'
        ? [55_000]
        : []
    );
  });

  test.each(['continuous', 'gap', 'invalid', 'replacement'] as const)(
    'reuses a tunnel wave after a stale reading only on the same pressure stream (%s)',
    (stream) => {
      jest.replaceProperty(
        jest.requireActual('../../assets/imu/stop-forest.json'),
        'trees',
        [[[0.2]]]
      );
      const trial = new ImuStopTrial();
      let barometer = new BarometerWindow();
      let stoppedAt: number | undefined;
      // Pressure arrives 2.7 s behind motion. Two ticks share a motion
      // clock during the gap, so the second gets no lag compensation.
      for (let i = 0; i <= 650; i++) {
        const t = i * 100;
        if (i % 10 === 0 && i >= 30) {
          const at = t - 2700;
          if (t === 40_000) {
            if (stream === 'invalid') barometer.add(at, Number.NaN);
            if (stream === 'replacement') barometer = new BarometerWindow();
          }
          if (stream !== 'gap' || t < 40_000 || t >= 43_000)
            barometer.add(at, t >= 10_000 && t < 20_000 ? 1021 : 1020);
        }
        if (i >= 379 && i < 394) continue;
        // No motion callback observes the replacement window warming up.
        if (stream !== 'continuous' && i >= 400 && i < 600) continue;
        if (i === 394) expect(barometer.evidence(t).status).toBe('STALE');
        const x = i >= 10 && i < 35 ? 0.6 : 0;
        const observation = trial.step(
          {
            ...sample(i),
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          },
          true,
          undefined,
          barometer
        );
        if (observation?.assistedPhase === 'stop') stoppedAt ??= t;
      }
      expect(stoppedAt).toBe(stream === 'continuous' ? 45_000 : undefined);
    }
  );

  test.each([
    ['shaking', 3, 60, true],
    ['at handling limit', 2.5, 60, false],
    ['stable orientation', 3, 0, false],
    ['single jolt', 0, 60, false],
  ] as const)(
    'checks rotation and horizontal acceleration after a pressure restart (%s)',
    (scenario, magnitude, rotation, suppress) => {
      const primary = jest.replaceProperty(
        jest.requireActual<{ trees: number[][][] }>(
          '../../assets/imu/stop-forest.json'
        ),
        'trees',
        [[[0.1]]]
      );
      const trial = new ImuStopTrial();
      const barometer = new BarometerWindow();
      let restarted = false;
      let stoppedAt: number | undefined;
      for (let i = 0; i <= 540; i++) {
        const t = i * 100;
        if (i === 250) trial.syncStopped(t);
        if (i % 10 === 0) {
          // Restart at 0.4 hPa, then keep the range variable but below
          // the departure threshold once the original readings roll off.
          const change = i < 300 ? 0 : i % 20 === 0 ? 0.4 : 0.2;
          barometer.add(t, 1020 + change);
        }
        if (i === 470) primary.replaceValue([[[0.8]]]);
        const handling = i >= 440 && i < 500;
        const x =
          scenario === 'single jolt' && i === 470
            ? 5
            : handling
              ? magnitude * (-1) ** i
              : 0;
        const observation = trial.step(
          {
            ...sample(i),
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond: handling ? rotation : 0,
          },
          true,
          undefined,
          barometer
        );
        if (observation?.assistedPhase === 'running') restarted = true;
        if (restarted && observation?.assistedPhase === 'stop') stoppedAt ??= t;
      }
      expect(restarted).toBe(true);
      expect(stoppedAt).toBeDefined();
      if (suppress) expect(stoppedAt).toBeGreaterThanOrEqual(50_000);
      else expect(stoppedAt).toBe(48_000);
    }
  );

  test.each([
    [0.5, true],
    [0.49, false],
  ] as const)(
    'checks the stop score at a vibration-only restart (%s)',
    (score, held) => {
      const primary = jest.replaceProperty(
        jest.requireActual<{ trees: number[][][] }>(
          '../../assets/imu/stop-forest.json'
        ),
        'trees',
        [[[0.1]]]
      );
      jest.replaceProperty(
        jest.requireActual('../../assets/imu/brake-release-forest.json'),
        'trees',
        [[[0.1]]]
      );
      const trial = new ImuStopTrial();
      const barometer = new BarometerWindow();
      let stopped = false;
      let restart: number | undefined;
      for (let i = 0; i <= 600; i++) {
        const t = i * 100;
        if (i % 10 === 0) barometer.add(t, i >= 100 && i < 200 ? 1021 : 1020);
        trial.addField(t, 50);
        if (i === 510) primary.replaceValue([[[score]]]);
        const x = i >= 10 && i < 35 ? 0.6 : 0.2 * (-1) ** i;
        const observation = trial.step(
          {
            ...sample(i),
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          },
          true,
          undefined,
          barometer
        );
        if (!stopped && observation?.pressureReleaseConfirmed) {
          stopped = true;
          trial.markArrivalApplied();
        }
        if (stopped && observation?.assistedPhase === 'running') restart ??= t;
      }
      expect(stopped).toBe(true);
      expect(restart == null).toBe(held);
    }
  );
});

test('resets tunnel barometer stability timer when rangeHpa drifts into the STABLE hysteresis band (> 0.08 hPa)', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.2]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const baroWindow = new BarometerWindow();
  const trial = new ImuStopTrial();
  let assistedStopAt: number | null = null;
  try {
    for (let i = 0; i <= 560; i++) {
      const t = i * 100;
      const x = i >= 10 && i < 35 ? 0.6 : 0;
      if (i % 10 === 0) {
        const sec = i / 10;
        // 0.7 hPa spike at 10 s establishes tunnel wave (>= 0.65 hPa).
        // 11–30 s at 1020.12 hPa gives STABLE(0.00) at 26–30 s (4 s), then
        // 31–45 s has STABLE(0.12) (> 0.08 hPa hysteresis) before returning
        // to STABLE(0.00) at 46 s; 5 continuous seconds <= 0.08 finishes at 51 s.
        const pressure =
          sec === 10 ? 1020.7 : sec >= 11 && sec <= 30 ? 1020.12 : 1020.0;
        baroWindow.add(t, pressure);
      }
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        baroWindow
      );
      if (obs?.assistedPhase === 'stop' && assistedStopAt == null) {
        assistedStopAt = t;
      }
    }
    expect(assistedStopAt).not.toBeNull();
    expect(assistedStopAt).toBeGreaterThanOrEqual(51_000);
  } finally {
    primary.restore();
  }
});

test('resets tunnel barometer stability timer on motion gap and requires continuous motion samples before confirming stop', () => {
  const primary = jest.replaceProperty(
    jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.2]]]
  );
  const { BarometerWindow } =
    require('./barometerWindow') as typeof import('./barometerWindow');
  const baroWindow = new BarometerWindow();
  const trial = new ImuStopTrial();
  let stoppedDuringSparseOrGap = false;
  let assistedStopAt: number | null = null;
  try {
    // 0–39.8 s: depart, observe 1.2 hPa tunnel wave (10–20 s), then settle to STABLE(0.00) from 35 s.
    for (let i = 0; i <= 398; i++) {
      const t = i * 100;
      const x = i >= 10 && i < 35 ? 0.6 : 0;
      if (i % 10 === 0) {
        const pressure =
          i >= 100 && i < 200
            ? 1020 + Math.sin(((i - 100) / 100) * Math.PI) * 1.2
            : 1020;
        baroWindow.add(t, pressure);
      }
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x, y: 0, z: 0 },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        baroWindow
      );
      if (obs?.assistedPhase === 'stop') stoppedDuringSparseOrGap = true;
    }
    // 1.5 s motion gap while barometer stays STABLE(0.00) at 40 s and 41 s.
    baroWindow.add(40_000, 1020);
    baroWindow.add(41_000, 1020);
    // Resume at 41.3 s with sparse 400 ms motion ticks (5 samples / 2 s < 8) until 48.1 s.
    // Even with zero acceleration, neither the immediate post-gap tick (41.3 s) nor
    // >5 s of sparse ticks may confirm a tunnel stop until >= 8 samples fill the 2 s window.
    let nextBaroMs = 42_000;
    for (let t = 41_300; t <= 48_100; t += 400) {
      while (nextBaroMs <= t) {
        baroWindow.add(nextBaroMs, 1020);
        nextBaroMs += 1_000;
      }
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        baroWindow
      );
      if (obs?.assistedPhase === 'stop') stoppedDuringSparseOrGap = true;
    }
    expect(stoppedDuringSparseOrGap).toBe(false);
    // Resume 10 Hz stationary motion from 48.2 s: at 48.4 s the trailing 2 s window
    // reaches 8 samples (5 sparse + 3 dense) and confirms the stop.
    for (let t = 48_200; t <= 52_000; t += 100) {
      while (nextBaroMs <= t) {
        baroWindow.add(nextBaroMs, 1020);
        nextBaroMs += 1_000;
      }
      const obs = trial.step(
        {
          timeMs: t,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true,
        undefined,
        baroWindow
      );
      if (obs?.assistedPhase === 'stop' && assistedStopAt == null) {
        assistedStopAt = t;
      }
    }
    expect(assistedStopAt).toBe(48_400);
  } finally {
    primary.restore();
  }
});

test.each([
  ['settled rebound', true],
  ['independent release vote', true],
  ['weak braking vote', false],
  ['alternating vibration', false],
  ['short brake', false],
  ['missing ETA', false],
  ['known distance', false],
  ['newer departure', false],
  ['before arrival window', false],
  ['stale rebound', false],
  ['turned phone with attitude', false],
  ['turned phone without attitude', false],
  ['slow phone turn without attitude', false],
  ['interrupted phone turn without attitude', false],
  ['observed magnetic field', false],
] as const)(
  'checks the motion-only braking sequence (%s)',
  (scenario, expected) => {
    const primary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/stop-forest.json'),
      'trees',
      [[[0.1]]]
    );
    const auxiliary = jest.replaceProperty(
      jest.requireActual('../../assets/imu/brake-release-forest.json'),
      'trees',
      [[[0.1]]]
    );
    try {
      const trial = new ImuStopTrial();
      const departure = jest.fn(() =>
        scenario === 'newer departure' ? 29_000 : 1000
      );
      trial.guidanceLeg = {
        distanceM: scenario === 'known distance' ? 900 : null,
        etaSeconds:
          scenario === 'missing ETA'
            ? null
            : scenario === 'before arrival window'
              ? 120
              : 50,
        getDepartureSensorMs: departure,
      };
      const releaseVote =
        scenario === 'independent release vote' || scenario === 'short brake';
      const releaseStart =
        scenario === 'stale rebound'
          ? 61_000
          : scenario === 'slow phone turn without attitude' ||
              scenario === 'interrupted phone turn without attitude'
            ? 49_000
            : 37_000;
      let stopped = false;
      for (let t = 0; t <= releaseStart + 12_000; t += 100) {
        const braking =
          scenario === 'short brake'
            ? t >= 29_000 && t < 30_000
            : t >= 26_000 && t < 34_000;
        if (t === 29_000) {
          primary.replaceValue([
            [[releaseVote || scenario === 'weak braking vote' ? 0.55 : 0.8]],
          ]);
        }
        if (t === 31_000) primary.replaceValue([[[0.1]]]);
        if (releaseVote && t === releaseStart + 3000)
          auxiliary.replaceValue([[[0.8]]]);
        const turning = scenario.startsWith('turned phone');
        const rotating = turning && t >= 34_000 && t < 36_000;
        let x = t >= 1000 && t < 3500 ? 0.6 : 0;
        if (braking) x = -0.9;
        if (t >= releaseStart) {
          const offset = t - releaseStart;
          if (offset < 2400) x = 0.6;
          else if (offset < 5000) x = 0.35;
          else if (scenario === 'alternating vibration') x = t % 200 ? 1 : -1;
        }
        if (scenario === 'observed magnetic field') trial.addField(t, 50);
        const observation = trial.step(
          {
            timeMs: t,
            acceleration: { x, y: 0, z: 0 },
            accelerationIncludingGravity: { x, y: 0, z: 9.81 },
            rotationDegPerSecond:
              scenario === 'slow phone turn without attitude' &&
              t >= 34_000 &&
              t < 48_000
                ? 10
                : scenario === 'interrupted phone turn without attitude' &&
                    t >= 34_000 &&
                    t < 38_000 &&
                    t % 1000 < 500
                  ? 90
                  : rotating && scenario === 'turned phone without attitude'
                    ? 90
                    : 0,
            ...(scenario === 'turned phone with attitude' && {
              rotation: {
                alpha: Math.PI * Math.max(0, Math.min(1, (t - 34_000) / 2000)),
                beta: 0,
                gamma: 0,
                timestamp: t / 1000,
              },
            }),
          },
          true
        );
        if (observation?.guardedRestart === 'stop') {
          expect(observation.brakeReleaseConfirmed).toBe(true);
          expect(t).toBeGreaterThan(releaseStart + 2000);
          stopped = true;
          break;
        }
      }
      expect(stopped).toBe(expected);
    } finally {
      primary.restore();
      auxiliary.restore();
    }
  }
);
