import type { LocationObject } from 'expo-location';
import { imuDifference } from './imuParity';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-location', () => ({
  Accuracy: { Highest: 6, High: 4, Balanced: 3 },
}));
jest.mock('~/lib/remoteConfig', () => ({
  getMaxPermitAccuracy: () => 1500,
  isEtaAssistEnabled: () => false,
}));

const engine = process.env.EXPO_PUBLIC_IMU_ENGINE;
const profile = process.env.EXPO_PUBLIC_IMU_PROFILE;
const debug = globalThis as typeof globalThis & {
  trainLCDGpsStatus?: () => Record<string, number>;
};
const previous = debug.trainLCDGpsStatus;

beforeEach(() => {
  delete process.env.EXPO_PUBLIC_IMU_ENGINE;
  process.env.EXPO_PUBLIC_IMU_PROFILE = '1';
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  if (engine == null) delete process.env.EXPO_PUBLIC_IMU_ENGINE;
  else process.env.EXPO_PUBLIC_IMU_ENGINE = engine;
  if (profile == null) delete process.env.EXPO_PUBLIC_IMU_PROFILE;
  else process.env.EXPO_PUBLIC_IMU_PROFILE = profile;
  if (previous) debug.trainLCDGpsStatus = previous;
  else delete debug.trainLCDGpsStatus;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const fix = (timestamp: number, latitude: number): LocationObject => ({
  timestamp,
  coords: {
    latitude,
    longitude: 139,
    accuracy: 10,
    altitude: null,
    mslAltitude: null,
    altitudeAccuracy: null,
    speed: null,
    heading: null,
  },
});

test.each(['mismatch', 'exception', 'null', 'malformed'])(
  'a GPS %s retires the comparison without changing location or exposing a fix',
  (mode) => {
    jest.isolateModules(() => {
      const expo = require('expo') as typeof import('expo');
      const send = jest
        .fn()
        .mockReturnValueOnce('true')
        .mockImplementation(() => {
          if (mode === 'exception') throw new Error('bridge');
          if (mode === 'null') return null;
          if (mode === 'malformed') return '{';
          return JSON.stringify({ outcome: 'rejectedBySpeed' });
        });
      jest.mocked(expo.requireOptionalNativeModule).mockReturnValue({
        available: true,
        ImuSession: class {
          send = send;
        },
      });
      const { store } = require('~/store') as typeof import('~/store');
      const { locationAtom } =
        require('~/store/atoms/location') as typeof import('~/store/atoms/location');
      const { handleTrackingLocation, isNewTrackingLocation } =
        require('~/utils/handleTrackingLocation') as typeof import('~/utils/handleTrackingLocation');
      expect(isNewTrackingLocation(1000)).toBe(true);
      expect(handleTrackingLocation(fix(1000, 35.12345))).toBe('accepted');
      expect(handleTrackingLocation(fix(1000, 35.12345))).toBe(
        'rejectedAsDuplicate'
      );
      expect(handleTrackingLocation(fix(2000, 35.12355))).toBe('accepted');
      expect(store.get(locationAtom)?.coords.latitude).toBeCloseTo(35.12353, 8);
      const { gpsComparison } =
        require('./gpsRust') as typeof import('./gpsRust');
      expect(gpsComparison()).toBeNull();
      expect(send).toHaveBeenCalledTimes(2);
      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(
        JSON.stringify(jest.mocked(console.warn).mock.calls)
      ).not.toContain('35.12345');
      expect(debug.trainLCDGpsStatus?.()).toEqual({
        sessions: 1,
        matches: 1,
        mismatches: mode === 'mismatch' ? 1 : 0,
        errors: mode === 'mismatch' ? 0 : 1,
      });
    });
  }
);

test('the TypeScript-only switch bypasses the GPS native module', () => {
  process.env.EXPO_PUBLIC_IMU_ENGINE = 'typescript';
  jest.isolateModules(() => {
    const { gpsComparison } =
      require('./gpsRust') as typeof import('./gpsRust');
    expect(gpsComparison()).toBeNull();
    const { requireOptionalNativeModule } =
      require('expo') as typeof import('expo');
    expect(requireOptionalNativeModule).not.toHaveBeenCalled();
    expect(debug.trainLCDGpsStatus?.().sessions).toBe(0);
  });
});

test('the GPS tolerance applies only to coordinates, never to route indices or radii', () => {
  expect(imuDifference({ latitude: 0 }, { latitude: 1e-10 })).toBeNull();
  expect(imuDifference({ longitude: 0 }, { longitude: 2e-10 })).toBe(
    'longitude'
  );
  for (const field of [
    'id',
    'routeIndex',
    'arrivedThreshold',
    'approachingThreshold',
  ]) {
    expect(imuDifference({ [field]: 1 }, { [field]: 1 + 1e-11 })).toBe(field);
  }
  expect(imuDifference({ history: [] }, { history: {} })).toBe('history');
});
