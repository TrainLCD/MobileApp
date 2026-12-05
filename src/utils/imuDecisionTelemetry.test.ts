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
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it('keeps the occurrence time and stop identity across rejection and network retry', async () => {
  jest.useFakeTimers();
  const send = jest
    .fn()
    .mockRejectedValueOnce(new Error('lost response'))
    .mockImplementation((_, options) => ({
      status: 200,
      json: async () => ({
        data: {
          sendImuArrivalDecision: {
            eventId: JSON.parse(options.body).variables.input.eventId,
          },
        },
      }),
    }));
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

it.each([
  [444810.9697265625, 444810],
  [0, 0],
  [-0.3, null],
  [Number.POSITIVE_INFINITY, null],
  [Number.NaN, null],
  [null, null],
  [2 ** 63, null],
])('serializes fixAgeMs %s as %s', async (fixAgeMs, expected) => {
  jest.useFakeTimers();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const send = jest.fn(async (_, options) => {
    const { input } = JSON.parse(options.body).variables;
    expect(input).toMatchObject({
      fixAgeMs: expected,
      fixAccuracyMeters: 2.75,
      elapsedSeconds: 18.6,
      etaSeconds: 78.3,
    });
    return {
      status: 200,
      json: async () => ({
        data: { sendImuArrivalDecision: { eventId: input.eventId } },
      }),
    };
  });
  global.fetch = send as unknown as typeof fetch;
  scheduleImuDecision(
    { ...stop, fixAgeMs, fixAccuracy: 2.75 },
    {},
    () => true,
    'base',
    'test'
  );
  await jest.runAllTimersAsync();
  expect(send).toHaveBeenCalledTimes(1);
  expect(warn).not.toHaveBeenCalled();
});

it.each([
  [
    200,
    { errors: [{ message: 'Invalid value for argument "input"' }] },
    1,
    'invalid-input',
  ],
  [200, { errors: [{ message: 'storage unavailable' }] }, 2, 'graphql'],
  [
    200,
    { data: { sendImuArrivalDecision: { eventId: 'wrong' } } },
    2,
    'invalid-response',
  ],
  [200, undefined, 2, 'invalid-response'],
  [400, null, 1, 'http-400'],
  [503, null, 2, 'http-503'],
] as const)(
  'diagnoses delivery failure for %s %j',
  async (status, result, attempts, reason) => {
    jest.useFakeTimers();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const send = jest.fn().mockResolvedValue({
      status,
      json: async () => JSON.parse(JSON.stringify(result)),
    });
    global.fetch = send;
    scheduleImuDecision(stop, {}, () => true, 'base', 'test');
    await jest.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(attempts);
    expect(warn.mock.calls).toEqual([
      ['IMU telemetry delivery failed', reason],
    ]);
  }
);
