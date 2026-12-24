// Read-only investigation of Canary rides, including rides without arrival taps.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  fetchWaveforms,
  replayWaveforms,
  request,
  timeRange,
} from '../research/imu/replay-thq-waveform.mjs';

const usage = `node scripts/diagnose-thq-ride.mjs --list FROM TO
node scripts/diagnose-thq-ride.mjs SESSION_ID FROM TO [--replay path/to/imuStopTrial.js]
Use ISO times with a time zone. Set THQ_GRAPHQL_URL and THQ_OBSERVER_AUTH_TOKEN.`;

// THQ caps these three histories at 2,000 rows. Unlike waveforms they have
// no cursor. Split half-open windows, never discard peers at a page boundary.
const limit = 2000;
const histories = {
  observations: `query Observations($session: String, $from: DateTime!, $to: DateTime!, $limit: Int!) {
    rows: interactionEvents(sessionId: $session, eventName: "ride_observation", from: $from, to: $to, limit: $limit) {
      sessionId channel platform appVersion timestamp properties
    }
  }`,
  locations: `query Positions($session: String!, $from: DateTime!, $to: DateTime!, $limit: Int!) {
    rows: locations(sessionId: $session, from: $from, to: $to, limit: $limit) {
      sessionId channel timestamp lineId stationId state
      coords { locationTimestampMs accuracy speed }
    }
  }`,
  decisions: `query Decisions($session: String!, $from: DateTime!, $to: DateTime!, $limit: Int!) {
    rows: imuArrivalDecisions(sessionId: $session, from: $from, to: $to, limit: $limit) {
      sessionId channel occurredAt eventId stopId originStationId targetStationId
      outcome holdReason etaSeconds elapsedSeconds fixAgeMs fixAccuracyMeters fixSpeedMps
    }
  }`,
};

const iso = (ms) => new Date(ms).toISOString();
const byTime = (a, b) => a.timestamp - b.timestamp;

async function history(query, endpoint, token, session, from, to) {
  const { rows } = await request(endpoint, token, query, {
    session,
    ...timeRange(from, to),
    limit,
  });
  if (rows.length >= limit) {
    assert.ok(to - from > 1, 'THQ history is saturated at one millisecond.');
    const mid = from + Math.floor((to - from) / 2);
    const first = await history(query, endpoint, token, session, from, mid);
    return first.concat(
      await history(query, endpoint, token, session, mid, to)
    );
  }
  const result = [];
  for (const { sessionId, channel, ...row } of rows) {
    if (channel !== 'canary') continue;
    assert.ok(
      sessionId && (!session || session === sessionId),
      'Unexpected THQ session'
    );
    const timestamp = row.timestamp ?? Date.parse(row.occurredAt);
    assert.ok(
      Number.isSafeInteger(timestamp) && timestamp >= from && timestamp < to,
      'THQ event outside the requested time range'
    );
    result.push({ sessionId, ...row, timestamp });
  }
  return result.sort(byTime);
}

function groupObservations(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const { sessionId, properties: p } = row;
    assert.ok(
      Number.isSafeInteger(p?.sequence) && p.sequence > 0 && p.kind,
      'Missing ride observation sequence or kind'
    );
    if (!grouped.has(sessionId)) grouped.set(sessionId, new Map());
    const events = grouped.get(sessionId);
    const previous = events.get(p.sequence);
    if (previous)
      assert.deepEqual(previous, row, 'Conflicting ride observation retry');
    else events.set(p.sequence, row);
  }
  return [...grouped].map(([sessionId, events]) => ({
    sessionId,
    observations: [...events.values()].sort(
      (a, b) => byTime(a, b) || a.properties.sequence - b.properties.sequence
    ),
  }));
}

const routeKeys = [
  'rideId',
  'routeRevision',
  'selectedLineId',
  'boundId',
  'direction',
  'selectedTrainGroupId',
  'selectedTrainTypeId',
  'autoMode',
];

// Interactions have sequence numbers, but the other streams can have ties.
// Keep every event at the last strictly earlier time, never pick a winner by
// database order or include a sample that might already reflect the correction.
function preceding(rows) {
  let index = 0;
  let latest = [];
  return (since, until) => {
    while (rows[index]?.timestamp < until) {
      const row = rows[index++];
      if (row.timestamp !== latest[0]?.timestamp) latest = [];
      latest.push(row);
    }
    return latest[0]?.timestamp >= since ? latest : [];
  };
}

function correctionDetails(locations, decisions) {
  const precedingLocations = preceding(locations);
  const precedingDecisions = preceding(decisions);
  return (since, timestamp, display) => ({
    lastDisplay: display,
    lastLocations: precedingLocations(since, timestamp).map((fix) => {
      const measured = fix.coords.locationTimestampMs;
      return {
        sentAt: iso(fix.timestamp),
        stationId: fix.stationId,
        lineId: fix.lineId,
        state: fix.state,
        measuredAt: measured == null ? null : iso(measured),
        ageAtCorrectionMs:
          measured != null && measured <= timestamp
            ? timestamp - measured
            : null,
        accuracyMeters: fix.coords.accuracy,
        speedKmh: fix.coords.speed,
      };
    }),
    lastDecisions: precedingDecisions(since, timestamp).map((d) => ({
      at: iso(d.timestamp),
      eventId: d.eventId,
      outcome: d.outcome,
      holdReason: d.holdReason,
      originStationId: d.originStationId,
      targetStationId: d.targetStationId,
    })),
  });
}

// Keep the last *observed* display, including when it ended under settings.
// Neither a correction nor an IMU stop establishes the actual time of arrival.
function describeSession(sessionId, observations, details) {
  const lines = new Set();
  const corrections = [];
  const displayIntervals = [];
  let arrivalTaps = 0;
  let departureTaps = 0;
  const discontinuities = [];
  let previous;
  let display = null;
  let since = Number.NEGATIVE_INFINITY;
  for (const { timestamp, properties: p } of observations) {
    for (const id of [p.selectedLineId, p.lineId]) {
      if (id != null) lines.add(id);
    }
    if (p.kind === 'actual_arrival') arrivalTaps++;
    if (p.kind === 'actual_departure') departureTaps++;
    const gap = previous && p.sequence !== previous.sequence + 1;
    if (gap)
      discontinuities.push({
        afterSequence: previous.sequence,
        nextSequence: p.sequence,
      });
    if (
      !previous ||
      gap ||
      routeKeys.some((key) => previous[key] !== p[key]) ||
      (p.kind === 'display' && p.reason !== 'change')
    ) {
      display = null;
      since = Math.max(since, timestamp);
    }
    previous = p;
    // A visible interval needs two observed boundaries. In particular the end
    // of the query window is not a display event.
    if (
      display &&
      !display.endedAt &&
      (p.kind === 'display' || p.kind === 'display_end')
    ) {
      display.endedAt = iso(timestamp);
      displayIntervals.push({
        ...display,
        durationMs: timestamp - Date.parse(display.at),
        endedBy: p.kind,
      });
    }
    if (p.kind === 'display') {
      display = {
        at: iso(timestamp),
        state: p.state,
        stationId: p.stationId,
        lineId: p.lineId,
        endedAt: null,
      };
    }
    if (p.kind !== 'manual_correction') continue;

    corrections.push({
      at: iso(timestamp),
      sequence: p.sequence,
      previousStationId: p.previousStationId,
      stationId: p.stationId,
      lineId: p.lineId,
      ...details?.(since, timestamp, display),
    });
    display = null;
    // A new display can commit in the correction's millisecond. Don't
    // reassign tied location/IMU events to the next interval either.
    since = timestamp + 1;
  }
  const first = observations[0];
  const last = observations.at(-1);
  const longestDisplay = displayIntervals.reduce(
    (longest, interval) =>
      !longest || interval.durationMs > longest.durationMs ? interval : longest,
    null
  );
  return {
    sessionId,
    platform: first?.platform ?? null,
    appVersion: first?.appVersion ?? null,
    firstAt: first ? iso(first.timestamp) : null,
    lastAt: last ? iso(last.timestamp) : null,
    lineIds: [...lines],
    arrivalTaps,
    departureTaps,
    corrections,
    longestDisplay,
    discontinuities,
    ...(details && { displayIntervals }),
  };
}

function decisionSummary(decisions) {
  const outcomes = {};
  const stops = new Map();
  for (const d of decisions) {
    outcomes[d.outcome] = (outcomes[d.outcome] ?? 0) + 1;
    if (!stops.has(d.stopId)) stops.set(d.stopId, { held: [], applied: [] });
    const stop = stops.get(d.stopId);
    if (d.outcome.endsWith('_HELD')) stop.held.push(d.eventId);
    if (d.outcome.endsWith('_APPLIED')) stop.applied.push(d.eventId);
  }
  return {
    outcomes,
    heldWithoutObservedApplication: [...stops]
      .filter(([, stop]) => stop.held.length && !stop.applied.length)
      .map(([stopId, stop]) => ({ stopId, eventIds: stop.held })),
  };
}

export async function diagnose(
  args,
  env = process.env,
  replay = replayWaveforms
) {
  const [id, start, end, flag, trial] = args;
  const list = id === '--list';
  assert.ok(
    id?.trim() &&
      (list || !id.startsWith('-')) &&
      (args.length === 3 ||
        (!list && flag === '--replay' && args.length === 5 && trial)),
    usage
  );
  for (const time of [start, end])
    assert.match(time, /T.*(?:Z|[+-]\d\d:\d\d)$/, usage);
  const from = Date.parse(start);
  const to = Date.parse(end);
  const range = timeRange(from, to);
  const endpoint = env.THQ_GRAPHQL_URL;
  const token = env.THQ_OBSERVER_AUTH_TOKEN ?? env.THQ_OBSERVER_TOKEN;
  assert.ok(endpoint && token, usage);
  const params = [endpoint, token, list ? null : id, from, to];
  const rides = groupObservations(
    await history(histories.observations, ...params)
  );
  if (list)
    return {
      ...range,
      sessions: rides.map(({ sessionId, observations }) =>
        describeSession(sessionId, observations)
      ),
    };

  const [locations, decisions] = await Promise.all([
    history(histories.locations, ...params),
    history(histories.decisions, ...params),
  ]);
  const observations = rides[0]?.observations ?? [];
  const timeline = [
    ...observations.map(({ timestamp, properties, platform, appVersion }) => ({
      platform,
      appVersion,
      ...properties,
      timestamp,
      stream: 'ride',
    })),
    ...locations.map(({ sessionId, ...row }) => ({
      ...row,
      stream: 'location',
    })),
    ...decisions.map(({ sessionId, occurredAt, ...row }) => ({
      ...row,
      stream: 'imu',
    })),
  ];
  let captures = null;
  if (trial) {
    const batches = await fetchWaveforms(...params);
    const results = batches.length ? replay(batches, id, trial) : [];
    captures = results.map(({ transitions, ...capture }) => {
      for (const { at, phase, sensorMs } of transitions) {
        const timestamp = Date.parse(at);
        if (timestamp >= from && timestamp < to) {
          timeline.push({
            timestamp,
            stream: 'replay',
            captureId: capture.captureId,
            phase,
            sensorMs,
          });
        }
      }
      return capture;
    });
  }
  return {
    ...range,
    ...describeSession(
      id,
      observations,
      correctionDetails(locations, decisions)
    ),
    counts: {
      observations: observations.length,
      locations: locations.length,
      decisions: decisions.length,
    },
    ...decisionSummary(decisions),
    captures,
    timeline: timeline
      .sort(byTime)
      .map(({ timestamp, ...item }) => ({ ...item, at: iso(timestamp) })),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.argv[2] === '--help') console.log(usage);
  else {
    try {
      console.log(
        JSON.stringify(await diagnose(process.argv.slice(2)), null, 2)
      );
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
