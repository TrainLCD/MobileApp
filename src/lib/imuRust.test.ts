import { requireOptionalNativeModule } from 'expo';
import { BarometerWindow } from './barometerWindow';
import { compareTrial, type ImuEvent, imuDifference } from './imuParity';
import { rideEstimator, rideTrial } from './imuRust';
import { ImuShadowEstimator, type Leg } from './imuShadow';
import { ImuStopTrial } from './imuStopTrial';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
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

const engine = process.env.EXPO_PUBLIC_IMU_ENGINE;
beforeEach(() => {
  delete process.env.EXPO_PUBLIC_IMU_ENGINE;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  if (engine === undefined) delete process.env.EXPO_PUBLIC_IMU_ENGINE;
  else process.env.EXPO_PUBLIC_IMU_ENGINE = engine;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('missing binaries and explicit opt-out keep the original instances', () => {
  lookup.mockReturnValue(null);
  const trial = new ImuStopTrial();
  expect(rideTrial(trial)).toBe(trial);
  expect(rideEstimator(leg)).toBeInstanceOf(ImuShadowEstimator);
  process.env.EXPO_PUBLIC_IMU_ENGINE = 'typescript';
  lookup.mockClear();
  expect(rideTrial(trial)).toBe(trial);
  expect(lookup).not.toHaveBeenCalled();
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
      const { rideTrial } = require('./imuRust') as typeof import('./imuRust');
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
  const first = profileLastRide('rust');
  await expect(profileLastRide('typescript')).rejects.toThrow('Unavailable');
  await expect(first).resolves.toMatchObject({ engine: 'rust', samples: 1 });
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
    samples: 1,
    decisions: 0,
  });
  expect(profile).toHaveBeenCalledTimes(1);
  source.mockReturnValue(null);
  await expect(profileLastRide('rust')).rejects.toThrow('Finish');
});

test('release builds do not open native sessions', () => {
  const dev = globalThis as typeof globalThis & { __DEV__: boolean };
  const previous = dev.__DEV__;
  try {
    dev.__DEV__ = false;
    const trial = new ImuStopTrial();
    expect(rideTrial(trial)).toBe(trial);
    expect(rideEstimator(leg)).toBeInstanceOf(ImuShadowEstimator);
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    dev.__DEV__ = previous;
  }
});
