import assert from 'node:assert/strict';
import test from 'node:test';
import { listCaptures } from './replay-thq-waveform.mjs';

test('resumes after the last displayed capture when timestamps are equal', async (t) => {
  const captures = Array.from({ length: 102 }, (_, i) => ({
    firstTimestamp: 1000,
    lastTimestamp: 1000,
    sessionId: 'ride',
    captureId: String(i).padStart(3, '0'),
    batchCount: 1,
  }));
  const cursor = { firstTimestamp: 1000, sessionId: 'ride', captureId: '099' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { variables } = JSON.parse(options.body);
    requests.push(variables);
    const rows = variables.after ? captures.slice(100) : captures.slice(0, 101);
    return Response.json({ data: { rideWaveformCaptures: rows } });
  });
  const args = ['http://localhost', 'observer', 1000, 1001];
  const first = await listCaptures(...args);
  assert.equal(first.truncated, true);
  assert.deepEqual(first.nextCursor, cursor);
  const last = await listCaptures(...args, first.nextCursor);
  assert.deepEqual(last, { captures: captures.slice(100), truncated: false });
  assert.deepEqual([...first.captures, ...last.captures], captures);
  const range = {
    from: new Date(1000).toISOString(),
    to: new Date(1001).toISOString(),
    limit: 101,
  };
  assert.deepEqual(requests, [
    { ...range, after: null },
    { ...range, after: cursor },
  ]);
});

test('normal scoring of a linked export drops disabled labels and preserves raw data', async (t) => {
  const { curatedRecording } = await import('../../utils/imu-replay/curated-recording.cjs');
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const {query, variables} = JSON.parse(options.body);
    assert.equal(variables.session, 'ride');
    assert.doesNotMatch(query, /includeDisabled/);
    return Response.json({data:{rideLabels:[{labelId:'active'}]}});
  });
  const oldUrl = process.env.THQ_GRAPHQL_URL, oldToken = process.env.THQ_OBSERVER_AUTH_TOKEN;
  process.env.THQ_GRAPHQL_URL = 'http://localhost';
  process.env.THQ_OBSERVER_AUTH_TOKEN = 'observer';
  t.after(() => {
    for (const [k,v] of [['THQ_GRAPHQL_URL',oldUrl],['THQ_OBSERVER_AUTH_TOKEN',oldToken]]) {
      if (v == null) delete process.env[k]; else process.env[k] = v;
    }
  });
  const recording = {telemetrySessionId:'ride', actualLabels:[
    {id:'deleted',kind:'actual_departure',legIndex:0,atMs:1},
    {id:'active',kind:'actual_arrival',legIndex:0,atMs:2}],
    legs:[{actualDepartureAtMs:1}],events:[{kind:'arrival',legIndex:0,atMs:2}],motion:[1,2]};
  const scored = await curatedRecording(recording);
  assert.equal(scored.legs[0].actualDepartureAtMs, undefined);
  assert.equal(recording.legs[0].actualDepartureAtMs, 1);
  assert.deepEqual(scored.events, recording.events);
  assert.deepEqual(scored.motion, recording.motion);
});
