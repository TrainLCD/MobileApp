import { BarometerWindow } from './barometerWindow';

it('requires continuous measurements, uses hysteresis for pressure variation, and expires old evidence', () => {
  const detector = new BarometerWindow();
  for (let t = 0; t <= 15000; t += 1000) detector.add(t, 1000);
  detector.add(16000, 1000.12);
  expect(detector.evidence(16000).status).toBe('STABLE');
  detector.add(17000, 1000.15);
  expect(detector.evidence(17000).status).toBe('VARIABLE');
  expect(detector.evidence(16999).status).toBe('STABLE');
  expect(detector.evidence(20001).status).toBe('STALE');
  detector.add(21000, 999);
  expect(detector.evidence(21000).status).toBe('WARMING');
  for (let t = 22000; t <= 36000; t += 1000) detector.add(t, 1000);
  expect(detector.evidence(36000).status).toBe('VARIABLE');
  detector.add(37000, 1000);
  expect(detector.evidence(37000).status).toBe('STABLE');
});

it('excludes the pre-window sample when readings straddle the 15-second cutoff', () => {
  const window = new BarometerWindow();
  window.add(0, 999);
  for (let t = 1100; t <= 15400; t += 1100) window.add(t, 1000);
  expect(window.evidence(15400)).toMatchObject({
    status: 'STABLE',
    rangeHpa: 0,
  });
});

it('uses continuous, fresh readings for the short pressure range without future or pre-window readings', () => {
  const window = new BarometerWindow();
  window.add(0, 999);
  window.add(1100, 1000);
  window.add(2200, 1000.03);
  expect(window.recentRangeHpa(2200)).toBeNull();

  window.add(3300, 1000);
  window.add(4400, 1002);
  expect(window.recentRangeHpa(4300)).toBeCloseTo(0.03);
});

it.each([
  [[0, 1500, 3000], null],
  [[0, 1000, 2000, 3000], 1],
  [[0, 1000, 2000, 3001], 0],
] as const)(
  'counts the boundary reading but excludes values older than 3 s from the range (%j)',
  (times, expected) => {
    const window = new BarometerWindow();
    for (const t of times) window.add(t, t === 0 ? 999 : 1000);
    const latest = times[times.length - 1];
    expect(window.recentRangeHpa(latest)).toBe(expected);
    expect(window.lastDeliveredRangeHpa(latest)).toBe(expected);
  }
);

it('tracks steady hardware delivery lag on interleaved streams without excusing stalls or backfilled batches', () => {
  const live = new BarometerWindow();
  // Simulate iOS CMAltimeter timestamps trailing CMDeviceMotion by 2.7 s.
  for (let t = 0; t <= 16_000; t += 1000) {
    live.observeClock(t + 2700);
    live.add(t, 1018);
  }
  // Just before the next 1 Hz tick (~3.7 s behind motion) stays STABLE.
  expect(live.evidence(19_700).status).toBe('STABLE');
  expect(live.recentRangeHpa(19_700)).toBeNull();
  // The delivered window is valid only from delivery through the next 1.5 s.
  expect(live.lastDeliveredRangeHpa(15_999)).toBeNull();
  expect(live.lastDeliveredRangeHpa(18_699)).toBeNull();
  expect(live.lastDeliveredRangeHpa(18_700)).toBe(0);
  expect(live.lastDeliveredRangeHpa(20_200)).toBe(0);
  expect(live.lastDeliveredRangeHpa(20_201)).toBeNull();
  // Once > 3 s passes without a new barometer tick, it becomes STALE.
  expect(live.evidence(21_701).status).toBe('STALE');

  // A backfilled batch arriving at a single fixed motion clock must not
  // inflate deliveryLagMs to mask stale evidence.
  const backfilled = new BarometerWindow();
  backfilled.observeClock(37_000);
  for (let t = 19_000; t <= 34_000; t += 1000) backfilled.add(t, 1018);
  expect(backfilled.evidence(37_500).status).toBe('STALE');
  expect(backfilled.lastDeliveredRangeHpa(37_000)).toBeNull();
});
