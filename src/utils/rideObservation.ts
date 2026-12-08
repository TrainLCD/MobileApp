import * as Device from 'expo-device';
import type { createStore } from 'jotai';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import {
  imuShadowEnabledAtom,
  magneticGuidancePreferenceAtom,
  shadowRecordingActiveAtom,
} from '~/store/atoms/imuShadow';
import { selectedLineAtom } from '~/store/atoms/line';
import { rawLocationAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom, trainTypeAtom } from '~/store/atoms/navigation';
import {
  selectedBoundAtom,
  selectedDirectionAtom,
} from '~/store/atoms/station';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import {
  type InteractionEventProperties,
  sendInteraction,
} from './interactionTelemetry';

export type ActualStopMark = 'actual_arrival' | 'actual_departure';
type Kind = ActualStopMark | 'manual_correction' | 'display' | 'display_end';
let sequence = 0;

// A clock reading belongs to the tap or the UI commit, even if delivery is later.
export async function observeRide(
  store: ReturnType<typeof createStore>,
  kind: Kind,
  timestamp: number,
  properties: InteractionEventProperties,
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN
) {
  if (!store.get(telemetryEnabledAtom) || !baseUrl || !token) return;
  const train = store.get(trainTypeAtom);
  const payload = {
    kind,
    sequence: ++sequence,
    selectedLineId: store.get(selectedLineAtom)?.id ?? null,
    boundId: store.get(selectedBoundAtom)?.id ?? null,
    direction: store.get(selectedDirectionAtom),
    selectedTrainTypeId: train?.typeId ?? null,
    selectedTrainGroupId: train?.groupId ?? null,
    physicalDevice: Device.isDevice ?? null,
    mockedLocation: store.get(rawLocationAtom)?.mocked ?? null,
    autoMode: store.get(autoModeEnabledAtom),
    recording: store.get(shadowRecordingActiveAtom),
    imuEnabled: store.get(imuShadowEnabledAtom),
    magneticPreference: store.get(magneticGuidancePreferenceAtom),
    ...properties,
  };
  const controller = new AbortController();
  const unsubscribe = store.sub(telemetryEnabledAtom, () => {
    if (!store.get(telemetryEnabledAtom)) controller.abort();
  });
  const send = () =>
    sendInteraction(
      baseUrl,
      token,
      'ride_observation',
      payload,
      controller.signal,
      timestamp
    );
  try {
    if (!(await send()) && !controller.signal.aborted) {
      // An acknowledgement may have been lost. Retain the original time and sequence.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (!controller.signal.aborted) await send();
    }
  } finally {
    unsubscribe();
  }
}
