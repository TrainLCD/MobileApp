import { BarometerStop } from './barometerStop';

it('requires continuous measurements, uses separate release and stop ranges, and expires old evidence', () => {
  const detector = new BarometerStop();
  for (let t = 0; t <= 15000; t += 1000) detector.add(t, 1000);
  detector.add(16000, 1000.12);
  expect(detector.indicatesMotion(16000)).toBe(false);
  detector.add(17000, 1000.15);
  expect(detector.indicatesMotion(17000)).toBe(true);
  expect(detector.indicatesMotion(16999)).toBe(false);
  expect(detector.indicatesMotion(20001)).toBe(false);
  detector.add(21000, 999);
  expect(detector.indicatesMotion(21000)).toBe(false);
  for (let t = 22000; t <= 36000; t += 1000) detector.add(t, 1000);
  expect(detector.indicatesMotion(36000)).toBe(true);
  detector.add(37000, 1000);
  expect(detector.indicatesMotion(37000)).toBe(false);
});
