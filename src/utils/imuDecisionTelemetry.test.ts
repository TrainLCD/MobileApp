import {
  recordImuDecision,
  type TimedImuDecision,
} from './imuDecisionDiagnostics';
import { scheduleImuDecision } from './imuDecisionTelemetry';

jest.mock('expo-crypto', () => {
  let id = 0;
  return { randomUUID: () => String(++id) };
});
jest.mock('./telemetryEvents', () => ({
  getTelemetryEventContext: () => ({
    sessionId: 'ride',
    platform: 'ios',
    channel: 'canary',
    appVersion: 'test',
    device: 'omit',
  }),
}));

const stop: TimedImuDecision = {
  atMs: Date.UTC(2026, 11, 4, 23, 56, 15),
  sensorMs: 18600,
  phase: 'stop',
  outcome: 'phase',
  source: 'sensor',
  originId: 1,
  targetId: 2,
  elapsedSeconds: 18.6,
  etaSeconds: 78.3,
  fixAgeMs: -1,
  fixAccuracy: null,
  magneticGuidance: true,
  observation: null,
};

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it('keeps the occurrence time and stop identity across rejection and network retry', async () => {
  jest.useFakeTimers();
  const send = jest
    .fn()
    .mockRejectedValueOnce(new Error('lost response'))
    .mockResolvedValue({ status: 200 });
  global.fetch = send;
  const context = {};
  for (const outcome of ['phase', 'before-arrival-window'] as const) {
    scheduleImuDecision(
      { ...stop, outcome },
      context,
      () => true,
      'https://example.invalid',
      'test'
    );
  }
  expect(send).not.toHaveBeenCalled();
  await jest.runAllTimersAsync();
  const inputs = send.mock.calls.map(
    ([, options]) => JSON.parse(options.body).variables.input
  );
  expect(inputs).toHaveLength(3);
  expect(inputs[0]).toEqual(inputs[1]);
  expect(inputs[0]).toEqual({
    eventId: expect.any(String),
    stopId: expect.any(String),
    sessionId: 'ride',
    platform: 'ios',
    channel: 'canary',
    appVersion: 'test',
    occurredAt: '2026-12-04T23:56:15.000Z',
    originStationId: 1,
    targetStationId: 2,
    outcome: 'STOP_DETECTED',
    elapsedSeconds: 18.6,
    etaSeconds: 78.3,
    fixAgeMs: null,
    fixAccuracyMeters: null,
  });
  expect(inputs[2]).toEqual({
    ...inputs[0],
    eventId: expect.any(String),
    outcome: 'BEFORE_ARRIVAL_WINDOW',
  });
  expect(inputs[2].eventId).not.toBe(inputs[0].eventId);
});

it('skips playback, disabled telemetry, and consent withdrawn before dispatch', async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn();
  let enabled = true;
  scheduleImuDecision(stop, {}, () => false, 'base', 'test');
  scheduleImuDecision(
    { ...stop, source: 'recording' },
    {},
    () => true,
    'base',
    'test'
  );
  scheduleImuDecision(stop, {}, () => enabled, 'base', 'test');
  enabled = false;
  await jest.runAllTimersAsync();
  expect(global.fetch).not.toHaveBeenCalled();
});

it('only emits the first of repeated held decisions', () => {
  const held = { ...stop, outcome: 'arrival-held' as const };
  expect(recordImuDecision(held)).toBeTruthy();
  expect(
    recordImuDecision({ ...held, sensorMs: held.sensorMs + 100 })
  ).toBeNull();
});
