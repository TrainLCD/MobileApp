import { act, renderHook } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { applyImuArrivalAtom } from '~/store/atoms/imuArrival';
import { selectedLineAtom } from '~/store/atoms/line';
import { locationAtom } from '~/store/atoms/location';
import {
  enabledLanguagesAtom,
  headerStateAtom,
  stationForHeaderAtom,
} from '~/store/atoms/navigation';
import {
  approachingAtom,
  arrivedAtom,
  currentStationVisitAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { createStation } from '~/utils/test/factories';
import { useCurrentStation } from './useCurrentStation';
import { useDisplayNextStation } from './useDisplayNextStation';
import { useHeaderStationText } from './useHeaderStationText';
import { useManualCurrentStation } from './useManualCurrentStation';
import { useRefreshStation } from './useRefreshStation';
import { useTransitionHeaderState } from './useTransitionHeaderState';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function setup(
  source: 'gps' | 'imu',
  loop = false,
  direction: 'INBOUND' | 'OUTBOUND' = 'INBOUND'
) {
  const store = createStore();
  const [a, b, c] = [1, 2, 3].map((id) =>
    createStation(id, {
      name: String(id),
      nameKatakana: String(id),
      latitude: id / 50,
      longitude: 0,
      line: { id: loop ? 11302 : 1, transportType: TransportType.Rail },
    })
  );
  const stations = loop && direction === 'INBOUND' ? [b, a, c] : [a, b, c];
  if (!loop && direction === 'OUTBOUND') stations.reverse();
  store.set(stationsAtom, stations);
  store.set(selectedLineAtom, a.line ?? null);
  store.set(stationAtom, a);
  store.set(selectedBoundAtom, c);
  store.set(selectedDirectionAtom, direction);
  store.set(enabledLanguagesAtom, ['JA']);
  const { result } = renderHook(
    () => {
      useRefreshStation();
      useTransitionHeaderState();
      const currentStation = useCurrentStation();
      const nextStation = useDisplayNextStation();
      const text = useHeaderStationText({
        currentStation,
        nextStation,
        headerLangState: 'JA',
      });
      return { text, nextStation, ...useManualCurrentStation() };
    },
    { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> }
  );
  const tick = (ms: number) => act(() => jest.advanceTimersByTime(ms));
  const fix = (
    latitude: number,
    speed: number | null,
    timestamp = Date.now(),
    accuracy = 8
  ) =>
    act(() =>
      store.set(locationAtom, {
        timestamp,
        coords: {
          latitude,
          longitude: 0,
          speed,
          accuracy,
          altitude: null,
          mslAltitude: null,
          altitudeAccuracy: null,
          heading: null,
        },
      })
    );
  const header = (phase: string, station: typeof b) => {
    expect(store.get(headerStateAtom).split('_')[0]).toBe(phase);
    expect(result.current.text).toBe(station.name);
  };
  fix(0.02, 0);
  tick(16000);
  fix(0.028, 10);
  tick(3000);
  header('NEXT', b);
  fix(0.036, 10);
  tick(3000);
  header('ARRIVING', b);
  tick(11000);
  if (source === 'gps') fix(0.04, 0);
  else
    act(() => {
      expect(
        store.set(applyImuArrivalAtom, {
          origin: a,
          target: b,
          stations,
          direction,
          bound: c,
        })
      ).toBe(true);
    });
  header('CURRENT', b);
  const arrival = Date.now();
  return {
    store,
    stations,
    direction,
    a,
    b,
    c,
    fix,
    tick,
    header,
    result,
    arrival,
  };
}

it('retains an IMU arrival on the first stationary fix outside the radius, then shows the next stop on motion', () => {
  const { b, c, fix, tick, header } = setup('imu');
  tick(16000);
  fix(0.04187, 0);
  tick(3000);
  header('CURRENT', b);
  fix(0.048, 10);
  tick(3000);
  header('NEXT', c);
});

it('keeps an IMU arrival through overlapping speedless jitter during the 15 s grace period, but departs immediately on motion or distant fixes', () => {
  const { b, c, fix, tick, header } = setup('imu');
  tick(3000);
  // Two slightly receding speedless fixes outside the ~200 m radius but overlapping with 25 m accuracy.
  fix(0.04197, null, Date.now(), 25);
  tick(3000);
  header('CURRENT', b);
  fix(0.042, null, Date.now(), 25);
  tick(3000);
  header('CURRENT', b);
  // Motion speed still triggers departure even within the 15 s grace period.
  fix(0.04202, 10, Date.now(), 25);
  tick(3000);
  header('NEXT', c);
});

it('departs immediately on a distant speedless fix even within the IMU grace period', () => {
  const { c, fix, tick, header } = setup('imu');
  tick(3000);
  fix(0.048, null, Date.now(), 8);
  tick(3000);
  header('NEXT', c);
});

it.each([null, -1] as const)(
  'retains an IMU arrival on the first speedless (%s) fix overlapping the radius and departs on a receding second fix',
  (speed) => {
    const { b, c, fix, tick, header } = setup('imu');
    tick(16000);
    // ~208 m from b with 8 m accuracy overlaps the 200 m radius + accuracy.
    fix(0.04187, speed, Date.now(), 8);
    tick(3000);
    header('CURRENT', b);
    // A second speedless fix receding further confirms departure.
    fix(0.0419, speed, Date.now(), 8);
    tick(3000);
    header('NEXT', c);
  }
);

it('departs immediately on a distant speedless fix that does not overlap the IMU arrival radius', () => {
  const { c, fix, tick, header } = setup('imu');
  tick(16000);
  fix(0.048, null, Date.now(), 8);
  tick(3000);
  header('NEXT', c);
});

it('does not compare the first speedless fix of a new IMU arrival against a previous visit outsideFix', () => {
  const { store, stations, direction, b, c, fix, tick, header } = setup('imu');
  tick(16000);
  // Record a speedless outsideFix at station b (~204 m away, within 200 + 8 m).
  fix(0.04183, null, Date.now(), 8);
  tick(1000);
  header('CURRENT', b);
  // Advance directly to station c via IMU arrival while holdingProgress skips clearing outsideFix.
  tick(11000);
  act(() => {
    expect(
      store.set(applyImuArrivalAtom, {
        origin: b,
        target: c,
        stations,
        direction,
        bound: c,
      })
    ).toBe(true);
  });
  header('CURRENT', c);
  // Advance past the 15 s IMU grace period so departure uses the two-fix outsideFix check.
  tick(16000);
  // First speedless fix at station c is farther (~207 m) than b's saved distance (~204 m),
  // but must be treated as the first outside fix for c and keep arrived=true.
  fix(0.06186, null, Date.now(), 8);
  tick(1000);
  expect(store.get(arrivedAtom)).toBe(true);
  header('CURRENT', c);
  // A second speedless fix receding farther from c confirms departure.
  fix(0.06189, null, Date.now(), 8);
  tick(1000);
  expect(store.get(arrivedAtom)).toBe(false);
});

it.each(['imu', 'gps'] as const)(
  'keeps the confirmed %s visit through one backward fix and then advances normally',
  (source) => {
    const { store, b, c, fix, tick, header, result } = setup(source);
    tick(16000);
    fix(0.0395, 15);
    tick(3000);
    header('CURRENT', b);
    fix(0.02, 0);
    tick(3000);
    header('CURRENT', b);
    expect(store.get(stationAtom)).toBe(b);
    expect(store.get(stationForHeaderAtom)).toBe(b);
    expect(store.get(approachingAtom)).toBe(false);
    expect(store.get(arrivedAtom)).toBe(true);
    expect(result.current.nextStation?.id).toBe(c.id);
    tick(16000);
    fix(0.048, 10);
    tick(3000);
    header('NEXT', c);
    fix(0.056, 8);
    tick(3000);
    header('ARRIVING', c);
    fix(0.06, 0);
    header('CURRENT', c);
  }
);

it.each(['imu', 'gps'] as const)(
  'requires two distinct fixes to correct the %s visit, then permits a new visit',
  (source) => {
    const { store, a, b, fix, tick, header, result } = setup(source);
    tick(17000);
    const first = Date.now();
    fix(0.02, 0);
    fix(0.02, 0, first);
    fix(0.02, 0, first - 100);
    header('CURRENT', b);
    tick(2000);
    fix(0.021, 0);
    expect(store.get(stationForHeaderAtom)).toBe(a);
    header('CURRENT', a);
    expect(result.current.nextStation?.id).toBe(b.id);
    tick(16000);
    fix(0.036, 8);
    tick(3000);
    header('ARRIVING', b);
    fix(0.04, 0);
    header('CURRENT', b);
  }
);

function showDeparture(ride: ReturnType<typeof setup>, observedAtMs?: number) {
  const { store, stations, direction, c } = ride;
  expect(
    store.set(showImuDepartureAtom, {
      stations,
      direction,
      bound: c,
      leg: {
        fromId: 2,
        toId: 3,
        distanceM: null,
        etaSeconds: 90,
        missingPairs: [],
      },
      etaDeparture:
        observedAtMs == null ? undefined : { observedAtMs, clockMs: 0 },
    })
  ).toBe(true);
}

function departAfterGpsArrival({ pendingCorrection = false, eta = true } = {}) {
  const ride = setup('gps', false, 'OUTBOUND');
  const { c, fix, tick, header } = ride;
  tick(10000);
  fix(0.04, 0, Date.now(), 100);
  tick(20000);
  if (pendingCorrection) {
    fix(0.02, 0, Date.now(), 100);
    tick(11000);
  }
  act(() => showDeparture(ride, eta ? Date.now() : undefined));
  header('NEXT', c);
  return ride;
}

it.each([true, false])(
  'GPS到着後にIMUで発車したら前駅付近の測位が続いても次駅を案内する（ETAあり %s）',
  (eta) => {
    const { store, b, c, fix, tick, header } = departAfterGpsArrival({ eta });
    const visit = store.get(currentStationVisitAtom);
    for (const latitude of [0.0204, 0.0201, 0.02, 0.0201]) {
      tick(10000);
      fix(latitude, 0, Date.now(), 100);
      header('NEXT', c);
      expect(store.get(stationAtom)).toBe(b);
      expect(store.get(currentStationVisitAtom)).toBe(visit);
    }
    tick(50000);
    fix(0.06, 0, Date.now(), 100);
    header('CURRENT', c);
  }
);

it('IMU発車後も前駅を特定できる測位が2件続けば訂正する', () => {
  const { a, c, fix, tick, header } = departAfterGpsArrival();
  for (const accuracy of [75, 74]) {
    tick(10000);
    fix(0.02, 0, Date.now(), accuracy);
    header('NEXT', c);
  }
  tick(10000);
  fix(0.02, 0, Date.now(), 74);
  header('CURRENT', a);
});

it('発車前の訂正候補を発車後の1件目に数えない', () => {
  const { a, c, fix, tick, header } = departAfterGpsArrival({
    pendingCorrection: true,
  });
  tick(10000);
  fix(0.02, 0);
  header('NEXT', c);
  tick(10000);
  fix(0.02, 0);
  header('CURRENT', a);
});

it.each([
  { eta: true, latitude: 0.02, accuracy: 100 },
  { eta: false, latitude: 0.02, accuracy: 100 },
  { eta: true, latitude: 0.0205, accuracy: 30 },
])(
  '発車の反映と精密な測位が同じ描画でも、保留中の粗い候補を数えない（%j）',
  ({ eta, latitude, accuracy }) => {
    const ride = setup('gps', false, 'OUTBOUND');
    const { a, b, c, fix, tick, header } = ride;
    tick(20000);
    const observedAtMs = Date.now();
    tick(1000);
    fix(latitude, 0, Date.now(), accuracy);
    header('CURRENT', b);
    tick(11000);
    act(() => {
      showDeparture(ride, eta ? observedAtMs : undefined);
      fix(0.02, 0);
    });
    header('NEXT', c);
    tick(10000);
    fix(0.02, 0);
    header('CURRENT', a);
  }
);

it('発車の反映が遅れても発車時刻より後に前駅を特定できた測位は1件目に数える', () => {
  const ride = setup('gps', false, 'OUTBOUND');
  const { a, b, fix, tick, header } = ride;
  tick(20000);
  const observedAtMs = Date.now();
  tick(1000);
  fix(0.02, 0);
  header('CURRENT', b);
  tick(11000);
  act(() => {
    showDeparture(ride, observedAtMs);
    fix(0.02, 0);
  });
  header('CURRENT', a);
});

it.each([
  { accuracy: 8, departureOffset: -1000, counts: true },
  { accuracy: 100, departureOffset: -1000, counts: false },
  { accuracy: 8, departureOffset: 0, counts: false },
])(
  '発車情報だけを11秒後に反映したときも有効な候補だけを引き継ぐ（%j）',
  ({ accuracy, departureOffset, counts }) => {
    const ride = setup('gps', false, 'OUTBOUND');
    const { a, b, c, fix, tick, header } = ride;
    tick(21000);
    const first = Date.now();
    fix(0.02, 0, first, accuracy);
    header('CURRENT', b);
    tick(11000);
    act(() => showDeparture(ride, first + departureOffset));
    header('NEXT', c);
    tick(1000);
    fix(0.02, 0);
    if (!counts) {
      header('NEXT', c);
      tick(10000);
      fix(0.02, 0);
    }
    header('CURRENT', a);
  }
);

it('別の測位が遅れて届いた場合は前の訂正候補を引き継がない', () => {
  const { a, c, fix, tick, header } = departAfterGpsArrival();
  tick(1000);
  fix(0.02, 0);
  header('NEXT', c);
  tick(12000);
  fix(0.02, 0, Date.now() - 11000);
  header('NEXT', c);
  tick(1000);
  fix(0.02, 0);
  header('NEXT', c);
  tick(1000);
  fix(0.02, 0);
  header('CURRENT', a);
});

it('IMU発車後に後方の測位を保留していても現在駅を手動で修正できる', () => {
  const { store, a, c, fix, tick, header, result } = departAfterGpsArrival();
  tick(10000);
  fix(0.02, 0, Date.now(), 100);
  header('NEXT', c);
  act(() => result.current.selectStation(a));
  expect(store.get(stationAtom)).toBe(a);
  expect(store.get(stationForHeaderAtom)).toBe(a);
});

it('ignores fixes acquired before IMU arrival after the next departure releases the IMU hold', () => {
  const { store, stations, direction, b, c, fix, tick, header, arrival } =
    setup('imu');
  act(() => {
    expect(
      store.set(showImuDepartureAtom, {
        stations,
        direction,
        bound: c,
        leg: {
          fromId: 2,
          toId: 3,
          distanceM: null,
          etaSeconds: 90,
          missingPairs: [],
        },
      })
    ).toBe(true);
  });
  tick(2000);
  fix(0.02, 0, arrival - 2);
  fix(0.02, 0, arrival - 1);
  fix(0.02, 0, arrival);
  header('NEXT', c);
  expect(store.get(stationAtom)).toBe(b);
  tick(3000);
  fix(0.06, 0);
  header('CURRENT', c);
});

it('manual station selection overrides an unconfirmed position correction', () => {
  const { store, a, b, fix, tick, result } = setup('gps');
  tick(17000);
  fix(0.02, 0);
  expect(store.get(stationAtom)).toBe(b);
  act(() => result.current.selectStation(a));
  expect(store.get(stationAtom)).toBe(a);
  expect(store.get(stationForHeaderAtom)).toBe(a);
});

it('continues across the loop seam and permits the next scheduled visit to the origin', () => {
  const { store, a, b, c, fix, tick, header } = setup('imu', true);
  tick(16000);
  fix(0.02, 0);
  tick(3000);
  header('CURRENT', b);
  fix(0.06, 0);
  header('CURRENT', c);
  expect(store.get(currentStationVisitAtom)?.origin).toBe(b);
  tick(16000);
  fix(0.02, 0);
  header('CURRENT', a);
  expect(store.get(stationForHeaderAtom)).toBe(a);
});

it('keeps a GPS arrival when older measurements of the previous stop are delivered in order', () => {
  const { store, b, c, fix, tick, header, arrival } = setup('gps');
  tick(17000);
  fix(0.02, 0, arrival - 1000);
  fix(0.02, 0, arrival - 1);
  header('CURRENT', b);
  expect(store.get(stationAtom)).toBe(b);
  fix(0.06, 0);
  header('CURRENT', c);
});

it.each(['INBOUND', 'OUTBOUND'] as const)(
  'recovers at C after correcting B to A on the %s loop and missing B',
  (direction) => {
    const { a, b, c, fix, tick, header, store } = setup('gps', true, direction);
    tick(17000);
    fix(0.02, 0);
    header('CURRENT', b);
    tick(2000);
    fix(0.02, 0);
    header('CURRENT', a);
    expect(store.get(currentStationVisitAtom)?.origin).toBeNull();
    tick(20000);
    fix(0.06, 0);
    header('CURRENT', c);
    expect(store.get(stationForHeaderAtom)).toBe(c);
  }
);

it('does not undo an IMU arrival while newer fixes remain at the prior platform', () => {
  const { store, b, c, stations, direction, tick, fix, header } = setup('gps');
  tick(17000);
  act(() => {
    expect(
      store.set(applyImuArrivalAtom, {
        origin: b,
        target: c,
        stations,
        direction,
        bound: c,
      })
    ).toBe(true);
  });
  tick(2000);
  fix(0.04001, 0);
  tick(2000);
  fix(0.04002, 0);
  header('CURRENT', c);

  // Once GPS catches up, a real return can again be confirmed by two fixes.
  tick(2000);
  fix(0.06, 0);
  tick(17000);
  fix(0.04, 0);
  tick(2000);
  fix(0.04001, 0);
  header('CURRENT', b);
});

it('keeps a manual selection through repeated old-platform fixes and coarse fixes at another earlier stop', () => {
  const { store, a, b, c, fix, tick, header, result } = setup('gps');
  act(() => result.current.selectStation(c));
  for (const latitude of [0.04, 0.04001]) {
    tick(2000);
    fix(latitude, 0);
    header('CURRENT', c);
  }
  for (const latitude of [0.02, 0.02001]) {
    tick(2000);
    fix(latitude, 0, Date.now(), 730);
    header('CURRENT', c);
  }
  // An intentional reversal changes which platform is ahead.
  act(() => {
    store.set(selectedDirectionAtom, 'OUTBOUND');
    store.set(selectedBoundAtom, a);
    fix(0.04, 0);
  });
  header('CURRENT', b);
});

it('advances from a manually selected stop to the next station after a backward fix', () => {
  const { b, c, fix, tick, header, result } = setup('gps');
  act(() => result.current.selectStation(b));
  tick(2000);
  fix(0.02, 0);
  header('CURRENT', b);
  tick(2000);
  fix(0.06, 0);
  header('CURRENT', c);
});

it('starts GPS guidance on a connecting route after a manual correction', () => {
  const { store, a, b, c, fix, tick, header, result } = setup('gps');
  act(() => result.current.selectStation(c));
  tick(2000);
  act(() => {
    store.set(stationsAtom, [a, b]);
    store.set(selectedBoundAtom, b);
    fix(0.02, 0);
  });
  header('CURRENT', a);
});
