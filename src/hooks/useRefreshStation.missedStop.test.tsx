import { act, renderHook } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import { createStore, Provider } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { locationAtom } from '~/store/atoms/location';
import { stationForHeaderAtom } from '~/store/atoms/navigation';
import {
  activeImuDepartureAtom,
  displayApproachingAtom,
  displayArrivedAtom,
  markImuEtaApproachAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { createStation } from '~/utils/test/factories';
import { useDisplayNextStation } from './useDisplayNextStation';
import { useRefreshStation } from './useRefreshStation';

it('豊島園の停車を取りこぼしても、練馬の到着圏に入ると接近案内を終える', () => {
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
  const now = Date.now();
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
    etaDeparture: { observedAtMs: now - 120_000, clockMs: 0 },
    etaRoute: {
      stops: [...stations]
        .reverse()
        .map((s) => ({ stationId: s.id, stopsHere: true })),
      targetIndex: 1,
    },
  });
  const departure = store.get(activeImuDepartureAtom);
  if (!departure) throw new Error('Expected an active ETA leg');
  store.set(markImuEtaApproachAtom, departure);
  const { result } = renderHook(
    () => {
      useRefreshStation();
      return useDisplayNextStation();
    },
    { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> }
  );
  expect(store.get(displayApproachingAtom)).toBe(true);
  expect(result.current).toBe(toshimaen);

  const receive = (latitude: number, accuracy: number, timestamp: number) =>
    act(() =>
      store.set(locationAtom, {
        timestamp,
        coords: { latitude, longitude: 139, accuracy, speed: -1 },
      } as LocationObject)
    );
  // Before the ETA, between the stations, or with a third station inside
  // the error circle, there is insufficient evidence to skip Toshimaen.
  receive(35.00168, 1414, now - 20_001);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.0032, 1414, now - 15_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.00168, 1850, now - 10_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
  expect(result.current).toBe(toshimaen);

  // Match the reported distances (187 m to Nerima, 519 m to Toshimaen).
  receive(35.00168, 1414, now);

  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(store.get(displayApproachingAtom)).toBe(false);
  expect(result.current).toBe(shinEgota);
});
