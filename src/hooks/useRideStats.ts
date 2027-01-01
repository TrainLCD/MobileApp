import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { getRideSessionsStartedBetween } from '~/lib/rideLog';
import {
  type RidePrefectures,
  summarizeRidePrefectures,
} from '~/utils/ridePrefectures';
import { buildRideRoutes, type RideRoutes } from '~/utils/rideRoutes';
import {
  type RidePeriod,
  type RidePeriodRange,
  type RidePeriodSelection,
  type RideStats,
  selectedRideRange,
  summarizeRides,
} from '~/utils/rideStats';

type RideStatsState<Details extends boolean = true> = {
  period: RidePeriod;
  range: RidePeriodRange;
} & (
  | { status: 'loading' }
  | { status: 'error'; retry: () => void }
  | ({
      status: 'ready';
      stats: RideStats;
    } & (Details extends true
      ? { routes: RideRoutes; prefectures: RidePrefectures }
      : Record<never, never>))
);

// setTimeout に渡せる最大の待ち時間(約24.8日)。年の終わりまではこれより長いので、
// 超える場合はここで一度起きて、終わりまでの残りを測り直す
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * 振り返り画面とホームのカードの集計を読み込む。
 *
 * 次のときに選択した期間を読み直す。開始日の指定がなければ現在の期間に追従する。
 * - 画面が表示されたとき・期間を切り替えたとき
 * - 現在の期間を表示中に期間の終わり(週・月・年の変わり目)を迎えたとき
 * - アプリが前面に戻ったとき(裏にいるあいだに期間が変わっていることがある)
 * 乗車中は Main 画面が前面にあり、この画面は表示されないので、表示中に記録が
 * 増えることは考えない。
 */
export function useRideStats(
  selection: RidePeriod | RidePeriodSelection,
  enabled: boolean
): RideStatsState;
export function useRideStats(
  period: RidePeriod,
  enabled: boolean,
  details: false
): RideStatsState<false>;
export function useRideStats(
  selection: RidePeriod | RidePeriodSelection,
  enabled: boolean,
  details = true
): RideStatsState<false> {
  const { period, pastStart } =
    typeof selection === 'string' ? { period: selection } : selection;
  const [state, setState] = useState<RideStatsState<false> | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!enabled) {
        return;
      }
      let cancelled = false;
      // 古い読み込みの結果で新しい結果を上書きしないよう、最後に始めたものだけを使う
      let latestLoad = 0;
      let boundaryTimer: ReturnType<typeof setTimeout> | null = null;

      const scheduleBoundary = (range: RidePeriodRange) => {
        if (boundaryTimer) {
          clearTimeout(boundaryTimer);
        }
        const delay = range.end.getTime() - Date.now();
        boundaryTimer = setTimeout(
          () => {
            boundaryTimer = null;
            if (Date.now() >= range.end.getTime()) {
              load();
            } else {
              scheduleBoundary(range);
            }
          },
          Math.min(Math.max(delay, 0), MAX_TIMEOUT_MS)
        );
      };

      const load = () => {
        if (cancelled) return;
        latestLoad += 1;
        const loadId = latestLoad;
        const range = selectedRideRange({ period, pastStart }, new Date());
        // 過去の終了境界でタイマーを予約すると、待ち時間が常に0になる。
        if (!pastStart) {
          scheduleBoundary(range);
        }
        setState((previous) =>
          previous?.status === 'ready' &&
          previous.period === period &&
          previous.range.start.getTime() === range.start.getTime()
            ? previous
            : null
        );
        getRideSessionsStartedBetween(
          range.start.getTime(),
          range.end.getTime()
        )
          .then((sessions) => {
            if (cancelled || loadId !== latestLoad) {
              return;
            }
            setState({
              status: 'ready',
              period,
              range,
              stats: summarizeRides(sessions, period, range),
              ...(details
                ? {
                    routes: buildRideRoutes(sessions, range),
                    prefectures: summarizeRidePrefectures(sessions, range),
                  }
                : {}),
            });
          })
          .catch((error) => {
            console.error('Failed to load ride stats', error);
            if (!cancelled && loadId === latestLoad) {
              setState({ status: 'error', period, range, retry: load });
            }
          });
      };

      load();
      const subscription = AppState.addEventListener('change', (next) => {
        if (next === 'active') {
          load();
        }
      });

      return () => {
        cancelled = true;
        subscription.remove();
        if (boundaryTimer) {
          clearTimeout(boundaryTimer);
        }
      };
    }, [details, enabled, period, pastStart])
  );

  // 同じ単位のまま前後へ移動した直後にも、前の集計やエラーを表示しない。
  const range = selectedRideRange({ period, pastStart }, new Date());
  if (
    state?.period === period &&
    state.range.start.getTime() === range.start.getTime()
  ) {
    return state;
  }
  return { status: 'loading', period, range };
}
