import {
  getImuDecisionDiagnostics,
  recordImuDecision,
  type TimedImuDecision,
} from './imuDecisionDiagnostics';
import { scheduleImuDecision } from './imuDecisionTelemetry';

jest.mock('expo-crypto', () => {
  let id = 0;
  return { randomUUID: () => String(++id) };
});
jest.mock('./telemetryEvents', () => ({
  ...jest.requireActual('./telemetryEvents'),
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
    holdReason: null,
    fixSpeedMps: null,
    evidence: {
      sensorMs: 18600,
      phase: 'STOP',
      magneticGuidance: true,
      observation: null,
    },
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

it.each([
  ['unknown diagnostic', 'holdReason', false, true],
  ['unknown speed', 'fixSpeedMps', false, true],
  ['another field', 'unknown', false, false],
  ['resolver error with matching text', 'holdReason', true, false],
])(
  'downgrades only on pre-execution rejection: %s',
  async (_, field, executed, fallback) => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const send = jest
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({
          data: null,
          errors: [
            {
              message: `Invalid value for argument "input", unknown field "${field}" of type "ImuArrivalDecisionInput"`,
              ...(executed && { path: ['sendImuArrivalDecision'] }),
            },
          ],
        }),
      })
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
    scheduleImuDecision(
      {
        ...stop,
        outcome: 'arrival-held',
        holdReason: 'fresh-location',
        fixSpeedMps: 0,
      },
      {},
      () => true,
      'base',
      'test'
    );
    await jest.runAllTimersAsync();
    const inputs = send.mock.calls.map(
      ([, options]) => JSON.parse(options.body).variables.input
    );
    expect(inputs).toHaveLength(fallback ? 2 : 1);
    const { holdReason, fixSpeedMps, evidence, ...legacy } = inputs[0];
    expect(evidence.phase).toBe('STOP');
    expect([holdReason, fixSpeedMps]).toEqual(['FRESH_LOCATION', 0]);
    if (fallback) expect(inputs[1]).toEqual(legacy);
  }
);

const unknownAmbiguousStop =
  'Invalid value for argument "input.holdReason", enumeration type "ImuArrivalHoldReason" does not contain the value "AMBIGUOUS_STOP"';

it.each([
  ['arrival-held', 'ARRIVAL_HELD'],
  ['distance-arrival-held', 'DISTANCE_ARRIVAL_HELD'],
] as const)(
  'preserves %s evidence and retry budget when only the reason is unsupported',
  async (outcome, expected) => {
    jest.useFakeTimers();
    const decision: TimedImuDecision = {
      ...stop,
      outcome,
      holdReason: 'ambiguous-stop',
      fixSpeedMps: 0,
      barometer: {
        status: 'STABLE',
        sampleSensorMs: 18500,
        pressureHpa: 1001,
        rangeHpa: 0.05,
      },
    };
    const send = jest
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({
          data: null,
          errors: [{ message: unknownAmbiguousStop }],
        }),
      })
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
    scheduleImuDecision(decision, {}, () => true, 'base', 'test');
    await jest.runAllTimersAsync();
    const inputs = send.mock.calls.map(
      ([, options]) => JSON.parse(options.body).variables.input
    );
    expect(inputs[0]).toMatchObject({
      outcome: expected,
      holdReason: 'AMBIGUOUS_STOP',
      fixSpeedMps: 0,
      evidence: { barometer: decision.barometer },
    });
    expect(decision.telemetryEvent).toEqual(inputs[0]);
    const prior = { ...inputs[0], holdReason: null };
    expect(inputs.slice(1)).toEqual([prior, prior]);
  }
);

it('does not retry a rejected reason after consent is withdrawn', async () => {
  jest.useFakeTimers();
  let enabled = true;
  const send = jest.fn().mockResolvedValue({
    status: 200,
    json: async () => {
      enabled = false;
      return { data: null, errors: [{ message: unknownAmbiguousStop }] };
    },
  });
  global.fetch = send;
  scheduleImuDecision(
    { ...stop, outcome: 'arrival-held', holdReason: 'ambiguous-stop' },
    {},
    () => enabled,
    'base',
    'test'
  );
  await jest.runAllTimersAsync();
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([
  [{ message: unknownAmbiguousStop, path: ['sendImuArrivalDecision'] }],
  [{ message: unknownAmbiguousStop }, { message: 'unrelated' }],
  [{ message: unknownAmbiguousStop.replace('AMBIGUOUS_STOP', 'OTHER') }],
])(
  'does not discard a hold reason on unrelated errors %j',
  async (...errors) => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const send = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({ data: null, errors }),
    });
    global.fetch = send;
    scheduleImuDecision(
      { ...stop, outcome: 'arrival-held', holdReason: 'ambiguous-stop' },
      {},
      () => true,
      'base',
      'test'
    );
    await jest.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
  }
);

it('records a change of guard during one held stop', () => {
  const held = { ...stop, targetId: 42, outcome: 'arrival-held' as const };
  expect(recordImuDecision({ ...held, holdReason: 'moving' })).toBeTruthy();
  expect(
    recordImuDecision({ ...held, holdReason: 'fresh-location' })
  ).toBeTruthy();
  expect(
    recordImuDecision({ ...held, holdReason: 'fresh-location', fixSpeedMps: 0 })
  ).toBeNull();
});

it('keeps the exact consented event in the copyable history before dispatch', async () => {
  jest.useFakeTimers();
  const decision = recordImuDecision({
    ...stop,
    outcome: 'arrival-held',
    targetId: 314,
    holdReason: 'moving',
    fixSpeedMps: 3,
  });
  if (!decision) throw new Error('expected a new held stop');
  const send = jest.fn().mockImplementation((_, options) => ({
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
  scheduleImuDecision(decision, {}, () => true, 'base', 'test');
  const captured = getImuDecisionDiagnostics().recent.at(-1)?.telemetryEvent;
  expect(captured).toMatchObject({
    eventId: expect.any(String),
    holdReason: 'MOVING',
    fixSpeedMps: 3,
  });
  expect(send).not.toHaveBeenCalled();
  await jest.runAllTimersAsync();
  expect(JSON.parse(send.mock.calls[0][1].body).variables.input).toEqual(
    captured
  );
});

it.each(['gap-reset', 'phase'] as const)(
  'does not relabel an unsupported %s on an old server',
  async (outcome) => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const send = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        data: null,
        errors: [
          {
            message:
              'Invalid value for argument "input", unknown field "evidence" of type "ImuArrivalDecisionInput"',
          },
        ],
      }),
    });
    global.fetch = send;
    scheduleImuDecision(
      { ...stop, outcome, phase: 'running' },
      {},
      () => true,
      'base',
      'test'
    );
    await jest.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body).variables.input.outcome).toBe(
      outcome === 'phase' ? 'RUNNING' : 'GAP_RESET'
    );
  }
);

it('uses the existing telemetry choice for magnetic variation and never backfills disabled decisions', async () => {
  jest.useFakeTimers();
  const send = jest.fn().mockImplementation((_, options) => ({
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
  let enabled = true;
  const emit = (magneticSd: number | null) => {
    scheduleImuDecision(
      {
        ...stop,
        observation: {
          timeMs: stop.sensorMs,
          baseline: 'stop',
          magnetic: 'running',
          guardedRestart: 'running',
          stopProbability: 1,
          magneticSd,
          vetoEvidence: magneticSd === 4,
          guardedMagneticVeto: magneticSd === null ? null : magneticSd === 4,
        },
      },
      {},
      () => enabled,
      'base',
      'test'
    );
  };
  emit(4);
  await jest.runAllTimersAsync();
  emit(3);
  enabled = false;
  await jest.runAllTimersAsync();
  emit(2);
  enabled = true;
  emit(0);
  emit(null);
  await jest.runAllTimersAsync();
  expect(
    send.mock.calls.map(([, opts]) => {
      const o = JSON.parse(opts.body).variables.input.evidence.observation;
      return [o.magneticSd, o.guardedMagneticVeto];
    })
  ).toEqual([
    [4, true],
    [0, false],
    [null, null],
  ]);
});

it('drops queued barometer evidence with telemetry consent and preserves IMU evidence on older servers', async () => {
  jest.useFakeTimers();
  const decision = {
    ...stop,
    barometer: {
      status: 'VARIABLE' as const,
      sampleSensorMs: 18500,
      pressureHpa: 1001.5,
      rangeHpa: 0.2,
    },
  };
  const send = jest
    .fn()
    .mockResolvedValueOnce({
      status: 200,
      json: async () => ({
        data: null,
        errors: [
          {
            message:
              'Invalid value for argument "input.evidence", unknown field "barometer" of type "ImuDecisionEvidenceInput"',
          },
        ],
      }),
    })
    .mockImplementation(async (_, options) => ({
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
  let consent = true;
  scheduleImuDecision(decision, {}, () => consent, 'base', 'test');
  consent = false;
  await jest.runAllTimersAsync();
  expect(send).not.toHaveBeenCalled();
  scheduleImuDecision(decision, {}, () => true, 'base', 'test');
  await jest.runAllTimersAsync();
  expect(send).toHaveBeenCalledTimes(2);
  const [first, second] = send.mock.calls.map(
    ([, options]) => JSON.parse(options.body).variables.input
  );
  expect(first.evidence.barometer).toEqual(decision.barometer);
  const { barometer: _, ...evidence } = first.evidence;
  expect(second).toEqual({ ...first, evidence });
});

it('sends both classifier phases, the brake-release reason and native observation times for the same stop', async () => {
  const send = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      data: { sendInteractionEvent: { sessionId: 'ride' } },
    }),
  });
  global.fetch = send;
  const decision: TimedImuDecision = {
    ...stop,
    outcome: 'classifier-comparison',
    observation: {
      timeMs: 18600,
      baseline: 'running',
      magnetic: 'running',
      guardedRestart: 'running',
      assistedPhase: 'stop',
      pressureAssistEnabled: true,
      pressureReleaseConfirmed: true,
      stopProbability: 0.56,
      magneticSd: null,
      vetoEvidence: false,
    },
    barometer: {
      status: 'STABLE',
      sampleSensorMs: 18000,
      pressureHpa: 1001,
      rangeHpa: 0.06,
    },
  };
  const context = { id: 'shared-stop' };
  scheduleImuDecision(decision, context, () => false, 'base', 'test');
  expect(send).not.toHaveBeenCalled();
  scheduleImuDecision(decision, context, () => true, 'base', 'test');
  const body = JSON.parse(send.mock.calls[0][1].body);
  expect(body.variables.input).toMatchObject({
    sessionId: 'ride',
    eventName: 'barometer_stop_comparison',
    properties: {
      stopId: 'shared-stop',
      withoutPressure: 'running',
      withPressure: 'stop',
      pressureReleaseConfirmed: true,
      stopProbability: 0.56,
      sensorMs: 18600,
      sampleSensorMs: 18000,
      status: 'STABLE',
      rangeHpa: 0.06,
    },
  });
});
