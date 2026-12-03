import { act, renderHook } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import { createStore, Provider } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import { locationAtom } from '~/store/atoms/location';
import { stationForHeaderAtom } from '~/store/atoms/navigation';
import {
  activeImuDepartureAtom,
  displayApproachingAtom,
  displayArrivedAtom,
  lastGpsRecoveryAtom,
  markImuEtaApproachAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { createStation } from '~/utils/test/factories';
import { useDisplayNextStation } from './useDisplayNextStation';
import { useEtaAnchor } from './useEtaAnchor';
import { useRefreshStation } from './useRefreshStation';

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

const setup = () => {
  const stop = (id: number, latitude: number) =>
    createStation(id, {
      latitude,
      longitude: 139,
      line: { transportType: TransportType.Rail },
    });
  const kasugacho = stop(37, 35.02);
  const toshimaen = stop(36, 35.00635);
  const nerima = stop(35, 35);
  const shinEgota = stop(34, 34.986);
  const stations = [shinEgota, nerima, toshimaen, kasugacho];
  const store = createStore();
  store.set(stationsAtom, stations);
  store.set(stationAtom, kasugacho);
  store.set(selectedBoundAtom, shinEgota);
  store.set(selectedDirectionAtom, 'OUTBOUND');
  const departureTime = Date.now() - 300_000;
  store.set(showImuDepartureAtom, {
    stations,
    direction: 'OUTBOUND',
    bound: shinEgota,
    leg: {
      fromId: 37,
      toId: 36,
      etaSeconds: 100,
      distanceM: null,
      missingPairs: [],
    },
    etaDeparture: { observedAtMs: departureTime, clockMs: 0 },
    etaRoute: {
      stops: [...stations].reverse().map((s, i) => ({
        stationId: s.id,
        stopsHere: true,
        cumulativeMinutes: [0, 100, 220, 400][i] / 60,
      })),
      targetIndex: 1,
    },
  });
  const departure = store.get(activeImuDepartureAtom);
  if (!departure) throw new Error('Expected an active ETA leg');
  store.set(markImuEtaApproachAtom, departure);
  const { result } = renderHook(
    () => {
      useRefreshStation();
      useEtaAnchor();
      return useDisplayNextStation();
    },
    { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> }
  );
  expect(store.get(displayApproachingAtom)).toBe(true);
  expect(result.current).toBe(toshimaen);

  const receive = (
    latitude: number,
    accuracy: number,
    timestamp: number,
    longitude = 139
  ) => {
    jest.setSystemTime(timestamp);
    act(() =>
      store.set(locationAtom, {
        timestamp,
        coords: { latitude, longitude, accuracy, speed: -1 },
      } as LocationObject)
    );
  };
  return {
    store,
    result,
    receive,
    departureTime,
    kasugacho,
    toshimaen,
    nerima,
    shinEgota,
  };
};

it('後続駅の到着見込み時刻から、単発の測位で接近案内を終える', () => {
  const {
    store,
    result,
    receive,
    departureTime,
    kasugacho,
    toshimaen,
    nerima,
    shinEgota,
  } = setup();
  receive(35.00168, 1414, departureTime + 100_001);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.00168, 1414, departureTime + 219_999);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.0032, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.00168, 1850, departureTime + 221_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
  expect(result.current).toBe(toshimaen);

  // Match the reported distances (187 m to Nerima, 519 m to Toshimaen).
  receive(35.00168, 1414, departureTime + 222_000);
  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(store.get(displayApproachingAtom)).toBe(false);
  expect(result.current).toBe(shinEgota);
});

it('練馬への復帰後は曖昧な測位を保留し、駅を区別できる測位から更新する', () => {
  const {
    store,
    result,
    receive,
    departureTime,
    nerima,
    toshimaen,
    shinEgota,
  } = setup();
  const recoveredAt = departureTime + 220_000;
  receive(35.00168, 1414, recoveredAt);
  const anchor = {
    stationId: nerima.id,
    kind: 'AT_STATION',
    observedAtMs: recoveredAt,
  };
  expect(store.get(etaAnchorAtom)).toEqual(anchor);

  receive(35.00635, 1414, recoveredAt + 31_000);
  act(() => jest.advanceTimersByTime(5_000));
  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(result.current).toBe(shinEgota);
  expect(store.get(etaAnchorAtom)).toEqual(anchor);

  receive(35.00635, 30, recoveredAt + 40_000);
  expect(store.get(stationAtom)).toBe(toshimaen);
  expect(store.get(stationForHeaderAtom)).toBe(toshimaen);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(toshimaen.id);
});

it('駅間の粗い測位で到着圏を出ても、取りこぼした駅へ巻き戻さない', () => {
  const { store, receive, departureTime, nerima } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  receive(35.0031, 1414, departureTime + 250_000, 139.004);
  expect(store.get(displayArrivedAtom)).toBe(false);
  receive(35.00635, 1414, departureTime + 281_000);
  expect(store.get(stationAtom)).toBe(nerima);
});

it('復帰した駅から再発車したら前の区間の保留を終了する', () => {
  const { store, receive, departureTime, nerima, shinEgota } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(lastGpsRecoveryAtom)?.arrived).toBe(nerima);
  act(() => {
    expect(
      store.set(showImuDepartureAtom, {
        stations: store.get(stationsAtom),
        direction: 'OUTBOUND',
        bound: shinEgota,
        leg: {
          fromId: 35,
          toId: 34,
          etaSeconds: 180,
          distanceM: null,
          missingPairs: [],
        },
      })
    ).toBe(true);
  });
  expect(store.get(lastGpsRecoveryAtom)).toBeNull();
  receive(34.986, 30, departureTime + 400_000);
  expect(store.get(stationAtom)).toBe(shinEgota);
});

it('復帰後に3駅を含む測位でも、中心が前方の停車駅なら案内を進める', () => {
  const { store, receive, departureTime, nerima, shinEgota } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(34.986, 2500, departureTime + 400_000);
  expect(store.get(stationAtom)).toBe(shinEgota);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(shinEgota.id);
});
