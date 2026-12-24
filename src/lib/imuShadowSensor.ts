import type { DeviceMotionMeasurement } from 'expo-sensors';
import {
  getMotionSampleTimeMs,
  horizontalAcceleration,
  MAX_GAP_SECONDS,
  type MotionSample,
} from './imuShadow';
// Keep the native dependency lazy for JS-only builds.
export const loadImuShadowSensor = async () =>
  (await import('expo-sensors')).DeviceMotion;

// Android publishes the latest independent sensor events in one callback.
const withinMotionWindow = (timeMs: number, seconds: number | undefined) => {
  const other = getMotionSampleTimeMs(seconds);
  return other != null && Math.abs(other - timeMs) <= MAX_GAP_SECONDS * 1000;
};

export const readMotionSample = (
  data: DeviceMotionMeasurement & {
    rawGravity?: DeviceMotionMeasurement['acceleration'];
  }
): MotionSample | null => {
  const timeMs = getMotionSampleTimeMs(data.acceleration?.timestamp);
  if (
    timeMs == null ||
    !data.acceleration ||
    !data.accelerationIncludingGravity ||
    ![
      data.acceleration.x,
      data.acceleration.y,
      data.acceleration.z,
      data.accelerationIncludingGravity.x,
      data.accelerationIncludingGravity.y,
      data.accelerationIncludingGravity.z,
    ].every(Number.isFinite) ||
    (data.rawGravity != null &&
      !withinMotionWindow(timeMs, data.rawGravity.timestamp)) ||
    !withinMotionWindow(timeMs, data.accelerationIncludingGravity.timestamp)
  )
    return null;
  const sample: MotionSample = {
    timeMs,
    acceleration: data.acceleration,
    accelerationIncludingGravity: data.accelerationIncludingGravity,
    rotationDegPerSecond:
      data.rotationRate == null ||
      ![
        data.rotationRate.alpha,
        data.rotationRate.beta,
        data.rotationRate.gamma,
      ].every(Number.isFinite) ||
      !withinMotionWindow(timeMs, data.rotationRate.timestamp)
        ? null
        : Math.hypot(
            data.rotationRate.alpha,
            data.rotationRate.beta,
            data.rotationRate.gamma
          ),
    rotation: data.rotation,
  };
  // Android subtracts twice the latest gravity from the raw accelerometer.
  // Only repair an impossible result when both components of linear - gravity
  // were actually measured at the very same instant. Never extrapolate.
  const { rawGravity: g, acceleration: a } = data;
  if (
    g &&
    g.timestamp === a.timestamp &&
    data.accelerationIncludingGravity.timestamp !== a.timestamp &&
    sample.rotationDegPerSecond != null &&
    Number.isFinite(g.x) &&
    Number.isFinite(g.y) &&
    Number.isFinite(g.z) &&
    !horizontalAcceleration(sample)
  ) {
    const aligned = {
      ...sample,
      accelerationIncludingGravity: {
        x: a.x - g.x,
        y: a.y - g.y,
        z: a.z - g.z,
        timestamp: a.timestamp,
      },
    };
    if (horizontalAcceleration(aligned)) return aligned;
  }
  return sample;
};

export const subscribeImuTrialField = async (
  receive: (timeMs: number, magnitude: number) => void,
  isActive: () => boolean
) => {
  const { Magnetometer } = await import('expo-sensors');
  if (!(await Magnetometer.isAvailableAsync()) || !isActive()) return null;
  Magnetometer.setUpdateInterval(100);
  return Magnetometer.addListener(({ timestamp, x, y, z }) => {
    const t = getMotionSampleTimeMs(timestamp);
    if (t != null) receive(t, Math.hypot(x, y, z));
  });
};
