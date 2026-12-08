import { atom } from 'jotai';
import { atomWithLazy } from 'jotai/vanilla/utils';
import { Platform } from 'react-native';
import { STORAGE_KEYS } from '~/constants/storage';
import { storage } from '~/lib/storage';
import { isCanaryApp } from '~/utils/isDevApp';
import { isTelemetryEnabledByBuild } from '~/utils/telemetryConfig';
import tuningState from './tuning';

export const telemetryEnabledAtom = atom(
  (get) => isTelemetryEnabledByBuild && get(tuningState).telemetryEnabled
);

export const consoleLogOptInAtom = atomWithLazy(
  () => storage.getString(STORAGE_KEYS.CONSOLE_LOGS_ENABLED) === 'true'
);

export const consoleTelemetryEnabledAtom = atom(
  (get) => get(telemetryEnabledAtom) && get(consoleLogOptInAtom)
);

export const supportsRideWaveforms = () =>
  isCanaryApp &&
  isTelemetryEnabledByBuild &&
  (Platform.OS === 'ios' || Platform.OS === 'android');

export const waveformOptInAtom = atomWithLazy(
  () => storage.getString(STORAGE_KEYS.RIDE_WAVEFORM_ENABLED) === 'true'
);
export const waveformEnabledAtom = atom(
  (get) =>
    supportsRideWaveforms() &&
    get(telemetryEnabledAtom) &&
    get(waveformOptInAtom)
);
