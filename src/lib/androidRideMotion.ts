import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

type RideMotion = { setRideBackgroundEnabled?: (enabled: boolean) => void };
export function getAndroidRideMotion() {
  return Platform.OS === 'android'
    ? requireOptionalNativeModule<RideMotion>('ExponentDeviceMotion')
    : null;
}

// Guidance and waveform capture share the native sensor registration and wake lock.
let owners = 0;
export function acquireBackgroundMotion(module: RideMotion | null) {
  if (!module?.setRideBackgroundEnabled) return;
  if (owners === 0) module.setRideBackgroundEnabled(true);
  owners++;
  return () => {
    if (--owners === 0) module.setRideBackgroundEnabled?.(false);
  };
}
