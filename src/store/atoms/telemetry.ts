import { atom } from 'jotai';
import { atomWithLazy } from 'jotai/vanilla/utils';
import { STORAGE_KEYS } from '~/constants/storage';
import { storage } from '~/lib/storage';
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
