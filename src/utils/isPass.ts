import { type Station, StopCondition } from '~/@types/graphql';
import type { RouteStop } from '~/lib/imuShadow';
import { getIsHoliday } from './isHoliday';
import { memoizeLastCalls } from './memoizeLastCalls';

// NOTE: 以前 lodash.memoize で Station オブジェクトを キャッシュキーにしていたが、
//   1) Station の参照が常に新しくなるため LRU 無しのキャッシュが無限に膨張する
//   2) 祝日/平日判定が初回呼び出し時点に固定され、日付跨ぎでステイル化する
// という致命的な問題があった。中身は単純な enum スイッチで memoize 自体のコストの方が
// 高いため、素直に毎回計算する。
const getIsPass = (station: Station | undefined): boolean =>
  getIsPassFromStopCondition(station?.stopCondition);

export const getIsPassFromStopCondition = (
  stopCondition: StopCondition | undefined | null
) => {
  switch (stopCondition) {
    case StopCondition.All:
    case StopCondition.PartialStop: // 一部停車は一旦停車扱い
    case StopCondition.Partial: // 一部通過は停車扱い
      return false;
    case StopCondition.Not:
      return true;
    case StopCondition.Weekday:
      // 若干分かりづらい感じはするけど休日に飛ばすという意味
      return getIsHoliday(new Date());
    case StopCondition.Holiday:
      return !getIsHoliday(new Date());
    default:
      return false;
  }
};

// ETA rows follow travel order. The station list may run in the opposite
// direction, and each occurrence of an ID can have its own stop condition.
export const getTimetableStopMatcher = memoizeLastCalls(
  (
    stops: readonly RouteStop[],
    stations: Station[],
    travelsInStoredOrder: boolean
  ) => {
    const rows = new Map<number, Station[]>();
    for (const station of stations) {
      if (station.id == null) continue;
      const visits = rows.get(station.id);
      if (visits) visits.push(station);
      else rows.set(station.id, [station]);
    }
    const counts = new Map<number, number>();
    const occurrences = stops.map(({ stationId }) => {
      if (stationId == null) return 0;
      const index = counts.get(stationId) ?? 0;
      counts.set(stationId, index + 1);
      return index;
    });
    return (stop: RouteStop, index: number) => {
      if (stop.stationId == null) return true;
      const visits = rows.get(stop.stationId);
      if (!visits) return true;
      if (visits.length !== counts.get(stop.stationId))
        return !visits.every(getIsPass);
      const occurrence = occurrences[index];
      const station =
        visits[
          travelsInStoredOrder ? occurrence : visits.length - 1 - occurrence
        ];
      return !getIsPass(station);
    };
  }
);

export default getIsPass;
