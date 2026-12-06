import { atom, useStore } from 'jotai';
import { useEffect, useRef } from 'react';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import {
  imuShadowEnabledAtom,
  magneticGuidancePreferenceAtom,
} from '~/store/atoms/imuShadow';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { sendInteraction } from '~/utils/interactionTelemetry';

const settingsAtom = atom((get) =>
  get(telemetryEnabledAtom)
    ? {
        imuEnabled: get(imuShadowEnabledAtom),
        magneticPreference: get(magneticGuidancePreferenceAtom),
      }
    : null
);

// The telemetry session lasts for this JS process. Sequence breaks timestamp ties.
let sequence = 0;

export function FxImuSettingsTelemetry({
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN,
}: {
  baseUrl?: string;
  token?: string;
}) {
  const store = useStore();
  const previous = useRef<{
    imuEnabled: boolean;
    magneticPreference: boolean;
  } | null>(null);
  useEffect(() => {
    const observe = () => {
      const current = store.get(settingsAtom);
      if (previous.current === current) return;
      const initial = previous.current === null;
      previous.current = current;
      if (!current || !baseUrl || !token) return;
      void sendInteraction(baseUrl, token, 'imu_settings_observed', {
        ...current,
        magneticEnabled: current.imuEnabled && current.magneticPreference,
        reason: initial ? 'initial' : 'change',
        sequence: ++sequence,
      });
    };
    const unsubscribe = store.sub(settingsAtom, observe);
    observe();
    return unsubscribe;
  }, [store, baseUrl, token]);
  return null;
}
