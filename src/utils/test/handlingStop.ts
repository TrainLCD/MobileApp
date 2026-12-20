import type { DeviceMotionMeasurement } from 'expo-sensors';

export const handlingStopCases = [
  ['stale gravity', false],
  ['missing rotation', false],
  ['missing acceleration', false],
  ['missing acceleration just after strong field', false],
  ['fresh strong field after missing acceleration', true],
  ['incomplete startup', true],
  ['duplicate', true],
  ['out of order', true],
  ['complete', true],
] as const;

// The field settles before the pressure window clears at 33 s. Only the
// handling path can confirm a stop by 35 s, before the five-second timer.
export function feedHandlingStop(
  scenario: (typeof handlingStopCases)[number][0],
  motion: (data: DeviceMotionMeasurement) => void,
  field: (timeMs: number, magnitude: number) => void,
  pressure: (timeMs: number, hpa: number) => void
) {
  const primary = jest.replaceProperty(
    jest.requireActual<typeof import('../../../assets/imu/stop-forest.json')>(
      '../../../assets/imu/stop-forest.json'
    ),
    'trees',
    [[[0.24]]]
  );
  const release = jest.replaceProperty(
    jest.requireActual<
      typeof import('../../../assets/imu/brake-release-forest.json')
    >('../../../assets/imu/brake-release-forest.json'),
    'trees',
    [[[0.5]]]
  );
  try {
    if (scenario === 'incomplete startup')
      motion({ acceleration: null } as DeviceMotionMeasurement);
    for (let i = 0; i <= 350; i++) {
      const timestamp = i / 10;
      const x = i >= 10 && i < 35 ? 0.6 : 0.2 * (-1) ** i;
      field(i * 100, 50 + (i % 2) * (i <= 300 ? 60 : 10));
      if (i % 10 === 0) pressure(i * 100, i < 180 ? 1021 : 1020);
      const sample = {
        acceleration: { x, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
        rotationRate: {
          alpha: i >= 310 ? 60 : 0,
          beta: 0,
          gamma: 0,
          timestamp,
        },
      } as DeviceMotionMeasurement;
      // At 30.2 s the next two-second field window still includes the
      // strong variation that ended at 30 s. At 27.2 s it can build anew.
      if (
        (i === 302 &&
          scenario === 'missing acceleration just after strong field') ||
        (i === 272 &&
          scenario === 'fresh strong field after missing acceleration')
      )
        sample.acceleration = null;
      if (i === 342) {
        if (scenario === 'missing rotation') sample.rotationRate = null;
        if (scenario === 'missing acceleration') sample.acceleration = null;
        if (scenario === 'stale gravity') {
          sample.accelerationIncludingGravity.timestamp = timestamp - 1;
        }
        if (scenario === 'duplicate' || scenario === 'out of order') {
          motion({
            acceleration: {
              x,
              y: 0,
              z: 0,
              timestamp: scenario === 'duplicate' ? 34.1 : 34,
            },
          } as DeviceMotionMeasurement);
        }
      }
      motion(sample);
    }
  } finally {
    primary.restore();
    release.restore();
  }
}
