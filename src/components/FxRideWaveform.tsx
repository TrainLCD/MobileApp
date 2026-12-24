import { useIsFocused } from '@react-navigation/native';
import { randomUUID } from 'expo-crypto';
import { atom, useAtomValue, useStore } from 'jotai';
import { useEffect, useMemo } from 'react';
import { AppState, Platform } from 'react-native';
import { TransportType } from '~/@types/graphql';
import { useIsAppActive } from '~/hooks/useIsAppActive';
import {
  acquireBackgroundMotion,
  acquireBackgroundSensor,
  getAndroidRideBarometer,
  getAndroidRideMagnetometer,
  getAndroidRideMotion,
} from '~/lib/androidRideMotion';
import { backgroundLocationTrackingAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import { stationAtom } from '~/store/atoms/station';
import { waveformEnabledAtom } from '~/store/atoms/telemetry';
import { getTelemetryEventContext } from '~/utils/telemetryEvents';
import { observeWaveform } from '~/utils/waveformObservation';

const recordRailRideAtom = atom(
  (get) =>
    get(waveformEnabledAtom) &&
    !get(autoModeEnabledAtom) &&
    get(stationAtom)?.line?.transportType === TransportType.Rail
);

export function FxRideWaveform() {
  const store = useStore();
  const focused = useIsFocused();
  const active = useIsAppActive();
  const tracking = useAtomValue(backgroundLocationTrackingAtom);
  const ride = useAtomValue(recordRailRideAtom);
  const nativeMotion = useMemo(getAndroidRideMotion, []);
  const nativeMagnetometer = useMemo(getAndroidRideMagnetometer, []);
  const nativeBarometer = useMemo(getAndroidRideBarometer, []);
  const enabled = ride && focused && (active || tracking);
  useEffect(() => {
    if (!enabled || !tracking) return;
    const releases: ((() => void) | undefined)[] = [];
    try {
      releases.push(acquireBackgroundMotion(nativeMotion));
      releases.push(acquireBackgroundSensor(nativeMagnetometer));
      releases.push(acquireBackgroundSensor(nativeBarometer));
    } catch (error) {
      for (const release of releases) release?.();
      throw error;
    }
    return () => {
      for (const release of releases) release?.();
    };
  }, [enabled, tracking, nativeMotion, nativeMagnetometer, nativeBarometer]);
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    const unsubscribe = store.sub(waveformEnabledAtom, () => {
      if (!store.get(waveformEnabledAtom)) closed = true;
    });
    const current = () => !closed && store.get(recordRailRideAtom);
    const record = observeWaveform(
      store,
      randomUUID(),
      getTelemetryEventContext()
    );
    const subscriptions: { remove(): void }[] = [];
    const { DeviceMotion, Magnetometer, Barometer } =
      require('expo-sensors') as typeof import('expo-sensors');
    let motionStarting = false;
    let motionSubscription:
      | ReturnType<typeof DeviceMotion.addListener>
      | undefined;
    const motion = async () => {
      if (motionStarting || motionSubscription || !current()) return;
      motionStarting = true;
      try {
        if (!(await DeviceMotion.isAvailableAsync()) || !current()) return;
        if (Platform.OS === 'ios') {
          let { granted, canAskAgain } =
            await DeviceMotion.getPermissionsAsync();
          if (
            !granted &&
            canAskAgain &&
            current() &&
            AppState.currentState === 'active'
          ) {
            ({ granted } = await DeviceMotion.requestPermissionsAsync());
          }
          if (!granted || !current()) return;
        }
        DeviceMotion.setUpdateInterval(100);
        motionSubscription = DeviceMotion.addListener((data) => {
          const {
            acceleration,
            accelerationIncludingGravity,
            rotation,
            rotationRate,
          } = data;
          if (current())
            record.add(
              [
                'motion',
                Date.now(),
                {
                  acceleration,
                  accelerationIncludingGravity,
                  rotation,
                  rotationRate,
                },
              ],
              data
            );
        });
      } catch {
        // A native motion failure must not interrupt the other streams.
      } finally {
        motionStarting = false;
      }
    };
    const field = async () => {
      if (!(await Magnetometer.isAvailableAsync()) || !current()) return;
      Magnetometer.setUpdateInterval(100);
      subscriptions.push(
        Magnetometer.addListener(({ timestamp, x, y, z }) => {
          if (current()) record.add(['field', Date.now(), timestamp, x, y, z]);
        })
      );
    };
    const pressure = async () => {
      if (!(await Barometer.isAvailableAsync()) || !current()) return;
      Barometer.setUpdateInterval(1000);
      subscriptions.push(
        Barometer.addListener(({ timestamp, pressure }) => {
          if (current())
            record.add(['pressure', Date.now(), timestamp, pressure]);
        })
      );
    };
    if (Platform.OS === 'ios') {
      // Tracking can keep this same capture alive while the permission prompt is deferred.
      subscriptions.push(
        AppState.addEventListener('change', (state) => {
          if (state === 'active') void motion();
        })
      );
    }
    void Promise.allSettled([motion(), field(), pressure()]);
    return () => {
      const flush = !closed && store.get(waveformEnabledAtom);
      closed = true;
      unsubscribe();
      motionSubscription?.remove();
      for (const subscription of subscriptions) subscription.remove();
      if (flush) record.finish();
    };
  }, [enabled, store]);
  return null;
}
