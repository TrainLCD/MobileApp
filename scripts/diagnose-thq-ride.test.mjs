import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnose } from './diagnose-thq-ride.mjs';

const env = {
  THQ_GRAPHQL_URL: 'https://example.test',
  THQ_OBSERVER_AUTH_TOKEN: 'fixture',
};
const iso = (ms) => new Date(ms).toISOString();
const range = [iso(1000), iso(2000)];
const args = ['ride', ...range];
const base = { sessionId: 'ride', channel: 'canary' };
const observation = (timestamp, sequence, kind, extra = {}) => ({
  ...base,
  timestamp,
  appVersion: '1(2)',
  platform: 'ios',
  properties: {
    sequence,
    kind,
    selectedLineId: 11,
    direction: 'INBOUND',
    boundId: 5,
    ...extra,
  },
});
const display = observation(1000, 1, 'display', {
  state: 'NEXT',
  stationId: 2,
  lineId: 11,
  reason: 'initial',
});
const correction = observation(1500, 3, 'manual_correction', {
  previousStationId: 1,
  stationId: 3,
  lineId: 12,
});
const fix = {
  ...base,
  timestamp: 1400,
  stationId: 1,
  lineId: 11,
  state: 'moving',
  coords: { locationTimestampMs: 500, accuracy: 97, speed: 15 },
};
const held = {
  ...base,
  occurredAt: '1970-01-01T00:00:01.450+00:00',
  outcome: 'ARRIVAL_HELD',
  eventId: 'e1',
  stopId: 'stop',
  originStationId: 1,
  targetStationId: 2,
  holdReason: 'MOVING',
};

function mockTHQ(t, data) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, env.THQ_GRAPHQL_URL);
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    const { query, variables } = JSON.parse(options.body);
    assert.doesNotMatch(query, /mutation|latitude|longitude|\bdevice\b/);
    const name = /^query (\w+)/.exec(query)[1];
    calls.push({ name, ...variables });
    if (name === 'RecordedWaveforms')
      return Response.json({ data: { rideWaveforms: data.waveforms ?? [] } });
    if (name === 'Observations')
      assert.match(query, /eventName: "ride_observation"/);
    const rows = (data[name] ?? [])
      .filter((row) => {
        const ms = row.timestamp ?? Date.parse(row.occurredAt);
        return (
          ms >= Date.parse(variables.from) && ms < Date.parse(variables.to)
        );
      })
      .slice(0, variables.limit);
    return Response.json({ data: { rows } });
  });
  return calls;
}

test('lists sessions without fetching waveforms or positions, separating corrections from arrival taps', async (t) => {
  const calls = mockTHQ(t, {
    Observations: [
      correction,
      correction,
      display,
      { ...display, sessionId: 'other', platform: 'android' },
      { ...correction, channel: 'production', sessionId: 'release' },
      observation(1600, 4, 'actual_arrival', {
        source: 'recorder_tap',
        stationId: 4,
      }),
      observation(2000, 5, 'actual_departure'),
    ],
  });
  const { sessions } = await diagnose(['--list', ...range], env);
  assert.deepEqual(
    calls.map((c) => c.name),
    ['Observations']
  );
  assert.equal(calls[0].session, null);
  assert.equal(sessions.length, 2);
  const ride = sessions.find((s) => s.sessionId === 'ride');
  assert.equal(ride.arrivalTaps, 1);
  assert.equal(ride.departureTaps, 0);
  assert.deepEqual(ride.lineIds, [11, 12]);
  assert.deepEqual(ride.corrections, [
    {
      at: iso(1500),
      sequence: 3,
      previousStationId: 1,
      stationId: 3,
      lineId: 12,
    },
  ]);
  assert.deepEqual(
    sessions.find((s) => s.sessionId === 'other').corrections,
    []
  );
});

test('joins only earlier samples, retains ties and distinguishes the displayed next station from the stored station', async (t) => {
  const calls = mockTHQ(t, {
    Observations: [
      observation(1500, 4, 'display', {
        reason: 'initial',
        stationId: 3,
        state: 'CURRENT',
      }),
      correction,
      observation(1490, 2, 'display_end'),
      display,
      correction,
      observation(1600, 5, 'actual_departure', {
        source: 'recorder_tap',
        stationId: 3,
      }),
    ],
    Positions: [{ ...fix, timestamp: 1500, stationId: 3 }, fix],
    Decisions: [
      {
        ...held,
        occurredAt: iso(1500),
        eventId: 'after',
        holdReason: 'MANUAL_CORRECTION',
      },
      { ...held, eventId: 'e2', outcome: 'STOP_DETECTED', holdReason: null },
      held,
    ],
  });
  const report = await diagnose(args, env);
  assert.ok(calls.every((c) => c.session === 'ride'));
  assert.equal(report.arrivalTaps, 0);
  assert.equal(report.departureTaps, 1);
  assert.deepEqual(report.discontinuities, []);
  assert.equal(report.corrections.length, 1);
  const [item] = report.corrections;
  assert.equal(item.previousStationId, 1);
  assert.deepEqual(item.lastDisplay, {
    at: iso(1000),
    state: 'NEXT',
    stationId: 2,
    lineId: 11,
    endedAt: iso(1490),
  });
  assert.deepEqual(item.lastLocations, [
    {
      stationId: 1,
      lineId: 11,
      state: 'moving',
      sentAt: iso(1400),
      measuredAt: iso(500),
      ageAtCorrectionMs: 1000,
      accuracyMeters: 97,
      speedKmh: 15,
    },
  ]);
  assert.deepEqual(item.lastDecisions.map((d) => d.eventId).sort(), [
    'e1',
    'e2',
  ]);
  for (const d of item.lastDecisions) {
    const event = report.timeline.find((e) => e.eventId === d.eventId);
    assert.equal(d.at, event.at);
    assert.equal(d.at, iso(1450));
  }
  assert.equal(
    item.lastDecisions.find((d) => d.eventId === 'e1').holdReason,
    'MOVING'
  );
  assert.deepEqual(
    report.timeline.filter((e) => e.stream === 'ride').map((e) => e.sequence),
    [1, 2, 3, 4, 5]
  );
  assert.equal(report.timeline.at(-1).source, 'recorder_tap');
  const times = report.timeline.map((e) => e.at);
  assert.deepEqual(times, times.toSorted());
});

test('does not carry context over a missing observation, a service change, or an earlier correction', async (t) => {
  mockTHQ(t, {
    Observations: [
      display,
      correction,
      observation(1510, 4, 'display', { state: 'CURRENT', stationId: 3 }),
      observation(1530, 5, 'manual_correction', { boundId: 6 }),
      observation(1540, 6, 'manual_correction', { boundId: 6 }),
    ],
    Positions: [fix, { ...fix, timestamp: 1520 }],
    Decisions: [held],
  });
  const result = await diagnose(args, env);
  assert.deepEqual(result.discontinuities, [
    { afterSequence: 1, nextSequence: 3 },
  ]);
  for (const item of result.corrections) {
    assert.equal(item.lastDisplay, null);
    assert.deepEqual(item.lastLocations, []);
    assert.deepEqual(item.lastDecisions, []);
  }
});

test('does not invent a fix time or treat an identical station selection as an arrival', async (t) => {
  mockTHQ(t, {
    Observations: [
      display,
      observation(1490, 2, 'display_end'),
      {
        ...correction,
        properties: { ...correction.properties, previousStationId: 3 },
      },
    ],
    Positions: [{ ...fix, coords: { locationTimestampMs: null } }],
  });
  const result = await diagnose(args, env);
  assert.equal(result.arrivalTaps, 0);
  assert.equal(result.corrections[0].lastLocations[0].ageAtCorrectionMs, null);
});

test('reports unresolved holds by stop even without marks, displays or waveforms', async (t) => {
  mockTHQ(t, {
    Decisions: [
      held,
      {
        ...held,
        occurredAt: iso(1600),
        eventId: 'e2',
        outcome: 'DISTANCE_ARRIVAL_APPLIED',
      },
      {
        ...held,
        occurredAt: iso(1700),
        eventId: 'e3',
        stopId: 'second',
        outcome: 'DISTANCE_ARRIVAL_HELD',
      },
    ],
  });
  const report = await diagnose([...args, '--replay', 'unused.js'], env);
  assert.deepEqual(report.captures, []);
  assert.deepEqual(report.counts, {
    observations: 0,
    locations: 0,
    decisions: 3,
  });
  assert.deepEqual(report.heldWithoutObservedApplication, [
    { stopId: 'second', eventIds: ['e3'] },
  ]);
  assert.deepEqual(report.corrections, []);
});

test('splits a saturated time window without losing peers at its boundary', async (t) => {
  const rows = Array.from({ length: 2001 }, (_, i) =>
    observation(i < 1000 ? 1499 : 1500, i + 1, 'display')
  );
  const calls = mockTHQ(t, { Observations: rows });
  const result = await diagnose(args, env);
  assert.equal(calls.filter((c) => c.name === 'Observations').length, 3);
  assert.equal(result.counts.observations, rows.length);
  assert.deepEqual(result.discontinuities, []);
});

test('fails visibly on irreducible truncation', async (t) => {
  mockTHQ(t, { Positions: Array(2000).fill(fix) });
  await assert.rejects(
    diagnose(['ride', iso(1400), iso(1401)], env),
    /saturated/
  );
});

test('rejects conflicting retries and cross-session data', async (t) => {
  const data = { Observations: [display, { ...display, timestamp: 1001 }] };
  mockTHQ(t, data);
  await assert.rejects(diagnose(args, env), /Conflicting/);
  data.Observations = [{ ...display, sessionId: 'other' }];
  await assert.rejects(diagnose(args, env), /Unexpected THQ session/);
});

test('rejects ambiguous ranges and partial GraphQL errors rather than reporting missing evidence', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      data: { rows: [] },
      errors: [{ message: 'access denied' }],
    })
  );
  await assert.rejects(
    diagnose(['ride', '2026-12-15T12:00:00', range[1]], env),
    /ISO times/
  );
  await assert.rejects(
    diagnose(['ride', ...range.toReversed()], env),
    /ascending/
  );
  await assert.rejects(diagnose(args, {}), /THQ_GRAPHQL_URL/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(diagnose(args, env), /access denied/);
});

test('finds long displays without corrections and does not measure through an unobserved period', async (t) => {
  mockTHQ(t, {
    Observations: [
      display,
      observation(1100, 2, 'display', {
        reason: 'change',
        state: 'ARRIVING',
        stationId: 2,
      }),
      observation(1350, 3, 'display_end'),
      observation(1750, 4, 'display', {
        reason: 'initial',
        state: 'CURRENT',
        stationId: 2,
      }),
      observation(1900, 6, 'display_end'),
      observation(1950, 7, 'display', {
        reason: 'initial',
        state: 'NEXT',
        stationId: 3,
      }),
    ],
  });
  const list = await diagnose(['--list', ...range], env);
  const report = await diagnose(args, env);
  assert.equal(report.corrections.length, 0);
  assert.deepEqual(list.sessions[0].longestDisplay, report.longestDisplay);
  assert.equal(report.longestDisplay.state, 'ARRIVING');
  assert.equal(report.longestDisplay.stationId, 2);
  assert.equal(report.longestDisplay.endedBy, 'display_end');
  assert.deepEqual(
    report.displayIntervals.map((d) => d.durationMs),
    [100, 250]
  );
});

test('resets on an initial display and does not infer an interval across a changed route or the query end', async (t) => {
  mockTHQ(t, {
    Observations: [
      display,
      observation(1200, 2, 'display', { reason: 'initial', state: 'CURRENT' }),
      observation(1400, 3, 'display', {
        reason: 'change',
        direction: 'OUTBOUND',
        state: 'NEXT',
      }),
    ],
  });
  const report = await diagnose(args, env);
  assert.deepEqual(report.displayIntervals, []);
  assert.equal(report.longestDisplay, null);
});

test('does not associate a tied fix with the next correction after an immediate redisplay', async (t) => {
  mockTHQ(t, {
    Observations: [
      display,
      observation(1450, 2, 'display_end'),
      correction,
      observation(1500, 4, 'display', {
        reason: 'initial',
        state: 'CURRENT',
        stationId: 3,
      }),
      observation(1800, 5, 'manual_correction', {
        previousStationId: 3,
        stationId: 4,
      }),
    ],
    Positions: [{ ...fix, timestamp: 1500 }],
    Decisions: [{ ...held, occurredAt: iso(1500) }],
  });
  const report = await diagnose(args, env);
  assert.equal(report.corrections[1].lastDisplay.stationId, 3);
  for (const event of report.corrections) {
    assert.deepEqual(event.lastLocations, []);
    assert.deepEqual(event.lastDecisions, []);
  }
});

test('only passes waveforms to the detector and separates replayed transitions from observed evidence', async (t) => {
  const waveforms = [
    { sessionId: 'ride', captureId: 'capture', sequence: 1, samples: [] },
  ];
  mockTHQ(t, {
    Observations: [
      display,
      observation(1300, 2, 'actual_arrival', { stationId: 3 }),
      correction,
    ],
    Decisions: [held],
    waveforms,
  });
  const replay = (...input) => {
    assert.deepEqual(input, [waveforms, 'ride', 'trial.js']);
    return [
      {
        captureId: 'capture',
        gaps: [[0, 0]],
        final: false,
        transitions: [
          { at: iso(1250), sensorMs: 9000, phase: 'stop' },
          { at: iso(2000), sensorMs: 9750, phase: 'running' },
        ],
      },
    ];
  };
  const report = await diagnose([...args, '--replay', 'trial.js'], env, replay);
  assert.deepEqual(report.captures, [
    { captureId: 'capture', gaps: [[0, 0]], final: false },
  ]);
  assert.deepEqual(
    report.timeline.map((e) => e.stream),
    ['ride', 'replay', 'ride', 'imu', 'ride']
  );
  assert.equal(report.timeline[1].at, iso(1250));
  assert.equal(report.timeline[1].sensorMs, 9000);
  assert.equal(report.arrivalTaps, 1);
  assert.equal(report.counts.decisions, 1);
  assert.deepEqual(report.outcomes, { ARRIVAL_HELD: 1 });
});
