import assert from 'node:assert/strict';
import test from 'node:test';
import { compareCaptures, scoreRide } from './ride-evaluation.mjs';
import {
  alignAndroid,
  annotateCapture,
  candidates,
  quietWindows,
  sensorClocks,
} from './waveform-evidence.mjs';

function fixture() {
  const marks = [];
  const labels = [];
  const push = (ms, kind, extra = {}) => {
    const sequence = marks.length + 1;
    marks.push({ ms, sequence, kind, rideId: 4, routeRevision: 1, ...extra });
    if (kind.startsWith('actual_'))
      labels.push({ labelId: `label/${ms}-${sequence}` });
  };
  const display = (ms, state, stationId) =>
    push(ms, 'display', { state, stationId, reason: 'change' });
  const mark = (ms, kind, id) =>
    push(ms, kind, { stationId: id, visitId: `v${id}`, stationName: `S${id}` });
  const visits = [1, 2, 3, 4].map((id, index) => ({
    served: true,
    index,
    platforms: [{ id, served: true }],
  }));
  push(0, 'route', { visits: JSON.stringify(visits) });
  mark(10, 'actual_departure', 1);
  display(50, 'ARRIVING', 2);
  display(60, 'NEXT', 2);
  mark(100, 'actual_arrival', 2);
  mark(200, 'actual_departure', 2);
  display(210, 'ARRIVING', 3);
  mark(300, 'actual_arrival', 3);
  display(320, 'CURRENT', 3);
  display(380, 'NEXT', 4);
  mark(400, 'actual_departure', 3);
  return { marks, labels };
}
test('measures dwell, early departure, cancelled approach and unaided recovery', () => {
  const { marks, labels } = fixture();
  const [report] = scoreRide(marks, labels);
  assert.equal(report.evaluated, 2);
  assert.equal(report.missed, 1);
  assert.deepEqual(report.rows[0].cancelled, [60]);
  const restored = report.rows[1];
  assert.equal(restored.restoredAfter, 'v2');
  assert.equal(restored.firstOffsetMs, 20);
  assert.equal(restored.correctMs, 60);
  assert.equal(restored.approachMs, 210);
  assert.equal(restored.nextOffsetMs, -20);
});
test('excluded or incomplete labels, invisible screens and sequence gaps are not failures', () => {
  const { marks, labels } = fixture();
  labels.at(-1).excluded = true;
  assert.equal(scoreRide(marks, labels)[0].evaluated, 1);
  marks[3].kind = 'display_end';
  assert.equal(scoreRide(marks, labels)[0].evaluated, 0);
  marks.splice(3, 1);
  assert.ok(scoreRide(marks, labels).every((r) => !r.evaluated));
});
test('a manual correction cannot earn automatic recovery credit', () => {
  const { marks, labels } = fixture();
  marks[6].kind = 'manual_correction';
  const sections = scoreRide(marks, labels);
  assert.equal(sections[1].manual, true);
  assert.equal(sections[1].rows[0].restoredAfter, undefined);
});
test('route changes inside a batch, missing batches and repeated stops stay distinct', () => {
  const context = { rideId: 4, routeRevision: 1 };
  const ranges = JSON.stringify([
    { offset: 0, context },
    { offset: 1, context: { ...context, routeRevision: 2 } },
  ]);
  const sections = annotateCapture(
    new Map([
      [0, { samples: [[], []] }],
      [2, { samples: [[]] }],
    ]),
    [
      {
        kind: 'waveform',
        captureId: 'c',
        batch: 0,
        count: 2,
        ranges,
        android: '[]',
      },
    ],
    'c'
  );
  assert.equal(sections.length, 3);
  const rows = ['running', 'stop', 'running', 'stop', 'running'].map(
    (phase, i) => ({
      phase,
      context,
      at: new Date(i * 10).toISOString(),
      segment: 0,
      sample: [0, i],
    })
  );
  const result = candidates(rows, [
    { ...context, ...fixture().marks[0] },
    { ...context, ms: 11, kind: 'manual_correction', stationId: 2 },
    { ...context, ms: 31, kind: 'visit', visitSource: 'gps', originId: 2 },
  ]);
  assert.deepEqual(
    result.map((r) => r.stationIndex),
    [null, 1]
  );
  rows.at(-1).segment = 1;
  assert.equal(candidates(rows, []).length, 1);
});
test('Android alignment needs both endpoints and never extrapolates or crosses a gap', () => {
  const rows = [0, 0.1, 0.2, 1].map((timestamp) => ({
    acceleration: { timestamp: timestamp + 0.05 },
    rawAccelerometer: { x: timestamp, y: 0, z: 9.8, timestamp },
    rawGravity: { x: 0, y: 0, z: 9.8, timestamp },
    rotationRate: { alpha: timestamp, beta: 0, gamma: 0, timestamp },
  }));
  const aligned = alignAndroid(rows, 0.5);
  assert.equal(aligned[0].accelerationIncludingGravity.x, 0.05);
  assert.equal(aligned[0].accelerationIncludingGravity.z, -9.8);
  assert.equal(aligned[0].rotationRate.alpha, 0.05);
  assert.equal(aligned[2], null);
  assert.equal(aligned[3], null);
});

test('extracts a quiet interval without a classifier stop or labels, but never across missing input', () => {
  function scan(broken) {
    const scan = quietWindows({
      DEPARTURE_ACCEL: 0.3,
      DEPARTURE_SECONDS: 1,
      MAX_ROTATION_DEG_PER_SECOND: 15,
    });
    for (let i = 0; i <= 60; i++) {
      scan.add(
        {
          acceleration: { x: i < 15 || i >= 45 ? 0.55 : 0, y: 0, z: 0 },
          rotationDegPerSecond: 0,
        },
        {
          sensorMs: i * 100,
          wallMs: i * 100,
          segment: broken && i >= 30 ? 1 : 0,
        }
      );
    }
    return candidates(scan.transitions, []);
  }
  assert.deepEqual(
    scan(false).map((r) => [r.start, r.end, r.stationIndex]),
    [[1500, 4500, null]]
  );
  assert.equal(scan(true).length, 0);
});
test('Android clocks distinguish reuse from delivery delay and component skew', () => {
  const rows = [1, 1.1].map((timestamp) => ({
    sample: ['motion', 100, { acceleration: { timestamp } }],
    reading: {
      rawGravity: { timestamp: 1 },
      gravityReceivedMs: 1010,
      linearReceivedMs: timestamp * 1000 + 5,
    },
  }));
  const { gravity, linear } = sensorClocks([rows]);
  assert.equal(gravity.same, 1);
  assert.equal(gravity.readings, 1);
  assert.equal(gravity.meanDelayMs, 10);
  assert.equal(Math.round(gravity.meanSkewMs), 50);
  assert.equal(linear.meanDelayMs, 5);
});

test('does not offset a lost arrival with a newly matched departure', () => {
  const report = (matched) => [
    {
      captureId: 'c',
      labelScores: [
        { labelId: 'a', kind: 'actual_arrival', timestamp: 10, matched },
        {
          labelId: 'b',
          kind: 'actual_departure',
          timestamp: 30,
          matched: !matched,
        },
      ],
    },
  ];
  const [diff] = compareCaptures(report(true), report(false));
  assert.deepEqual(diff.lost, [{ labelId: 'a', kind: 'actual_arrival' }]);
  assert.deepEqual(diff.gained, [{ labelId: 'b', kind: 'actual_departure' }]);
  assert.throws(() => compareCaptures(report(true), []));
});
test('scores visible jumps and separate notification and speech attempts', () => {
  const { marks } = fixture();
  const before = marks.findIndex((e) => e.ms === 320);
  const common = { rideId: 4, routeRevision: 1, stationId: 3 };
  marks.splice(
    before,
    0,
    ...[
      { kind: 'notification', state: 'ARRIVED', ms: 302 },
      { kind: 'notification', state: 'ARRIVED', ms: 303 },
      { kind: 'speech', state: 'ARRIVING', ms: 305 },
      {
        kind: 'display',
        reason: 'change',
        state: 'CURRENT',
        stationId: 1,
        ms: 310,
      },
    ].map((e) => ({ ...common, ...e }))
  );
  marks.forEach((e, i) => {
    e.sequence = i + 1;
  });
  const effective = marks
    .filter((e) => e.kind.startsWith('actual_'))
    .map((e) => ({ labelId: `label/${e.ms}-${e.sequence}` }));
  const [result] = scoreRide(marks, effective);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.rows[1].outputCounts, {
    arrivalRequests: 2,
    approachRequests: 0,
    approachSpeech: 1,
    nextSpeech: 0,
  });
});

test('only scores a running interval with continuous display coverage', () => {
  const { marks, labels } = fixture();
  const [report] = scoreRide(marks, labels);
  // The screen opened after the first departure, but stayed visible on the second leg.
  assert.equal(report.rows[0].arrivalsDuringRun, undefined);
  assert.deepEqual(report.rows[1].arrivalsDuringRun, []);
  assert.equal(report.runningIntervals, 1);
  marks.find((e) => e.ms === 210).kind = 'display_end';
  assert.equal(scoreRide(marks, labels)[0].runningIntervals, 0);
});

test('ignores an intermediate commit and distinguishes both directions at a loop boundary', () => {
  const { marks } = fixture();
  const route = { ...marks[0], isLoopLine: true };
  const displays = [
    [10, 4],
    [20, 2],
    [20, 1],
    [30, 4],
  ].map(([ms, stationId], i) => ({
    rideId: 4,
    routeRevision: 1,
    ms,
    sequence: i + 2,
    kind: 'display',
    reason: 'change',
    state: 'CURRENT',
    stationId,
  }));
  const [report] = scoreRide(
    [
      route,
      ...displays,
      { rideId: 4, routeRevision: 1, ms: 40, sequence: 6, kind: 'display_end' },
    ],
    []
  );
  assert.equal(report.skipped, 0);
  assert.equal(report.backwards, 1);
});

test('a gap splits display coverage but keeps aliases only in the same ride and revision', () => {
  const { marks, labels } = fixture();
  const visits = JSON.parse(marks[0].visits);
  visits[2].platforms.push({ id: 303, served: true });
  marks[0].visits = JSON.stringify(visits);
  marks[8].stationId = 303;
  marks.splice(5, 1);
  const [before, after] = scoreRide(marks, labels);
  assert.equal(before.evaluated, 0);
  assert.equal(after.rows[0].correctMs, 60);
  assert.equal(after.rows[0].restoredAfter, undefined);
  for (const key of ['rideId', 'routeRevision']) {
    const changed = marks.map((m, i) =>
      i < 5 ? m : { ...m, [key]: m[key] + 1 }
    );
    assert.equal(scoreRide(changed, labels)[1].rows[0].correctMs, 0);
  }
});

test('window and latency metadata preserve dwell, skipped visits and label scoring', () => {
  const { marks, labels } = fixture();
  const timed = marks.map((row) =>
    row.kind === 'display'
      ? { ...row, runId: 'live', windowIndex: row.ms < 200 ? 1 : 2, trigger: 'gps', latencyMs: 12 }
      : row
  );
  assert.deepEqual(scoreRide(timed, labels), scoreRide(marks, labels));
});
