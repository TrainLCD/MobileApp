import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { act, renderHook } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import { Provider } from 'jotai';
import type { PropsWithChildren } from 'react';
import { Platform } from 'react-native';
import { type Station, StopCondition, TransportType } from '~/@types/graphql';
import { YAMANOTE_LINE_ID } from '~/constants/line';
import { useCurrentStation } from '~/hooks/useCurrentStation';
import { useNearestStation } from '~/hooks/useNearestStation';
import { useNextStation } from '~/hooks/useNextStation';
import { useRefreshStation } from '~/hooks/useRefreshStation';
import { useThreshold } from '~/hooks/useThreshold';
import { type GpsEvent, type GpsResult, gpsComparison } from '~/lib/gpsRust';
import { imuDifference } from '~/lib/imuParity';
import { store } from '~/store';
import { etaAnchorAtom, etaStopsAtom } from '~/store/atoms/etaFallback';
import { selectedLineAtom } from '~/store/atoms/line';
import { locationAtom, resetLocationState } from '~/store/atoms/location';
import notifyState from '~/store/atoms/notify';
import {
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { setI18nConfig, translate } from '~/translation';
import {
  getAccuracyBonus,
  getEffectiveArrivalThreshold,
} from '~/utils/accuracyBonus';
import {
  handleTrackingLocation,
  isNewTrackingLocation,
  resetTrackingLocationDedup,
  setOneShotLocation,
} from '~/utils/handleTrackingLocation';
import sendNotificationAsync from '~/utils/native/ios/sensitiveNotificationMoudle';
import { createStation } from '~/utils/test/factories';
import { GPX_DIR, parseGpx, toLocation } from '~/utils/test/gpxTrack';

jest.mock('~/utils/native/ios/sensitiveNotificationMoudle', () => ({
  __esModule: true,
  default: jest.fn(async () => {}),
}));
beforeAll(setI18nConfig);

// Capture the production comparison calls after the real atom writes and
// committed hook renders. Use the CLI in place of the native transport.
const mockStream: { event: GpsEvent; expected: GpsResult }[] = [];
jest.mock('~/lib/rustComparison', () => ({
  comparisonTotals: () => null,
  nativeComparison: () => (event: GpsEvent, expected: GpsResult) =>
    mockStream.push({ event, expected }),
}));
jest.mock('~/hooks/useCurrentStation', () => ({
  useCurrentStation: jest.fn(),
}));
jest.mock('~/hooks/useNextStation', () => ({ useNextStation: jest.fn() }));
let mockLimit = 3000;
jest.mock('~/lib/remoteConfig', () => ({
  getMaxPermitAccuracy: () => mockLimit,
  isEtaAssistEnabled: () => true,
  getEtaFallbackArrivalConfirmMarginSec: () => 30,
}));

const binary = resolve(
  process.env.CARGO_TARGET_DIR ?? 'rust/imu/target',
  'debug',
  process.platform === 'win32' ? 'trainlcd-imu.exe' : 'trainlcd-imu'
);
function verify() {
  expect(mockStream.length).toBeGreaterThan(2);
  const result = spawnSync(binary, [], {
    input: `${mockStream.map(({ event }) => JSON.stringify(event)).join('\n')}\n`,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  const lines = result.stdout.trimEnd().split('\n');
  expect(lines).toHaveLength(mockStream.length);
  for (const [i, { event, expected }] of mockStream.entries()) {
    const diff = imuDifference(expected, JSON.parse(lines[i]));
    if (diff)
      throw new Error(
        `#${i} ${event.op}: ${diff}\nTS ${JSON.stringify(expected)}\nRust ${lines[i]}`
      );
  }
}

const t = 1_000_000;
const fix = (
  sec: number,
  latitude = 35,
  accuracy: number | null = 30,
  longitude = 139
): LocationObject => ({
  timestamp: t + sec * 1000,
  coords: {
    latitude,
    longitude,
    accuracy,
    altitude: null,
    mslAltitude: null,
    altitudeAccuracy: null,
    speed: null,
    heading: null,
  },
});
const originalOS = Platform.OS;
const platform = (value: string) =>
  Object.defineProperty(Platform, 'OS', { configurable: true, value });
beforeEach(() => {
  mockStream.length = 0;
  mockLimit = 3000;
  resetTrackingLocationDedup();
  resetLocationState();
  store.set(etaAnchorAtom, null);
  store.set(etaStopsAtom, []);
  store.set(stationsAtom, []);
});
afterEach(() => {
  platform(originalOS);
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('duplicate and delayed deliveries, heartbeat probes, one-shot limits and clock rollback', () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(t);
  mockLimit = 1500;
  expect(handleTrackingLocation(fix(0, 35, 1501))).toBe('rejectedByAccuracy');
  setOneShotLocation(fix(0));
  expect(store.get(locationAtom)).toBeNull();
  expect(isNewTrackingLocation(t + 0.25)).toBe(true);
  setOneShotLocation(fix(0.00025, 35, 1600));
  expect(store.get(locationAtom)?.timestamp).toBe(t + 0.25);
  expect(handleTrackingLocation(fix(0.00025), 'task')).toBe(
    'rejectedAsDuplicate'
  );
  handleTrackingLocation(fix(-1), 'foreground-heartbeat');
  handleTrackingLocation(fix(Number.NaN));
  handleTrackingLocation(fix(1, 35, Number.POSITIVE_INFINITY));
  clock.mockReturnValue(t - 4000);
  expect(isNewTrackingLocation(t)).toBe(false);
  clock.mockReturnValue(t - 4001);
  expect(isNewTrackingLocation(t)).toBe(true);
  clock.mockReturnValue(t);
  expect(isNewTrackingLocation(t)).toBe(false);
  clock.mockReturnValue(t - 4001);
  expect(handleTrackingLocation(fix(-5))).toBe('accepted');
  resetLocationState();
  expect(handleTrackingLocation(fix(-5))).toBe('rejectedAsDuplicate');
  resetTrackingLocationDedup();
  handleTrackingLocation(fix(-5));
  verify();
});

describe.each(['ios', 'android'])('%s', (os) => {
  beforeEach(() => {
    platform(os);
  });
  test('raw speed limit, fifth rejection, stale EMA and varying accuracy', () => {
    handleTrackingLocation(fix(0));
    for (let i = 1; i <= 5; i++) {
      expect(handleTrackingLocation(fix(i, 36))).toBe(
        i === 5 ? 'accepted' : 'rejectedBySpeed'
      );
    }
    expect(handleTrackingLocation(fix(35, 37))).toBe('rejectedBySpeed');
    expect(handleTrackingLocation(fix(36, 36.01))).toBe('accepted');
    for (const [i, a] of [
      null,
      0,
      -1,
      Number.NaN,
      49.99,
      50,
      199,
      200,
      250,
      1499,
    ].entries()) {
      handleTrackingLocation(
        fix(37 + i, 36.01 + i * 0.0004, a, 139 + i * 0.0002)
      );
    }
    verify();
  });
  test('coarse repeats, 1500 m boundary and two good fixes after underground travel', () => {
    for (const [sec, offset, accuracy] of [
      [0, 0, 10],
      [1, 0.0007, 1501],
      [1.5, 0.0007, 1501],
      [11, 0.00071, 1501],
      [21, 0.00074, 1501],
      [22, 0, 1500],
      [23, 0.1, 30],
    ])
      handleTrackingLocation(fix(sec, 35 + offset, accuracy));
    for (let i = 24; i <= 33; i++) handleTrackingLocation(fix(i, 35.1));
    for (let i = 34; i <= 40; i++)
      expect(handleTrackingLocation(fix(i, 36))).toBe('rejectedBySpeed');
    expect(handleTrackingLocation(fix(41, 35.10001))).toBe('accepted');
    verify();
  });
  test('ETA rejections advance history but cannot seed recovery', () => {
    handleTrackingLocation(fix(0, 34.9, 1500));
    const stations = Array.from({ length: 5 }, (_, i) =>
      createStation(i + 1, { latitude: 35 + i * 0.01, longitude: 139 })
    );
    store.set(stationsAtom, stations);
    store.set(
      etaStopsAtom,
      stations.map((_, i) => ({
        stationId: i + 1,
        cumulativeMinutes: i * 2,
        departureCumulativeMinutes: i * 2 + 0.5,
      }))
    );
    store.set(etaAnchorAtom, {
      stationId: 1,
      kind: 'DEPARTED',
      observedAtMs: t,
    });
    for (let i = 1; i <= 12; i++)
      expect(handleTrackingLocation(fix(i, 35.04))).toBe('rejectedByEta');
    expect(handleTrackingLocation(fix(13, 35.01, 200))).toBe(
      'rejectedByAccuracy'
    );
    expect(handleTrackingLocation(fix(14, 35.01))).toBe('rejectedBySpeed');
    expect(handleTrackingLocation(fix(15, 35.01001))).toBe('accepted');
    verify();
  });
  test.each([
    ['SampleJY', 1494],
    ['SampleTohokuShinkansen', 2139],
    ['FLinerSeibu', 4487],
  ] as const)('replays %s without interpolating gaps', (name, count) => {
    const track = parseGpx(join(GPX_DIR, `${name}.gpx`));
    expect(track).toHaveLength(count);
    if (name === 'FLinerSeibu') {
      expect(track.every((p) => p.accuracy != null)).toBe(true);
      expect(track.some((p, i) => i > 0 && p.t - track[i - 1].t > 90_000)).toBe(
        true
      );
    }
    const clock = jest.spyOn(Date, 'now');
    for (const p of track) {
      clock.mockReturnValue(p.t);
      handleTrackingLocation(toLocation(p, p.accuracy ?? 30));
    }
    expect(mockStream.filter(({ event }) => event.op === 'fix')).toHaveLength(
      count
    );
    verify();
  });
});

const wrapper = ({ children }: PropsWithChildren) => (
  <Provider store={store}>{children}</Provider>
);
function observe(stations: Station[], current?: Station, next?: Station) {
  store.set(stationsAtom, stations);
  jest.mocked(useCurrentStation).mockReturnValue(current);
  jest.mocked(useNextStation).mockReturnValue(next);
  const hook = renderHook(
    () => ({ nearest: useNearestStation(), base: useThreshold() }),
    { wrapper }
  );
  const result = hook.result.current;
  hook.unmount();
  return result;
}

test.each([TransportType.Rail, TransportType.Bus])(
  '%s: through-service aliases, revisits, pass stops, route replacement and missing coordinates',
  (transportType) => {
    const a = createStation(1, {
      latitude: 35,
      longitude: 139,
      transportType,
      line: { id: 1, transportType },
    });
    const b = createStation(2, {
      latitude: 35,
      longitude: 139,
      groupId: 1,
      transportType,
      line: { id: 2, transportType },
      stopCondition: StopCondition.Not,
    });
    const revisit = { ...a };
    const route = [
      createStation(3, {
        longitude: 139,
        transportType,
        line: { transportType },
      }),
      a,
      b,
      revisit,
    ];
    expect(observe(route, a, b).nearest).toBeUndefined();
    handleTrackingLocation(fix(0));
    expect(observe(route, a, b).nearest).toBe(a);
    expect(observe(route, revisit, b).nearest).toBe(revisit);
    expect(observe(route, undefined, b).nearest).toBe(b);
    expect(observe(route).nearest).toBe(a);
    expect(observe([b, a]).nearest).toBe(b);
    expect(observe([route[0]]).nearest).toBeUndefined();
    expect(observe([]).nearest).toBeUndefined();
    expect(mockStream.filter((row) => row.event.op === 'route')).toHaveLength(
      4
    );
    expect(
      mockStream
        .filter((row) => row.event.op === 'nearest')
        .map((row) => row.expected)
    ).toEqual([
      null,
      { id: 1, routeIndex: 1 },
      { id: 1, routeIndex: 3 },
      { id: 2, routeIndex: 2 },
      { id: 1, routeIndex: 1 },
      { id: 2, routeIndex: 0 },
      null,
      null,
    ]);
    verify();
  }
);

test('preferred stops outside the route never inherit a stale index, including when IDs are missing', () => {
  const a = createStation(1, { latitude: 35, longitude: 139 });
  const other = { ...a };
  const missingId = { ...a, id: null };
  handleTrackingLocation(fix(0));
  expect(observe([other, a], a).nearest).toBe(a);
  expect(observe([other], a).nearest).toBe(a);
  expect(observe([missingId]).nearest).toBe(missingId);
  expect(
    mockStream
      .filter(({ event }) => event.op === 'nearest')
      .map(({ expected }) => expected)
  ).toEqual([
    { id: 1, routeIndex: 1 },
    { id: 1, routeIndex: null },
    { id: null, routeIndex: 0 },
  ]);
  verify();
});

test('bus stops at equal rounded distance prefer the first coordinate, even with the next stop closer', () => {
  const bus = (id: number, latitude: number) =>
    createStation(id, {
      latitude,
      longitude: 139,
      line: { transportType: TransportType.Bus },
    });
  const a = bus(1, 35.000003);
  const b = bus(2, 35);
  handleTrackingLocation(fix(0));
  expect(observe([a, b], undefined, b).nearest).toBe(a);
  expect(observe([a, b], b, a).nearest).toBe(a);
  verify();
});

test('ellipsoidal radii, missing and coincident endpoints, accuracy bonus and target speed', () => {
  const station = (latitude: number, longitude = 139) =>
    createStation(1, { latitude, longitude });
  for (const [a, b] of [
    [station(35), station(35)],
    [station(35), station(35.0001)],
    [station(35), station(35.004, 139.003)],
    [station(35), station(35.02)],
    [station(35), station(36)],
    [station(0, 0), station(0, 0.005)],
    [station(0, 0), station(0, 180)],
    [station(35), createStation(2)],
  ]) {
    const { base } = observe([a, b], a, b);
    if (base.arrivedThreshold == null) throw new Error('Missing GPS radii');
    for (const accuracy of [null, Number.NaN, 0, 30, 74.99, 75, 300, 500]) {
      for (const speed of [null, 8.99, 9, Number.POSITIVE_INFINITY]) {
        gpsComparison()?.effective(base, accuracy, speed, {
          arrivedThreshold: getEffectiveArrivalThreshold(
            base.arrivedThreshold,
            accuracy,
            speed
          ),
          approachingThreshold:
            base.approachingThreshold + getAccuracyBonus(accuracy),
        });
      }
    }
  }
  expect(mockStream.filter((row) => row.event.op === 'threshold')).toHaveLength(
    8
  );
  verify();
});

test('nearest uses the smoothed result across rejections and does not adopt simulation writes', () => {
  const stop = (id: number, latitude: number) =>
    createStation(id, { latitude, longitude: 139 });
  const smoothed = stop(1, 35.00024);
  const raw = stop(2, 35.0008);
  const route = [smoothed, raw];
  handleTrackingLocation(fix(0));
  handleTrackingLocation(fix(1, 35.0008, 250));
  expect(observe(route).nearest).toBe(smoothed);
  expect(handleTrackingLocation(fix(2, 36))).toBe('rejectedBySpeed');
  expect(observe([...route]).nearest).toBe(smoothed);
  store.set(locationAtom, fix(2, 35.0008));
  expect(observe(route).nearest).toBe(raw);
  expect(handleTrackingLocation(fix(3, 35.0008, 250))).toBe('accepted');
  expect(observe(route).nearest).toBe(smoothed);
  expect(
    mockStream.flatMap(({ event }) =>
      event.op === 'nearest' ? [event.position] : []
    )
  ).toEqual([
    'filtered',
    'filtered',
    { external: { latitude: 35.0008, longitude: 139 } },
    'filtered',
  ]);
  verify();
});

test('100 m/s is accepted, faster fixes are rejected and a gap of exactly 30 seconds snaps', () => {
  const degrees = (metres: number) => ((metres / 6378137) * 180) / Math.PI;
  const at = (sec: number, metres: number) => fix(sec, 0, 250, degrees(metres));
  expect(handleTrackingLocation(at(0, 0))).toBe('accepted');
  for (let i = 1; i <= 4; i++)
    expect(handleTrackingLocation(at(i, 100 * i))).toBe('accepted');
  expect(handleTrackingLocation(at(5, 501))).toBe('rejectedBySpeed');
  expect(handleTrackingLocation(at(34, 900))).toBe('accepted');
  expect(store.get(locationAtom)?.coords.longitude).toBe(degrees(900));
  verify();
});

test('iOS resyncs after a one-shot with infinite accuracy and ignores a missing timestamp', () => {
  platform('ios');
  expect(handleTrackingLocation(fix(0, 35, 3001))).toBe('rejectedByAccuracy');
  setOneShotLocation(fix(1, 35, Number.POSITIVE_INFINITY));
  expect(store.get(locationAtom)?.timestamp).toBe(t + 1000);
  setOneShotLocation(fix(Number.NaN));
  expect(handleTrackingLocation(fix(2, 35.1, 10))).toBe('accepted');
  verify();
});

test('each platform retains its own speed reference and rejection count', () => {
  for (let i = 0; i < 5; i++) {
    platform('ios');
    handleTrackingLocation(fix(i * 2, i === 0 ? 35 : 36));
    platform('android');
    handleTrackingLocation(fix(i * 2 + 1, i === 0 ? 36 : 37));
  }
  platform('ios');
  expect(handleTrackingLocation(fix(10, 36))).toBe('accepted');
  platform('android');
  expect(handleTrackingLocation(fix(11, 37))).toBe('accepted');
  verify();
});

test('guidance crosses the loop seam once despite task and watch delivering the same stop', () => {
  jest
    .mocked(useCurrentStation)
    .mockImplementation(
      jest.requireActual<typeof import('~/hooks/useCurrentStation')>(
        '~/hooks/useCurrentStation'
      ).useCurrentStation
    );
  jest
    .mocked(useNextStation)
    .mockImplementation(
      jest.requireActual<typeof import('~/hooks/useNextStation')>(
        '~/hooks/useNextStation'
      ).useNextStation
    );
  const route = [1, 2, 3].map((id) =>
    createStation(id, {
      latitude: 35 + id / 100,
      longitude: 139,
      line: { id: YAMANOTE_LINE_ID, transportType: TransportType.Rail },
    })
  );
  const [origin, bound, target] = route;
  store.set(stationsAtom, route);
  store.set(stationAtom, origin);
  store.set(selectedLineAtom, origin.line ?? null);
  store.set(selectedBoundAtom, bound);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(notifyState, {
    targetStationIds: [3],
    wrongDirectionNotifyEnabled: false,
  });
  const hook = renderHook(
    () => {
      useRefreshStation();
      return useNextStation(false);
    },
    { wrapper }
  );
  expect(hook.result.current).toBe(target);
  const clock = jest.spyOn(Date, 'now').mockReturnValue(t);
  act(() => {
    handleTrackingLocation(fix(0, 35.01));
  });
  clock.mockReturnValue(t + 30000);
  act(() => {
    expect(handleTrackingLocation(fix(30, 35.03), 'watch')).toBe('accepted');
  });
  act(() => {
    expect(handleTrackingLocation(fix(30, 35.03), 'task')).toBe(
      'rejectedAsDuplicate'
    );
  });
  expect(store.get(stationAtom)?.id).toBe(target.id);
  const arrivals = jest
    .mocked(sendNotificationAsync)
    .mock.calls.filter(
      ([message]) =>
        message.body ===
        translate('notificationArrived', { station: 'Station3' })
    );
  expect(arrivals).toHaveLength(1);
  expect(mockStream.some(({ event }) => event.op === 'effective')).toBe(true);
  expect(
    mockStream.some(
      ({ event, expected }) =>
        event.op === 'nearest' &&
        expected &&
        typeof expected === 'object' &&
        'routeIndex' in expected &&
        expected.routeIndex === 2
    )
  ).toBe(true);
  hook.unmount();
  verify();
});
