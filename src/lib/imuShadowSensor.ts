import type { DeviceMotionMeasurement } from 'expo-sensors';
import {
  getMotionSampleTimeMs,
  MAX_GAP_SECONDS,
  type MotionSample,
} from './imuShadow';
// Keep the native dependency lazy for JS-only builds and baseline recordings.
export const loadImuShadowSensor = async () =>
  (await import('expo-sensors')).DeviceMotion;

// Android publishes the latest independent sensor events in one callback.
const withinMotionWindow = (timeMs: number, seconds: number | undefined) => {
  const other = getMotionSampleTimeMs(seconds);
  return other != null && Math.abs(other - timeMs) <= MAX_GAP_SECONDS * 1000;
};

export const readMotionSample = (
  data: DeviceMotionMeasurement
): MotionSample | null => {
  const timeMs = getMotionSampleTimeMs(data.acceleration?.timestamp);
  if (
    timeMs == null ||
    !data.accelerationIncludingGravity ||
    !withinMotionWindow(timeMs, data.accelerationIncludingGravity.timestamp)
  )
    return null;
  return {
    timeMs,
    acceleration: data.acceleration,
    accelerationIncludingGravity: data.accelerationIncludingGravity,
    rotationDegPerSecond:
      data.rotationRate == null ||
      !withinMotionWindow(timeMs, data.rotationRate.timestamp)
        ? null
        : Math.hypot(
            data.rotationRate.alpha,
            data.rotationRate.beta,
            data.rotationRate.gamma
          ),
    rotation: data.rotation,
  };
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
