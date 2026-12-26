import * as Device from 'expo-device';
import type { createStore } from 'jotai';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import { lastActualLabelAtom } from '~/store/atoms/actualLabel';
import {
  imuShadowEnabledAtom,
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
import { rideTrace } from './rideTrace';

type ActualStopMark = 'actual_arrival' | 'actual_departure';
type Kind =
  | ActualStopMark
  | 'cancel_actual'
  | 'manual_correction'
  | 'display'
  | 'display_end'
  | 'route'
  | 'leg'
  | 'visit'
  | 'waveform'
  | 'motion'
  | 'distance'
  | 'decision'
  | 'approach'
  | 'notification'
  | 'speech';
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
  const linked = Boolean(store.get(telemetryEnabledAtom) && baseUrl && token);
  if (!linked && properties.source !== 'recorder_tap') return false;
  let visitProperties = {};
  const seq = ++sequence;
  if (kind === 'actual_arrival' || kind === 'actual_departure') {
    const previous = store.get(lastActualLabelAtom);
    const stationId =
      typeof properties.stationId === 'number' ? properties.stationId : null;
    const key = `${timestamp}-${seq}`;
    const inferredVisit =
      kind === 'actual_departure' &&
      previous?.kind === 'actual_arrival' &&
      stationId !== null &&
      previous.stationId === stationId
        ? previous.visitId
        : key;
    const visitId =
      typeof properties.visitId === 'string'
        ? properties.visitId
        : inferredVisit;
    visitProperties = { visitId };
    store.set(lastActualLabelAtom, {
      labelId: `label/${key}`,
      linked,
      visitId,
      stationId,
      kind,
    });
  }
  if (!linked) return false;
  const payload = observationProperties(store, kind, seq, {
    ...properties,
    ...visitProperties,
  });
  return sendRideEvent(
    store,
    'ride_observation',
    timestamp,
    payload,
    baseUrl,
    token
  );
}

export async function sendRideEvent(
  store: ReturnType<typeof createStore>,
  eventName: 'ride_observation' | 'ride_guidance',
  timestamp: number,
  payload: InteractionEventProperties,
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN
) {
  if (!store.get(telemetryEnabledAtom) || !baseUrl || !token) return false;
  const controller = new AbortController();
  const unsubscribe = store.sub(telemetryEnabledAtom, () => {
    if (!store.get(telemetryEnabledAtom)) controller.abort();
  });
  const send = () =>
    sendInteraction(
      baseUrl,
      token,
      eventName,
      payload,
      controller.signal,
      timestamp
    );
  try {
    if (await send()) return true;
    if (controller.signal.aborted) return false;
    // A lost acknowledgement can be retried with the original time and sequence.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return !controller.signal.aborted && (await send());
  } finally {
    unsubscribe();
  }
}

function observationProperties(
  store: ReturnType<typeof createStore>,
  kind: Kind,
  seq: number,
  properties: InteractionEventProperties
): InteractionEventProperties {
  const train = store.get(trainTypeAtom);
  return {
    kind,
    sequence: seq,
    ...rideTrace(store).context,
    selectedLineId: store.get(selectedLineAtom)?.id ?? null,
    boundId: store.get(selectedBoundAtom)?.id ?? null,
    direction: store.get(selectedDirectionAtom),
    selectedTrainTypeId: train?.typeId ?? null,
    selectedTrainGroupId: train?.groupId ?? null,
    osVersion: Device.osVersion ?? null,
    physicalDevice: Device.isDevice ?? null,
    mockedLocation: store.get(rawLocationAtom)?.mocked ?? null,
    autoMode: store.get(autoModeEnabledAtom),
    recording: store.get(shadowRecordingActiveAtom),
    imuEnabled: store.get(imuShadowEnabledAtom),
    magneticPreference: true,
    ...properties,
  };
}

// Freeze session-relative ordering at capture time, even for offline uploads.
export function waveformProperties(
  store: ReturnType<typeof createStore>,
  properties: InteractionEventProperties
) {
  return observationProperties(store, 'waveform', ++sequence, properties);
}
