// Replay one session with the same native timestamp checks and stop detector as the app.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const eventName = 'ride_waveform_v1';
const pageSize = 16; // Waveform rows can be tens of kilobytes each.
const query = `query RideWaveform($session: String!, $from: DateTime!, $to: DateTime!, $limit: Int!) {
  interactionEvents(sessionId: $session, eventName: "ride_waveform_v1", from: $from, to: $to, limit: $limit) {
    sessionId eventName properties timestamp
  }
}`;

export async function fetchWaveforms(endpoint, token, session, from, to) {
  assert.ok(
    session &&
      Number.isSafeInteger(from) &&
      Number.isSafeInteger(to) &&
      from < to,
    'Specify a session and an ascending time range with a time zone.'
  );
  const request = async (start, end) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        variables: {
          session,
          from: new Date(start).toISOString(),
          to: new Date(end).toISOString(),
          limit: pageSize,
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`THQ returned HTTP ${response.status}`);
    const { data, errors } = await response.json();
    if (errors?.length)
      throw new Error(errors.map((e) => e.message).join('\n'));
    const rows = data.interactionEvents;
    if (rows.length < pageSize) return rows;
    // Do not skip a retry or a second capture sharing the page boundary's timestamp.
    if (end - start <= 1)
      throw new Error('Too many batches at one timestamp to read them all.');
    const middle = start + Math.floor((end - start) / 2);
    return (await request(start, middle)).concat(await request(middle, end));
  };
  return request(from, to);
}

export function replayWaveforms(rows, session, compiledTrial) {
  assert.ok(rows.length, 'No waveform batches in this session and time range.');
  const require = createRequire(resolve(compiledTrial));
  const { ImuStopTrial } = require(resolve(compiledTrial));
  const { readMotionSample } = require('./imuShadowSensor.js');
  const { MAX_GAP_SECONDS } = require('./imuShadow.js');
  const { BarometerWindow } = require('./barometerWindow.js');
  const captures = new Map();
  for (const row of rows) {
    assert.ok(
      row.sessionId === session && row.eventName === eventName,
      'Unexpected event'
    );
    const { captureId, sequence, samples, final } = row.properties;
    assert.ok(
      typeof captureId === 'string' &&
        captureId &&
        Number.isSafeInteger(sequence) &&
        sequence >= 0 &&
        typeof final === 'boolean' &&
        typeof samples === 'string',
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
      for (const [kind, wallMs, ...data] of JSON.parse(chunk.samples)) {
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
    });
  }
  return results;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [compiledTrial, session, from, to] = process.argv.slice(2);
  const { THQ_GRAPHQL_URL, THQ_OBSERVER_TOKEN } = process.env;
  assert.ok(
    THQ_GRAPHQL_URL &&
      THQ_OBSERVER_TOKEN &&
      compiledTrial &&
      session &&
      from &&
      to,
    'Set THQ_GRAPHQL_URL and THQ_OBSERVER_TOKEN, then supply compiledTrial session from to.'
  );
  const rows = await fetchWaveforms(
    THQ_GRAPHQL_URL,
    THQ_OBSERVER_TOKEN,
    session,
    Date.parse(from),
    Date.parse(to)
  );
  console.log(
    JSON.stringify(replayWaveforms(rows, session, compiledTrial), null, 2)
  );
}
