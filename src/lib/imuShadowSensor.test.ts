import type { DeviceMotionMeasurement } from 'expo-sensors';
import { readMotionSample } from './imuShadowSensor';

const sample = (gravityTime: number, gyroTime: number) =>
  readMotionSample({
    acceleration: { x: 0, y: 0, z: 0, timestamp: 10 },
    accelerationIncludingGravity: {
      x: 0,
      y: 0,
      z: 9.81,
      timestamp: gravityTime,
    },
    rotationRate: { alpha: 3, beta: 4, gamma: 0, timestamp: gyroTime },
  } as DeviceMotionMeasurement);

test('uses native motion time and rejects components outside the accepted sensor gap', () => {
  expect(sample(10, 10)?.timeMs).toBe(10000);
  expect(sample(9, 10)).toBeNull();
  expect(sample(10, 11)?.rotationDegPerSecond).toBeNull();
  expect(sample(9.5, 10.5)?.rotationDegPerSecond).toBe(5);
  expect(sample(10, 10)?.rotationDegPerSecond).toBe(5);
});

test('a missing axis is not an observation of zero movement', () => {
  const packet = {
    acceleration: { x: 0, y: 0, z: 0, timestamp: 1 },
    accelerationIncludingGravity: { x: 0, y: 0, z: 9.8, timestamp: 1 },
    rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: 1 },
  };
  for (const key of [
    'acceleration',
    'accelerationIncludingGravity',
    'rotationRate',
  ] as const) {
    const axis = key === 'rotationRate' ? 'gamma' : 'z';
    for (const value of [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      const sample = readMotionSample({
        ...packet,
        [key]: { ...packet[key], [axis]: value },
      } as DeviceMotionMeasurement);
      expect(sample?.rotationDegPerSecond ?? null).toBeNull();
    }
  }
});

test('recovers a short departure only with a simultaneous, valid Android gravity reading', () => {
  const { ImuStopTrial } =
    jest.requireActual<typeof import('./imuStopTrial')>('./imuStopTrial');
  const departure = (offset: number | null, gravity = 9.81) => {
    const trial = new ImuStopTrial();
    for (let i = 0; i <= 15; i++) {
      const t = i / 10;
      const packet = {
        interval: 100,
        orientation: 0 as const,
        rotation: { alpha: 0, beta: 0, gamma: 0, timestamp: t },
        acceleration: { x: 0.55, y: 0, z: 0, timestamp: t },
        accelerationIncludingGravity: {
          x: 0.55,
          y: 0,
          z: i === 7 ? -13 : -9.81,
          timestamp: i === 7 ? t - 0.1 : t,
        },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: t },
        rawGravity:
          offset == null
            ? null
            : { x: 0, y: 0, z: gravity, timestamp: t + offset },
      };
      const sample = readMotionSample(packet);
      if (sample && trial.step(sample)?.guardedRestart === 'running')
        return sample.timeMs;
    }
    return null;
  };
  expect(departure(null)).toBeNull();
  expect(departure(0.01)).toBeNull();
  expect(departure(0, 13)).toBeNull();
  expect(departure(0)).toBe(1100);
});

test('a recent accelerometer event does not disguise an old gravity reading', () => {
  const vector = { x: 0, y: 0, z: 9.81, timestamp: 10 };
  const packet = {
    interval: 100,
    orientation: 0 as const,
    acceleration: { ...vector, z: 0 },
    accelerationIncludingGravity: vector,
    rawGravity: { ...vector, timestamp: 9.499 },
    rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: 10 },
    rotation: { alpha: 0, beta: 0, gamma: 0, timestamp: 10 },
  };
  expect(readMotionSample(packet)).toBeNull();
  packet.rawGravity.timestamp = 9.5;
  expect(readMotionSample(packet)?.timeMs).toBe(10000);
});
