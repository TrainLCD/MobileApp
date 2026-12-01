import type { LocationObject } from 'expo-location';
import { createStore } from 'jotai';
import { type Station, TransportType } from '~/@types/graphql';
import {
  applyImuArrivalAtom,
  holdingImuArrivalAtom,
  holdingImuProgressAtom,
} from './imuArrival';
import { locationAtom } from './location';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import { autoModeEnabledAtom, stationForHeaderAtom } from './navigation';
import {
  arrivedAtom,
  clearImuDepartureAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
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

it.each(['fresh fix', 'manual correction', 'direction changed', 'simulation'])(
  'discards the candidate for %s',
  (reason) => {
    const { store, ctx } = setup();
    if (reason === 'fresh fix')
      store.set(locationAtom, { timestamp: Date.now() } as LocationObject);
    if (reason === 'manual correction')
      store.set(manualStationCorrectionAtom, {
        location: null,
        station: ctx.origin,
        stations: ctx.stations,
      });
    if (reason === 'direction changed')
      store.set(selectedDirectionAtom, 'OUTBOUND');
    if (reason === 'simulation') store.set(autoModeEnabledAtom, true);
    store.set(applyImuArrivalAtom, ctx);
    expect(store.get(stationAtom)).toBe(ctx.origin);
    expect(store.get(arrivedAtom)).toBe(false);
  }
);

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
