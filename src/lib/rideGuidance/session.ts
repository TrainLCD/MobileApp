import { requireNativeModule } from 'expo';
import type { HybridObject } from 'react-native-nitro-modules';
import type { GuidanceTransport } from './update';
import { bindGuidance } from './wire';

// Jest replaces the transport and can opt into the reference implementation.
export const configuredMode: string = 'rust';

type Guidance = HybridObject<{ ios: 'c++'; android: 'c++' }> &
  GuidanceTransport;

export function openGuidanceSession() {
  // On Android, loading the existing Expo module loads the shared library
  // that registers the guidance constructor. iOS registers it at load time.
  requireNativeModule('TrainLCDImu');
  const { NitroModules } =
    require('react-native-nitro-modules') as typeof import('react-native-nitro-modules');
  return bindGuidance(
    NitroModules.createHybridObject<Guidance>('TrainLCDGuidance')
  );
}
