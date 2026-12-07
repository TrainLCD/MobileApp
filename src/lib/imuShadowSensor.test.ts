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
