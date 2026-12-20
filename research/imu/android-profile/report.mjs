import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const expected = {
  samples: 1250,
  decisions: 203,
  transitions: [
    [1100, 'running'],
    [111000, 'stop'],
    [121000, 'running'],
  ],
  candidates: [42600],
};
for (const { profile } of rows) {
  const { computeMs, p95SampleMs, ...decisions } = profile;
  assert.deepEqual(decisions, expected);
  assert.ok(computeMs > 0 && p95SampleMs > 0);
}

function summarize(engine) {
  const runs = rows.filter((row) => row.engine === engine && row.iteration > 0);
  assert.equal(runs.length, 20);
  function median(value) {
    const sorted = runs.map(value).sort((a, b) => a - b);
    assert.ok(sorted.every((v) => Number.isFinite(v) && v > 0));
    return (sorted[9] + sorted[10]) / 2;
  }
  return {
    runs: runs.length,
    wallMs: median((r) => r.wallMs),
    cpuMs: median((r) => r.cpuMs),
    cpuPercentOfOneCore: median((r) => (100 * r.cpuMs) / r.wallMs),
    threadMs: median((r) => r.threadMs),
    computeMs: median((r) => r.profile.computeMs),
    p95SampleMs: median((r) => r.profile.p95SampleMs),
  };
}
console.log(
  JSON.stringify(
    {
      ...expected,
      typescript: summarize('typescript'),
      rust: summarize('rust'),
    },
    null,
    2
  )
);
