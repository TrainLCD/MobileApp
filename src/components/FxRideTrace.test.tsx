import { act, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { StopCondition, TransportType } from '~/@types/graphql';
import { waveformQueue } from '~/lib/rideWaveform';
import {
  rememberTrackDistances,
  resetTrackDistancesForTesting,
} from '~/lib/trackDistances';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import {
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { observeDistance, observeMotion } from '~/utils/motionObservation';
import { observeRide, sendRideEvent } from '~/utils/rideObservation';
import { describeRoute, rideTrace } from '~/utils/rideTrace';
import { createStation } from '~/utils/test/factories';
import { observeWaveform } from '~/utils/waveformObservation';
import { FxRideTrace } from './FxRideTrace';

jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('~/utils/rideObservation', () => ({
  ...jest.requireActual('~/utils/rideObservation'),
  observeRide: jest.fn(),
  sendRideEvent: jest.fn(),
}));
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('~/hooks/useLoopLine', () => ({
  useLoopLine: () => ({ isLoopLine: false }),
}));
const rail = { transportType: TransportType.Rail };
const stops = [
  createStation(1, { line: rail }),
  createStation(2, { line: rail, stopCondition: StopCondition.Not }),
  createStation(3, { line: rail }),
  createStation(4, { groupId: 3, line: { ...rail, id: 2 } }),
  createStation(5, { line: rail }),
];
function setup() {
  const store = createStore();
  store.set(stationAtom, stops[0]);
  store.set(stationsAtom, stops);
  store.set(selectedBoundAtom, stops[4]);
  store.set(selectedDirectionAtom, 'INBOUND');
  const consent = (telemetryEnabled: boolean) =>
    store.set(tuningState, (old) => ({ ...old, telemetryEnabled }));
  return { store, consent };
}
afterEach(() => {
  resetTrackDistancesForTesting();
  jest.clearAllMocks();
});
const sent = () =>
  jest.mocked(observeRide).mock.calls.map(([, kind, , p]) => ({ kind, ...p }));
test('keeps every selected platform and sums track through passes in travel order', () => {
  rememberTrackDistances(
    stops.map((s, i) => ({
      id: s.id,
      trackDistanceFromPrevious: [null, 100, 120, null, 400][i],
    }))
  );
  const visits = describeRoute([...stops, stops[0]], true, Date.now());
  expect(visits.map((v) => v.distanceM)).toEqual([null, null, 220, 400, null]);
  expect(visits[2].platforms.map((p) => p.id)).toEqual([3, 4]);
  expect(
    describeRoute(stops, false, Date.now()).map((v) => v.distanceM)
  ).toEqual([null, 400, null, 220]);
  rememberTrackDistances([
    { id: 1 },
    { id: 2, trackDistanceFromPrevious: null },
  ]);
  expect(describeRoute(stops, true, Date.now())[2].distanceM).toBeNull();
});
test('separates visits, corrections and consent sessions without splitting identical refetches', () => {
  const { store, consent } = setup();
  render(
    <Provider store={store}>
      <FxRideTrace />
    </Provider>
  );
  expect(sent()).toHaveLength(0);
  act(() => consent(true));
  const first = rideTrace(store).context;
  act(() => store.set(stationsAtom, [...stops]));
  expect(rideTrace(store).context).toBe(first);
  act(() => store.set(stationAtom, stops[2]));
  expect(rideTrace(store).context.visitOrder).toBe(1);
  act(() =>
    store.set(manualStationCorrectionAtom, {
      station: stops[2],
      location: null,
      stations: stops,
    })
  );
  expect(rideTrace(store).context).toMatchObject({
    rideId: first.rideId,
    routeRevision: 2,
    visitOrder: 0,
  });
  expect(sent().map((e) => e.kind)).toEqual([
    'route',
    'visit',
    'visit',
    'route',
    'visit',
  ]);
  act(() => consent(false));
  act(() => consent(true));
  expect(rideTrace(store).context.rideId).not.toBe(first.rideId);
});
test('reports complete, incomplete, duplicate and past inputs separately and forgets them on revocation', () => {
  const { store, consent } = setup();
  consent(true);
  const monitor = observeMotion(store, 'sensor');
  const sample = {
    timeMs: 100,
    acceleration: { x: 0, y: 0, z: 0 },
    accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 },
    rotationDegPerSecond: 0,
  };
  monitor.input(null);
  monitor.input(sample);
  monitor.input(sample);
  monitor.input({ ...sample, timeMs: 99 });
  monitor.input({ ...sample, timeMs: 601 });
  expect(sent()).toMatchObject([
    { event: 'subscribed' },
    { event: 'first', incomplete: 1, complete: 1 },
    { event: 'gap', duplicate: 1, past: 1 },
  ]);
  const invalid = { x: 0, y: 0, z: 13 };
  monitor.input(
    {
      ...sample,
      timeMs: 701,
      rotationDegPerSecond: 20,
      accelerationIncludingGravity: invalid,
    },
    invalid
  );
  monitor.input({ ...sample, timeMs: 801 }, invalid);
  monitor.input({ ...sample, timeMs: 1400 });
  expect(sent().at(-1)).toMatchObject({
    event: 'gap',
    invalidGravity: 2,
    invalidWhileTurning: 1,
    realigned: 1,
  });
  monitor.input(null);
  consent(false);
  monitor.input(sample);
  consent(true);
  monitor.end();
  expect(sent().slice(-2)).toMatchObject([
    { event: 'subscribed', incomplete: 0, invalidGravity: 0, realigned: 0 },
    { event: 'end', first: null, complete: 0 },
  ]);
});
test('associates Android clocks and visits with exact batch offsets without changing THQ motion rows', () => {
  const { store, consent } = setup();
  consent(true);
  const record = observeWaveform(store, 'capture', {
    sessionId: 'session',
    appVersion: '1',
    channel: 'canary',
    device: 'test',
    platform: 'android',
  });
  record.add(['field', 100, 1, 1, 2, 3]);
  store.set(stationAtom, stops[2]);
  const v = { x: 0, y: 0, z: 9.8, timestamp: 2 };
  const data = {
    acceleration: v,
    rotationRate: null,
    rotation: { alpha: 0, beta: 0, gamma: 0, timestamp: 2 },
    accelerationIncludingGravity: v,
  };
  record.add(['motion', 101, data], {
    ...data,
    orientation: 0,
    interval: 100,
    rawGravity: v,
    gravityReceivedMs: 2001,
  });
  record.finish();
  const queue = waveformQueue();
  const key = queue.getAllKeys().find((k) => k.endsWith('-capture-0'));
  const saved = key && queue.getString(key);
  if (!saved) throw new Error('Expected a saved waveform');
  const details = JSON.parse(saved).observation.properties;
  expect(details).toMatchObject({
    kind: 'waveform',
    rideId: rideTrace(store).context.rideId,
  });
  expect(details).toMatchObject({ captureId: 'capture', batch: 0, count: 2 });
  expect(JSON.parse(String(details.ranges))).toMatchObject([
    { offset: 0, context: { visitOrder: 0 } },
    { offset: 1, context: { visitOrder: 1 } },
  ]);
  expect(JSON.parse(String(details.android))).toEqual([
    [1, { rawGravity: v, gravityReceivedMs: 2001 }],
  ]);
});

test('keeps adjacent through platforms in one visit and counts the return separately', () => {
  const { store, consent } = setup();
  consent(true);
  const order = [stops[2], stops[3], stops[4], stops[3]].map((station) => {
    store.set(stationAtom, station);
    return rideTrace(store).context.visitOrder;
  });
  expect(order).toEqual([0, 0, 1, 2]);
});

test('late motion summaries keep the source visit separate from the current revision', () => {
  const { store, consent } = setup();
  consent(true);
  const monitor = observeMotion(store, 'sensor');
  const first = rideTrace(store).context;
  monitor.input(null);
  store.set(manualStationCorrectionAtom, {
    station: stops[0],
    location: null,
    stations: stops,
  });
  const current = rideTrace(store).context;
  expect(current.routeRevision).toBe(first.routeRevision + 1);
  monitor.input(null);
  monitor.end();
  expect(sent().at(-2)).toMatchObject({
    event: 'visit-end',
    summaryContext: JSON.stringify(first),
    incomplete: 1,
  });
  expect(sent().at(-2)).not.toHaveProperty('routeRevision');
  expect(sent().at(-1)).toMatchObject({
    summaryContext: JSON.stringify(current),
    incomplete: 1,
  });
});

test('a new native subscription separates visits before collecting the next sample', () => {
  const { store, consent } = setup();
  consent(true);
  const monitor = observeMotion(store, 'sensor');
  const first = rideTrace(store).context;
  function reader(time: number) {
    const counts = {
      first: time,
      last: time,
      complete: 1,
      incomplete: 0,
      past: 0,
      duplicate: 0,
      invalidGravity: 0,
      invalidWhileTurning: 0,
      realigned: 0,
    };
    return jest
      .fn()
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(counts)
      .mockReturnValue(null);
  }
  const releaseFirst = monitor.attach(reader(100));
  store.set(stationAtom, stops[2]);
  const next = rideTrace(store).context;
  releaseFirst();
  const releaseNext = monitor.attach(reader(200));
  releaseNext();
  monitor.end();
  expect(sent().slice(-2)).toMatchObject([
    {
      event: 'visit-end',
      summaryContext: JSON.stringify(first),
      first: 100,
      last: 100,
      complete: 1,
    },
    {
      event: 'end',
      summaryContext: JSON.stringify(next),
      first: 200,
      last: 200,
      complete: 1,
    },
  ]);
});

test('a retained estimator reports its first invalidation after each consent', () => {
  const { store, consent } = setup();
  render(
    <Provider store={store}>
      <FxRideTrace />
    </Provider>
  );
  const estimator = {};
  const observe = () =>
    observeDistance(store, 'sensor', estimator, 100, {
      phase: 'invalid',
      arrivalCandidate: false,
      reason: 'sample-gap',
      distanceM: 0,
      imuDistanceM: 0,
      speedMps: 0,
      imuSpeedMps: 0,
      sigmaM: 0,
      elapsedSeconds: 0,
    });
  observe();
  expect(sent()).toHaveLength(0);
  for (let i = 1; i <= 2; i++) {
    act(() => consent(true));
    observe();
    observe();
    expect(sent().filter((e) => e.kind === 'distance')).toHaveLength(i);
    act(() => consent(false));
  }
});

test('bus rides end once and withdrawal discards the open window', () => {
  const { store, consent } = setup();
  const metrics = jest.mocked(sendRideEvent);
  const bus = stops.map((_, i) =>
    createStation(i + 1, { line: { transportType: TransportType.Bus } })
  );
  store.set(stationAtom, bus[0]);
  store.set(stationsAtom, bus);
  store.set(selectedBoundAtom, bus[4]);
  consent(true);
  const ui = render(
    <Provider store={store}>
      <FxRideTrace />
    </Provider>
  );
  expect(sent().map((e) => e.kind)).toEqual(['route', 'visit']);
  const first = rideTrace(store).context.rideId;
  act(() => consent(false));
  expect(metrics).not.toHaveBeenCalled();
  act(() => consent(true));
  const rideId = rideTrace(store).context.rideId;
  expect(rideId).not.toBe(first);
  act(() => store.set(selectedBoundAtom, null));
  ui.unmount();
  expect(metrics).toHaveBeenCalledTimes(1);
  expect(metrics.mock.calls[0][3]).toMatchObject({
    rideId,
    transport: 'bus',
    kind: 'summary',
    sequence: 1,
    windowIndex: 1,
    final: true,
  });
});
