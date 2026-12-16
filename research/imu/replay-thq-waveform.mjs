// Replay one session with the same native timestamp checks and stop detector as the app.
import { scoringLabels } from '../../utils/imu-replay/curated-recording.cjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const pageSize = 8;
const query = `query RecordedWaveforms($session: String!, $from: DateTime!, $to: DateTime!, $after: WaveformCursor, $limit: Int!) {
  rideWaveforms(sessionId: $session, from: $from, to: $to, after: $after, limit: $limit) {
    sessionId captureId sequence final samples version
  }
}`;

export async function request(endpoint, token, query, variables) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`THQ returned HTTP ${response.status}`);
  const { data, errors } = await response.json();
  if (errors?.length) throw new Error(errors.map((e) => e.message).join('\n'));
  return data;
}

export function timeRange(from, to) {
  assert.ok(
    Number.isSafeInteger(from) && Number.isSafeInteger(to) && from < to,
    'Specify an ascending time range with a time zone.'
  );
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

export async function listCaptures(endpoint, token, from, to, after = null) {
  const pageLimit = 100;
  const { rideWaveformCaptures } = await request(
    endpoint,
    token,
    `query Captures($from:DateTime!,$to:DateTime!,$after:WaveformCaptureCursor,$limit:Int!) {
      rideWaveformCaptures(from:$from,to:$to,after:$after,limit:$limit){sessionId captureId firstTimestamp lastTimestamp batchCount}
    }`,
    { ...timeRange(from, to), after, limit: pageLimit + 1 }
  );
  if (rideWaveformCaptures.length <= pageLimit)
    return { captures: rideWaveformCaptures, truncated: false };
  const captures = rideWaveformCaptures.slice(0, pageLimit);
  const { firstTimestamp, sessionId, captureId } = captures.at(-1);
  return {
    captures,
    truncated: true,
    nextCursor: { firstTimestamp, sessionId, captureId },
  };
}

export async function fetchWaveforms(endpoint, token, session, from, to) {
  assert.ok(session, 'Specify a session ID.');
  const range = timeRange(from, to);
  const result = [];
  let after = null;
  for (;;) {
    const { rideWaveforms: rows } = await request(endpoint, token, query, {
      ...range,
      session,
      limit: pageSize,
      after,
    });
    result.push(...rows);
    if (rows.length < pageSize) return result;
    const { captureId, sequence } = rows.at(-1);
    assert.ok(
      !after || captureId !== after.captureId || sequence !== after.sequence,
      'Waveform cursor did not advance'
    );
    after = { captureId, sequence };
  }
}

export function replayWaveforms(rows, session, compiledTrial, labels = []) {
  assert.ok(rows.length, 'No waveform batches in this session and time range.');
  const require = createRequire(resolve(compiledTrial));
  const { ImuStopTrial } = require(resolve(compiledTrial));
  const { readMotionSample } = require('./imuShadowSensor.js');
  const { MAX_GAP_SECONDS } = require('./imuShadow.js');
  const { BarometerWindow } = require('./barometerWindow.js');
  const captures = new Map();
  for (const row of rows) {
    assert.ok(
      row.sessionId === session && row.version === 1,
      'Unexpected waveform session or version'
    );
    const { captureId, sequence, samples, final } = row;
    assert.ok(
      typeof captureId === 'string' &&
        captureId &&
        Number.isSafeInteger(sequence) &&
        sequence >= 0 &&
        typeof final === 'boolean' &&
        Array.isArray(samples),
      'Invalid waveform batch'
    );
    let chunks = captures.get(captureId);
    if (!chunks) {
      chunks = new Map();
      captures.set(captureId, chunks);
    }
    const prior = chunks.get(sequence);
    if (prior)
      assert.deepEqual(
        prior,
        { samples, final },
        'Conflicting copies of a batch'
      );
    chunks.set(sequence, { samples, final });
  }
  const results = [];
  for (const [captureId, chunks] of captures) {
    let expected = 0;
    let final = false;
    let trial = new ImuStopTrial();
    let pressure = new BarometerWindow();
    let phase = 'waiting';
    const transitions = [];
    let firstMotion = Infinity;
    let lastMotion = -Infinity;
    const gaps = [];
    const motionGaps = [];
    let previousMs = null;
    const counts = { motion: 0, field: 0, pressure: 0, observations: 0 };
    for (const [seq, chunk] of [...chunks].sort(([a], [b]) => a - b)) {
      assert.ok(!final, 'Received batches after the end of a capture');
      if (seq !== expected) {
        gaps.push([expected, seq - 1]);
        trial = new ImuStopTrial();
        pressure = new BarometerWindow();
        previousMs = null;
        phase = 'waiting';
      }
      expected = seq + 1;
      final = chunk.final;
      for (const [kind, wallMs, ...data] of chunk.samples) {
        switch (kind) {
          case 'field': {
            const [seconds, x, y, z] = data;
            if (data.every(Number.isFinite))
              trial.addField(seconds * 1000, Math.hypot(x, y, z));
            counts.field++;
            break;
          }
          case 'pressure': {
            const [seconds, hpa] = data;
            if (data.every(Number.isFinite)) pressure.add(seconds * 1000, hpa);
            counts.pressure++;
            break;
          }
          case 'motion': {
            counts.motion++;
            firstMotion = Math.min(firstMotion, wallMs);
            lastMotion = Math.max(lastMotion, wallMs);
            const motion = readMotionSample(data[0]);
            if (!motion) break;
            if (
              previousMs != null &&
              motion.timeMs - previousMs > MAX_GAP_SECONDS * 1000
            ) {
              motionGaps.push([previousMs, motion.timeMs]);
            }
            previousMs = motion.timeMs;
            const obs = trial.step(motion, true, undefined, pressure);
            if (!obs) break;
            counts.observations++;
            const next = obs.assistedPhase ?? obs.guardedRestart;
            if (phase !== next) {
              phase = next;
              transitions.push({
                at: new Date(wallMs).toISOString(),
                sensorMs: motion.timeMs,
                phase,
              });
            }
            break;
          }
          default:
            throw new Error(`Unknown waveform stream: ${kind}`);
        }
      }
    }
    results.push({
      captureId,
      batches: chunks.size,
      final,
      gaps,
      motionGaps,
      counts,
      transitions,
      labelScores: labels.filter((row) => row.timestamp >= firstMotion && row.timestamp <= lastMotion)
        .map(({labelId, kind, timestamp}) => {
          const phase = kind === 'actual_arrival' ? 'stop' : 'running';
          const hits = transitions.filter((t) => t.phase === phase)
            .map((t) => Date.parse(t.at) - timestamp)
            .filter((delta) => Math.abs(delta) <= 5000)
            .sort((a,b) => Math.abs(a) - Math.abs(b));
          return { labelId, kind, timestamp, matched: hits.length > 0, errorMs: hits[0] ?? null };
        }),
    });
  }
  return results;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  const { THQ_GRAPHQL_URL } = process.env;
  const token =
    process.env.THQ_OBSERVER_AUTH_TOKEN ?? process.env.THQ_OBSERVER_TOKEN;
  assert.ok(
    THQ_GRAPHQL_URL && token,
    'Set THQ_GRAPHQL_URL and THQ_OBSERVER_AUTH_TOKEN.'
  );
  let result;
  if (args[0] === '--list') {
    const [, from, to, flag, cursor] = args;
    assert.ok(
      args.length === 3 || (args.length === 5 && flag === '--after'),
      'Supply --list from to [--after cursorJSON].'
    );
    result = await listCaptures(
      THQ_GRAPHQL_URL,
      token,
      Date.parse(from),
      Date.parse(to),
      cursor === undefined ? null : JSON.parse(cursor)
    );
  } else {
    const [compiledTrial, session, from, to] = args;
    assert.ok(
      compiledTrial && session && from && to,
      'Supply compiledTrial session from to, or --list from to.'
    );
    const rows = await fetchWaveforms(
      THQ_GRAPHQL_URL,
      token,
      session,
      Date.parse(from),
      Date.parse(to)
    );
    result = replayWaveforms(rows, session, compiledTrial, await scoringLabels(THQ_GRAPHQL_URL, token, session));
  }
  console.log(JSON.stringify(result, null, 2));
}
