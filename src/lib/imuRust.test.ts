import { requireNativeModule, requireOptionalNativeModule } from 'expo';
import { BarometerWindow } from './barometerWindow';
import { rideEstimator, rideTrial } from './imuComparisonHarness';
import { compareTrial, type ImuEvent, imuDifference } from './imuParity';
import { ImuShadowEstimator, type Leg } from './imuShadow';
import { ImuStopTrial } from './imuStopTrial';
import { validMotionDecision } from './rideSession';

jest.mock('expo-location', () => ({
  Accuracy: { Highest: 6, High: 4, Balanced: 3 },
}));
jest.mock('expo', () => ({
  requireNativeModule: jest.fn(),
  requireOptionalNativeModule: jest.fn(),
}));
jest.mock('./imuShadowRecording', () => ({
  getLastImuShadowRecording: jest.fn(),
}));
const lookup = jest.mocked(requireOptionalNativeModule);
const leg: Leg = {
  fromId: 1,
  toId: 2,
  distanceM: 300,
  etaSeconds: 40,
  missingPairs: [],
};
const sample = {
  timeMs: 100,
  acceleration: { x: 0, y: 0, z: 0 },
  accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
  rotationDegPerSecond: 0,
};

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('missing binaries keep the original instances', () => {
  lookup.mockReturnValue(null);
  const trial = new ImuStopTrial();
  expect(rideTrial(trial)).toBe(trial);
  expect(rideEstimator(leg)).toBeInstanceOf(ImuShadowEstimator);
});

test('a conflicting Rust stop never reaches the caller or repeats diagnostics', () => {
  const send = jest
    .fn()
    .mockReturnValueOnce('null')
    .mockReturnValue(JSON.stringify({ decision: { guardedRestart: 'stop' } }));
  lookup.mockReturnValue({
    available: true,
    ImuSession: class {
      send = send;
    },
  });
  const diagnose = jest.fn();
  const trial = rideTrial(new ImuStopTrial(diagnose));
  expect(trial.step(sample)).toBeNull();
  expect(trial.step({ ...sample, timeMs: 200 })).toBeNull();
  expect(trial.lastMotionTimeMs).toBe(200);
  expect(send).toHaveBeenCalledTimes(2);
  expect(diagnose).toHaveBeenCalledTimes(1);
  expect(console.warn).toHaveBeenCalledTimes(1);
});

test('development counters distinguish native input, mismatches and failed sessions', () => {
  const profile = process.env.EXPO_PUBLIC_IMU_PROFILE;
  const debug = globalThis as typeof globalThis & {
    trainLCDImuStatus?: () => Record<string, number>;
    trainLCDImuProfile?: unknown;
  };
  const previousStatus = debug.trainLCDImuStatus;
  const previousProfile = debug.trainLCDImuProfile;
  try {
    process.env.EXPO_PUBLIC_IMU_PROFILE = '1';
    jest.isolateModules(() => {
      const expo = require('expo') as typeof import('expo');
      const send = jest.fn().mockReturnValue('null');
      jest.mocked(expo.requireOptionalNativeModule).mockReturnValue({
        available: true,
        ImuSession: class {
          send = send;
        },
      });
      const { rideTrial } =
        require('./imuComparisonHarness') as typeof import('./imuComparisonHarness');
      const trial = rideTrial(new ImuStopTrial());
      const data = {
        acceleration: { ...sample.acceleration, timestamp: 0.1 },
        accelerationIncludingGravity: {
          ...sample.accelerationIncludingGravity,
          timestamp: 0.1,
        },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: 0.1 },
      } as import('expo-sensors').DeviceMotionMeasurement;
      trial.step(sample, true, undefined, undefined, data);
      expect(JSON.parse(send.mock.calls[1][0])).toEqual({
        kind: 'deviceMotion',
        data,
        magnetic: true,
      });
      send.mockReturnValueOnce('false');
      trial.syncStopped(200);
      trial.syncStopped(300);
      send.mockReturnValueOnce(null);
      rideTrial(new ImuStopTrial());
      expect(debug.trainLCDImuStatus?.()).toEqual({
        sessions: 2,
        matches: 2,
        mismatches: 1,
        errors: 1,
      });
    });
  } finally {
    if (profile === undefined) delete process.env.EXPO_PUBLIC_IMU_PROFILE;
    else process.env.EXPO_PUBLIC_IMU_PROFILE = profile;
    if (previousStatus) debug.trainLCDImuStatus = previousStatus;
    else delete debug.trainLCDImuStatus;
    if (previousProfile) debug.trainLCDImuProfile = previousProfile;
    else delete debug.trainLCDImuProfile;
  }
});

test('a failed native session cannot interrupt integration or another session', () => {
  const send = jest
    .fn()
    .mockReturnValueOnce('null')
    .mockReturnValueOnce('null')
    .mockImplementationOnce(() => {
      throw new Error('bridge');
    })
    .mockReturnValue('null');
  const ImuSession = jest.fn(() => ({ send }));
  lookup.mockReturnValue({ available: true, ImuSession });
  const estimator = rideEstimator(leg);
  const trial = rideTrial(new ImuStopTrial());
  expect(estimator.step(sample)).toEqual(
    new ImuShadowEstimator(leg).step(sample)
  );
  trial.syncStopped(100);
  expect(ImuSession).toHaveBeenCalledTimes(2);
  expect(send.mock.calls.map(([event]) => JSON.parse(event).kind)).toEqual([
    'leg',
    'resetTrial',
    'estimate',
    'stopped',
  ]);
  expect(console.warn).toHaveBeenCalledTimes(1);
});

test('forwards native moving acknowledgements without treating rejection as a bridge failure', () => {
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('./rideGuidance/engine') as typeof import('./rideGuidance/engine');
  const { rideTrial: createTrial } =
    jest.requireActual<typeof import('./imuRust')>('./imuRust');
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('rust');
  const send = jest
    .fn()
    .mockReturnValueOnce('false')
    .mockReturnValueOnce('true');
  jest.mocked(requireNativeModule).mockReturnValueOnce({
    ImuSession: class {
      send = send;
    },
  });
  const trial = createTrial(undefined, store);
  expect(trial.startFromMovingFix(100)).toBe(false);
  expect(trial.startFromMovingFix(200)).toBe(true);
  expect(send.mock.calls.map(([event]) => JSON.parse(event))).toEqual([
    { kind: 'moving', timeMs: 100, reportAccepted: true },
    { kind: 'moving', timeMs: 200, reportAccepted: true },
  ]);
  expect(engine.status).toMatchObject({ mode: 'rust', failures: 0 });
});

test('the same trial forwards visit, pressure series and handoff in callback order', () => {
  const events: ImuEvent[] = [];
  const trial = compareTrial(new ImuStopTrial(), (event) => events.push(event));
  const pressure = new BarometerWindow();
  trial.guidanceLeg = { ...leg, getDepartureSensorMs: () => 0 };
  trial.startFromMovingFix(0);
  trial.addField(100, 42);
  trial.step(sample, true, undefined, pressure);
  pressure.add(0, 1020);
  pressure.add(4000, 1020);
  trial.step({ ...sample, timeMs: 4000 }, true, undefined, pressure);
  trial.markArrivalApplied({ observedMs: 2000, acceptedMs: 4000 });
  trial.step({ ...sample, timeMs: 4200 }, true, undefined, null);
  trial.step({ ...sample, timeMs: 4300 }, true);
  expect(events.map((e) => e.kind)).toEqual([
    'resetTrial',
    'moving',
    'field',
    'motion',
    'motion',
    'applied',
    'motion',
    'motion',
  ]);
  expect(events[3]).toMatchObject({
    leg: { tracksDeparture: true, departureMs: 0 },
    pressure: { series: 1, evidence: { status: 'MISSING' } },
  });
  expect(events[4]).toMatchObject({
    pressure: { series: 2, evidence: { status: 'WARMING' } },
  });
  expect(events[6]).toMatchObject({ pressure: { series: null } });
  expect(events[7]).toMatchObject({ pressure: undefined });
});

test('validates optional motion restart times before accepting a native update', () => {
  const decision = {
    timeMs: 13000,
    baseline: 'running',
    magnetic: 'running',
    assistedPhase: 'running',
    guardedRestart: 'running',
    stopProbability: null,
    magneticSd: null,
  };
  expect(validMotionDecision(decision, decision.timeMs)).toBe(true);
  for (const guardedRestartStartMs of [
    1000,
    13000,
    13001,
    Number.NaN,
    '1000',
  ]) {
    expect(
      validMotionDecision(
        { ...decision, guardedRestartStartMs },
        decision.timeMs
      )
    ).toBe(guardedRestartStartMs === 1000 || guardedRestartStartMs === 13000);
  }
});

test('the replay gate compares optional flags, score tolerance and exact decision time', () => {
  expect(imuDifference({ sigmaM: 0 }, { sigmaM: 1e-6 })).toBeNull();
  expect(
    imuDifference({ stopProbability: 0 }, { stopProbability: 1.1e-12 })
  ).toBe('stopProbability');
  expect(
    imuDifference(
      { decision: { timeMs: 100 } },
      { decision: { timeMs: 100.0000001 } }
    )
  ).toBe('timeMs');
  expect(imuDifference({}, { recoveryStopCandidate: true })).toBe(
    'recoveryStopCandidate'
  );
});

test('the native profile sends one batch without station, GPS or wall clock metadata', async () => {
  const profile = jest
    .fn()
    .mockResolvedValue(JSON.stringify({ samples: 1, decisions: 0 }));
  lookup.mockReturnValue({ available: true, profile });
  const recording =
    require('./imuShadowRecording') as typeof import('./imuShadowRecording');
  const { profileLastRide } =
    require('./imuProfile') as typeof import('./imuProfile');
  const source = jest
    .spyOn(recording, 'getLastImuShadowRecording')
    .mockReturnValue({
      mode: 'imu',
      endedAtMs: 45,
      motion: [{ legIndex: 0, sample, observedAtMs: 23 }],
      legs: [{ leg, startedAtMs: 15 }],
      observations: [{ reference: { stationId: 123 } }],
    } as import('./imuShadowRecording').Recording);
  let energy = 0;
  const first = profileLastRide('rust', () => ({
    value: energy++,
    unit: 'mWh',
    scope: 'app',
    method: 'measured',
  }));
  await expect(profileLastRide('typescript')).rejects.toThrow('Unavailable');
  await expect(first).resolves.toMatchObject({
    engine: 'rust',
    samples: 1,
    energyValue: 1,
    energyUnit: 'mWh',
    energyScope: 'app',
    energyMethod: 'measured',
    processCpuMs: null,
    jsCpuMs: null,
  });
  expect(profile).toHaveBeenCalledTimes(1);
  expect(JSON.parse(profile.mock.calls[0][0])).toEqual({
    kind: 'profile',
    recording: {
      legs: [{ distanceM: 300, etaSeconds: 40 }],
      motion: [{ legIndex: 0, sample }],
      magnetic: false,
      field: [],
    },
  });
  await expect(profileLastRide('typescript')).resolves.toMatchObject({
    engine: 'typescript',
    energyValue: null,
    durationMs: expect.any(Number),
    samples: 1,
    decisions: 0,
  });
  expect(profile).toHaveBeenCalledTimes(1);
  source.mockReturnValue(null);
  await expect(profileLastRide('rust')).rejects.toThrow('Finish');
});

test('reselecting comparison immediately after a failed open retries the same trial', () => {
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('./rideGuidance/engine') as typeof import('./rideGuidance/engine');
  const { rideTrial } =
    jest.requireActual<typeof import('./imuRust')>('./imuRust');
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('compare');
  lookup.mockReturnValueOnce(null);
  const trial = rideTrial(undefined, store);
  expect(engine.mode).toBe('typescript');
  const send = jest
    .fn()
    .mockReturnValueOnce('null')
    .mockReturnValueOnce('true');
  lookup.mockReturnValue({
    available: true,
    ImuSession: class {
      send = send;
    },
  });
  engine.switchTo('compare');
  expect(trial.addField(100, 42)).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect(engine.mode).toBe('compare');
});

test('records stopped comparisons without publishing Rust output or native keys', () => {
  const { createStore } = require('jotai') as typeof import('jotai');
  const { startImuWindow } =
    require('./imuMetrics') as typeof import('./imuMetrics');
  const store = createStore();
  const { rideGuidanceAtom } =
    require('./rideGuidance/engine') as typeof import('./rideGuidance/engine');
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('compare');
  const finish = startImuWindow(store);
  const send = jest
    .fn()
    .mockReturnValueOnce('null')
    .mockReturnValueOnce(
      JSON.stringify({
        decision: null,
        lastMotionTimeMs: 100,
        restartLookbackMs: 12800,
        privateValue: 1,
      })
    );
  lookup.mockReturnValue({
    available: true,
    ImuSession: class {
      send = send;
    },
  });
  const { rideTrial: createTrial, rideEstimator: createEstimator } =
    jest.requireActual<typeof import('./imuRust')>('./imuRust');
  const trial = createTrial(undefined, store);
  expect(trial.step(sample)).toBeNull();
  expect(trial.step({ ...sample, timeMs: 200 })).toBeNull();
  expect(send).toHaveBeenCalledTimes(2);
  expect(engine.mode).toBe('typescript');
  engine.switchTo('compare');
  lookup.mockReturnValue(null);
  createEstimator(leg, undefined, store).step(sample);
  expect(engine.mode).toBe('typescript');
  const summary = finish();
  expect(summary).toMatchObject({
    imuTrials: 2,
    imuEstimates: 1,
    imuDecisions: 0,
    imuMatches: 0,
    imuMismatches: 1,
    imuMismatchField: 'unknown',
    imuBridgeErrors: 1,
  });
  expect(JSON.stringify(summary)).not.toContain('privateValue');
});
