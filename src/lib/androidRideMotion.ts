import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type RideBackgroundSensor = {
  setRideBackgroundEnabled?: (enabled: boolean) => void;
};

const getAndroidRideSensor = (name: string) =>
  Platform.OS === 'android'
    ? requireOptionalNativeModule<RideBackgroundSensor>(name)
    : null;

export function getAndroidRideMotion() {
  return getAndroidRideSensor('ExponentDeviceMotion');
}

export function getAndroidRideMagnetometer() {
  return getAndroidRideSensor('ExponentMagnetometer');
}

export function getAndroidRideBarometer() {
  return getAndroidRideSensor('ExpoBarometer');
}

// Guidance, barometer observation, and waveform capture share each native
// sensor's background registration and wake lock.
const ownersByModule = new WeakMap<RideBackgroundSensor, number>();

export function acquireBackgroundSensor(module: RideBackgroundSensor | null) {
  if (!module?.setRideBackgroundEnabled) return;
  const current = ownersByModule.get(module) ?? 0;
  if (current === 0) module.setRideBackgroundEnabled(true);
  ownersByModule.set(module, current + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (ownersByModule.get(module) ?? 1) - 1;
    if (remaining <= 0) {
      ownersByModule.delete(module);
      module.setRideBackgroundEnabled?.(false);
    } else {
      ownersByModule.set(module, remaining);
    }
  };
}

export function acquireBackgroundMotion(module: RideBackgroundSensor | null) {
  return acquireBackgroundSensor(module);
}
