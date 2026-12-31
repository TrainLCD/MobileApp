import type { LocationObject } from 'expo-location';
import { createStore } from 'jotai';
import { type Station, StopCondition, TransportType } from '~/@types/graphql';
import { getTimetableService } from '~/utils/isPass';
import {
  applyImuArrivalAtom,
  applyImuArrivalWithReasonAtom,
  fixConfirmsEarlyStop,
  holdingImuArrivalAtom,
  holdingImuProgressAtom,
} from './imuArrival';
import { locationAtom } from './location';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import { autoModeEnabledAtom, stationForHeaderAtom } from './navigation';
import {
  arrivedAtom,
  clearImuDepartureAtom,
  observedStationAtom,
  observeStationVisitAtom,
  rideKeyAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationObservationTimeAtom,
  stationsAtom,
} from './station';

const setup = () => {
  const store = createStore();
  const origin = { id: 1 } as Station;
  const target = { id: 2 } as Station;
  const ctx = {
    origin,
    target,
    bound: target,
    direction: 'INBOUND' as const,
    stations: [origin, target],
  };
  store.set(stationAtom, origin);
  store.set(stationsAtom, ctx.stations);
  store.set(selectedBoundAtom, target);
  store.set(selectedDirectionAtom, ctx.direction);
  store.set(arrivedAtom, false);
  return { store, ctx };
};

it.each<[number, number, number, boolean]>([
  [12, 0, 0.01, true],
  [2000, 0, 0.01, false],
  [12, 10001, 0.01, false],
  [12, -1, 0.01, false],
  [12, 0, 0.001, false],
])(
  'checks accuracy %s, age %s and adjacent platform offset %s before accepting an early stop',
  (accuracy, age, adjacentOffset, expected) => {
    const { ctx } = setup();
    const now = Date.now();
    Object.assign(ctx.target, { latitude: 35, longitude: 139 });
    Object.assign(ctx.origin, {
      latitude: 35 + adjacentOffset,
      longitude: 139,
    });
    const fix = {
      timestamp: now - age,
      coords: { latitude: 35, longitude: 139, accuracy },
    } as LocationObject;
    expect(fixConfirmsEarlyStop(fix, ctx, now - 20000, now)).toBe(expected);
    expect(fixConfirmsEarlyStop(fix, ctx, fix.timestamp, now)).toBe(false);
  }
);

it('advances to the stop once and releases the stale-fix guard on the next fix', () => {
  const { store, ctx } = setup();
  store.set(locationAtom, { timestamp: Date.now() - 11000 } as LocationObject);
  store.set(applyImuArrivalAtom, ctx);
  expect(store.get(arrivedAtom)).toBe(true);
  expect(store.get(stationForHeaderAtom)).toBe(ctx.target);
  expect(store.get(holdingImuArrivalAtom)).toBe(true);
  store.set(locationAtom, { timestamp: Date.now() - 5000 } as LocationObject);
  expect(store.get(holdingImuArrivalAtom)).toBe(true);
  store.set(locationAtom, { timestamp: Date.now() + 1 } as LocationObject);
  expect(store.get(holdingImuArrivalAtom)).toBe(false);
});

it.each([
  ['fresh fix', 'fresh-location'],
  ['moving with fresh fix', 'moving'],
  ['manual correction', 'manual-correction'],
  ['direction changed', 'route-changed'],
  ['simulation', 'auto-mode'],
])('discards the candidate for %s', (reason, expected) => {
  const { store, ctx } = setup();
  if (reason === 'fresh fix')
    store.set(locationAtom, { timestamp: Date.now() } as LocationObject);
  if (reason === 'moving with fresh fix')
    store.set(locationAtom, {
      timestamp: Date.now(),
      coords: { speed: 10 },
    } as LocationObject);
  if (reason === 'manual correction')
    store.set(manualStationCorrectionAtom, {
      location: null,
      station: ctx.origin,
      stations: ctx.stations,
    });
  if (reason === 'direction changed')
    store.set(selectedDirectionAtom, 'OUTBOUND');
  if (reason === 'simulation') store.set(autoModeEnabledAtom, true);
  expect(store.set(applyImuArrivalWithReasonAtom, ctx)).toMatchObject({
    holdReason: expected,
    fixSpeedMps: reason === 'moving with fresh fix' ? 10 : null,
  });
  expect(store.set(applyImuArrivalAtom, ctx)).toBe(false);
  expect(store.get(stationAtom)).toBe(ctx.origin);
  expect(store.get(arrivedAtom)).toBe(false);
});

it.each([
  ['departure before correction', -1, 36, 60],
  ['simultaneous departure', 0, 36, 60],
  ['early stop', 1, 35.999, 60],
  ['no elapsed time', 1, undefined, 60],
  ['no timetable', 1, 36, null],
] as const)(
  'keeps the manual selection without a qualifying new run (%s)',
  (_, delay, elapsed, etaSeconds) => {
    const { store, ctx } = setup();
    const line = { transportType: TransportType.Rail };
    Object.assign(ctx.origin, { line });
    Object.assign(ctx.target, { line });
    const timestamp = Date.now() - 40000;
    store.set(manualStationCorrectionAtom, {
      station: ctx.origin,
      stations: ctx.stations,
      location: null,
      guidance: { timestamp, bound: ctx.bound, direction: ctx.direction },
    });
    store.set(arrivedAtom, true);
    expect(
      store.set(showImuDepartureAtom, {
        ...ctx,
        etaDeparture: { observedAtMs: timestamp + delay, clockMs: 0 },
        leg: {
          fromId: 1,
          toId: 2,
          distanceM: 500,
          etaSeconds,
          missingPairs: [],
        },
      })
    ).toBe(true);
    const context = { ...ctx, rideKey: store.get(rideKeyAtom) };
    expect(
      store.set(applyImuArrivalWithReasonAtom, context, elapsed).holdReason
    ).toBe('manual-correction');
    expect(store.get(stationAtom)).toBe(ctx.origin);
  }
);

it('captures the exact sample age, accuracy and effective speed at the hold boundary', () => {
  const { store, ctx } = setup();
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  try {
    store.set(locationAtom, {
      timestamp: now - 10000,
      coords: { speed: 0, accuracy: 9 },
    } as LocationObject);
    expect(store.set(applyImuArrivalWithReasonAtom, ctx)).toEqual({
      holdReason: 'fresh-location',
      fixAgeMs: 10000,
      fixAccuracy: 9,
      fixSpeedMps: 0,
    });
    expect(store.get(arrivedAtom)).toBe(false);
    clock.mockReturnValue(now + 1);
    expect(store.set(applyImuArrivalWithReasonAtom, ctx)).toEqual({
      holdReason: null,
      fixAgeMs: 10001,
      fixAccuracy: 9,
      fixSpeedMps: null,
    });
    expect(store.get(arrivedAtom)).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

it('retains departure and arrival while fresh fixes cover both stops', () => {
  const { store, ctx } = setup();
  Object.assign(ctx.origin, {
    latitude: 35,
    longitude: 139,
    line: { transportType: TransportType.Rail },
  });
  Object.assign(ctx.target, {
    latitude: 35.013,
    longitude: 139,
    line: { transportType: TransportType.Rail },
  });
  const fix = {
    timestamp: Date.now(),
    coords: { latitude: 35.002, longitude: 139, accuracy: 2417 },
  } as LocationObject;
  store.set(locationAtom, fix);
  store.set(arrivedAtom, true);
  expect(
    store.set(showImuDepartureAtom, {
      ...ctx,
      leg: {
        fromId: 1,
        toId: 2,
        distanceM: 1437,
        etaSeconds: 123,
        missingPairs: [],
      },
    })
  ).toBe(true);
  expect(store.get(holdingImuProgressAtom)).toBe(true);
  expect(store.set(applyImuArrivalAtom, ctx)).toBe(true);
  store.set(locationAtom, { ...fix, timestamp: fix.timestamp + 10000 });
  expect(store.get(holdingImuProgressAtom)).toBe(true);
  expect(store.get(stationForHeaderAtom)).toBe(ctx.target);
  store.set(locationAtom, {
    ...fix,
    coords: { ...fix.coords, accuracy: 30 },
    timestamp: fix.timestamp + 20000,
  });
  expect(store.get(holdingImuProgressAtom)).toBe(false);
});

it('releases the previous arrival permanently when the next departure is confirmed', () => {
  const { store, ctx } = setup();
  const line = { transportType: TransportType.Rail };
  Object.assign(ctx.origin, { latitude: 35, longitude: 139, line });
  Object.assign(ctx.target, { latitude: 35.01, longitude: 139, line });
  const third = { ...ctx.target, id: 3, latitude: 35.1 };
  ctx.stations.push(third);
  ctx.bound = third;
  store.set(selectedBoundAtom, third);
  const fix = {
    timestamp: Date.now(),
    coords: { latitude: 35.005, longitude: 139, accuracy: 1000 },
  } as LocationObject;
  store.set(locationAtom, fix);
  expect(store.set(applyImuArrivalAtom, ctx)).toBe(true);
  expect(store.get(holdingImuProgressAtom)).toBe(true);
  const leg = {
    fromId: 2,
    toId: 3,
    distanceM: 10000,
    etaSeconds: 600,
    missingPairs: [],
  };
  expect(store.set(showImuDepartureAtom, { ...ctx, leg })).toBe(true);
  expect(store.get(holdingImuProgressAtom)).toBe(false);
  store.set(clearImuDepartureAtom, leg);
  expect(store.get(holdingImuProgressAtom)).toBe(false);
});

describe('recovery from coarse fixes during an ETA leg', () => {
  const location = (
    latitude: number,
    accuracy: number | null,
    timestamp: number
  ) =>
    ({
      timestamp,
      coords: { latitude, longitude: 139, accuracy },
    }) as LocationObject;
  const depart = (
    withEta: boolean,
    visits = [1, 2, 3],
    followingMinutes: number | null = 2
  ) => {
    const { store, ctx } = setup();
    const line = { transportType: TransportType.Rail };
    Object.assign(ctx.origin, { latitude: 35, longitude: 139, line });
    Object.assign(ctx.target, { latitude: 35.02, longitude: 139, line });
    const later = { ...ctx.target, id: 3, groupId: 3, latitude: 35.04 };
    ctx.stations.push(later);
    ctx.bound = later;
    store.set(selectedBoundAtom, later);
    const stops = visits.map((id, index) => ({
      cumulativeMinutes:
        Math.abs(id) === 3 || Math.abs(id) === 30 ? followingMinutes : index,
      stationId: Math.abs(id),
      stationGroupId: Math.abs(id) === 30 ? 3 : Math.abs(id),
      stopsHere: id > 0,
    }));
    const etaRoute = {
      stops,
      targetIndex: visits.indexOf(2),
      service: getTimetableService(stops, ctx.stations, true),
    };
    store.set(arrivedAtom, true);
    const context = { ...ctx, etaRoute };
    const now = Date.now();
    store.set(showImuDepartureAtom, {
      ...context,
      etaDeparture: withEta ? { observedAtMs: now, clockMs: 0 } : undefined,
      leg: {
        fromId: 1,
        toId: 2,
        etaSeconds: 60,
        distanceM: 2200,
        missingPairs: [],
      },
    });
    return { store, context, now };
  };

  it.each([
    { distanceM: 800, ageMs: 7574, applies: true },
    { distanceM: 500, ageMs: 7574, applies: true },
    { distanceM: 800, ageMs: 10_001, applies: true },
  ])(
    'keeps sensor arrival available after a precise fix followed by coarse GPS ($distanceM m, $ageMs ms)',
    ({ distanceM, ageMs, applies }) => {
      jest.useFakeTimers();
      try {
        const { store, context, now } = depart(true);
        store.set(locationAtom, location(35.01, 24, now + 60_000));
        jest.setSystemTime(now + 107_446);
        store.set(
          locationAtom,
          location(35.02 - distanceM / 111_000, 233.688, Date.now() - ageMs)
        );
        expect(store.get(holdingImuProgressAtom)).toBe(true);
        expect(store.set(applyImuArrivalAtom, context)).toBe(applies);
        expect(store.get(stationAtom)).toBe(
          applies ? context.target : context.origin
        );
      } finally {
        jest.useRealTimers();
      }
    }
  );

  it('releases an overdue leg on a newer fix identifying a later scheduled stop', () => {
    const { store, now } = depart(true);
    for (const [lat, elapsed, held] of [
      [35.04, 59999, true],
      [35, 60001, true],
      [35.04, 60001, false],
    ] as const) {
      store.set(locationAtom, location(lat, 366, now + elapsed));
      expect(store.get(holdingImuProgressAtom)).toBe(held);
    }
  });

  it.each([
    { visits: [1, 2, -3], held: true },
    { visits: [1, 2, 3, 4, 30], held: true },
    { visits: [1, -30, 2, 3], held: true },
    { visits: [1, 2, 30, 3], held: false },
  ])(
    'requires one later scheduled visit to release a coarse fix ($visits)',
    ({ visits, held }) => {
      const { store, now } = depart(true, visits);
      for (const [accuracy, elapsedMs] of [
        [366, 60_000],
        [2400, 180_000],
      ]) {
        store.set(locationAtom, location(35.04, accuracy, now + elapsedMs));
        expect(store.get(holdingImuProgressAtom)).toBe(held);
      }
    }
  );

  it.each([null, Number.NaN, Number.POSITIVE_INFINITY, 1, 0])(
    'holds overlapping fixes if the following arrival time is unavailable or invalid (%s)',
    (minutes) => {
      const { store, now } = depart(true, [1, 2, 3], minutes);
      store.set(locationAtom, location(35.04, 2400, now + 180_000));
      expect(store.get(holdingImuProgressAtom)).toBe(true);
      store.set(locationAtom, location(35.04, 366, now + 180_000));
      expect(store.get(holdingImuProgressAtom)).toBe(false);
    }
  );

  it('holds a fix that would skip a separate return to the target station', () => {
    const { store, now } = depart(true, [1, 2, -4, 2, 3], 5);
    store.set(locationAtom, location(35.04, 2400, now + 300_000));
    expect(store.get(holdingImuProgressAtom)).toBe(true);
  });

  it('only resolves overlapping fixes for the immediate scheduled successor of an overdue target', () => {
    const { store, now } = depart(true, [1, 2, 4, 3]);
    store.set(locationAtom, location(35.04, 2400, now + 300_000));
    expect(store.get(holdingImuProgressAtom)).toBe(true);
    // A fix identifying only the later stop can still recover multiple missed stops.
    store.set(locationAtom, location(35.04, 366, now + 300_000));
    expect(store.get(holdingImuProgressAtom)).toBe(false);
  });

  it('holds an overlapping fix after a confirmed arrival until there is a new departure', () => {
    const { store, context, now } = depart(true);
    expect(store.set(applyImuArrivalAtom, context)).toBe(true);
    store.set(locationAtom, location(35.04, 2400, now + 60_000));
    expect(store.get(holdingImuArrivalAtom)).toBe(true);
  });

  it('keeps an IMU arrival across an equivalent refetch but releases it on a new direction', () => {
    const { store, context, now } = depart(true);
    expect(store.set(applyImuArrivalAtom, context)).toBe(true);
    store.set(locationAtom, location(35.04, 2400, now + 60_000));
    const refreshed = context.stations.map((station) => ({ ...station }));
    store.set(stationsAtom, refreshed);
    store.set(stationAtom, refreshed[1]);
    store.set(selectedBoundAtom, refreshed[2]);
    expect(store.get(holdingImuArrivalAtom)).toBe(true);
    store.set(selectedDirectionAtom, 'OUTBOUND');
    expect(store.get(holdingImuArrivalAtom)).toBe(false);
  });

  it.each([
    { withEta: true, lat: 35, accuracy: 366, held: true },
    { withEta: true, lat: 35.02, accuracy: null, held: true },
    { withEta: true, lat: 35.02, accuracy: 366, held: false },
    { withEta: true, lat: 35.04, accuracy: 366, held: false },
    { withEta: false, lat: 35, accuracy: 366, held: false },
  ])(
    'checks the new fix after an IMU arrival (ETA=$withEta, lat=$lat, accuracy=$accuracy)',
    ({ withEta, lat, accuracy, held }) => {
      const { store, context, now } = depart(withEta);
      expect(store.set(applyImuArrivalAtom, context)).toBe(true);
      store.set(locationAtom, location(lat, accuracy, now + 1000));
      expect(store.get(holdingImuArrivalAtom)).toBe(held);
    }
  );
});

it('金曜のIMU到着後、土曜にセンサーが再起動しても平日停車駅から発車できる', () => {
  const arrival = new Date(2026, 11, 4, 23, 59, 59).getTime();
  jest.useFakeTimers().setSystemTime(arrival);
  try {
    const { store, ctx } = setup();
    ctx.target.stopCondition = StopCondition.Weekday;
    expect(store.set(applyImuArrivalAtom, ctx)).toBe(true);
    jest.setSystemTime(arrival + 2000);
    const service = getTimetableService(
      ctx.stations.map((s) => ({
        stationId: s.id,
        stationGroupId: s.groupId,
        stopsHere: true,
      })),
      ctx.stations,
      true
    );
    expect(service.observedOriginIndex(ctx.target)).toBeNull();
    expect(
      service.observedOriginIndex(
        ctx.target,
        store.get(stationObservationTimeAtom)
      )
    ).toBe(1);
    store.set(observeStationVisitAtom, ctx.target, Date.now(), 'gps');
    expect(store.get(stationObservationTimeAtom)).toBe(arrival);
    expect(store.get(observedStationAtom)?.stopCondition).toBe(
      StopCondition.All
    );
  } finally {
    jest.useRealTimers();
  }
});

describe('underground platform fix releasing fresh-location hold', () => {
  it.each([
    {
      label: '75 m accuracy at the lower bound',
      accuracy: 75,
      offsetLat: 0.001,
      expectedHold: null,
    },
    {
      label: '199 m accuracy below the upper bound',
      accuracy: 199,
      offsetLat: 0.001,
      expectedHold: null,
    },
    {
      label: 'underground 120 m accuracy fix 150 m from target',
      accuracy: 120,
      offsetLat: 0.00135, // ~150 m
      expectedHold: null,
    },
    {
      label: 'high-accuracy 30 m fix remains delegated to GPS',
      accuracy: 30,
      offsetLat: 0.00135,
      expectedHold: 'fresh-location',
    },
    {
      label: 'center fix within 75 m remains delegated to GPS',
      accuracy: 120,
      offsetLat: 0.0002, // ~22 m
      expectedHold: 'fresh-location',
    },
    {
      label: 'distant fix outside 75 m + accuracy stays held',
      accuracy: 120,
      offsetLat: 0.0025, // ~278 m > 195 m
      expectedHold: 'fresh-location',
    },
    {
      label: 'nearby station within ambiguity margin stays held',
      accuracy: 120,
      offsetLat: 0.00135,
      nearbyStationOffsetLat: 0.0009, // ~250 m from fix (< 200 + 120 + bonus)
      expectedHold: 'fresh-location',
    },
  ])(
    '$label -> $expectedHold',
    ({ accuracy, offsetLat, nearbyStationOffsetLat, expectedHold }) => {
      const { store, ctx } = setup();
      const line = { transportType: TransportType.Rail };
      Object.assign(ctx.origin, { latitude: 35.0, longitude: 139, line });
      Object.assign(ctx.target, { latitude: 35.02, longitude: 139, line });
      if (nearbyStationOffsetLat != null) {
        const nearby = {
          id: 3,
          latitude: 35.02 + nearbyStationOffsetLat,
          longitude: 139,
          line,
        } as Station;
        ctx.stations = [...ctx.stations, nearby];
        store.set(stationsAtom, ctx.stations);
      }
      store.set(arrivedAtom, true);
      const departedAt = Date.now() - 5000;
      expect(
        store.set(showImuDepartureAtom, {
          ...ctx,
          etaDeparture: { observedAtMs: departedAt, clockMs: 0 },
          leg: {
            fromId: 1,
            toId: 2,
            distanceM: null,
            etaSeconds: 120,
            missingPairs: [],
          },
        })
      ).toBe(true);
      store.set(locationAtom, {
        timestamp: departedAt + 4000,
        coords: {
          latitude: 35.02 - offsetLat,
          longitude: 139,
          accuracy,
          speed: null,
        },
      } as LocationObject);
      const decision = store.set(applyImuArrivalWithReasonAtom, ctx, 90);
      expect(decision.holdReason).toBe(expectedHold);
      expect(store.get(stationAtom)).toBe(
        expectedHold === null ? ctx.target : ctx.origin
      );
    }
  );
});

it('releases a coarse fix covering only the target stop even when stations includes an earlier visit alias of the same stop', () => {
  const { store, ctx } = setup();
  const line = { id: 99301, transportType: TransportType.Rail };
  // Mimic Toei Oedo Line Tochomae: earlier visit id=9930100 and second visit id=9930101 share groupId=9930100.
  const firstVisit = {
    ...ctx.target,
    id: 9930100,
    groupId: 9930100,
    name: '都庁前',
    latitude: 35.6905,
    longitude: 139.6928,
    line,
  } as Station;
  Object.assign(ctx.origin, {
    id: 9930128,
    groupId: 9930128,
    name: '新宿',
    latitude: 35.6889,
    longitude: 139.6989,
    line,
  });
  Object.assign(ctx.target, {
    id: 9930101,
    groupId: 9930100,
    name: '都庁前',
    latitude: 35.6905,
    longitude: 139.6928,
    line,
  });
  ctx.stations = [firstVisit, ctx.origin, ctx.target];
  store.set(stationsAtom, ctx.stations);
  store.set(stationAtom, ctx.origin);
  store.set(selectedBoundAtom, ctx.target);
  store.set(arrivedAtom, true);
  const stops = [
    {
      cumulativeMinutes: 0,
      stationId: 9930100,
      stationGroupId: 9930100,
      stopsHere: true,
    },
    {
      cumulativeMinutes: 30,
      stationId: 9930128,
      stationGroupId: 9930128,
      stopsHere: true,
    },
    {
      cumulativeMinutes: 32,
      stationId: 9930101,
      stationGroupId: 9930100,
      stopsHere: true,
    },
  ];
  const etaRoute = {
    stops,
    targetIndex: 2,
    service: getTimetableService(stops, ctx.stations, true),
  };
  const departedAt = Date.now();
  store.set(showImuDepartureAtom, {
    ...ctx,
    etaRoute,
    etaDeparture: { observedAtMs: departedAt, clockMs: 0 },
    leg: {
      fromId: 9930128,
      toId: 9930101,
      etaSeconds: 120,
      distanceM: 800,
      missingPairs: [],
    },
  });
  // Coarse fix covering Tochomae (both 9930100 and 9930101) but not Shinjuku (~570 m away).
  store.set(locationAtom, {
    timestamp: departedAt + 90_000,
    coords: { latitude: 35.6905, longitude: 139.6928, accuracy: 300 },
  } as LocationObject);
  expect(store.get(holdingImuProgressAtom)).toBe(false);
});
