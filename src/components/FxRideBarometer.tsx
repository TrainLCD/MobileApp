import { useIsFocused } from '@react-navigation/native';
import { atom, useAtomValue, useStore } from 'jotai';
import { useEffect, useMemo } from 'react';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import { TELEMETRY_THROTTLE_MS } from '~/constants/telemetry';
import { useIsAppActive } from '~/hooks/useIsAppActive';
import {
  acquireBackgroundSensor,
  getAndroidRideBarometer,
} from '~/lib/androidRideMotion';
import { BarometerWindow } from '~/lib/barometerWindow';
import {
  barometerObservationAtom,
  barometerWindowAtom,
  imuShadowEnabledAtom,
} from '~/store/atoms/imuShadow';
import { backgroundLocationTrackingAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import { stationAtom } from '~/store/atoms/station';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { sendInteraction } from '~/utils/interactionTelemetry';
import { monotonicNow } from '~/utils/monotonicNow';

// Allow a slow mobile request to finish while bounding the gap in observations.
const SEND_TIMEOUT_MS = 30_000;

const observeAtom = atom(
  (get) =>
    !!get(stationAtom) &&
    !get(autoModeEnabledAtom) &&
    (get(telemetryEnabledAtom) ||
      (get(imuShadowEnabledAtom) && get(barometerObservationAtom)))
);

export function FxRideBarometer({
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN,
}: {
  baseUrl?: string;
  token?: string;
} = {}) {
  const store = useStore();
  const focused = useIsFocused();
  const active = useIsAppActive();
  const tracking = useAtomValue(backgroundLocationTrackingAtom);
  const observe = useAtomValue(observeAtom);
  const nativeBarometer = useMemo(getAndroidRideBarometer, []);
  const enabled = focused && (active || tracking) && observe;
  useEffect(() => {
    if (enabled && tracking) return acquireBackgroundSensor(nativeBarometer);
  }, [enabled, tracking, nativeBarometer]);
  useEffect(() => {
    if (!enabled) return;
    const window = new BarometerWindow();
    store.set(barometerWindowAtom, window);
    let subscription: { remove(): void } | undefined;
    let lastSent = Number.NEGATIVE_INFINITY;
    let inFlight: AbortController | null = null;
    let inFlightStartedAtMs: number | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const current = () =>
      store.get(barometerWindowAtom) === window && store.get(observeAtom);
    const start = async () => {
      const { Barometer } =
        require('expo-sensors') as typeof import('expo-sensors');
      if (!(await Barometer.isAvailableAsync()) || !current()) return;
      Barometer.setUpdateInterval(1000);
      subscription = Barometer.addListener(({ timestamp, pressure }) => {
        if (!current()) return;
        const timeMs = timestamp * 1000;
        window.add(timeMs, pressure);
        // React Native Android pauses JS timers in the background; abort stalled
        // underground requests when subsequent samples pass the timeout.
        if (
          inFlight &&
          inFlightStartedAtMs != null &&
          monotonicNow() - inFlightStartedAtMs >= SEND_TIMEOUT_MS
        ) {
          clearTimeout(deadline);
          deadline = undefined;
          const stalled = inFlight;
          inFlight = null;
          inFlightStartedAtMs = null;
          stalled.abort();
        }
        if (
          !baseUrl ||
          !token ||
          !store.get(telemetryEnabledAtom) ||
          inFlight ||
          timeMs - lastSent < TELEMETRY_THROTTLE_MS
        )
          return;
        const evidence = window.evidence(timeMs);
        if (evidence.sampleSensorMs !== timeMs || evidence.pressureHpa == null)
          return;
        lastSent = timeMs;
        const controller = new AbortController();
        inFlight = controller;
        inFlightStartedAtMs = monotonicNow();
        deadline = setTimeout(() => {
          if (inFlight === controller) {
            inFlight = null;
            inFlightStartedAtMs = null;
            controller.abort();
          }
        }, SEND_TIMEOUT_MS);
        void sendInteraction(
          baseUrl,
          token,
          'barometer_observed',
          { ...evidence },
          controller.signal
        ).finally(() => {
          if (inFlight === controller) {
            clearTimeout(deadline);
            deadline = undefined;
            inFlight = null;
            inFlightStartedAtMs = null;
          }
        });
      });
    };
    void start().catch(() => {
      /* Devices without a barometer can still use ride guidance. */
    });
    return () => {
      if (store.get(barometerWindowAtom) === window)
        store.set(barometerWindowAtom, null);
      clearTimeout(deadline);
      inFlight?.abort();
      subscription?.remove();
    };
  }, [enabled, store, baseUrl, token]);
  return null;
}
