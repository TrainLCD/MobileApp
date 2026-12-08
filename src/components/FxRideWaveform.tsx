import { useIsFocused } from '@react-navigation/native';
import { randomUUID } from 'expo-crypto';
import { atom, useAtomValue, useStore } from 'jotai';
import { useEffect, useMemo } from 'react';
import { AppState, Platform } from 'react-native';
import { TransportType } from '~/@types/graphql';
import { useIsAppActive } from '~/hooks/useIsAppActive';
import {
  acquireBackgroundMotion,
  getAndroidRideMotion,
} from '~/lib/androidRideMotion';
import { recordWaveform } from '~/lib/rideWaveform';
import { backgroundLocationTrackingAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import { stationAtom } from '~/store/atoms/station';
import { waveformEnabledAtom } from '~/store/atoms/telemetry';
import { getTelemetryEventContext } from '~/utils/telemetryEvents';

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
  const enabled = ride && focused && (active || tracking);
  useEffect(() => {
    if (enabled && tracking) return acquireBackgroundMotion(nativeMotion);
  }, [enabled, tracking, nativeMotion]);
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    const unsubscribe = store.sub(waveformEnabledAtom, () => {
      if (!store.get(waveformEnabledAtom)) closed = true;
    });
    const current = () => !closed && store.get(recordRailRideAtom);
    const record = recordWaveform(randomUUID(), getTelemetryEventContext());
    const subscriptions: { remove(): void }[] = [];
    const { DeviceMotion, Magnetometer, Barometer } =
      require('expo-sensors') as typeof import('expo-sensors');
    const motion = async () => {
      if (!(await DeviceMotion.isAvailableAsync()) || !current()) return;
      if (Platform.OS === 'ios') {
        let { granted, canAskAgain } = await DeviceMotion.getPermissionsAsync();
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
      subscriptions.push(
        DeviceMotion.addListener(
          ({
            acceleration,
            accelerationIncludingGravity,
            rotation,
            rotationRate,
          }) => {
            if (current())
              record.add([
                'motion',
                Date.now(),
                {
                  acceleration,
                  accelerationIncludingGravity,
                  rotation,
                  rotationRate,
                },
              ]);
          }
        )
      );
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
    // Missing hardware or permission for one stream must not suppress the others.
    void Promise.allSettled([motion(), field(), pressure()]);
    return () => {
      const flush = !closed && store.get(waveformEnabledAtom);
      closed = true;
      unsubscribe();
      for (const subscription of subscriptions) subscription.remove();
      if (flush) record.finish();
    };
  }, [enabled, store]);
  return null;
}
