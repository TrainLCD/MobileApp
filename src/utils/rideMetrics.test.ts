import { createStore } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { trackNativeImu } from '~/lib/imuMetrics';
import { rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import {
  interval,
  processingTimes,
  sample,
} from '~/lib/rideGuidance/measurements';
import { guidanceTools } from '~/lib/rideGuidance/profile';
import { decide } from '~/lib/rideGuidance/reference';
import {
  latency,
  outputTime,
  received,
  withReceipt,
} from '~/lib/rideGuidance/timing';
import {
  arrivedAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { measureRide, recordReplay } from './rideMetrics';
import { sendRideEvent } from './rideObservation';
import { createStation, createStationNumber } from './test/factories';

const mockEnergy = jest.fn();
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireNativeModule: () => ({ rideEnergy: mockEnergy }),
}));
const mockSend = jest.fn();
jest.mock('~/lib/rideGuidance/session', () => ({
  configuredMode: 'rust',
  openGuidanceSession: () => mockSend,
}));
jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('./rideObservation', () => ({ sendRideEvent: jest.fn() }));

function setup() {
  const store = createStore();
  const station = createStation(1, {
    line: { transportType: TransportType.Bus },
  });
  store.set(stationsAtom, [station]);
  store.set(stationAtom, station);
  store.set(selectedDirectionAtom, 'INBOUND');
  const consent = (telemetryEnabled: boolean) =>
    store.set(tuningState, (s) => ({ ...s, telemetryEnabled }));
  consent(true);
  const engine = store.get(rideGuidanceAtom);
  const tools = guidanceTools(engine, () => recordReplay(store));
  const query = () =>
    engine.query(
      { op: 'nearestStop', point: { latitude: 1, longitude: 2 }, stops: [] },
      () => -1
    );
  return { store, engine, tools, query, consent };
}
const sent = () =>
  jest.mocked(sendRideEvent).mock.calls.map(([, name, timestamp, p]) => ({
    name,
    timestamp,
    runId: p.runId,
    inputSetId: p.inputSetId,
    ...p,
  }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('same-time switches, route changes and empty windows retain separate counters', () => {
  const { store, engine, query } = setup();
  const finish = measureRide(store);
  engine.switchTo('rust');
  engine.switchTo('typescript');
  query();
  store.set(stationsAtom, (v) => [...v]);
  store.set(selectedDirectionAtom, 'OUTBOUND');
  engine.send({ op: 'restart' });
  finish();
  expect(sent()).toMatchObject([
    {
      kind: 'summary',
      name: 'ride_guidance',
      sequence: 1,
      windowIndex: 1,
      events: 0,
      p95Ms: null,
      final: false,
      mode: 'rust',
      transport: 'bus',
    },
    {
      kind: 'switch',
      sequence: 2,
      windowIndex: 1,
      reason: 'manual',
      op: null,
      fromMode: 'rust',
      toMode: 'typescript',
    },
    {
      kind: 'summary',
      sequence: 3,
      windowIndex: 2,
      routeRevision: 1,
      events: 1,
      queries: 1,
      p95Ms: 0,
    },
    {
      kind: 'summary',
      sequence: 4,
      windowIndex: 3,
      routeRevision: 2,
      events: 1,
      queries: 0,
      final: true,
    },
  ]);
  expect(new Set(sent().map((e) => e.timestamp)).size).toBe(1);
  expect(new Set(sent().map((e) => e.runId)).size).toBe(1);
  expect(sent()[1]).not.toHaveProperty('mismatchField');
  expect(JSON.stringify(sent())).not.toContain('latitude');
});

test('a recovered Rust query stays in the original window and counts once', () => {
  const { store, engine, query } = setup();
  const finish = measureRide(store);
  mockSend
    .mockImplementationOnce(() => {
      throw new Error('lost reply');
    })
    .mockImplementationOnce(() => {
      jest.advanceTimersByTime(7);
      return -1;
    });
  expect(query()).toBe(-1);
  finish();
  expect(engine.status).toMatchObject({ mode: 'rust', failures: 1 });
  expect(sent()).toMatchObject([
    {
      kind: 'summary',
      mode: 'rust',
      events: 1,
      queries: 1,
      final: true,
      guidanceRecoverySuccesses: 1,
      guidanceRecoveryFailures: 0,
      guidanceRecoveryTotalMs: 7,
    },
  ]);
});

test('a malformed recovery reply counts as a failure before the switch', () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { store, query } = setup();
  const finish = measureRide(store);
  mockSend
    .mockImplementationOnce(() => {
      throw new Error('lost reply');
    })
    .mockImplementationOnce(() => {
      jest.advanceTimersByTime(4);
      return 99;
    });
  expect(query()).toBe(-1);
  finish();
  expect(sent()).toMatchObject([
    {
      mode: 'rust',
      guidanceRecoverySuccesses: 0,
      guidanceRecoveryFailures: 1,
      guidanceRecoveryTotalMs: 4,
    },
    { kind: 'switch', reason: 'bridge_error' },
    {
      mode: 'typescript',
      guidanceRecoveryFailures: 0,
      guidanceRecoveryTotalMs: 0,
    },
  ]);
  expect(sent()[1]).not.toHaveProperty('guidanceRecoveryFailures');
});

test('GPS recovery is independent of the station publisher and consent windows', () => {
  const { store, engine, consent } = setup();
  engine.switchTo('typescript');
  const withdraw = measureRide(store);
  engine.measureRecovery('gps', () => jest.advanceTimersByTime(20));
  consent(false);
  withdraw();
  consent(true);
  const finish = measureRide(store);
  expect(() =>
    engine.measureRecovery('gps', () => {
      jest.advanceTimersByTime(3);
      throw new Error('lost reply');
    })
  ).toThrow();
  engine.measureRecovery('gps', () => jest.advanceTimersByTime(5));
  finish();
  expect(sent()).toMatchObject([
    {
      mode: 'typescript',
      gpsRecoverySuccesses: 1,
      gpsRecoveryFailures: 1,
      gpsRecoveryTotalMs: 8,
      imuRecoverySuccesses: 0,
      imuRecoveryFailures: 0,
      imuRecoveryTotalMs: 0,
    },
  ]);
});

test('times matched queries and decisions separately from validation and comparison', () => {
  const { store, engine } = setup();
  engine.switchTo('compare');
  const finish = measureRide(store);
  // Outer start, native return, reference start/end, outer end.
  const ticks = [0, 1, 3, 7, 10, 10, 13, 14, 16, 19];
  const clock = jest
    .spyOn(performance, 'now')
    .mockImplementation(() => ticks.shift() ?? 19);
  const reference = jest.fn(() => -1);
  mockSend.mockReturnValueOnce(-1);
  engine.query(
    { op: 'nearestStop', point: { latitude: 1, longitude: 2 }, stops: [] },
    reference
  );
  mockSend.mockImplementationOnce(({ previous, ...input }) =>
    decide(previous, input)
  );
  engine.send({ op: 'restart' });
  expect(reference).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledTimes(2);
  clock.mockRestore();
  store.set(selectedDirectionAtom, 'OUTBOUND');
  engine.switchTo('rust');
  finish();
  expect(sent()).toMatchObject([
    {
      mode: 'compare',
      events: 2,
      queries: 1,
      totalMs: 19,
      p95Ms: 10,
      rustTotalMs: 4,
      rustP95Ms: 3,
      typescriptTotalMs: 6,
      typescriptP95Ms: 4,
    },
    {
      mode: 'compare',
      events: 0,
      queries: 0,
      rustTotalMs: 0,
      rustP95Ms: null,
      typescriptTotalMs: 0,
      typescriptP95Ms: null,
    },
    { kind: 'switch', reason: 'manual' },
    { mode: 'rust', final: true },
  ]);
  for (const row of sent().slice(2)) {
    expect(row).not.toHaveProperty('rustTotalMs');
    expect(row).not.toHaveProperty('typescriptTotalMs');
  }
});

test.each(['bridge_error', 'mismatch'])(
  'excludes the failed pair on compare %s',
  (reason) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, engine, query } = setup();
    engine.switchTo('compare');
    const finish = measureRide(store);
    mockSend.mockImplementationOnce(() => {
      jest.advanceTimersByTime(3);
      return -1;
    });
    query();
    mockSend.mockImplementationOnce(() => {
      jest.advanceTimersByTime(20);
      if (reason === 'bridge_error') throw new Error('private');
      return -1;
    });
    const point = { latitude: 1, longitude: 2 };
    engine.query({ op: 'nearestStop', point, stops: [point] }, () => {
      jest.advanceTimersByTime(9);
      return 0;
    });
    finish();
    expect(sent()).toMatchObject([
      {
        mode: 'compare',
        events: 1,
        rustTotalMs: 3,
        rustP95Ms: 3,
        typescriptTotalMs: 0,
        typescriptP95Ms: 0,
      },
      { kind: 'switch', reason },
      { mode: 'typescript', events: 1, queries: 1, final: true },
    ]);
    expect(sent()[2]).not.toHaveProperty('rustTotalMs');
    expect(sent()[2]).not.toHaveProperty('typescriptTotalMs');
  }
);

test.each(['bridge_error', 'mismatch'])(
  'counts the input once after %s',
  (reason) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, engine, query } = setup();
    if (reason === 'mismatch') engine.switchTo('compare');
    mockSend.mockImplementationOnce(() => {
      if (reason === 'bridge_error') throw new Error('secret');
      return 0;
    });
    const finish = measureRide(store);
    if (reason === 'bridge_error')
      mockSend.mockImplementationOnce(() => {
        throw new Error('secret');
      });
    // 0 is a valid but incorrect answer only for a non-empty list.
    if (reason === 'mismatch') {
      const point = { latitude: 1, longitude: 2 };
      engine.query({ op: 'nearestStop', point, stops: [point] }, () => -1);
    } else query();
    finish();
    expect(sent()).toMatchObject([
      { events: 0, final: false },
      { reason, op: 'nearestStop' },
      { events: 1, queries: 1, mode: 'typescript', final: true },
    ]);
    if (reason === 'mismatch')
      expect(sent()[1]).toHaveProperty('mismatchField', 'result');
    else expect(sent()[1]).not.toHaveProperty('mismatchField');
    expect(JSON.stringify(sent())).not.toContain('secret');
  }
);

test('compare counts only matches before rollback and reports a nested decision path', () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { store, engine, query } = setup();
  engine.switchTo('compare');
  mockSend.mockReturnValueOnce(-1);
  query();
  const before = engine.status;
  const finish = measureRide(store);
  mockSend.mockReturnValueOnce(-1);
  query();
  mockSend.mockImplementationOnce(({ previous, ...input }) =>
    decide(previous, input)
  );
  engine.send({ op: 'restart' });
  mockSend.mockImplementationOnce(({ previous, ...input }) => {
    const result = decide(previous, input);
    return {
      ...result,
      state: { ...result.state, position: { id: 99999, index: 0 } },
    };
  });
  const position = { id: 11111, index: 0 };
  const decision = engine.send({
    op: 'route',
    route: {
      direction: 'INBOUND',
      bound: position,
      trainType: null,
      trainGroup: null,
    },
    position,
    arrived: true,
  });
  finish();
  expect(decision.state.position).toEqual(position);
  expect(engine.status.matches - before.matches).toBe(2);
  expect(sent()).toMatchObject([
    { mode: 'compare', events: 2, queries: 1, final: false },
    { reason: 'mismatch', op: 'route', mismatchField: 'state.position.id' },
    { mode: 'typescript', events: 1, queries: 0, final: true },
  ]);
  expect(JSON.stringify(sent())).not.toMatch(/:(11111|99999)[,}]/);
});

test('compares each query item without exposing the array index or distances', () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { store, engine } = setup();
  engine.switchTo('compare');
  const finish = measureRide(store);
  const point = { latitude: 1, longitude: 2 };
  mockSend.mockReturnValueOnce([{ index: 0, distance: 8 }]);
  engine.query(
    { op: 'coverage', point, accuracy: 10, stations: [point] },
    () => [{ index: 0, distance: 9 }]
  );
  finish();
  expect(sent()[1]).toMatchObject({
    op: 'coverage',
    reason: 'mismatch',
    mismatchField: '[].distance',
  });
});

test.each([
  [{ notices: [{ kind: 'reverse' }] }, 'notices[]'],
  [{ privateKey: 'sensitive' }, 'unknown'],
] as const)(
  'sanitizes bridge differences before logging and sending (%j)',
  (extra, field) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, engine } = setup();
    engine.switchTo('compare');
    const finish = measureRide(store);
    mockSend.mockImplementationOnce(({ previous, ...input }) => ({
      ...decide(previous, input),
      ...extra,
    }));
    engine.send({ op: 'restart' });
    finish();
    expect(sent()[1]).toMatchObject({
      reason: 'mismatch',
      mismatchField: field,
    });
    expect(JSON.stringify([sent(), warn.mock.calls])).not.toMatch(
      /privateKey|sensitive/
    );
  }
);

test('keeps the recording origin across route changes, pairs replays and forgets consent', () => {
  const { store, engine, tools, query, consent } = setup();
  engine.switchTo('typescript');
  tools.begin();
  const finish = measureRide(store);
  query();
  store.set(selectedDirectionAtom, 'OUTBOUND');
  tools.finish();
  finish();
  mockSend.mockReturnValue(-1);
  tools.profile('rust');
  tools.profile('typescript');
  const pair = sent().slice(-2);
  for (const row of pair) {
    expect(row).not.toHaveProperty('rustTotalMs');
    expect(row).not.toHaveProperty('typescriptTotalMs');
  }
  expect(pair).toMatchObject(
    ['rust', 'typescript'].map((mode) => ({
      mode,
      routeRevision: 1,
      source: 'replay',
      sequence: 1,
      windowIndex: 1,
      final: true,
      events: 1,
    }))
  );
  expect(pair[0].inputSetId).toBeTruthy();
  expect(pair[0].inputSetId).toBe(pair[1].inputSetId);
  expect(pair[0].runId).not.toBe(pair[1].runId);
  consent(false);
  consent(true);
  tools.profile('typescript');
  expect(sent().slice(-2)).toEqual(pair);
  tools.clear();
});

test('the initiating transaction survives unrelated samples and a mode change', () => {
  const { store, engine } = setup();
  const finish = measureRide(store);
  withReceipt(store, received(store, 'imu'), () =>
    store.set(arrivedAtom, false)
  );
  jest.advanceTimersByTime(8);
  withReceipt(store, received(store, 'gps'), () =>
    store.set(arrivedAtom, false)
  );
  expect(latency(store, outputTime(store, 'display', 'NEXT'))).toMatchObject({
    trigger: 'imu',
    latencyMs: 8,
  });
  const speech = outputTime(store, 'speech', 'NEXT');
  engine.switchTo('typescript');
  jest.advanceTimersByTime(15);
  expect(latency(store, speech)).toMatchObject({
    windowIndex: 1,
    trigger: 'imu',
    latencyMs: 23,
  });
  finish();
  expect(latency(store, speech)).toEqual({
    windowIndex: null,
    runId: null,
    trigger: null,
    latencyMs: null,
  });
});

test('uses nearest rank and independent counter deltas, rejects changed thread and meter', () => {
  expect(
    processingTimes(
      Array.from({ length: 20 }, (_, i) => 20 - i),
      0,
      0
    )
  ).toMatchObject({ totalMs: 210, p95Ms: 19 });
  const first = {
    ...sample(),
    cpu: { process: 50, js: 30, thread: 9 },
    energy: {
      value: 0,
      unit: 'mWh',
      scope: 'app',
      method: 'measured',
    } as const,
  };
  const end = { ...first, cpu: { process: 150, js: 40, thread: 9 } };
  expect(interval(first, end)).toMatchObject({
    processCpuMs: 100,
    jsCpuMs: 10,
    energyValue: 0,
    energyUnit: 'mWh',
  });
  expect(
    interval(first, {
      ...end,
      cpu: { ...end.cpu, thread: 10 },
      energy: { ...first.energy, unit: 'mAh' },
    })
  ).toMatchObject({
    jsCpuMs: null,
    energyValue: null,
    energyUnit: null,
    energyScope: null,
    energyMethod: null,
  });
});

test('unrelated displays, stale fixes and uncommitted route changes cannot borrow a latency', () => {
  const { store } = setup();
  const finish = measureRide(store);
  withReceipt(store, received(store, 'manual'), () =>
    store.set(stationAtom, createStation(2))
  );
  expect(outputTime(store, 'display', 'CURRENT', 3)).toBeUndefined();
  expect(
    latency(store, outputTime(store, 'speech', 'CURRENT', 2))
  ).toMatchObject({ trigger: 'manual', windowIndex: 1 });
  withReceipt(store, received(store, 'timer'), () =>
    store.set(arrivedAtom, false)
  );
  expect(latency(store, outputTime(store, 'display', 'NEXT'))).toMatchObject({
    trigger: 'timer',
  });
  store.set(selectedDirectionAtom, 'OUTBOUND');
  expect(outputTime(store, 'speech', 'NEXT')).toBeUndefined();
  finish();
});

test('an intermediate output cannot consume the next matching display or speech', () => {
  const { store } = setup();
  const first = createStation(2, {
    stationNumbers: [createStationNumber('MO', '10')],
  });
  const second = createStation(3, {
    groupId: first.groupId,
    stationNumbers: [createStationNumber('MO', '11')],
  });
  store.set(stationsAtom, [first, second]);
  const finish = measureRide(store);
  withReceipt(store, received(store, 'gps'), () =>
    store.set(stationAtom, first)
  );
  jest.advanceTimersByTime(8);
  for (const stage of ['display', 'speech'] as const) {
    expect(outputTime(store, stage, 'ARRIVING', first.id)).toBeUndefined();
    expect(outputTime(store, stage, 'CURRENT', second.id)).toBeUndefined();
    expect(
      latency(store, outputTime(store, stage, 'CURRENT', first.id))
    ).toMatchObject({
      trigger: 'gps',
      latencyMs: 8,
      windowIndex: 1,
    });
    expect(outputTime(store, stage, 'CURRENT', first.id)).toBeUndefined();
  }
  finish();
});

test('a repeated platform cannot identify which outgoing platform to use', () => {
  const { store } = setup();
  const incoming = createStation(2);
  const outgoing = createStation(3, { groupId: 2, line: { id: 2 } });
  store.set(stationsAtom, [incoming, outgoing, createStation(4), incoming]);
  const finish = measureRide(store);
  withReceipt(store, received(store, 'gps'), () =>
    store.set(stationAtom, incoming)
  );
  expect(outputTime(store, 'display', 'CURRENT', outgoing.id)).toBeUndefined();
  expect(outputTime(store, 'display', 'CURRENT', incoming.id)).toBeDefined();
  finish();
});

test('a recording finished before boarding cannot inherit another ride', () => {
  const { store, engine, query, tools } = setup();
  engine.switchTo('typescript');
  tools.begin();
  query();
  tools.finish();
  const finish = measureRide(store);
  tools.profile('typescript');
  expect(sent()).toHaveLength(0);
  tools.clear();
  finish();
});

test('IMU decisions retain their receipt and trial across station switches but never cross consent windows', () => {
  const { store, engine, consent } = setup();
  // Exercise the Rust wire contract under a fake clock. The CLI replay tests
  // cover the same handoff with the real native model.
  const bridge =
    require('~/lib/rideSession') as typeof import('~/lib/rideSession');
  const { ImuStopTrial } =
    require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
  const model = new ImuStopTrial();
  const send = jest.fn((event: import('~/lib/imuParity').ImuEvent) => {
    if (event.kind !== 'motion') throw new Error(event.kind);
    const decision = model.step(event.sample);
    return { decision, lastMotionTimeMs: model.lastMotionTimeMs };
  });
  jest
    .spyOn(bridge, 'openRideSession')
    .mockReturnValue(
      Object.assign(send, { session: { send: jest.fn() } }) as ReturnType<
        typeof bridge.openRideSession
      >
    );
  const { rideTrial } =
    jest.requireActual<typeof import('~/lib/imuRust')>('~/lib/imuRust');
  const { onMotion } =
    require('~/lib/rideGuidance/timing') as typeof import('~/lib/rideGuidance/timing');
  const finish = measureRide(store);
  const trial = rideTrial(undefined, store);
  const accept = onMotion(store, (i: number) => {
    jest.advanceTimersByTime(4);
    const x = i ? 1 : 0;
    return trial.step({
      timeMs: i * 100,
      acceleration: { x, y: 0, z: 0 },
      accelerationIncludingGravity: { x, y: 0, z: 9.81 },
      rotationDegPerSecond: 0,
    });
  });
  for (let i = 0; i <= 11; i++) accept(i);
  engine.switchTo('typescript');
  accept(12);
  expect(send).toHaveBeenCalledTimes(12);
  finish();
  expect(sent()[0]).toMatchObject({
    mode: 'rust',
    imuTrials: 12,
    imuEstimates: 0,
    imuDecisions: 1,
    imuP95Ms: 0,
    imuDecisionP95Ms: 4,
    imuTotalMs: 0,
  });
  expect(sent()[1]).not.toHaveProperty('imuTrials');
  expect(sent()[2]).toMatchObject({
    mode: 'typescript',
    imuTrials: 1,
    imuEstimates: 0,
  });
  const withdraw = measureRide(store);
  accept(13);
  consent(false);
  withdraw();
  expect(sent()).toHaveLength(3);
  consent(true);
  measureRide(store)();
  expect(sent()[3]).toMatchObject({
    imuTrials: 0,
    imuP95Ms: null,
    imuDecisionP95Ms: null,
  });
});

test('a Rust IMU bridge failure closes the old window and counts the retry only once', () => {
  const { store, engine } = setup();
  const bridge =
    require('~/lib/rideSession') as typeof import('~/lib/rideSession');
  const { rideTrial, rideEstimator } =
    jest.requireActual<typeof import('~/lib/imuRust')>('~/lib/imuRust');
  const send = jest
    .fn()
    .mockReturnValueOnce({ decision: null, lastMotionTimeMs: 100 })
    .mockImplementation(() => {
      throw new bridge.RideBridgeError();
    });
  jest
    .spyOn(bridge, 'openRideSession')
    .mockReturnValue(Object.assign(send, { session: { send: jest.fn() } }));
  const finish = measureRide(store);
  const diagnostic = jest.fn();
  const trial = rideTrial(diagnostic, store);
  const sample = {
    timeMs: 100,
    acceleration: { x: 0, y: 0, z: 0 },
    accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
    rotationDegPerSecond: 0,
  };
  trial.step(sample);
  trial.step({ ...sample, timeMs: 200 });
  expect(engine.status).toMatchObject({ mode: 'typescript', failures: 1 });
  expect(trial.lastMotionTimeMs).toBe(200);
  expect(diagnostic).toHaveBeenCalledTimes(1);
  rideEstimator(
    { fromId: 1, toId: 2, distanceM: 300, etaSeconds: 40, missingPairs: [] },
    undefined,
    store
  ).step(sample);
  // The failed replacement cannot replay the first confirmed input.
  expect(send).toHaveBeenCalledTimes(3);
  finish();
  expect(sent()).toMatchObject([
    {
      kind: 'summary',
      mode: 'rust',
      imuTrials: 1,
      imuBridgeErrors: 1,
      imuRecoveryFailures: 1,
      imuRecoverySuccesses: 0,
    },
    {
      kind: 'switch',
      op: 'imu',
      reason: 'bridge_error',
      fromMode: 'rust',
      toMode: 'typescript',
    },
    {
      kind: 'summary',
      mode: 'typescript',
      imuTrials: 1,
      imuEstimates: 1,
      imuBridgeErrors: 0,
    },
  ]);
});

const noEnergy = {
  energyValue: null,
  energyUnit: null,
  energyScope: null,
  energyMethod: null,
};
const battery = (remaining: number, unit = 'mWh', generation = 1) => ({
  remaining,
  unit,
  generation,
});

test('samples once at each live boundary and reports device discharge separately for each mode', () => {
  const { store, engine } = setup();
  mockEnergy
    .mockReturnValueOnce(battery(15_009_000_000))
    .mockReturnValueOnce(battery(15_007_500_000))
    .mockReturnValueOnce(battery(15_007_500_000));
  const finish = measureRide(store);
  engine.switchTo('compare');
  finish();
  expect(mockEnergy.mock.calls).toEqual([['rust'], ['compare'], ['end']]);
  expect(sent()).toMatchObject([
    {
      mode: 'rust',
      energyValue: 1.5,
      energyUnit: 'mWh',
      energyScope: 'device',
      energyMethod: 'estimated',
    },
    { kind: 'switch' },
    {
      mode: 'compare',
      energyValue: 0,
      energyUnit: 'mWh',
      energyScope: 'device',
      energyMethod: 'estimated',
    },
  ]);
  expect(sent()[0]).not.toHaveProperty('battery');
});

test('converts microampere hours and discards the next window on withdrawal', () => {
  const { store, consent, engine } = setup();
  mockEnergy
    .mockReturnValueOnce(battery(3522050, 'mAh'))
    .mockReturnValueOnce(battery(3520000, 'mAh'));
  const finish = measureRide(store);
  engine.switchTo('typescript');
  consent(false);
  finish();
  expect(mockEnergy.mock.calls).toEqual([['rust'], ['typescript'], ['cancel']]);
  expect(sent()).toHaveLength(2);
  expect(sent()[0]).toMatchObject({
    energyValue: 2.05,
    energyUnit: 'mAh',
    energyScope: 'device',
  });
});

test.each([
  null,
  battery(8, 'mWh', 2),
  battery(8, 'mAh'),
  battery(11),
  battery(-1),
  battery(0),
  battery(Number.NaN),
  battery(Number.POSITIVE_INFINITY),
])(
  'omits all device fields on missing, interrupted or invalid readings %p',
  (end) => {
    const { store } = setup();
    mockEnergy.mockReturnValueOnce(battery(10)).mockReturnValueOnce(end);
    measureRide(store)();
    expect(sent()[0]).toMatchObject(noEnergy);
  }
);

test('keeps app counters independent of native failure and never substitutes device estimates', () => {
  const { store, engine, tools } = setup();
  const reading = (value: number) => ({
    value,
    unit: 'mAh',
    scope: 'app',
    method: 'measured',
  });
  tools.setEnergyMeter(
    jest
      .fn()
      .mockReturnValueOnce(reading(1))
      .mockReturnValueOnce(reading(3))
      .mockReturnValueOnce(null)
  );
  mockEnergy
    .mockImplementationOnce(() => {
      throw new Error('unavailable');
    })
    .mockReturnValueOnce(battery(9))
    .mockReturnValueOnce(battery(7));
  const finish = measureRide(store);
  engine.switchTo('typescript');
  finish();
  expect(sent()[0]).toMatchObject({
    energyValue: 2,
    energyUnit: 'mAh',
    energyScope: 'app',
    energyMethod: 'measured',
  });
  expect(sent()[2]).toMatchObject(noEnergy);
});

test('two hours of live timing rotate without a switch, a gap or a second run', () => {
  const { store, engine } = setup();
  const finish = measureRide(store);
  let times: number[] = [];
  const read = jest.fn((_enabled: boolean) => {
    const batch = times;
    times = [];
    return { durations: batch, decisions: [] };
  });
  const remove = trackNativeImu(store, read, false);
  for (let i = 1; i <= 12; i++) {
    times = Array.from({ length: 6000 }, (_, n) => (n < 5700 ? i : i + 100));
    engine.metrics?.measured(i, null);
    engine.measureRecovery('gps', () => true);
    jest.advanceTimersByTime(600000 - 1);
    expect(sent()).toHaveLength(i - 1);
    jest.advanceTimersByTime(1);
    expect(sent()[i - 1]).toMatchObject({
      kind: 'summary',
      mode: 'rust',
      sequence: i,
      windowIndex: i,
      final: false,
      imuTrials: 6000,
      imuP95Ms: i,
      queries: 1,
      events: 1,
      p95Ms: i,
      gpsRecoverySuccesses: 1,
    });
  }
  finish();
  expect(read.mock.calls.map(([enabled]) => enabled)).toEqual([
    ...Array(13).fill(true),
    false,
  ]);
  remove();
  jest.advanceTimersByTime(600000);
  expect(sent()).toHaveLength(13);
  expect(new Set(sent().map((r) => r.runId)).size).toBe(1);
  expect(sent().at(-1)).toMatchObject({
    windowIndex: 13,
    final: true,
    events: 0,
    imuTrials: 0,
    imuP95Ms: null,
  });
});

test('a mode change restarts the timing window and withdrawal cancels it', () => {
  const { store, engine, consent } = setup();
  const finish = measureRide(store);
  jest.advanceTimersByTime(599999);
  engine.switchTo('compare');
  jest.advanceTimersByTime(1);
  expect(sent()).toHaveLength(2);
  engine.metrics?.compared(2, 3);
  engine.metrics?.measured(6, 0);
  jest.advanceTimersByTime(599999);
  expect(sent()[2]).toMatchObject({
    mode: 'compare',
    windowIndex: 2,
    rustP95Ms: 2,
    typescriptP95Ms: 3,
    final: false,
  });
  consent(false);
  finish();
  jest.advanceTimersByTime(600000);
  expect(sent()).toHaveLength(3);
});
