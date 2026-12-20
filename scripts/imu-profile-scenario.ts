import type { profileInput } from '../src/lib/imuProfile';

// Shared by the CLI parity test and the USB Android benchmark. No ride data.
export function profileScenario(): ReturnType<typeof profileInput> {
  const motion = Array.from({ length: 1250 }, (_, i) => {
    const vibration = i > 500 && i < 995 ? 0.2 : 0;
    const acceleration =
      i === 0
        ? 0
        : i <= 100
          ? 1
          : i <= 300
            ? 0
            : i <= 400
              ? -1
              : i < 1200
                ? 0
                : 0.5;
    const x = acceleration + vibration * Math.sin(i * 1.1);
    const y = vibration * Math.cos(i);
    const z = vibration * Math.sin(i * 2.1);
    const timeMs = i * 100;
    return {
      legIndex: i < 495 ? 0 : 1,
      sample: {
        timeMs,
        acceleration: { x, y, z },
        accelerationIncludingGravity: { x, y, z: z + 9.81 },
        rotationDegPerSecond: vibration * (10 + Math.cos(i * 1.3)),
        rotation: { alpha: 0, beta: 0, gamma: 0, timestamp: timeMs / 1000 },
      },
    };
  });
  return {
    legs: [
      { distanceM: 300, etaSeconds: 40 },
      { distanceM: 300, etaSeconds: 40 },
    ],
    motion,
    magnetic: true,
    field: motion.map(({ sample }) => ({
      timeMs: sample.timeMs,
      magnitude: 42,
    })),
  };
}
