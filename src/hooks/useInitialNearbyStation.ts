import * as Sentry from '@sentry/react-native';
import * as Location from 'expo-location';
import { useAtomValue, useSetAtom } from 'jotai';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Station } from '~/@types/graphql';
import { store } from '~/store';
import { setOneShotLocation } from '~/utils/handleTrackingLocation';
import { LOCATION_TASK_NAME, STORAGE_KEYS } from '../constants';
import { storage } from '../lib/storage';
import { locationAtom } from '../store/atoms/location';
import navigationState from '../store/atoms/navigation';
import stationState, { stationAtom } from '../store/atoms/station';
import {
  type BusSearchCoords,
  busSearchTargetAtom,
  stationResolveFailedAtom,
} from '../store/atoms/stationSearchPrompt';
import { translate } from '../translation';
import { showDialogWhilePresenting } from '../utils/dialogPresentation';
import { useFetchCurrentLocationOnce } from './useFetchCurrentLocationOnce';
import { useFetchNearbyStation } from './useFetchNearbyStation';

const INITIAL_LOCATION_FALLBACK_DELAY_MS = 800;

export type UseInitialNearbyStationResult = {
  station: Station | null;
  nearbyStationLoading: boolean;
  refetch: () => Promise<BusSearchCoords | undefined>;
};

export const useInitialNearbyStation = (): UseInitialNearbyStationResult => {
  const stationFromAtom = useAtomValue(stationAtom);
  const setBusSearchTarget = useSetAtom(busSearchTargetAtom);
  const setStationState = useSetAtom(stationState);
  const setNavigationState = useSetAtom(navigationState);
  const setStationResolveFailed = useSetAtom(stationResolveFailedAtom);
  const location = useAtomValue(locationAtom);
  const latitude = location?.coords.latitude;
  const longitude = location?.coords.longitude;

  const fetchInFlightRef = useRef(false);

  const {
    stations: nearbyStations,
    fetchByCoords,
    isLoading: nearbyStationLoading,
    error: nearbyStationFetchError,
  } = useFetchNearbyStation();

  const { fetchCurrentLocation } = useFetchCurrentLocationOnce();

  const station = useMemo(
    () => stationFromAtom ?? nearbyStations[0] ?? null,
    [stationFromAtom, nearbyStations]
  );

  // 位置情報から最寄り駅を取得し atom を更新する共通処理
  const fetchNearbyAndUpdate = useCallback(
    async (coords?: BusSearchCoords, refresh = false) => {
      const previousTarget = store.get(busSearchTargetAtom);
      let requestCoords = coords;
      if (!requestCoords) {
        const currentLocation = await fetchCurrentLocation(!refresh);
        if (!currentLocation) return;
        if (store.get(busSearchTargetAtom) !== previousTarget) return;
        setOneShotLocation(currentLocation);
        requestCoords = {
          latitude: currentLocation.coords.latitude,
          longitude: currentLocation.coords.longitude,
        };
      }

      const data = await fetchByCoords({
        latitude: requestCoords.latitude,
        longitude: requestCoords.longitude,
        limit: 1,
      });

      // 測位や通信を待つ間に確定された駅を優先する。
      if (store.get(busSearchTargetAtom) !== previousTarget) return;
      const stationFromAPI = data.data?.stationsNearby[0] ?? null;
      // API失敗と該当駅なしは、どちらも現在駅が確定しないまま残る
      setStationResolveFailed(stationFromAPI == null);
      setBusSearchTarget(
        stationFromAPI
          ? { stationId: stationFromAPI.id, coords: requestCoords }
          : null
      );
      setStationState((prev) => ({
        ...prev,
        station: stationFromAPI,
      }));
      setNavigationState((prev) => ({
        ...prev,
        stationForHeader: stationFromAPI,
      }));
      return stationFromAPI ? requestCoords : undefined;
    },
    [
      setBusSearchTarget,
      fetchByCoords,
      fetchCurrentLocation,
      setNavigationState,
      setStationResolveFailed,
      setStationState,
    ]
  );

  // バックグラウンド位置更新を停止
  useEffect(() => {
    const stopLocationUpdates = async () => {
      const hasStartedLocationUpdates =
        await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
      if (hasStartedLocationUpdates) {
        await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
      }
    };
    stopLocationUpdates();
  }, []);

  // 最寄り駅の取得
  useEffect(() => {
    const fetchInitialNearbyStationAsync = async (coords?: {
      latitude: number;
      longitude: number;
    }) => {
      if (station || fetchInFlightRef.current) return;
      fetchInFlightRef.current = true;

      try {
        await fetchNearbyAndUpdate(coords);
      } catch (error) {
        console.error(error);
        // 位置情報の取得失敗(設定ダイアログを断った等)はここに来る
        setStationResolveFailed(true);
      } finally {
        fetchInFlightRef.current = false;
      }
    };

    if (latitude != null && longitude != null) {
      fetchInitialNearbyStationAsync({ latitude, longitude });
      return;
    }

    const fallbackTimerId = setTimeout(() => {
      fetchInitialNearbyStationAsync();
    }, INITIAL_LOCATION_FALLBACK_DELAY_MS);

    return () => {
      clearTimeout(fallbackTimerId);
    };
  }, [
    fetchNearbyAndUpdate,
    latitude,
    longitude,
    station,
    setStationResolveFailed,
  ]);

  // 初回起動ダイアログ
  useEffect(() => {
    if (!storage.contains(STORAGE_KEYS.FIRST_LAUNCH_PASSED)) {
      showDialogWhilePresenting(
        STORAGE_KEYS.FIRST_LAUNCH_PASSED,
        translate('notice'),
        translate('firstAlertText'),
        [
          {
            text: 'OK',
            onPress: (): void => {
              try {
                storage.set(STORAGE_KEYS.FIRST_LAUNCH_PASSED, 'true');
              } catch (error) {
                // 保存できなければ完了扱いにせず、次回マウント時に再び案内する。
                Sentry.captureException(error);
              }
            },
          },
        ]
      );
    }
  }, []);

  // 最寄り駅取得エラーのダイアログ
  useEffect(() => {
    if (nearbyStationFetchError) {
      console.error(nearbyStationFetchError);
      showDialogWhilePresenting(
        'initialNearbyStationFetchError',
        translate('errorTitle'),
        translate('apiErrorText')
      );
    }
  }, [nearbyStationFetchError]);

  const refetch = useCallback(async () => {
    if (fetchInFlightRef.current) return;
    fetchInFlightRef.current = true;
    try {
      // refetch は常に新鮮な位置情報を取得する
      return await fetchNearbyAndUpdate(undefined, true);
    } catch (error) {
      console.error(error);
      setStationResolveFailed(true);
    } finally {
      fetchInFlightRef.current = false;
    }
  }, [fetchNearbyAndUpdate, setStationResolveFailed]);

  return { station, nearbyStationLoading, refetch };
};
