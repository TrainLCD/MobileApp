import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { LocationObject } from 'expo-location';
import { createStation } from '../src/utils/test/factories';

jest.unmock('~/lib/imuRust');
jest.unmock('~/lib/gpsRust');
jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));
jest.mock('expo-location', () => ({
  Accuracy: { Highest: 6, High: 4, Balanced: 3 },
}));
jest.mock('~/lib/remoteConfig', () => ({
  getMaxPermitAccuracy: () => 1500,
  isEtaAssistEnabled: () => false,
}));

// Replace only the Expo transport. Replaying a short prefix in a new CLI
// process gives synchronous calls and isolates each SharedObject's state.
const binary = resolve(
  process.env.CARGO_TARGET_DIR ?? 'rust/imu/target',
  'debug',
  process.platform === 'win32' ? 'trainlcd-imu.exe' : 'trainlcd-imu'
);
const operations: string[] = [];
class CliSession {
  private input = '';
  send(event: string) {
    this.input += `${event}\n`;
    const { kind, op } = JSON.parse(event);
    operations.push(op ?? kind);
    return execFileSync(binary, [], { input: this.input, encoding: 'utf8' })
      .trimEnd()
      .split('\n')
      .at(-1);
  }
}
const fix = (
  timestamp: number,
  latitude: number,
  accuracy = 10
): LocationObject => ({
  timestamp,
  coords: {
    latitude,
    longitude: 139,
    accuracy,
    speed: null,
    heading: null,
    altitude: null,
    altitudeAccuracy: null,
  },
});
const runtime = globalThis as typeof globalThis & { __DEV__: boolean };
const previous = runtime.__DEV__;
afterEach(() => {
  runtime.__DEV__ = previous;
  operations.length = 0;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test.each([true, false])(
  'mobile ride engine uses Rust with __DEV__=%s',
  (dev) => {
    runtime.__DEV__ = dev;
    jest.isolateModules(() => {
      const { ImuShadowEstimator } =
        require('~/lib/imuShadow') as typeof import('~/lib/imuShadow');
      const { ImuStopTrial } =
        require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
      const estimate = jest.spyOn(ImuShadowEstimator.prototype, 'step');
      const classify = jest.spyOn(ImuStopTrial.prototype, 'step');
      const expo = require('expo') as typeof import('expo');
      jest
        .mocked(expo.requireNativeModule)
        .mockReturnValue({ ImuSession: CliSession });
      const { store } = require('~/store') as typeof import('~/store');
      const { locationAtom, locationAccuracyOutlierAtom } =
        require('~/store/atoms/location') as typeof import('~/store/atoms/location');
      const {
        handleTrackingLocation,
        setOneShotLocation,
        isNewTrackingLocation,
      } =
        require('~/utils/handleTrackingLocation') as typeof import('~/utils/handleTrackingLocation');
      const { gpsGeometry } =
        require('~/lib/gpsRust') as typeof import('~/lib/gpsRust');
      const { rideEstimator, rideTrial } =
        require('~/lib/imuRust') as typeof import('~/lib/imuRust');
      setOneShotLocation(fix(1000, 35));
      expect(isNewTrackingLocation(1000)).toBe(false);
      expect(handleTrackingLocation(fix(1000, 36))).toBe('rejectedAsDuplicate');
      expect(handleTrackingLocation(fix(2000, 35.0001))).toBe('accepted');
      const location = store.get(locationAtom);
      expect(location?.coords.latitude).toBeCloseTo(35.00008, 8);
      expect(handleTrackingLocation(fix(3000, 36, 1600))).toBe(
        'rejectedByAccuracy'
      );
      expect(store.get(locationAccuracyOutlierAtom)).toBe(true);
      expect(store.get(locationAtom)).toBe(location);
      expect(operations).toEqual([
        'begin',
        'finish',
        'probe',
        'begin',
        'begin',
        'finish',
        'begin',
      ]);
      const current = createStation(1, { latitude: 36, longitude: 139 });
      const next = createStation(1, { latitude: 35, longitude: 139 });
      const route = [{ ...current }, { ...next }];
      expect(gpsGeometry.nearest(route, location, current, next)).toBe(next);
      expect(gpsGeometry.nearest([], location, current, next)).toBeUndefined();
      const base = gpsGeometry.threshold(current, next);
      expect(base.arrivedThreshold).toBe(200);
      expect(
        gpsGeometry.effective(
          base.arrivedThreshold,
          base.approachingThreshold,
          10,
          10
        ).arrivedThreshold
      ).toBe(80);
      const sample = {
        timeMs: 100,
        acceleration: { x: 0, y: 0, z: 0 },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
        rotationDegPerSecond: 0,
      };
      const trial = rideTrial();
      expect(trial.step(sample)).toBeNull();
      expect(trial.lastMotionTimeMs).toBe(100);
      expect(trial.restartLookbackMs).toBe(12800);
      const invalid = jest.fn();
      trial.guidanceLeg = {
        distanceM: 300,
        etaSeconds: 40,
        onInvalidMotion: invalid,
      };
      trial.step({ ...sample, timeMs: 200, acceleration: null });
      expect(invalid).toHaveBeenCalledTimes(1);
      const estimator = rideEstimator({
        fromId: 1,
        toId: 2,
        distanceM: 300,
        etaSeconds: 40,
        missingPairs: [],
      });
      expect(estimator.step(sample)).toEqual(estimator.snapshot());
      expect(estimator.invalidate('sample-gap').reason).toBe('sample-gap');
      expect(operations.slice(-7)).toEqual([
        'motion',
        'trialStatus',
        'motion',
        'leg',
        'estimate',
        'snapshot',
        'invalidate',
      ]);
      expect(estimate).not.toHaveBeenCalled();
      expect(classify).not.toHaveBeenCalled();
      expect(expo.requireNativeModule).toHaveBeenCalledTimes(3);
    });
  }
);
