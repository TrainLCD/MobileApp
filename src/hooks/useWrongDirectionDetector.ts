import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { useCallback, useEffect, useRef } from 'react';
import { BAD_ACCURACY_THRESHOLD } from '~/constants/threshold';
import { locationAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import notifyState from '~/store/atoms/notify';
import {
  arrivedAtom,
  guidanceFor,
  rideKeyAtom,
  rideScopeAtom,
  selectedBoundAtom,
} from '~/store/atoms/station';
import wrongDirectionAtom, {
  type WrongDirectionState,
} from '~/store/atoms/wrongDirection';
import { useLoopLine } from './useLoopLine';
import { useNextStation } from './useNextStation';

const INITIAL_STATE: WrongDirectionState = {
  isWrongDirection: false,
  isLoopLineWrongDirection: false,
};

/**
 * 逆方向検知ロジックの本体。位置情報・路線条件から逆方向状態を判定し、
 * 結果を `wrongDirectionAtom` に書き込む。
 *
 * このフックはコンポーネントツリーで **1 回だけ** マウントする想定。
 * 複数箇所から呼ぶと位置更新ごとに `getDistance` 計算と state 更新が
 * 重複して走り、バッテリーを余計に消費する。
 */
export const useWrongDirectionDetectorEffect = (): void => {
  const location = useAtomValue(locationAtom);
  const arrived = useAtomValue(arrivedAtom);
  const selectedBound = useAtomValue(selectedBoundAtom);
  const autoModeEnabled = useAtomValue(autoModeEnabledAtom);
  const { wrongDirectionNotifyEnabled } = useAtomValue(notifyState);
  const nextStation = useNextStation();
  const { isLoopLine } = useLoopLine();
  const setWrongDirection = useSetAtom(wrongDirectionAtom);

  const latitude = location?.coords.latitude;
  const longitude = location?.coords.longitude;
  const accuracy = location?.coords.accuracy;

  // 依存配列用のプリミティブ値（オブジェクト参照の変化による不要な再実行を防ぐ）
  const selectedBoundId = selectedBound?.id;
  const nextStationId = nextStation?.id;
  const nextStationLat = nextStation?.latitude;
  const nextStationLon = nextStation?.longitude;

  const store = useStore();
  const rideKey = useAtomValue(rideKeyAtom);
  const previous = useRef<{ key: symbol; fix: typeof location } | null>(null);
  // Check for a warning left on screen once on mount, then stay idle while
  // disabled, including when another location is received (#5957).
  const tracking = useRef<boolean | null>(null);
  // A remounted detector must reconcile with the warning already on screen.
  const writeState = useCallback(
    (detected: boolean, loopLine: boolean) => {
      const current = store.get(wrongDirectionAtom);
      const isWrongDirection = !loopLine && detected;
      const isLoopLineWrongDirection = loopLine && detected;
      if (
        current.isWrongDirection !== isWrongDirection ||
        current.isLoopLineWrongDirection !== isLoopLineWrongDirection
      )
        setWrongDirection({ isWrongDirection, isLoopLineWrongDirection });
    },
    [setWrongDirection, store]
  );

  const reset = useCallback(() => {
    if (tracking.current === false) return;
    if (tracking.current) {
      const engine = guidanceFor(store.get);
      if (!engine.ended)
        engine.send({
          op: 'direction',
          reset: true,
          next: null,
          timestamp: null,
          point: null,
          center: null,
          loop: false,
        });
    }
    tracking.current = false;
    writeState(false, false);
  }, [store, writeState]);
  useEffect(() => {
    if (arrived) reset();
  }, [arrived, reset]);
  useEffect(() => {
    if (selectedBoundId != null) reset();
  }, [selectedBoundId, reset]);
  useEffect(() => {
    // Keep detection entirely idle while disabled (#5957).
    if (
      !wrongDirectionNotifyEnabled ||
      selectedBoundId == null ||
      autoModeEnabled ||
      latitude == null ||
      longitude == null ||
      nextStationId === undefined ||
      nextStationLat == null ||
      nextStationLon == null ||
      (accuracy != null && accuracy > BAD_ACCURACY_THRESHOLD)
    ) {
      reset();
      return;
    }
    if (
      rideKey !== store.get(rideKeyAtom) ||
      location !== store.get(locationAtom)
    )
      return;
    // A fix from the previous service cannot establish the new baseline.
    if (
      (previous.current?.fix === location &&
        previous.current.key !== rideKey) ||
      store.get(rideScopeAtom).correction?.location === location
    )
      return;
    previous.current = { key: rideKey, fix: location };
    const { state } = guidanceFor(store.get).send({
      op: 'direction',
      next: nextStationId,
      timestamp: location?.timestamp ?? null,
      point: { latitude, longitude },
      center: { latitude: nextStationLat, longitude: nextStationLon },
      loop: isLoopLine,
      reset: !tracking.current,
    });
    tracking.current = true;
    const warning = state.direction?.warning;
    writeState(!!warning, warning === 'loop');
  }, [
    rideKey,
    store,
    accuracy,
    autoModeEnabled,
    isLoopLine,
    latitude,
    location,
    longitude,
    nextStationId,
    nextStationLat,
    nextStationLon,
    reset,
    selectedBoundId,
    wrongDirectionNotifyEnabled,
    writeState,
  ]);
};

/**
 * 逆方向検知結果を購読する公開フック。
 * 実体は `wrongDirectionAtom` を読むだけなので、複数箇所から呼んでも安全。
 * 計算ロジック本体は `useWrongDirectionDetectorEffect` 側で 1 度だけ動く。
 */
export const useWrongDirectionDetector = (): WrongDirectionState => {
  return useAtomValue(wrongDirectionAtom) ?? INITIAL_STATE;
};
