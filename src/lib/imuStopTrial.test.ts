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
