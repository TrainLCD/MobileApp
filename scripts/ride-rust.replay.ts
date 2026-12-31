import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { LocationObject } from 'expo-location';
import { Platform } from 'react-native';
import type { VisitFix } from '~/lib/rideGuidance/queries';
import type { Action, Decision, PositionInput } from '~/lib/rideGuidance/types';
import { createStation } from '../src/utils/test/factories';
import { mockEncodeUpdate } from './ride-guidance.transport';

jest.unmock('~/lib/imuRust');
jest.unmock('~/lib/gpsRust');
jest.unmock('~/lib/rideGuidance/session');
jest.mock('expo', () => ({
  requireNativeModule: jest.fn(),
  requireOptionalNativeModule: jest.fn(),
}));
jest.mock('react-native-nitro-modules', () => ({
  NitroModules: { createHybridObject: jest.fn() },
}));
jest.mock('expo-location', () => ({
  Accuracy: { Highest: 6, High: 4, Balanced: 3 },
}));
jest.mock('~/lib/remoteConfig', () => ({
  getMaxPermitAccuracy: () => 1500,
  isEtaAssistEnabled: () => false,
}));

// Replace only the native bindings. Replaying a short prefix in a new CLI
// process gives synchronous calls and isolates each session's state.
const binary = resolve(
  process.env.CARGO_TARGET_DIR ?? 'rust/imu/target',
  'debug',
  process.platform === 'win32' ? 'trainlcd-imu.exe' : 'trainlcd-imu'
);
const operations: string[] = [];
class CliSession {
  private input = '';
  update(...args: Parameters<typeof mockEncodeUpdate>) {
    return this.send(mockEncodeUpdate(...args));
  }
  send(event: string) {
    this.input += `${event}\n`;
    const message = JSON.parse(event);
    operations.push(
      Array.isArray(message) ? message[0] : (message.op ?? message.kind)
    );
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
    mslAltitude: null,
    altitudeAccuracy: null,
  },
});
const runtime = globalThis as typeof globalThis & { __DEV__: boolean };
const previous = runtime.__DEV__;
const legacyKey = 'EXPO_PUBLIC_RIDE_GUIDANCE';
const previousEngine = process.env[legacyKey];
afterEach(() => {
  runtime.__DEV__ = previous;
  if (previousEngine === undefined) delete process.env[legacyKey];
  else process.env[legacyKey] = previousEngine;
  operations.length = 0;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test.each([true, false])(
  'mobile ride engine uses Rust with __DEV__=%s',
  (dev) => {
    runtime.__DEV__ = dev;
    process.env[legacyKey] = dev ? 'compare' : 'typescript';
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
      if (base.arrivedThreshold == null) throw new Error('Missing radii');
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

test.each([true, false])(
  'test-only reference modes share the station publisher (__DEV__=%s)',
  (dev) => {
    runtime.__DEV__ = dev;
    jest.isolateModules(() => {
      const session =
        require('~/lib/rideGuidance/session') as typeof import('~/lib/rideGuidance/session');
      jest.replaceProperty(
        session,
        'configuredMode',
        dev ? 'compare' : 'typescript'
      );
      const expo = require('expo') as typeof import('expo');
      jest
        .mocked(expo.requireOptionalNativeModule)
        .mockReturnValue({ available: true, ImuSession: CliSession });
      const { createStore } = require('jotai') as typeof import('jotai');
      const { rideTrial, rideEstimator } =
        require('~/lib/imuRust') as typeof import('~/lib/imuRust');
      const { startImuWindow } =
        require('~/lib/imuMetrics') as typeof import('~/lib/imuMetrics');
      const { ImuStopTrial } =
        require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
      const { ImuShadowEstimator } =
        require('~/lib/imuShadow') as typeof import('~/lib/imuShadow');
      const classify = jest.spyOn(ImuStopTrial.prototype, 'step');
      const estimate = jest.spyOn(ImuShadowEstimator.prototype, 'step');
      const store = createStore();
      const { rideGuidanceAtom } =
        require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
      expect(store.get(rideGuidanceAtom).mode).toBe(
        dev ? 'compare' : 'typescript'
      );
      const finish = startImuWindow(store);
      const trial = rideTrial(undefined, store);
      const estimator = rideEstimator(
        {
          fromId: 1,
          toId: 2,
          distanceM: 300,
          etaSeconds: 40,
          missingPairs: [],
        },
        undefined,
        store
      );
      const sample = {
        timeMs: 100,
        acceleration: { x: 0, y: 0, z: 0 },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
        rotationDegPerSecond: 0,
      };
      expect(trial.step(sample)).toBeNull();
      // Three departure detectors also integrate acceleration inside the trial.
      expect(estimate).toHaveBeenCalledTimes(3);
      estimate.mockClear();
      expect(estimator.step(sample)).toEqual(estimator.snapshot());
      expect(classify).toHaveBeenCalledTimes(1);
      expect(estimate).toHaveBeenCalledTimes(1);
      expect(operations).toEqual(
        dev ? ['resetTrial', 'leg', 'motion', 'estimate'] : []
      );
      expect(finish()).toMatchObject({
        imuTrials: 1,
        imuEstimates: 1,
        imuDecisions: 0,
        imuMatches: dev ? 2 : 0,
        imuMismatches: 0,
        imuBridgeErrors: 0,
        imuDecisionP95Ms: null,
      });
    });
  }
);

test('one ride mode hands off integrated distance, departure and pressure without replaying outputs', () => {
  const expo = require('expo') as typeof import('expo');
  const native = { available: true, ImuSession: CliSession };
  jest.mocked(expo.requireNativeModule).mockReturnValue(native);
  jest.mocked(expo.requireOptionalNativeModule).mockReturnValue(native);
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
  const { rideEstimator, rideTrial } =
    require('~/lib/imuRust') as typeof import('~/lib/imuRust');
  const { startImuWindow } =
    require('~/lib/imuMetrics') as typeof import('~/lib/imuMetrics');
  const { BarometerWindow } =
    require('~/lib/barometerWindow') as typeof import('~/lib/barometerWindow');
  const { ImuStopTrial } =
    require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
  const { ImuShadowEstimator } =
    require('~/lib/imuShadow') as typeof import('~/lib/imuShadow');
  const { imuDifference } =
    require('~/lib/imuParity') as typeof import('~/lib/imuParity');
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('typescript');
  const finish = startImuWindow(store);
  const leg = {
    fromId: 1,
    toId: 2,
    distanceM: 300,
    etaSeconds: 40,
    missingPairs: [],
  };
  const expected = new ImuShadowEstimator(leg, 0);
  const reference = new ImuStopTrial();
  const estimator = rideEstimator(leg, 0, store);
  const diagnostic = jest.fn();
  const trial = rideTrial(diagnostic, store);
  const pressure = new BarometerWindow();
  const invalid = jest.fn();
  let departure: number | null = null;
  reference.guidanceLeg = { ...leg, getDepartureSensorMs: () => departure };
  trial.guidanceLeg = { ...reference.guidanceLeg, onInvalidMotion: invalid };
  const sample = (i: number) => ({
    timeMs: i * 100,
    acceleration: { x: i ? 1 : 0, y: 0, z: 0 },
    accelerationIncludingGravity: { x: i ? 1 : 0, y: 0, z: 9.81 },
    rotationDegPerSecond: 0,
  });
  for (let i = 0; i < 19; i++) {
    if (i === 13) {
      expect(operations).toEqual([]);
      expect(estimator.snapshot().distanceM).toBeGreaterThan(0);
      departure = 100;
      engine.switchTo('rust');
    }
    if (i === 15) engine.switchTo('compare');
    if (i === 17) engine.switchTo('typescript');
    if (i % 10 === 0) pressure.add(i * 100, 1010 + i / 100);
    const input = sample(i);
    expect(trial.addField(input.timeMs, 42)).toBe(
      reference.addField(input.timeMs, 42)
    );
    const actual = trial.step(input, true, undefined, pressure);
    expect(
      imuDifference(reference.step(input, true, undefined, pressure), actual)
    ).toBeNull();
    expect(
      imuDifference(
        expected.step(input, input.timeMs),
        estimator.step(input, input.timeMs)
      )
    ).toBeNull();
    expect(engine.status.failures).toBe(0);
  }
  expect(operations).toContain('motion');
  expect(operations).toContain('estimate');
  expect(operations).toContain('resetTrial');
  expect(
    diagnostic.mock.calls.filter(([entry]) => entry.reason === 'start')
  ).toHaveLength(1);
  expect(finish()).toMatchObject({
    imuTrials: 19,
    imuEstimates: 19,
    imuMatches: 4,
    imuMismatches: 0,
    imuBridgeErrors: 0,
  });
  trial.step({ ...sample(19), acceleration: null });
  trial.syncStopped(2000);
  trial.noteIncompleteMotion(2100);
  trial.markArrivalApplied();
  engine.switchTo('rust');
  expect(trial.lastMotionTimeMs).toBeNull();
  expect(invalid).toHaveBeenCalledTimes(1);
  expect(engine.mode).toBe('rust');
});

it('keeps Metro transforms separate for each ride publisher and the optional profiler', () => {
  const cacheVersion = (mode?: string, profile?: string, imu?: string) =>
    execFileSync(
      process.execPath,
      ['-e', "process.stdout.write(require('./metro.config.js').cacheVersion)"],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPO_PUBLIC_RIDE_GUIDANCE: mode,
          EXPO_PUBLIC_RIDE_PROFILE: profile,
          EXPO_PUBLIC_IMU_PROFILE: imu,
        },
      }
    );
  const versions = [
    cacheVersion(),
    cacheVersion('compare'),
    cacheVersion('rust'),
    cacheVersion('rust', '1'),
    cacheVersion('rust', '1', '1'),
  ];
  expect(new Set(versions).size).toBe(5);
  expect(cacheVersion('rust')).toBe(versions[2]);
});

describe('ride guidance checkpoints', () => {
  const { RideGuidance, stopRef } = jest.requireActual<
    typeof import('~/lib/rideGuidance/engine')
  >('~/lib/rideGuidance/engine');
  const { guidanceTools } = jest.requireActual<
    typeof import('~/lib/rideGuidance/profile')
  >('~/lib/rideGuidance/profile');
  const origin = { id: 10, index: 0 };
  const stop = { id: 20, index: 1 };
  const back = { id: 10, index: 2 };
  const center = { latitude: 35, longitude: 139 };
  const route = {
    op: 'route',
    route: { direction: 'INBOUND', bound: back, trainType: 1, trainGroup: 4 },
    position: origin,
    arrived: true,
  } as const;
  const sample: PositionInput = {
    op: 'fix',
    fix: { point: center, timestamp: 1250.5, speed: 3, accuracy: 8 },
    receiptMs: 2000,
    heartbeat: true,
    auto: false,
    station: stop,
    center,
    rail: true,
    pass: false,
    recovery: false,
    recoveredPlatform: false,
    imuSameStop: false,
    visitKey: null,
    visitTime: null,
    radius: 80,
    approachRadius: 500,
    approach: stop,
    approachPoint: center,
    passed: null,
    held: null,
    etaTargetMatches: false,
    etaStart: null,
    guidance: {
      canGoForward: true,
      awaitingEta: false,
      etaApproach: null,
      imuArrival: null,
      targets: [10, 20],
      next: stop,
      warning: null,
    },
  };
  const clock = { ...sample, op: 'clock' } as const;
  beforeEach(() => {
    const expo = require('expo') as typeof import('expo');
    // Guidance must not accidentally go through the GPS/IMU constructor.
    jest.mocked(expo.requireNativeModule).mockReturnValue({});
    const { NitroModules } = require('react-native-nitro-modules') as {
      NitroModules: { createHybridObject: jest.Mock };
    };
    NitroModules.createHybridObject.mockImplementation((name: string) => {
      expect(name).toBe('TrainLCDGuidance');
      return new CliSession();
    });
  });

  it('decodes native updates exactly like named CLI inputs, including absent values and variable targets', () => {
    const { sendUpdate } = jest.requireActual<
      typeof import('~/lib/rideGuidance/update')
    >('~/lib/rideGuidance/update');
    const { decide, emptyHistory } = jest.requireActual<
      typeof import('~/lib/rideGuidance/reference')
    >('~/lib/rideGuidance/reference');
    const unknown = { id: null, index: null };
    const target = { id: 0, index: 0 };
    const actions: Action[] = [
      {
        ...route,
        route: {
          ...route.route,
          direction: null,
          bound: unknown,
          trainType: null,
        },
      },
      { ...sample, fix: null, station: unknown, passed: null, approach: null },
      {
        ...sample,
        station: null,
        fix: { point: null, timestamp: 0, speed: null, accuracy: null },
      },
      { ...route, route: { ...route.route, direction: 'OUTBOUND' } },
      {
        op: 'visit',
        station: origin,
        origin: null,
        source: 'gps',
        timestamp: 1000.25,
        sameVisit: false,
        arrived: true,
      },
      {
        op: 'departure',
        origin,
        target,
        speed: null,
        active: false,
        arrived: true,
        observedAt: 1100.125,
        eligible: true,
        previous: false,
        sameSchedule: false,
      },
      {
        op: 'eta',
        target,
        current: true,
        clockMs: 1200.5,
        departureMs: 1100.25,
        seconds: 100,
        blocked: false,
        gps: false,
      },
      { op: 'ambiguous' },
      { op: 'restart' },
      { op: 'clearDeparture' },
      ...(
        [
          'superseded',
          'manual-correction',
          'visit-hold',
          'stale-fix',
          'imu-hold',
        ] as const
      ).map((held) => ({ ...sample, held })),
      {
        ...sample,
        station: target,
        rail: false,
        visitKey: 'gps:0:1000.25',
        visitTime: 1000.25,
        guidance: {
          ...sample.guidance,
          targets: [...Array.from({ length: 64 }, (_, i) => i + 1), 0],
        },
      },
      { op: 'manual', position: back, observedAt: null, arrived: false },
      {
        op: 'direction',
        timestamp: 1234.5,
        next: 0,
        point: center,
        center: null,
        reset: true,
        loop: false,
      },
      { ...clock, guidance: { ...sample.guidance, targets: [] } },
      { op: 'end' },
    ];
    const session = {
      send: (message: string) => message,
      update: mockEncodeUpdate,
    };
    const named: string[] = [];
    const native: string[] = [];
    let state = emptyHistory();
    for (const [index, action] of actions.entries()) {
      const at = 2000.5 + index;
      const epoch = state.epoch;
      const data = Object.keys(action).length === 1 ? null : action;
      named.push(
        JSON.stringify(['guidance', [epoch, at, [action.op, data], epoch]])
      );
      native.push(sendUpdate(session, action, epoch, at, epoch));
      state = decide(state, { epoch, at, action }).state;
    }
    const run = (messages: string[]) =>
      execFileSync(binary, [], { input: messages.join('\n'), encoding: 'utf8' })
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line));
    const result = run(native);
    expect(result).toEqual(run(named));
    expect(result.flatMap((row) => row.notices)).toEqual([
      { kind: 'approach', station: stop, at: 2015.5 },
      { kind: 'arrival', station: target, at: 2015.5 },
    ]);
    expect(result.at(-1).result[0]).toBe('ended');
  });

  it('opens an empty ride directly but restores the retired epoch before accepting the next route', () => {
    const ride = new RideGuidance();
    ride.switchTo('rust');
    expect(ride.send(route, 1000).state.epoch).toBe(1);
    expect(operations).toEqual(['update']);
    ride.switchTo('typescript');
    expect(ride.send({ op: 'end' }, 2000).state.epoch).toBe(2);
    ride.switchTo('rust');
    expect(ride.send(route, 3000).state.epoch).toBe(3);
    expect(operations).toEqual(['update', 'restoreGuidance', 'update']);
    expect(ride.status.failures).toBe(0);
  });

  it('restores route, correction and end after consecutive failures without resurrecting an old timer', () => {
    const ride = new RideGuidance('rust');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fail = () => {
      throw new Error('unavailable');
    };
    const update = jest.spyOn(CliSession.prototype, 'update');
    const outage = () =>
      update.mockImplementationOnce(fail).mockImplementationOnce(fail);
    outage();
    expect(ride.send(route, 1000)).toMatchObject({
      acceptFix: false,
      notices: [],
      state: { epoch: 1, position: origin },
    });
    const confirmed = ride.send(sample, 2000);
    expect(confirmed.state.route).toEqual(route.route);
    expect(confirmed.notices).toHaveLength(1);
    outage();
    const corrected = ride.send(
      { op: 'manual', position: back, observedAt: 3000, arrived: true },
      3000
    );
    expect(corrected.state).toMatchObject({
      epoch: 2,
      position: back,
      manualAt: 3000,
      notified: confirmed.state.notified,
    });
    expect(ride.send(clock, 11251, 1)).toMatchObject({
      reason: 'stale',
      notices: [],
      state: { position: back },
    });
    outage();
    ride.send({ op: 'end' }, 12000);
    expect(ride.ended).toBe(true);
    expect(ride.send(clock, 13000, 2)).toMatchObject({
      reason: 'stale',
      notices: [],
      state: { route: null },
    });
    expect(ride.status).toMatchObject({ mode: 'rust', failures: 3 });
  });

  it('reschedules an offline ETA and confirms the approach without GPS', () => {
    const { createStore } = require('jotai') as typeof import('jotai');
    const { TransportType } =
      require('~/@types/graphql') as typeof import('~/@types/graphql');
    const {
      activeImuDepartureAtom,
      markImuEtaApproachAtom,
      stationAtom,
      stationsAtom,
      selectedBoundAtom,
      selectedDirectionAtom,
      showImuDepartureAtom,
    } =
      require('~/store/atoms/station') as typeof import('~/store/atoms/station');
    const store = createStore();
    const stations = [1, 2].map((id) =>
      createStation(id, { line: { transportType: TransportType.Rail } })
    );
    const bound = stations[1];
    store.set(stationAtom, stations[0]);
    store.set(stationsAtom, stations);
    store.set(selectedBoundAtom, bound);
    store.set(selectedDirectionAtom, 'INBOUND');
    expect(
      store.set(showImuDepartureAtom, {
        leg: {
          fromId: 1,
          toId: 2,
          distanceM: 800,
          etaSeconds: 120,
          missingPairs: [],
        },
        stations,
        bound,
        direction: 'INBOUND',
        etaDeparture: { clockMs: 1000, observedAtMs: 1000 },
      })
    ).toBe(true);
    const departure = store.get(activeImuDepartureAtom);
    if (!departure) throw new Error('Missing departure');
    const check = (now: number) =>
      store.set(markImuEtaApproachAtom, departure, now);
    expect(check(1000)).toBe(73000);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fail = () => {
      throw new Error('offline');
    };
    const update = jest
      .spyOn(CliSession.prototype, 'update')
      .mockImplementationOnce(fail)
      .mockImplementationOnce(fail);
    const wake = check(73000);
    expect(update).toHaveBeenCalledTimes(2);
    expect(store.get(activeImuDepartureAtom)).toBe(departure);
    expect(wake).toBe(74000);
    if (wake == null) throw new Error('No retry scheduled');
    expect(check(wake)).toBeNull();
    expect(store.get(activeImuDepartureAtom)?.etaApproaching).toBe(true);
    expect(update).toHaveBeenCalledTimes(3);
  });

  it.each([
    { blocked: true },
    { gps: true },
    { seconds: null },
    { current: false },
  ])('does not re-arm an ineligible ETA on failure (%p)', (override) => {
    const ride = new RideGuidance('rust');
    ride.send(route, 1000);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(CliSession.prototype, 'update').mockImplementation(() => {
      throw new Error('offline');
    });
    const result = ride.send(
      {
        op: 'eta',
        target: stop,
        current: true,
        clockMs: 1200,
        departureMs: 1100,
        seconds: 120,
        gps: false,
        blocked: false,
        ...override,
      },
      1200
    );
    expect(result.wakeAt).toBeNull();
    expect(result.notices).toEqual([]);
    expect(ride.status.failures).toBe(1);
  });

  it.each(['ambiguous', 'restart', 'clearDeparture'] as const)(
    'restores %s after a confirmed approach during an outage',
    (op) => {
      const ride = new RideGuidance('rust');
      ride.send(route, 1000);
      const start = ride.send(
        {
          op: 'departure',
          origin,
          target: stop,
          speed: null,
          active: false,
          arrived: true,
          observedAt: 1100,
          eligible: true,
          previous: false,
          sameSchedule: false,
        },
        1100
      );
      expect(start.reason).toBe('departure');
      const approaching = ride.send(
        {
          op: 'eta',
          target: stop,
          current: true,
          clockMs: 1150,
          departureMs: 1100,
          seconds: 120,
          gps: true,
          blocked: false,
        },
        1150
      );
      expect(approaching.state).toMatchObject({
        approach: stop,
        departure: { approaching: true, ambiguous: false },
      });
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      const fail = () => {
        throw new Error('offline');
      };
      jest
        .spyOn(CliSession.prototype, 'update')
        .mockImplementationOnce(fail)
        .mockImplementationOnce(fail);
      const result = ride.send({ op }, 1200);
      expect(result.notices).toEqual([]);
      const restored = ride.send(clock, 1300, 0);
      expect(restored.reason).toBe('stale');
      if (op === 'clearDeparture') expect(restored.state.departure).toBeNull();
      else {
        expect(restored.state.approach).toBeNull();
        expect(restored.state.departure).toMatchObject({
          ambiguous: op === 'ambiguous',
          approaching: op !== 'restart',
        });
      }
      expect(ride.status).toMatchObject({ mode: 'rust', failures: 1 });
    }
  );

  it('reuses only the time-based hold for the same visit and clock', () => {
    const ride = new RideGuidance();
    ride.switchTo('rust');
    ride.send(route, 1000);
    const fix = { point: center, timestamp: 1100, speed: 0, accuracy: 5 };
    const input: VisitFix = {
      op: 'visitFix',
      now: 1200,
      fix,
      source: 'imu',
      observed: 1100,
      superseded: false,
      next: null,
      behind: false,
      nearest: null,
      current: null,
      reference: null,
      threshold: 80,
      previousCandidate: false,
      previousTime: null,
      confirmed: false,
    };
    const reference = jest.fn(() => 'usable' as const);
    const query = (changes: Partial<VisitFix> = {}) =>
      ride.query({ ...input, ...changes }, reference);
    const reads = () => operations.filter((op) => op === 'rideQuery').length;

    expect(query()).toBe('held');
    expect(query({ now: 1300, next: center, behind: true })).toBe('held');
    expect(reads()).toBe(1);
    expect(query({ now: 1099 })).toBe('usable');
    expect(query()).toBe('held');
    expect(query({ source: 'gps' })).toBe('usable');
    expect(query()).toBe('held');
    expect(query({ observed: 1099 })).toBe('usable');
    expect(query()).toBe('held');
    expect(query({ fix: { ...fix, timestamp: 1101 } })).toBe('usable');
    expect(reads()).toBe(8);
    expect(query()).toBe('held');
    ride.send({
      op: 'manual',
      position: back,
      observedAt: 1300,
      arrived: false,
    });
    expect(query()).toBe('held');
    ride.switchTo('typescript');
    ride.switchTo('rust');
    expect(query()).toBe('held');
    expect(reads()).toBe(11);

    // A hold based on coverage cannot outlive the next stop or the fix.
    const fresh = { ...fix, timestamp: 1250 };
    expect(query({ fix: fresh, next: center })).toBe('held');
    expect(query({ fix: fresh })).toBe('usable');
    expect(query({ fix: fresh, superseded: true })).toBe('held');
    expect(query({ fix: fresh })).toBe('usable');
    expect(reads()).toBe(15);
    expect(reference).not.toHaveBeenCalled();
    expect(ride.status).toMatchObject({ mode: 'rust', failures: 0 });
  });

  it('keeps recorded snapshots immutable and clears the visit without dropping the route', () => {
    const ride = new RideGuidance();
    ride.switchTo('rust');
    const first = ride.send(route, 1000).state;
    const second = ride.send(
      {
        op: 'visit',
        source: 'gps',
        station: origin,
        origin: null,
        timestamp: 1000,
        sameVisit: false,
        arrived: true,
      },
      1100
    ).state;
    expect(second.route).toBe(first.route);
    expect(second.visit?.timestamp).toBe(1000);
    expect(first.visit).toBeNull();
    const stale = ride.send({ op: 'end' }, 1150, first.epoch);
    expect(stale.reason).toBe('stale');
    expect(stale.state).toBe(second);
    const manual = ride.send(
      { op: 'manual', position: back, observedAt: 1200, arrived: false },
      1200
    ).state;
    expect(manual.route).toBe(first.route);
    expect(manual.position).toEqual(back);
    expect(manual.visit).toBeNull();
    expect(second.position).toEqual(origin);
    expect(second.visit?.timestamp).toBe(1000);
    expect(ride.status).toMatchObject({ mode: 'rust', failures: 0 });
  });

  it.each([false, true])(
    'keeps the warning with its original next station through a switch (loop=%s)',
    (loop) => {
      const ride = new RideGuidance();
      ride.switchTo('compare');
      ride.send(route, 1000);
      const warning = loop ? 'loop' : 'reverse';
      const observe = (i: number) =>
        ride.send(
          {
            op: 'direction',
            timestamp: 2000 + i,
            next: stop.id,
            center,
            point: { ...center, latitude: center.latitude + i / 1000 },
            loop,
            reset: false,
          },
          3000 + i
        );
      for (let i = 0; i <= 3; i++)
        expect(observe(i).state.direction?.warning).toBeNull();
      ride.switchTo('typescript');
      expect(observe(4).state.direction?.warning).toEqual(warning);
      ride.switchTo('rust');
      const notify = (next: typeof stop, at: number) =>
        ride.send(
          {
            ...sample,
            guidance: { ...sample.guidance, targets: [], next, warning },
          },
          at
        ).notices;
      expect(notify(back, 4000)).toEqual([]);
      expect(notify(stop, 4100)).toEqual([
        { kind: warning, station: stop, at: 4100 },
      ]);
      ride.switchTo('typescript');
      expect(notify(stop, 4200)).toEqual([]);
      ride.switchTo('compare');
      ride.send(
        { op: 'manual', observedAt: 5000, position: back, arrived: false },
        5000
      );
      expect(notify(back, 5100)).toEqual([]);
      expect(ride.status.failures).toBe(0);
    }
  );

  it.each([false, true])(
    'restores only the last submitted arrival when two batches overlap (later submitted=%s)',
    (submitLater) => {
      const ride = new RideGuidance();
      const tools = guidanceTools(ride);
      tools.switchTo('compare');
      ride.send(route, 1000);
      tools.begin();
      const arrive = (station: typeof stop, at: number) =>
        ride.send({ ...sample, rail: false, station, approach: station }, at);
      const initial = ride.send(
        {
          ...sample,
          rail: false,
          station: { id: 30, index: null },
          approach: null,
          guidance: { ...sample.guidance, targets: [10, 20, 30] },
        },
        1500
      );
      expect(initial.notices.map((n) => n.kind)).toEqual(['arrival']);
      const first = arrive(stop, 2000);
      const second = arrive(back, 3000);
      expect(first.notices.map((n) => n.kind)).toEqual(['approach', 'arrival']);
      expect(second.notices.map((n) => n.kind)).toEqual([
        'approach',
        'arrival',
      ]);
      if (submitLater) {
        expect(ride.submitNotice(second.notices[1], true)).toBe(true);
        expect(ride.submitNotice(first.notices[1], false)).toBe(false);
      } else {
        expect(ride.submitNotice(first.notices[1], false)).toBe(false);
        expect(ride.submitNotice(second.notices[1], false)).toBe(false);
      }
      expect(ride.submitNotice(first.notices[1], true)).toBe(false);
      expect(first.state.notified.arrival).toBe(stop.id);
      const stale = ride.send(
        { op: 'cancelNotice', field: 'arrival', id: stop.id, previous: null },
        3500
      );
      expect(stale.reason).toBe('stale');
      expect(stale.state.notified.arrival).toBe(submitLater ? back.id : 30);
      tools.switchTo('typescript');
      expect(arrive(back, 4000).notices.map((n) => n.kind)).toEqual(
        submitLater ? [] : ['arrival']
      );
      tools.switchTo('rust');
      expect(arrive(stop, 5000).notices.map((n) => n.kind)).toEqual([
        'approach',
        'arrival',
      ]);
      expect(ride.status.failures).toBe(0);
      const events = tools.finish();
      for (const mode of ['typescript', 'rust'] as const)
        expect(tools.profile(mode).events).toBe(events);
    }
  );

  it('replays full decisions and preserves a visit, its position and the exact notification times across switches', () => {
    const ride = new RideGuidance();
    const tools = guidanceTools(ride);
    tools.switchTo('typescript');
    ride.send(route, 1000);
    tools.begin();
    expect(
      ride.query(
        { op: 'nearestStop', point: center, stops: [center, center] },
        () => 0
      )
    ).toBe(0);
    const first = ride.send(sample, 2000);
    expect(first.wakeAt).toBe(11251);
    expect(first.notices).toEqual([
      { kind: 'approach', station: stop, at: 2000 },
    ]);
    tools.switchTo('compare');
    expect(ride.send(clock, 11250)).toMatchObject({
      reason: 'waiting-for-speed-expiry',
      notices: [],
    });
    expect(tools.status()).toMatchObject({
      mode: 'compare',
      matches: 1,
      failures: 0,
    });
    tools.switchTo('rust');
    const arrival = ride.send(clock, 11251);
    expect(arrival.reason).toBe('speed-expired');
    expect(arrival.notices).toEqual([
      { kind: 'arrival', station: stop, at: 11251 },
    ]);
    const visit = {
      op: 'visit',
      station: stop,
      origin,
      timestamp: 1250.5,
      source: 'gps',
      sameVisit: false,
      arrived: false,
    } as const;
    const checkpoint = ride.send(visit, 11251).state;
    expect(checkpoint.position).toEqual(stop);
    expect(checkpoint.visit?.origin).toEqual(origin);
    expect(tools.status()).toMatchObject({ mode: 'rust', failures: 0 });
    tools.switchTo('typescript');
    expect(ride.send(sample, 11252)).toMatchObject({
      notices: [],
      state: checkpoint,
    });
    tools.switchTo('rust');
    expect(
      ride.send(
        { ...visit, sameVisit: true, arrived: true, timestamp: 12000 },
        12000
      ).state
    ).toEqual(checkpoint);
    const stale = ride.status.epoch;
    const manual = ride.send(
      { op: 'manual', observedAt: 13000, position: back, arrived: false },
      13000
    );
    expect(ride.send(clock, 13001, stale)).toMatchObject({
      reason: 'stale',
      state: manual.state,
      notices: [],
    });
    expect(manual.state.position).toEqual(back);
    expect(ride.status.failures).toBe(0);
    expect(tools.finish()).toBe(9);
    const status = tools.status();
    for (const mode of ['typescript', 'rust'] as const)
      expect(tools.profile(mode)).toMatchObject({
        mode,
        events: 9,
        queries: 1,
        notices: 2,
      });
    expect(tools.status()).toEqual(status);
    tools.clear();
    expect(() => tools.profile('rust')).toThrow('Finish recording');
  });

  it.each(['compare', 'rust'] as const)(
    'publishes once when the bridge fails after processing the event in %s mode',
    (mode) => {
      const ride = new RideGuidance();
      ride.switchTo(mode);
      ride.send(route, 1000);
      ride.send(sample, 2000);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const original = CliSession.prototype.send;
      jest.spyOn(CliSession.prototype, 'send').mockImplementationOnce(function (
        this: CliSession,
        event
      ) {
        const actual: Pick<Decision, 'notices'> = JSON.parse(
          original.call(this, event) as string
        );
        if (mode === 'rust') throw new Error('bridge unavailable');
        // A shadow decision must never publish its extra notification.
        return JSON.stringify({
          ...actual,
          notices: [
            ...actual.notices,
            { kind: 'reverse', station: origin, at: 11251 },
          ],
        });
      });
      const arrival = ride.send(clock, 11251);
      expect(arrival.notices).toEqual([
        { kind: 'arrival', station: stop, at: 11251 },
      ]);
      expect(warn).toHaveBeenCalledTimes(mode === 'rust' ? 0 : 1);
      if (mode === 'compare') expect(warn.mock.calls[0][2]).toBe('notices[]');
      expect(ride.status).toMatchObject({
        mode: mode === 'rust' ? 'rust' : 'typescript',
        failures: 1,
      });
      expect(ride.send(clock, 11252).notices).toEqual([]);
      ride.switchTo('rust');
      expect(ride.send(clock, 11253).notices).toEqual([]);
      expect(ride.status).toMatchObject({ mode: 'rust', failures: 1 });
    }
  );

  it.each(['rust', 'compare'] as const)(
    'never retries on the same session after a missing reply in %s mode',
    (mode) => {
      const ride = new RideGuidance();
      ride.switchTo(mode);
      ride.send(route, 1000);
      ride.send(sample, 2000);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const original = CliSession.prototype.update;
      jest
        .spyOn(CliSession.prototype, 'update')
        .mockImplementationOnce(function (this: CliSession, ...args) {
          original.apply(this, args);
          return undefined;
        });
      const arrival = ride.send(clock, 11251);
      expect(operations).toEqual([
        'update',
        'update',
        'update',
        ...(mode === 'rust' ? ['restoreGuidance', 'update'] : []),
      ]);
      expect(arrival.notices).toEqual([
        { kind: 'arrival', station: stop, at: 11251 },
      ]);
      expect(warn).toHaveBeenCalledTimes(mode === 'rust' ? 0 : 1);
      expect(ride.status).toMatchObject({
        mode: mode === 'rust' ? 'rust' : 'typescript',
        failures: 1,
      });
      ride.switchTo('rust');
      expect(ride.send(clock, 11252).notices).toEqual([]);
      expect(ride.status).toMatchObject({ mode: 'rust', failures: 1 });
    }
  );

  it.each([
    'null',
    'missing',
    'empty',
    'duplicate',
    'history',
    'kind',
    'station',
    'slot',
    'time',
    'repeated',
  ])(
    'publishes one arrival when the notification reply is corrupt (%s)',
    (fault) => {
      const ride = new RideGuidance('rust');
      ride.send(route, 1000);
      ride.send(sample, 2000);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const original = CliSession.prototype.update;
      const corrupt = function (
        this: CliSession,
        ...args: Parameters<typeof original>
      ) {
        const reply = JSON.parse(original.apply(this, args) as string);
        const [notice] = reply.notices;
        switch (fault) {
          case 'null':
            reply.notices = [null, null];
            break;
          case 'missing':
            delete notice.station;
            break;
          case 'empty':
            reply.notices = [];
            break;
          case 'history':
            delete reply.changes.notified.arrival;
            break;
          case 'duplicate':
            reply.notices.push(notice);
            break;
          case 'kind':
            notice.kind = 'unknown';
            break;
          case 'station':
            notice.station.id = origin.id;
            break;
          case 'slot':
            notice.station.index = origin.index;
            break;
          case 'time':
            notice.at++;
            break;
          default:
            reply.notices = [null];
        }
        return JSON.stringify(reply);
      };
      const update = jest
        .spyOn(CliSession.prototype, 'update')
        .mockImplementationOnce(corrupt);
      if (fault === 'repeated') update.mockImplementationOnce(corrupt);
      const arrival = fault === 'repeated' ? 11252 : 11251;
      const result = ride.send(clock, 11251);
      if (fault === 'repeated') {
        expect(result.notices).toEqual([]);
        expect(result.acceptFix).toBe(false);
      } else
        expect(result.notices).toEqual([
          { kind: 'arrival', station: stop, at: arrival },
        ]);
      expect(update).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(fault === 'repeated' ? 1 : 0);
      expect(ride.status).toMatchObject({
        mode: 'rust',
        failures: 1,
      });
      expect(ride.send(clock, 11252).notices).toEqual(
        fault === 'repeated'
          ? [{ kind: 'arrival', station: stop, at: arrival }]
          : []
      );
      ride.switchTo('rust');
      expect(ride.send(clock, 11253).notices).toEqual([]);
    }
  );

  it('retains the checkpoint when restoring it also fails', () => {
    const ride = new RideGuidance('rust');
    ride.send(route, 1000);
    ride.send(sample, 2000);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const send = jest
      .spyOn(CliSession.prototype, 'send')
      .mockImplementationOnce(() => {
        throw new Error('lost');
      })
      .mockImplementationOnce(() => {
        throw new Error('unavailable');
      });
    expect(ride.send(clock, 11251).notices).toEqual([]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[1][0])[0]).toBe('restoreGuidance');
    expect(ride.send(clock, 11252).notices).toEqual([
      { kind: 'arrival', station: stop, at: 11252 },
    ]);
    expect(ride.send(clock, 11253).notices).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(ride.status).toMatchObject({ mode: 'rust', failures: 1 });
  });

  it.each(['rust', 'compare'] as const)(
    'retires an invalid platform answer before indexing the route in %s mode',
    (mode) => {
      const ride = new RideGuidance();
      ride.switchTo(mode);
      ride.send(route, 1000);
      ride.send(sample, 2000);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const reference = jest.fn(() => 0);
      jest
        .spyOn(CliSession.prototype, 'send')
        .mockReturnValueOnce(mode === 'rust' ? '2' : '1');
      const index = ride.query(
        { op: 'nearestStop', point: center, stops: [center, center] },
        reference
      );
      expect(index).toBe(0);
      expect(reference).toHaveBeenCalledTimes(mode === 'rust' ? 0 : 1);
      expect(warn).toHaveBeenCalledTimes(mode === 'rust' ? 0 : 1);
      expect(ride.status).toMatchObject({
        mode: mode === 'rust' ? 'rust' : 'typescript',
        failures: 1,
      });
      expect(ride.send(clock, 11251).notices).toEqual([
        { kind: 'arrival', station: stop, at: 11251 },
      ]);
    }
  );

  it('keeps the route slot on a return visit, and does not guess a slot for an ambiguous copy', () => {
    const stations = [10, 20, 10].map((id) => createStation(id));
    expect(stopRef(stations, stations[2])).toEqual(back);
    const repeated = [stations[0], stations[1], stations[0]];
    expect(stopRef(repeated, repeated[2])).toEqual({ id: 10, index: null });
    expect(stopRef(repeated, repeated[1])).toEqual(stop);
    expect(stopRef(stations, { ...stations[0] })).toEqual({
      id: 10,
      index: null,
    });
    expect(stopRef(stations, { ...stations[1] })).toEqual(stop);
    const ride = new RideGuidance();
    ride.switchTo('compare');
    ride.send(route, 1000);
    expect(
      ride.send({ ...sample, station: null, approach: null, fix: null }, 2000)
    ).toMatchObject({
      reason: 'no-station',
      state: { position: origin },
      notices: [],
    });
    expect(
      ride.send({ ...sample, station: stop, center: null }, 3000).reason
    ).toBe('missing-coordinates');
    const visit = {
      op: 'visit',
      source: 'gps',
      station: stop,
      origin,
      timestamp: 3000,
      sameVisit: false,
      arrived: false,
    } as const;
    ride.send(visit, 3000);
    expect(
      ride.send(
        { ...visit, origin: stop, station: back, timestamp: 30000 },
        30000
      ).state.visit
    ).toMatchObject({ station: back, origin: stop, timestamp: 30000 });
    const ended = ride.send({ op: 'end' }, 31000);
    expect(ended.state.position).toBeNull();
    expect(ride.send(sample, 32000)).toMatchObject({
      reason: 'stale',
      notices: [],
      state: ended.state,
    });
    expect(ride.status).toMatchObject({ mode: 'compare', failures: 0 });
  });
});

test('Rust restores trial and distance after a lost reply without replaying metrics or diagnostics', () => {
  const expo = require('expo') as typeof import('expo');
  jest
    .mocked(expo.requireNativeModule)
    .mockReturnValue({ ImuSession: CliSession });
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
  const { rideEstimator, rideTrial } =
    require('~/lib/imuRust') as typeof import('~/lib/imuRust');
  const { startImuWindow } =
    require('~/lib/imuMetrics') as typeof import('~/lib/imuMetrics');
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('rust');
  const finish = startImuWindow(store);
  const leg = {
    fromId: 1,
    toId: 2,
    distanceM: 300,
    etaSeconds: 40,
    missingPairs: [],
  };
  const diagnostic = jest.fn();
  const expectedDiagnostic = jest.fn();
  const trial = rideTrial(diagnostic, store);
  const distance = rideEstimator(leg, undefined, store);
  const expectedTrial = rideTrial(expectedDiagnostic, store);
  const expectedDistance = rideEstimator(leg, undefined, store);
  const original = CliSession.prototype.send;
  const loseReply = () =>
    jest.spyOn(CliSession.prototype, 'send').mockImplementationOnce(function (
      this: CliSession,
      event
    ) {
      original.call(this, event);
      return undefined;
    });
  for (let i = 0; i < 16; i++) {
    const x = i ? 1 : 0;
    const input = {
      timeMs: i * 100,
      acceleration: { x, y: 0, z: 0 },
      accelerationIncludingGravity: { x, y: 0, z: 9.81 },
      rotationDegPerSecond: 0,
    };
    if (i === 13) loseReply();
    expect(trial.step(input)).toEqual(expectedTrial.step(input));
    if (i === 14) loseReply();
    expect(distance.step(input)).toEqual(expectedDistance.step(input));
  }
  expect(distance.snapshot().distanceM).toBeGreaterThan(0);
  expect(diagnostic.mock.calls).toEqual(expectedDiagnostic.mock.calls);
  expect(engine.status).toMatchObject({ mode: 'rust', failures: 2 });
  expect(finish()).toMatchObject({
    imuTrials: 32,
    imuEstimates: 32,
    imuBridgeErrors: 2,
  });
  engine.switchTo('typescript');
  expect(distance.snapshot()).toEqual(expectedDistance.snapshot());
  expect(trial.lastMotionTimeMs).toBe(1500);
});

test.each([
  'manual',
  'manualLoss',
  'missingStream',
  'failedStatus',
  'corruptTrialTime',
  'corruptDecision',
  'corruptDistanceTime',
  'corruptMissing',
  'corruptEstimate',
  'corruptDepartureEstimate',
  'queuedDepartureContext',
  'queuedDepartureSwitch',
  'queuedDepartureRemove',
  'queuedDepartureDelivered',
  'queuedDepartureVisit',
  'queuedDepartureReset',
  'queuedDepartureBackground',
  'queuedDepartureCorrupt',
  'queuedDepartureInactive',
  'queuedDepartureInactiveSwitch',
  'queuedDepartureInactiveVisit',
  'queuedDepartureInactiveRevisit',
  'queuedDepartureInactiveFirstFix',
  'queuedDepartureInactiveDelivered',
  'corruptPair',
  'corruptPartial',
  'corruptField',
  'unavailable',
  'trial',
  'distance',
  'field',
  'lostJournal',
  'repeated',
  'context',
] as const)(
  'native ride filters quiet events and retains both histories on handoff (%s)',
  (failure) => {
    const expo = require('expo') as typeof import('expo');
    const startRide = jest.fn();
    const addListener = jest.fn(() => ({ remove: jest.fn() }));
    const native = {
      available: true,
      ImuSession: CliSession,
      addListener,
      startRide: failure === 'missingStream' ? undefined : startRide,
      pauseRide: jest.fn(),
      stopRide: jest.fn(),
      setRideStream: jest.fn(),
      motionClock: () => 155,
    };
    jest.mocked(expo.requireNativeModule).mockReturnValue(native);
    jest.mocked(expo.requireOptionalNativeModule).mockReturnValue(native);
    const { createStore } = require('jotai') as typeof import('jotai');
    const { rideGuidanceAtom } =
      require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
    const { rideEstimator, rideTrial } =
      require('~/lib/imuRust') as typeof import('~/lib/imuRust');
    const { startImuWindow } =
      require('~/lib/imuMetrics') as typeof import('~/lib/imuMetrics');
    const { startNativeRide, discardPendingDeparture } =
      require('~/lib/nativeRideMotion') as typeof import('~/lib/nativeRideMotion');
    const { liveCommand } =
      require('~/lib/imuHandoff') as typeof import('~/lib/imuHandoff');
    const { ImuShadowEstimator } =
      require('~/lib/imuShadow') as typeof import('~/lib/imuShadow');
    const store = createStore();
    const engine = store.get(rideGuidanceAtom);
    engine.switchTo('rust');
    const finish = startImuWindow(store);
    const leg = {
      fromId: 1,
      toId: 2,
      distanceM: 300,
      etaSeconds: 40,
      missingPairs: [],
    };
    const expected = new ImuShadowEstimator(leg);
    const uninterrupted = rideEstimator(leg);
    const distance = rideEstimator(leg, undefined, store);
    const trial = rideTrial(undefined, store);
    const { trackWindow, motionReceipt } =
      require('~/lib/rideGuidance/timing') as typeof import('~/lib/rideGuidance/timing');
    trackWindow(store, 'native', 1);
    const accept = jest.fn(
      () =>
        performance.now() - (motionReceipt(store) ?? Number.POSITIVE_INFINITY)
    );
    const clock = jest.fn();
    const recover =
      failure !== 'unavailable' &&
      failure !== 'manual' &&
      failure !== 'manualLoss';
    const sample = {
      timeMs: 1500,
      acceleration: { x: 1, y: 0, z: 0 },
      accelerationIncludingGravity: { x: 1, y: 0, z: 9.81 },
      rotationDegPerSecond: 0,
    };
    const retry = jest.fn((_data: unknown, completed?: unknown) => {
      if (!recover) return;
      if (completed === undefined) trial.step(sample);
      distance.step(sample);
    });
    let stream: ReturnType<typeof startNativeRide>;
    const resume = jest.fn(() => {
      stream = startNativeRide({ ...options, previousMs: 1500 }, stream);
    });
    let active = true;
    const options = {
      owner: {},
      originObservedAt:
        failure === 'queuedDepartureInactiveFirstFix' ? undefined : 1000,
      resume: recover ? resume : undefined,
      retry,
      store,
      trial,
      distance,
      leg,
      magnetic: false,
      previousMs: null,
      moving: false,
      startMidLeg: false,
      current: () => active,
      diagnostic: jest.fn(),
      accept,
      clock,
      keepGap: () => false,
      wakeAfterMs: () => null,
    };
    const replaced = jest.fn();
    stream = startNativeRide(
      failure === 'queuedDepartureSwitch'
        ? { ...options, accept: replaced, current: () => false }
        : options
    );
    if (failure === 'missingStream') {
      expect(stream).toBeUndefined();
      expect(startNativeRide(options)).toBeUndefined();
      expect(startRide).not.toHaveBeenCalled();
      expect(addListener).not.toHaveBeenCalled();
      expect(engine.status).toMatchObject({ mode: 'rust', failures: 1 });
      trial.step(sample);
      distance.step(sample);
      expect(operations.slice(-2)).toEqual(['motion', 'estimate']);
      expect(trial.lastMotionTimeMs).toBe(1500);
      expect(finish()).toMatchObject({
        imuBridgeErrors: 1,
        imuTrials: 1,
        imuEstimates: 1,
      });
      return;
    }
    expect(stream).toBeDefined();
    const [id, t, d] = startRide.mock.calls[0];
    const [, emit] = (addListener as jest.Mock).mock.calls[0];
    if (failure === 'failedStatus') {
      jest.spyOn(t, 'send').mockImplementationOnce(() => {
        throw new Error('lost status');
      });
      expect(trial.lastMotionTimeMs).toBeNull();
      expect(native.stopRide).toHaveBeenCalledWith(id);
      expect(startNativeRide(options, stream)).toBeUndefined();
      trial.step(sample);
      expect(distance.step(sample)).toEqual(uninterrupted.step(sample));
      expect(trial.lastMotionTimeMs).toBe(1500);
      expect(startRide).toHaveBeenCalledTimes(1);
      expect(engine.status).toMatchObject({ mode: 'rust', failures: 1 });
      expect(finish().imuBridgeErrors).toBe(1);
      return;
    }
    if (failure.includes('Departure')) {
      // Use the departure fixture from imuStopTrial.test.ts. The restored
      // classifier is already running and will not announce this edge again.
      const motion = (i: number) => {
        const timestamp = i / 10;
        const x = i < 40 ? 0 : 0.5;
        return liveCommand(t, {
          op: 'motion',
          distance: false,
          data: {
            acceleration: { timestamp, x, y: 0, z: 0 },
            accelerationIncludingGravity: { timestamp, x, y: 0, z: 9.81 },
            rotationRate: { timestamp, alpha: 0, beta: 0, gamma: 0 },
          },
        });
      };
      for (let i = 0; i < 50; i++) motion(i);
      const result = motion(50);
      const departure = {
        guardedRestart: 'running',
        accelerationStartMs: 3900,
      };
      expect(result).toMatchObject({ timeMs: 5000, decision: departure });
      if (failure !== 'corruptDepartureEstimate') {
        const packet = { id, trial: JSON.stringify(result), distance: 'null' };
        if (failure === 'queuedDepartureDelivered') emit(packet);
        // The last native clock may be later than the queued decision.
        const reset = failure === 'queuedDepartureReset';
        const background = failure === 'queuedDepartureBackground';
        const last = reset || background ? 5600 : 5100;
        if (reset || background) {
          liveCommand(t, { op: 'context', keepGap: false, background });
          expect(motion(56)).toMatchObject({ gap: true, reset });
        } else motion(51);
        expect(liveCommand(t, { op: 'clock' })).toBe(last);
        if (failure.startsWith('queuedDepartureInactive')) {
          const delivered = failure === 'queuedDepartureInactiveDelivered';
          const changed = failure === 'queuedDepartureInactiveVisit';
          const revisit = failure === 'queuedDepartureInactiveRevisit';
          const switched = failure === 'queuedDepartureInactiveSwitch';
          const wall = jest.spyOn(Date, 'now').mockReturnValue(30100);
          const timer = jest
            .spyOn(require('~/utils/monotonicNow'), 'monotonicNow')
            .mockReturnValue(15100);
          if (delivered) emit(packet);
          active = false;
          stream?.remove();
          emit(packet);
          expect(accept).toHaveBeenCalledTimes(delivered ? 1 : 0);
          if (delivered) expect(clock).toHaveBeenCalledWith(last);
          else expect(clock).not.toHaveBeenCalled();
          if (changed) {
            const stopTime = discardPendingDeparture(options.owner);
            expect(stopTime).toBe(last);
            trial.syncStopped(last);
          }
          if (switched) engine.switchTo('typescript');
          wall.mockReturnValue(80000);
          timer.mockReturnValue(55000);
          active = true;
          const resumed = jest.fn();
          const next = startNativeRide({
            ...options,
            owner: changed ? {} : options.owner,
            originObservedAt: revisit ? 75000 : 1000,
            previousMs: delivered || changed ? last : 4900,
            accept: resumed,
          });
          expect(!!next).toBe(!switched);
          if (changed || delivered || revisit) {
            if (revisit) expect(clock).toHaveBeenCalledWith(last);
            expect(resumed).not.toHaveBeenCalled();
          } else {
            expect(resumed).toHaveBeenCalledWith(
              expect.objectContaining({
                timeMs: 5000,
                confirmedAt: { observedAtMs: 30000, clockMs: 15000 },
                decision: expect.objectContaining(departure),
              })
            );
            expect(clock).toHaveBeenCalledWith(last);
            expect(resumed.mock.invocationCallOrder[0]).toBeLessThan(
              clock.mock.invocationCallOrder[0]
            );
          }
          expect(discardPendingDeparture(options.owner)).toBeUndefined();
          if (next) {
            // Exactly 500 ms after the last sample is still the same window.
            expect(startRide.mock.calls[1][1]).toBe(t);
            liveCommand(t, {
              op: 'context',
              keepGap: false,
              background: false,
              wakeAfterMs: 0,
            });
            expect(motion(56)).toMatchObject({ gap: false, reset: false });
            next.remove();
          }
          emit(packet);
          expect(resumed).toHaveBeenCalledTimes(
            changed || delivered || revisit ? 0 : 1
          );
          finish();
          return;
        }
        const corrupt = failure === 'queuedDepartureCorrupt';
        if (corrupt) {
          const original = t.send.bind(t);
          jest
            .spyOn(t, 'send')
            .mockImplementation((event) =>
              JSON.parse(event as string).input?.op === 'clock'
                ? JSON.stringify([last, '{'])
                : original(event)
            );
        }
        if (failure === 'queuedDepartureContext') {
          const original = t.send.bind(t);
          jest.spyOn(t, 'send').mockImplementation((event) => {
            const reply = original(event);
            return JSON.parse(event as string).input?.op === 'context'
              ? null
              : reply;
          });
          stream?.context?.();
          expect(resume).toHaveBeenCalledTimes(1);
          expect(engine.mode).toBe('rust');
        } else if (failure === 'queuedDepartureVisit') {
          stream?.prepare?.({});
        } else {
          engine.switchTo('typescript');
          if (failure !== 'queuedDepartureRemove')
            expect(startNativeRide(options, stream)).toBeUndefined();
        }
        stream?.remove();
        emit(packet);
        expect(replaced).not.toHaveBeenCalled();
        expect(clock).toHaveBeenCalledWith(last);
        if (reset || corrupt || failure === 'queuedDepartureVisit') {
          expect(accept).not.toHaveBeenCalled();
        } else {
          expect(accept).toHaveBeenCalledTimes(1);
          expect(accept).toHaveBeenCalledWith(
            expect.objectContaining({
              timeMs: 5000,
              decision: expect.objectContaining(departure),
            })
          );
          expect(accept.mock.invocationCallOrder[0]).toBeLessThan(
            clock.mock.invocationCallOrder[0]
          );
          expect(trial.lastMotionTimeMs).toBe(last);
        }
        expect(retry).not.toHaveBeenCalled();
        finish();
        return;
      }
      const packet = {
        id,
        trial: JSON.stringify(result),
        distance: JSON.stringify({
          timeMs: 5000,
          estimate: { arrivalCandidate: true },
        }),
      };
      emit(packet);
      emit(packet);
      expect(clock).not.toHaveBeenCalled();
      expect(accept).toHaveBeenCalledTimes(1);
      expect(accept).toHaveBeenCalledWith({
        timeMs: 5000,
        decision: expect.objectContaining(departure),
        gap: false,
        reset: false,
        estimate: undefined,
      });
      expect(engine.status).toMatchObject({ mode: 'rust', failures: 1 });
      expect(trial.lastMotionTimeMs).toBe(5000);
      expect(retry).not.toHaveBeenCalled();
      expect(finish().imuBridgeErrors).toBe(1);
      return;
    }
    if (failure.startsWith('corrupt')) {
      const estimate = distance.snapshot();
      const update = {
        timeMs: 1500,
        decision: null,
        invalid: false,
        gap: false,
        reset: false,
        calibrating: false,
        aboveThresholdMs: null,
      };
      const send = (result: unknown, traveled: unknown) =>
        emit({
          id,
          trial: JSON.stringify(result),
          distance: JSON.stringify(traveled),
        });
      send(null, null);
      send(null, { timeMs: 0, estimate });
      expect(accept).toHaveBeenCalledTimes(1);
      expect(accept).toHaveBeenCalledWith(
        expect.objectContaining({ timeMs: 0, estimate })
      );
      accept.mockClear();
      switch (failure) {
        case 'corruptTrialTime':
          send({ ...update, timeMs: '999999999999' }, null);
          break;
        case 'corruptDecision':
          send({ ...update, decision: { guardedRestart: 'running' } }, null);
          break;
        case 'corruptMissing':
          emit({ id, trial: JSON.stringify(update), distance: null });
          break;
        case 'corruptDistanceTime':
          send(null, { timeMs: -1, estimate });
          break;
        case 'corruptEstimate':
          send(update, { timeMs: 1500, estimate: { arrivalCandidate: true } });
          break;
        case 'corruptPair':
          send(update, { timeMs: 1600, estimate });
          break;
        case 'corruptPartial':
          emit({
            id,
            failed: true,
            trial: JSON.stringify(update),
            retry: JSON.stringify({ acceleration: { timestamp: 1.6 } }),
          });
          break;
        case 'corruptField':
          emit({
            id,
            failed: true,
            field: JSON.stringify({ timeMs: '1500', magnitude: 42 }),
          });
          break;
      }
      expect(engine.status).toMatchObject({ mode: 'rust', failures: 1 });
      expect(accept).not.toHaveBeenCalled();
      expect(retry).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
      expect(options.diagnostic).not.toHaveBeenCalled();
      expect(native.stopRide).toHaveBeenCalledTimes(1);
      trial.step(sample);
      expect(trial.lastMotionTimeMs).toBe(1500);
      expect(finish().imuBridgeErrors).toBe(1);
      return;
    }
    const step = jest.spyOn(trial, 'step');
    for (let i = 0; i < 15; i++) {
      const timestamp = i / 10;
      const acceleration = { x: i ? 1 : 0, y: 0, z: 0, timestamp };
      const accelerationIncludingGravity = { ...acceleration, z: 9.81 };
      const frame = {
        timeMs: i * 100,
        acceleration,
        accelerationIncludingGravity,
        rotationDegPerSecond: 0,
      };
      expected.step(frame);
      uninterrupted.step(frame);
      const data = {
        acceleration,
        accelerationIncludingGravity,
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      };
      const a = liveCommand(t, { op: 'motion', distance: false, data });
      const b = liveCommand(d, { op: 'motion', distance: true, data });
      if (a || b)
        emit({
          id,
          receivedMs: 100,
          trial: JSON.stringify(a),
          distance: JSON.stringify(b),
        });
    }
    expect(accept).toHaveBeenCalled();
    expect(accept.mock.results[0].value).toBeGreaterThanOrEqual(55);
    expect(accept.mock.calls.length).toBeLessThan(15);
    expect(step).not.toHaveBeenCalled();
    expect(distance.snapshot().distanceM).toBeGreaterThan(0);
    if (failure === 'manualLoss') {
      const original = d.send.bind(d);
      jest
        .spyOn(d, 'send')
        .mockImplementation((input) =>
          JSON.parse(input as string).input?.op === 'take'
            ? 'null'
            : original(input)
        );
      engine.switchTo('typescript');
      stream?.remove();
      expect(trial.lastMotionTimeMs).toBe(1400);
      expect(distance.snapshot()).toMatchObject({
        phase: 'invalid',
        reason: 'sample-gap',
      });
      expect(finish()).toMatchObject({
        imuTrials: 15,
        imuEstimates: 15,
        imuBridgeErrors: 1,
      });
      return;
    }
    if (failure === 'context') {
      const original = t.send.bind(t);
      jest.spyOn(t, 'send').mockImplementation((event) => {
        const reply = original(event);
        return JSON.parse(event as string).input?.op === 'context'
          ? null
          : reply;
      });
      stream?.context?.();
      expect(resume).toHaveBeenCalledTimes(1);
      expect(stream).toBeUndefined();
      expect(engine.mode).toBe('rust');
      expect(distance.snapshot()).toEqual(uninterrupted.snapshot());
      expect(trial.lastMotionTimeMs).toBe(1400);
      trial.step(sample);
      expect(distance.step(sample)).toEqual(uninterrupted.step(sample));
      expect(finish()).toMatchObject({
        imuBridgeErrors: 1,
        imuTrials: 16,
        imuEstimates: 16,
      });
      return;
    }
    if (recover) {
      const data = {
        acceleration: { ...sample.acceleration, timestamp: 1.5 },
        accelerationIncludingGravity: {
          ...sample.accelerationIncludingGravity,
          timestamp: 1.5,
        },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: 1.5 },
      };
      const partial = failure === 'distance' || failure === 'lostJournal';
      if (failure === 'lostJournal') {
        const original = d.send.bind(d);
        jest.spyOn(d, 'send').mockImplementation((event) => {
          const reply = original(event);
          return JSON.parse(event as string).input?.op === 'take'
            ? null
            : reply;
        });
      }
      const completed = partial
        ? liveCommand(t, { op: 'motion', distance: false, data })
        : undefined;
      const packet = {
        id,
        failed: true,
        retry: JSON.stringify(data),
        trial: JSON.stringify(completed),
        field:
          failure === 'field'
            ? JSON.stringify({ timeMs: 1500, magnitude: 42 })
            : undefined,
      };
      emit(packet);
      emit(packet);
      if (failure === 'lostJournal') {
        expect(engine.mode).toBe('rust');
        expect(resume).not.toHaveBeenCalled();
        expect(distance.snapshot()).toMatchObject({
          phase: 'invalid',
          reason: 'sample-gap',
        });
        expect(retry).toHaveBeenCalledTimes(1);
        expect(step).not.toHaveBeenCalled();
        expect(finish().imuBridgeErrors).toBe(1);
        return;
      }
      expect(resume).toHaveBeenCalledTimes(1);
      expect(retry).toHaveBeenCalledTimes(1);
      expect(retry).toHaveBeenCalledWith(data, completed);
      expect(step).toHaveBeenCalledTimes(partial ? 0 : 1);
      expect(engine.status).toMatchObject({ mode: 'rust', failures: 1 });
      const [nextId, nextTrial, nextDistance] = startRide.mock.calls[1];
      expect(nextId).not.toBe(id);
      expect(nextTrial === t).toBe(partial);
      expect(nextDistance === d).toBe(!partial);
      expect(trial.lastMotionTimeMs).toBe(1500);
      uninterrupted.step(sample);
      expect(distance.snapshot()).toEqual(uninterrupted.snapshot());
      if (failure === 'field') expect(trial.addField(1500, 42)).toBe(false);
      if (failure === 'repeated') {
        const repeatedSample = { ...sample, timeMs: 1600 };
        retry.mockImplementationOnce(() => {
          trial.step(repeatedSample);
          distance.step(repeatedSample);
        });
        data.acceleration.timestamp = 1.6;
        data.accelerationIncludingGravity.timestamp = 1.6;
        data.rotationRate.timestamp = 1.6;
        const second = (addListener as jest.Mock).mock.calls[1][1];
        second({ id: nextId, failed: true, retry: JSON.stringify(data) });
        expect(stream).toBeUndefined();
        expect(startRide).toHaveBeenCalledTimes(2);
        expect(retry).toHaveBeenCalledTimes(2);
        expect(engine.status).toMatchObject({ mode: 'rust', failures: 2 });
        expect(trial.lastMotionTimeMs).toBe(1600);
        expect(distance.snapshot()).toEqual(uninterrupted.step(repeatedSample));
        const next = { ...sample, timeMs: 1700 };
        trial.step(next);
        expect(distance.step(next)).toEqual(uninterrupted.step(next));
        expect(finish()).toMatchObject({
          imuBridgeErrors: 2,
          imuTrials: 18,
          imuEstimates: 18,
        });
        engine.switchTo('typescript');
        expect(trial.lastMotionTimeMs).toBe(1700);
        expect(distance.snapshot().distanceM).toBeCloseTo(
          uninterrupted.snapshot().distanceM,
          6
        );
        return;
      }
      expect(finish()).toMatchObject({
        imuTrials: 16,
        imuEstimates: 16,
        imuBridgeErrors: 1,
      });
      // A replacement which immediately fails must not start an endless loop.
      const retryListener = (addListener as jest.Mock).mock.calls[1][1];
      retryListener({ id: nextId, failed: true, retry: JSON.stringify(data) });
      expect(engine.mode).toBe('rust');
      expect(startRide).toHaveBeenCalledTimes(2);
      stream?.remove();
      return;
    }
    if (failure === 'unavailable') {
      const data = { acceleration: { x: 1, y: 0, z: 0, timestamp: 1.5 } };
      emit({ id, failed: true, retry: JSON.stringify(data) });
      expect(retry).toHaveBeenCalledWith(data, undefined);
      expect(retry).toHaveBeenCalledTimes(1);
    } else engine.switchTo('typescript');
    stream?.remove();
    expect(engine.mode).toBe(failure === 'unavailable' ? 'rust' : 'typescript');
    expect(clock).toHaveBeenCalledWith(1400);
    expect(trial.lastMotionTimeMs).toBe(1400);
    const baseline = failure === 'unavailable' ? uninterrupted : expected;
    expect(distance.snapshot()).toEqual(baseline.snapshot());
    expect(finish()).toMatchObject({
      imuTrials: 15,
      imuEstimates: 15,
      imuBridgeErrors: Number(failure === 'unavailable'),
    });
  }
);

test('an undelivered background departure survives the gap and replays the arrival before the next motion', () => {
  const expo = require('expo') as typeof import('expo');
  jest
    .mocked(expo.requireNativeModule)
    .mockReturnValue({ ImuSession: CliSession });
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
  const { rideTrial } =
    require('~/lib/imuRust') as typeof import('~/lib/imuRust');
  const { liveTargets, liveCommand } =
    require('~/lib/imuHandoff') as typeof import('~/lib/imuHandoff');
  const { ImuStopTrial } =
    require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('rust');
  const trial = rideTrial(undefined, store);
  const reference = new ImuStopTrial();
  const session = liveTargets.get(trial)?.();
  if (!session) throw new Error('Expected a native session');
  liveCommand(session, {
    op: 'configure',
    magnetic: false,
    moving: false,
    keepGap: false,
    background: true,
    startMidLeg: true,
    leg: { distanceM: 1000, etaSeconds: 120, tracksDeparture: true },
  });
  reference.guidanceLeg = {
    distanceM: 1000,
    etaSeconds: 120,
    getMidLegStartMs: () => 0,
    getDepartureSensorMs: () => null,
  };
  function frame(i: number, x: number) {
    const timestamp = i / 10;
    return {
      acceleration: { timestamp, x, y: 0, z: 0 },
      accelerationIncludingGravity: { timestamp, x, y: 0, z: 9.81 },
      rotationRate: { timestamp, alpha: 0, beta: 0, gamma: 0 },
    };
  }
  const motion = (i: number, x: number) =>
    liveCommand<{
      decision: ReturnType<typeof reference.step>;
      reset: boolean;
      gap: boolean;
    } | null>(session, { op: 'motion', distance: false, data: frame(i, x) });
  let i = 0;
  for (; i < 20; i++) {
    const x = i ? 1 : 0;
    const decision = reference.step({
      ...frame(i, x),
      timeMs: i * 100,
      rotationDegPerSecond: 0,
    });
    const actual = motion(i, x);
    expect(actual?.decision?.guardedRestart).toBe(decision?.guardedRestart);
    if (decision?.guardedRestart === 'running') break;
  }
  expect(i).toBeLessThan(20);
  // Do not acknowledge the running decision until after the 600 ms gap.
  i += 6;
  reference.guidanceLeg.getMidLegStartMs = () => null;
  const afterGap = reference.step({
    ...frame(i, 0),
    timeMs: i * 100,
    rotationDegPerSecond: 0,
  });
  const result = motion(i, 0);
  expect(result).toMatchObject({ gap: true, reset: false });
  expect(result?.decision?.guardedRestart).toBe(afterGap?.guardedRestart);
  const comparison = { observedMs: i * 100, acceptedMs: i * 100 };
  const send = session.send.bind(session);
  jest.spyOn(session, 'send').mockImplementation((input) => {
    const output = send(input);
    // Simulate a sensor callback immediately after Rust releases its lock.
    if (JSON.parse(input).kind === 'applied') motion(i + 1, 0);
    return output;
  });
  trial.markArrivalApplied(comparison);
  const applied = jest.spyOn(ImuStopTrial.prototype, 'markArrivalApplied');
  const starts: (number | null | undefined)[] = [];
  const original = ImuStopTrial.prototype.step;
  const step = jest
    .spyOn(ImuStopTrial.prototype, 'step')
    .mockImplementation(function (
      this: InstanceType<typeof ImuStopTrial>,
      ...args
    ) {
      starts.push(this.guidanceLeg?.getMidLegStartMs?.());
      return original.apply(this, args);
    });
  engine.switchTo('typescript');
  expect(trial.lastMotionTimeMs).toBe((i + 1) * 100);
  expect(starts).toEqual([...Array(i - 5).fill(0), null, null]);
  expect(applied).toHaveBeenCalledTimes(1);
  expect(applied).toHaveBeenCalledWith(comparison);
  expect(applied.mock.invocationCallOrder[0]).toBeGreaterThan(
    step.mock.invocationCallOrder.at(-2) ?? Number.POSITIVE_INFINITY
  );
  expect(applied.mock.invocationCallOrder[0]).toBeLessThan(
    step.mock.invocationCallOrder.at(-1) ?? 0
  );
});

test.each(['ios', 'android'] as const)(
  '%s refresh delivers queued native decisions once and station changes retain the sensor',
  (os) => {
    const expo = require('expo') as typeof import('expo');
    jest.replaceProperty(Platform, 'OS', os);
    const native = {
      ImuSession: CliSession,
      addListener: jest.fn(
        (_name: string, _listener: (packet: object) => void) => ({
          remove: jest.fn(),
        })
      ),
      startRide: jest.fn(),
      pauseRide: jest.fn(),
      stopRide: jest.fn(),
      setRideStream: jest.fn(),
      motionClock: () => 100,
    };
    jest.mocked(expo.requireNativeModule).mockReturnValue(native);
    jest.mocked(expo.requireOptionalNativeModule).mockReturnValue(native);
    const { createStore } = require('jotai') as typeof import('jotai');
    const { rideGuidanceAtom } =
      require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
    const { rideTrial, rideEstimator } =
      require('~/lib/imuRust') as typeof import('~/lib/imuRust');
    const { startNativeRide } =
      require('~/lib/nativeRideMotion') as typeof import('~/lib/nativeRideMotion');
    const { liveCommand } =
      require('~/lib/imuHandoff') as typeof import('~/lib/imuHandoff');
    const store = createStore();
    store.get(rideGuidanceAtom).switchTo('rust');
    const trial = rideTrial(undefined, store);
    const monitor = { attach: jest.fn(() => jest.fn()) };
    const options = {
      owner: {},
      store,
      trial,
      distance: null,
      leg: { distanceM: 300, etaSeconds: 40 },
      magnetic: false,
      previousMs: null,
      moving: false,
      startMidLeg: false,
      current: () => true,
      diagnostic: jest.fn(),
      accept: jest.fn(),
      clock: jest.fn(),
      keepGap: () => false,
      wakeAfterMs: () => null,
      retry: jest.fn(),
      monitor,
    };
    const original = startNativeRide(options);
    const [id, session] = native.startRide.mock.calls[0];
    const emit = native.addListener.mock.calls[0][1];
    const queued: object[] = [];
    for (let i = 0; i < 15; i++) {
      const timestamp = i / 10;
      const x = i ? 1 : 0;
      const result = liveCommand(session, {
        op: 'motion',
        distance: false,
        data: {
          acceleration: { timestamp, x, y: 0, z: 0 },
          accelerationIncludingGravity: { timestamp, x, y: 0, z: 9.81 },
          rotationRate: { timestamp, alpha: 0, beta: 0, gamma: 0 },
        },
      });
      if (result)
        queued.push({ id, trial: JSON.stringify(result), distance: 'null' });
    }
    const accept = jest.fn();
    original?.prepare?.(options.owner);
    const refreshed = startNativeRide({ ...options, accept }, original);
    expect(refreshed).toBe(original);
    expect(native.startRide).toHaveBeenCalledTimes(1);
    expect(native.pauseRide).not.toHaveBeenCalled();
    expect(options.clock).not.toHaveBeenCalled();
    // A newly available distance must start on the native clock, without
    // skipping the earlier (still queued) trial decisions.
    const distance = rideEstimator(
      {
        ...options.leg,
        fromId: 1,
        toId: 2,
        missingPairs: [],
      },
      undefined,
      store
    );
    expect(startNativeRide({ ...options, distance, accept }, refreshed)).toBe(
      refreshed
    );
    const [updatedId, , estimator] = native.startRide.mock.calls[1];
    expect(updatedId).toBe(id);
    expect(liveCommand(estimator, { op: 'clock' })).toBe(1400);
    expect(options.clock).not.toHaveBeenCalled();
    emit({
      id,
      trial: 'null',
      distance: JSON.stringify({
        timeMs: 1400,
        estimate: { arrivalCandidate: true },
      }),
    });
    expect(accept).not.toHaveBeenCalled();
    for (const packet of queued) {
      emit(packet);
      emit(packet);
    }
    expect(accept).toHaveBeenCalledTimes(queued.length);
    expect(accept).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: expect.objectContaining({ guardedRestart: 'running' }),
      })
    );
    expect(options.accept).not.toHaveBeenCalled();
    const nextOwner = {};
    refreshed?.prepare?.(nextOwner);
    expect(options.clock).toHaveBeenCalledWith(1400);
    if (os === 'ios') expect(native.pauseRide).toHaveBeenCalledWith(id);
    else expect(native.stopRide).toHaveBeenCalledWith(id);
    expect(monitor.attach.mock.results[0].value).toHaveBeenCalledTimes(1);
    const next = startNativeRide(
      { ...options, owner: nextOwner, previousMs: 1400 },
      refreshed
    );
    refreshed?.remove();
    const nextId = native.startRide.mock.calls[2][0];
    expect(nextId).not.toBe(id);
    if (os === 'ios') expect(native.stopRide).not.toHaveBeenCalled();
    else expect(native.setRideStream).not.toHaveBeenCalledWith('', false);
    const late = {
      id,
      trial: JSON.stringify({
        timeMs: 1500,
        decision: { guardedRestart: 'stop' },
      }),
      distance: 'null',
    };
    emit(late);
    native.addListener.mock.calls[1][1](late);
    expect(accept).toHaveBeenCalledTimes(queued.length);
    expect(options.accept).not.toHaveBeenCalled();
    next?.remove();
    expect(native.stopRide).toHaveBeenCalledWith(nextId);
    if (os === 'android')
      expect(native.setRideStream).toHaveBeenCalledWith('', false);
  }
);

test.each([
  { timeMs: 1300, decision: true, retry: false },
  { timeMs: 1400, decision: true, retry: false },
  { timeMs: 1400, decision: false, retry: false },
  { timeMs: 1500, decision: true, retry: true },
])(
  'distance failure at $timeMs (decision=$decision) after replacing the estimator at 1400',
  ({ timeMs, decision, retry }) => {
    const expo = require('expo') as typeof import('expo');
    const native = {
      ImuSession: CliSession,
      startRide: jest.fn(),
      stopRide: jest.fn(),
      pauseRide: jest.fn(),
      setRideStream: jest.fn(),
      motionClock: () => 100,
      addListener: jest.fn(
        (_name: string, _listener: (packet: object) => void) => ({
          remove: jest.fn(),
        })
      ),
    };
    jest.mocked(expo.requireNativeModule).mockReturnValue(native);
    jest.mocked(expo.requireOptionalNativeModule).mockReturnValue(native);
    const { createStore } = require('jotai') as typeof import('jotai');
    const { rideGuidanceAtom } =
      require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
    const { rideEstimator, rideTrial } =
      require('~/lib/imuRust') as typeof import('~/lib/imuRust');
    const { startNativeRide } =
      require('~/lib/nativeRideMotion') as typeof import('~/lib/nativeRideMotion');
    const store = createStore();
    const engine = store.get(rideGuidanceAtom);
    engine.switchTo('rust');
    const leg = {
      distanceM: 300,
      etaSeconds: 40,
      fromId: 1,
      toId: 2,
      missingPairs: [],
    };
    const options = {
      store,
      owner: {},
      trial: rideTrial(undefined, store),
      leg,
      distance: rideEstimator(leg, undefined, store),
      magnetic: false,
      previousMs: 1000,
      moving: false,
      startMidLeg: false,
      current: () => true,
      diagnostic: jest.fn(),
      accept: jest.fn(),
      clock: jest.fn(),
      keepGap: () => false,
      wakeAfterMs: () => null,
      retry: jest.fn(),
    };
    const stream = startNativeRide(options);
    const [id, session] = native.startRide.mock.calls[0];
    const emit = native.addListener.mock.calls[0][1];
    const { liveCommand } =
      require('~/lib/imuHandoff') as typeof import('~/lib/imuHandoff');
    const data = (timestamp: number) => ({
      acceleration: { timestamp, x: 0, y: 0, z: 0 },
      accelerationIncludingGravity: { timestamp, x: 0, y: 0, z: 9.81 },
      rotationRate: { timestamp, alpha: 0, beta: 0, gamma: 0 },
    });
    liveCommand(session, { op: 'motion', distance: false, data: data(1.4) });
    const nextLeg = { ...leg, distanceM: 310 };
    const next = {
      ...options,
      leg: nextLeg,
      distance: rideEstimator(nextLeg, undefined, store),
      retry: jest.fn(),
      accept: jest.fn(),
    };
    expect(startNativeRide(next, stream)).toBe(stream);
    const accepted = decision
      ? {
          timeMs,
          decision: {
            timeMs,
            guardedRestart: 'running',
            baseline: 'running',
            magnetic: 'running',
            stopProbability: null,
            magneticSd: null,
            vetoEvidence: false,
          },
          gap: false,
          reset: false,
        }
      : null;
    const completed = accepted && {
      ...accepted,
      invalid: false,
      calibrating: false,
      aboveThresholdMs: null,
    };
    const input = data(timeMs / 1000);
    const packet = {
      id,
      failed: true,
      trial: JSON.stringify(completed),
      retry: JSON.stringify(input),
    };
    emit(packet);
    emit(packet);
    expect(engine.mode).toBe('rust');
    expect(next.retry).toHaveBeenCalledTimes(Number(retry));
    if (retry) expect(next.retry).toHaveBeenCalledWith(input, completed);
    expect(next.accept).toHaveBeenCalledTimes(Number(decision && !retry));
    if (decision && !retry)
      expect(next.accept).toHaveBeenCalledWith({
        ...accepted,
        estimate: undefined,
      });
    expect(options.retry).not.toHaveBeenCalled();
    expect(options.accept).not.toHaveBeenCalled();
    stream?.remove();
  }
);

test.each(['begin', 'finish', 'nearest', 'route', 'resetClock', 'resetFilter'])(
  'a lost GPS %s reply preserves the clock, filter and route exactly once',
  (fault) => {
    jest.isolateModules(() => {
      const expo = require('expo') as typeof import('expo');
      let lose = false;
      class Gps extends CliSession {
        send(event: string) {
          const reply = super.send(event);
          if (lose && JSON.parse(event).op === fault) {
            lose = false;
            return undefined;
          }
          return reply;
        }
      }
      jest
        .mocked(expo.requireNativeModule)
        .mockReturnValue({ ImuSession: Gps });
      const { gpsEngine, gpsGeometry } =
        require('~/lib/gpsRust') as typeof import('~/lib/gpsRust');
      const { store } = require('~/store') as typeof import('~/store');
      const { rideGuidanceAtom } =
        require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
      const recovery = jest.spyOn(
        store.get(rideGuidanceAtom),
        'measureRecovery'
      );
      const first = fix(1000, 35);
      const route = [createStation(9, { latitude: 35, longitude: 139 })];
      gpsEngine.begin(first, 1000, null);
      gpsEngine.finish(first, true, false);
      expect(gpsGeometry.nearest(route, first)).toBe(route[0]);
      lose = true;
      if (fault === 'resetClock') gpsEngine.resetClock();
      if (fault === 'resetFilter') gpsEngine.resetFilter();
      expect(gpsEngine.probe(1000, 2000)).toBe(fault === 'resetClock');
      const second = fix(2000, 35.0001);
      expect(gpsEngine.begin(second, 2000, 1500)).toBe('accepted');
      const output = gpsEngine.finish(second, true, false);
      expect(output.point?.latitude).toBeCloseTo(
        fault === 'resetFilter' ? 35.0001 : 35.00008,
        9
      );
      expect(output.history).toHaveLength(fault === 'resetFilter' ? 1 : 2);
      if (fault === 'route')
        expect(gpsGeometry.nearest([], second)).toBeUndefined();
      expect(gpsGeometry.nearest(route, second)).toBe(route[0]);
      expect(gpsEngine.begin(second, 2000, null)).toBe('rejectedAsDuplicate');
      expect(operations.filter((op) => op === 'restore')).toHaveLength(1);
      expect(lose).toBe(false);
      expect(recovery).toHaveBeenCalledTimes(1);
      expect(recovery).toHaveBeenCalledWith('gps', expect.any(Function));
    });
  }
);

test.each([
  'json',
  'missing',
  'reference',
  'history',
  'counter',
  'decimal',
  'clock',
  'point',
])(
  'a corrupt GPS checkpoint (%s) cannot block recovery after a later lost reply',
  (fault) => {
    jest.isolateModules(() => {
      const expo = require('expo') as typeof import('expo');
      let corrupt = true;
      let drop = true;
      class Gps extends CliSession {
        send(event: string) {
          const reply = super.send(event);
          const { op, timestamp } = JSON.parse(event);
          const target = fault === 'clock' ? 'begin' : 'finish';
          if (corrupt && op === target && reply) {
            corrupt = false;
            const [result, snapshot] = JSON.parse(reply);
            const state = JSON.parse(snapshot);
            if (fault === 'decimal')
              return JSON.stringify([
                result,
                snapshot.replace('"rejections":0', '"rejections":0.0'),
              ]);
            if (fault === 'clock') state.last_timestamp = 3000;
            if (fault === 'counter') state.filter.standard.rejections = 255;
            if (fault === 'point') state.accepted = null;
            if (fault === 'reference') state.filter.ios.previous = [{}];
            if (fault === 'history') state.filter.history = Array(13).fill(10);
            return JSON.stringify([
              result,
              fault === 'json'
                ? '{'
                : fault === 'missing'
                  ? '{}'
                  : JSON.stringify(state),
            ]);
          }
          if (!corrupt && drop && op === 'begin' && timestamp === 2000) {
            drop = false;
            return undefined;
          }
          return reply;
        }
      }
      jest
        .mocked(expo.requireNativeModule)
        .mockReturnValue({ ImuSession: Gps });
      const { handleTrackingLocation } =
        require('~/utils/handleTrackingLocation') as typeof import('~/utils/handleTrackingLocation');
      const { store } = require('~/store') as typeof import('~/store');
      const { locationAtom, accuracyHistoryAtom } =
        require('~/store/atoms/location') as typeof import('~/store/atoms/location');
      expect(handleTrackingLocation(fix(1000, 35))).toBe('accepted');
      const next = fix(2000, 35.0001, 20);
      expect(handleTrackingLocation(next)).toBe('accepted');
      expect(store.get(locationAtom)?.coords.latitude).toBeCloseTo(35.00008, 8);
      expect(store.get(accuracyHistoryAtom)).toEqual([10, 20]);
      expect(handleTrackingLocation(next)).toBe('rejectedAsDuplicate');
      expect(operations.filter((op) => op === 'restore')).toHaveLength(
        fault === 'decimal' || fault === 'clock' ? 1 : 2
      );
      expect(operations.filter((op) => op === 'begin')).toHaveLength(
        fault === 'clock' ? 5 : 4
      );
    });
  }
);

test('GPS discards a failed replacement and can recover on the next delivery', () => {
  jest.isolateModules(() => {
    const expo = require('expo') as typeof import('expo');
    let failures = 0;
    class Gps extends CliSession {
      send(event: string) {
        const reply = super.send(event);
        if (failures > 0) {
          failures--;
          return undefined;
        }
        return reply;
      }
    }
    jest.mocked(expo.requireNativeModule).mockReturnValue({ ImuSession: Gps });
    const { gpsEngine } =
      require('~/lib/gpsRust') as typeof import('~/lib/gpsRust');
    gpsEngine.begin(fix(1000, 35), 1000, null);
    failures = 2;
    expect(() => gpsEngine.begin(fix(2000, 35), 2000, null)).toThrow('gps');
    expect(gpsEngine.probe(1000, 2000)).toBe(false);
    expect(gpsEngine.begin(fix(2000, 35), 2000, null)).toBe('accepted');
    expect(operations).toEqual([
      'begin',
      'begin',
      'restore',
      'restore',
      'probe',
      'begin',
    ]);
  });
});

test('the JS owner replays only inputs after its last checkpoint across all three modes', () => {
  const expo = require('expo') as typeof import('expo');
  const native = {
    available: true,
    imuCheckpoint: true,
    ImuSession: CliSession,
  };
  jest.mocked(expo.requireNativeModule).mockReturnValue(native);
  jest.mocked(expo.requireOptionalNativeModule).mockReturnValue(native);
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
  const { rideEstimator, rideTrial } =
    require('~/lib/imuRust') as typeof import('~/lib/imuRust');
  const { ImuShadowEstimator } =
    require('~/lib/imuShadow') as typeof import('~/lib/imuShadow');
  const { ImuStopTrial } =
    require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
  const { imuDifference } =
    require('~/lib/imuParity') as typeof import('~/lib/imuParity');
  const { startImuWindow } =
    require('~/lib/imuMetrics') as typeof import('~/lib/imuMetrics');
  const { profileScenario } =
    require('./imu-profile-scenario') as typeof import('./imu-profile-scenario');
  const { BarometerWindow } =
    require('~/lib/barometerWindow') as typeof import('~/lib/barometerWindow');
  const pressure = new BarometerWindow();
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('typescript');
  const finish = startImuWindow(store);
  const leg = {
    fromId: 1,
    toId: 2,
    distanceM: 300,
    etaSeconds: 40,
    missingPairs: [],
  };
  const reference = new ImuStopTrial();
  const estimate = new ImuShadowEstimator(leg);
  const trial = rideTrial(undefined, store);
  const distance = rideEstimator(leg, undefined, store);
  const { motion } = profileScenario();
  for (let i = 0; i < 266; i++) {
    if (i === 257) {
      expect(operations).toEqual([]);
      engine.switchTo('rust');
    }
    if (i === 258) {
      expect(operations.filter((op) => op === 'restoreImu')).toHaveLength(2);
      expect(operations.filter((op) => op === 'motion')).toHaveLength(2);
      expect(operations.filter((op) => op === 'estimate')).toHaveLength(2);
      // Lose the next field acknowledgement after Rust accepted it.
      const send = CliSession.prototype.send;
      jest.spyOn(CliSession.prototype, 'send').mockImplementationOnce(function (
        this: CliSession,
        event
      ) {
        send.call(this, event);
        return undefined;
      });
    }
    if (i === 260) engine.switchTo('compare');
    if (i === 263) {
      expect(engine.mode).toBe('compare');
      engine.switchTo('typescript');
    }
    const { sample } = motion[i];
    // Field and motion count separately. This is the last sample in the
    // second trial checkpoint, before switching to Rust.
    if (i === 255) {
      sample.rotation = {
        alpha: Number.NaN,
        beta: 0,
        gamma: 0,
        timestamp: sample.timeMs / 1000,
      };
    }
    if (i % 10 === 0) pressure.add(sample.timeMs, 1010 + i / 1000);
    expect(trial.addField(sample.timeMs, 42)).toBe(
      reference.addField(sample.timeMs, 42)
    );
    expect(
      imuDifference(
        reference.step(sample, true, undefined, pressure),
        trial.step(sample, true, undefined, pressure)
      )
    ).toBeNull();
    expect(
      imuDifference(
        estimate.step(sample, sample.timeMs),
        distance.step(sample, sample.timeMs)
      )
    ).toBeNull();
  }
  expect(finish()).toMatchObject({
    imuBridgeErrors: 1,
    imuTrials: 266,
    imuEstimates: 266,
    imuMatches: 6,
    imuMismatches: 0,
  });
});

test('losing a JS checkpoint preserves the replay tail until the next successful read', () => {
  const expo = require('expo') as typeof import('expo');
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
  const { rideTrial } =
    require('~/lib/imuRust') as typeof import('~/lib/imuRust');
  const { ImuStopTrial } =
    require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
  let reads = 0;
  // Batch monotone field writes for the CLI. Return the actual Rust state.
  class Fields {
    input: string[] = [];
    send(event: string) {
      const request = JSON.parse(event);
      this.input.push(event);
      if (request.kind === 'field') return 'true';
      if (request.input?.op === 'checkpoint' && ++reads === 1) return null;
      return execFileSync(binary, [], {
        input: this.input.join('\n'),
        encoding: 'utf8',
      })
        .trimEnd()
        .split('\n')
        .at(-1);
    }
  }
  const native = { imuCheckpoint: true, available: true, ImuSession: Fields };
  jest.mocked(expo.requireNativeModule).mockReturnValue(native);
  jest.mocked(expo.requireOptionalNativeModule).mockReturnValue(native);
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('rust');
  const trial = rideTrial(undefined, store);
  const field = jest.spyOn(ImuStopTrial.prototype, 'addField');
  for (let i = 0; i < 256; i++) trial.addField(i * 100, 42);
  expect(reads).toBe(1);
  engine.switchTo('typescript');
  expect(trial.addField(25500, 42)).toBe(false);
  expect(field).toHaveBeenCalledTimes(257);
  field.mockClear();
  engine.switchTo('rust');
  for (let i = 256; i < 512; i++) trial.addField(i * 100, 42);
  expect(reads).toBe(2);
  engine.switchTo('typescript');
  expect(trial.addField(51100, 42)).toBe(false);
  expect(field).toHaveBeenCalledTimes(2);
});

test.each([
  ['rust', 'lost'],
  ['typescript', 'lost'],
  ['rust', 'malformed'],
  ['rust', 'checkpoint'],
] as const)(
  'unpublished GPS fix can be delivered again in %s after two %s finish replies',
  (mode, fault) => {
    jest.isolateModules(() => {
      const expo = require('expo') as typeof import('expo');
      let losses = 0;
      class Gps extends CliSession {
        send(event: string) {
          const reply = super.send(event);
          if (JSON.parse(event).op === 'finish' && losses > 0) {
            losses--;
            if (fault === 'checkpoint' && reply)
              return JSON.stringify([JSON.parse(reply)[0], '{}']);
            if (fault === 'malformed' && reply)
              return JSON.stringify([null, JSON.parse(reply)[1]]);
            return undefined;
          }
          return reply;
        }
      }
      jest
        .mocked(expo.requireNativeModule)
        .mockReturnValue({ ImuSession: Gps });
      const { store } = require('~/store') as typeof import('~/store');
      const { rideGuidanceAtom } =
        require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
      const { locationAtom, accuracyHistoryAtom } =
        require('~/store/atoms/location') as typeof import('~/store/atoms/location');
      const {
        handleTrackingLocation,
        isNewTrackingLocation,
        setOneShotLocation,
        getTrackedLocationAgeMs,
      } =
        require('~/utils/handleTrackingLocation') as typeof import('~/utils/handleTrackingLocation');
      store.get(rideGuidanceAtom).switchTo(mode);
      const first = fix(1000, 35);
      const second = fix(2000, 35.0001, 20);
      losses = 2;
      expect(handleTrackingLocation(first)).toBe('error');
      expect(getTrackedLocationAgeMs()).toBeNull();
      expect(store.get(locationAtom)).toBeNull();
      expect(isNewTrackingLocation(1000)).toBe(true);
      expect(handleTrackingLocation(first, 'task')).toBe('accepted');
      losses = 2;
      setOneShotLocation(second);
      expect(store.get(locationAtom)?.timestamp).toBe(1000);
      expect(isNewTrackingLocation(1000)).toBe(false);
      expect(isNewTrackingLocation(2000)).toBe(true);
      expect(handleTrackingLocation(second)).toBe('accepted');
      expect(store.get(locationAtom)?.coords.latitude).toBeCloseTo(35.00008, 8);
      expect(handleTrackingLocation(second, 'task')).toBe(
        'rejectedAsDuplicate'
      );
      expect(store.get(accuracyHistoryAtom)).toEqual([10, 20]);
    });
  }
);

test.each([
  'null',
  '{}',
  '{"decision":{},"lastMotionTimeMs":100}',
  '{"lastMotionTimeMs":100}',
])('malformed IMU motion reply %s retries once before publishing', (broken) => {
  const expo = require('expo') as typeof import('expo');
  let failures = 1;
  class Session extends CliSession {
    send(event: string) {
      const reply = super.send(event);
      if (JSON.parse(event).kind === 'motion' && failures > 0) {
        failures--;
        return broken;
      }
      return reply;
    }
  }
  jest
    .mocked(expo.requireNativeModule)
    .mockReturnValue({ ImuSession: Session });
  const { createStore } = require('jotai') as typeof import('jotai');
  const { rideGuidanceAtom } =
    require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
  const { rideTrial } =
    require('~/lib/imuRust') as typeof import('~/lib/imuRust');
  const store = createStore();
  const engine = store.get(rideGuidanceAtom);
  engine.switchTo('rust');
  const diagnostic = jest.fn();
  const trial = rideTrial(diagnostic, store);
  const sample = {
    timeMs: 100,
    acceleration: { x: 0, y: 0, z: 0 },
    accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
    rotationDegPerSecond: 0,
  };
  expect(trial.step(sample)).toBeNull();
  expect(engine.status).toMatchObject({ mode: 'rust', failures: 1 });
  expect(operations).toEqual(['motion', 'motion']);
  expect(trial.lastMotionTimeMs).toBe(100);
  failures = 2;
  expect(trial.step({ ...sample, timeMs: 200 })).toBeNull();
  expect(trial.lastMotionTimeMs).toBe(100);
  expect(engine.mode).toBe('rust');
  expect(trial.step({ ...sample, timeMs: 300 })).toBeNull();
  expect(trial.lastMotionTimeMs).toBe(300);
  expect(diagnostic).toHaveBeenCalledTimes(1);
});

test('GPS outage holds the fix and never caches a failed geometry lookup', () => {
  jest.isolateModules(() => {
    const expo = require('expo') as typeof import('expo');
    jest.mocked(expo.requireNativeModule).mockReturnValue({});
    const { gpsGeometry } =
      require('~/lib/gpsRust') as typeof import('~/lib/gpsRust');
    const { handleTrackingLocation, isNewTrackingLocation } =
      require('~/utils/handleTrackingLocation') as typeof import('~/utils/handleTrackingLocation');
    const current = createStation(1, { latitude: 36, longitude: 139 });
    const next = createStation(2, { latitude: 35, longitude: 139 });
    const route = [current, next];
    const location = fix(1000, 35);
    const missing = { arrivedThreshold: null, approachingThreshold: null };
    expect(isNewTrackingLocation(1000)).toBe(false);
    expect(handleTrackingLocation(location)).toBe('error');
    expect(gpsGeometry.nearest(route, location)).toBeUndefined();
    expect(gpsGeometry.threshold(current, next)).toEqual(missing);
    expect(gpsGeometry.effective(200, 400, 10, 10)).toEqual(missing);
    jest
      .mocked(expo.requireNativeModule)
      .mockReturnValue({ ImuSession: CliSession });
    expect(isNewTrackingLocation(1000)).toBe(true);
    expect(handleTrackingLocation(location)).toBe('accepted');
    expect(gpsGeometry.nearest(route, location)).toBe(next);
    expect(gpsGeometry.threshold(current, next).arrivedThreshold).toBe(200);
    expect(gpsGeometry.effective(200, 400, 10, 10).arrivedThreshold).toBe(80);
  });
});
