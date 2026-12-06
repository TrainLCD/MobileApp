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
