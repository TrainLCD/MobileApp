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
