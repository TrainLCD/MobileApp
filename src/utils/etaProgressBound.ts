import getDistance from 'geolib/es/getDistance';
import type { Station } from '~/@types/graphql';
import type { EtaFallbackStop } from './etaFallback';
import {
  sameStop,
  stationVisitIndices,
  uniqueVisitIndex,
} from './stationVisits';

/**
 * indexから direction 方向へ「停車駅」を count 個ぶん進んだindexを返す。
 *
 * その方向に停車駅が足りない場合(終端、あるいはETA区間の外へ抜ける通し運転)は
 * 配列端のindexを返す。ETAが説明できない範囲まで棄却するのは正しくないため、
 * 足りない側は許容を広げる方向へ倒す。
 */
const advanceByStops = (
  length: number,
  from: number,
  direction: 1 | -1,
  count: number,
  isStopAt: (index: number) => boolean
): number => {
  if (count <= 0) {
    return from;
  }
  let remaining = count;
  let last = from;
  for (let i = from + direction; i >= 0 && i < length; i += direction) {
    last = i;
    if (isStopAt(i)) {
      remaining -= 1;
      if (remaining === 0) {
        return i;
      }
    }
  }
  return last;
};

/**
 * ETA仮想時計が示す進行状況から見て、届いた測位が「そこまで進んでいるはずがない」位置かを
 * 判定する純関数。
 *
 * ETAは駅間距離と車両性能から算出される(StationAPIのTrainRouteSegmentが
 * distanceFromPrevious / maxSpeed / maxAcceleration / maxDeceleration を持つ)ため、
 * 「どこにいるか」より「どこまでは進めないか」の方が信頼できる。遅延も停車時間の伸びも
 * 列車を遅くする方向にしか働かないので、上限としては破られない。
 *
 * 位置を進めるためには使わない。ETAが位置・到着・接近を駆動しない方針(#6369)は維持し、
 * ここでの用途は棄却のみ。ETAが誤っていても、位置が据え置かれる以上の影響は出ない。
 */
export const isBeyondEtaProgress = ({
  stations,
  anchorStationId,
  targetStationId,
  latitude,
  longitude,
  toleranceStations,
  scheduledStops,
  anchorRouteIndex,
  targetRouteIndex,
  nextAfterTerminal,
}: {
  stations: Station[];
  anchorStationId: number;
  targetStationId: number;
  latitude: number;
  longitude: number;
  toleranceStations: number;
  anchorRouteIndex?: number;
  targetRouteIndex?: number;
  nextAfterTerminal?: Station;
  /**
   * 停車駅と対応するホームの位置(ETAのstops)。許容を「停車駅いくつぶん」で数えるために使う。
   * 省略時・空の場合は stations の全駅を停車駅として数える(=index差そのまま)。
   */
  scheduledStops?: readonly Pick<EtaFallbackStop, 'stationId' | 'routeIndex'>[];
}): boolean => {
  const visits = stationVisitIndices(stations);
  // 許容は「停車駅いくつぶん」で数える。stations は通過駅も含むので、index差のまま
  // 数えると急行の通過駅ぶんだけ許容が目減りし、次の停車駅で測位が復活しただけでも
  // 棄却される(副都心線の急行は池袋→新宿三丁目がindex差4で、許容1駅では必ず外れる)。
  // 地下鉄では発車を観測できず、次の測位が次の停車駅まで届かないことが普通にあるため、
  // ここが目減りすると正常な測位を上限時間まで弾き続けることになる。
  const servedRows = new Set<number>();
  const unmatchedIds = new Set<number>();
  for (const { stationId, routeIndex } of scheduledStops ?? []) {
    if (routeIndex != null && stations[routeIndex]?.id === stationId) {
      servedRows.add(routeIndex);
    } else {
      unmatchedIds.add(stationId);
    }
  }
  const servesVisit = (rows: number[]) =>
    !scheduledStops?.length ||
    rows.some(
      (row) =>
        servedRows.has(row) ||
        (stations[row].id != null && unmatchedIds.has(stations[row].id))
    );

  const isStopAt = (index: number) => servesVisit(visits[index]);
  const visitOf = (id: number, routeIndex?: number) => {
    const matches = (visit: number[]) =>
      servesVisit(visit) && visit.some((row) => stations[row].id === id);
    if (routeIndex != null) {
      const index = visits.findIndex(
        (visit) => visit.includes(routeIndex) && matches(visit)
      );
      if (index >= 0) return index;
    }
    return uniqueVisitIndex(visits, matches);
  };
  const anchorIdx = visitOf(anchorStationId, anchorRouteIndex);
  const targetIdx = visitOf(targetStationId, targetRouteIndex);
  if (anchorIdx === -1 || targetIdx === -1) {
    return false;
  }

  const nearest = new Set<number>();
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [index, visit] of visits.entries()) {
    for (const row of visit) {
      const station = stations[row];
      if (station.latitude == null || station.longitude == null) continue;
      const distance = getDistance(
        { latitude: station.latitude, longitude: station.longitude },
        { latitude, longitude }
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        nearest.clear();
      }
      if (distance === bestDistance) nearest.add(index);
    }
  }
  if (!nearest.size) {
    return false;
  }

  // 進行方向はETA側の並び(アンカー→対象駅)から決める。
  const direction = targetIdx >= anchorIdx ? 1 : -1;
  const ahead = advanceByStops(
    visits.length,
    targetIdx,
    direction,
    toleranceStations,
    isStopAt
  );
  const behind = advanceByStops(
    visits.length,
    anchorIdx,
    direction === 1 ? -1 : 1,
    toleranceStations,
    isStopAt
  );
  const first = Math.min(ahead, behind);
  const last = Math.max(ahead, behind);
  // A coordinate can also be visited on the return trip. Reject it only when
  // every equally close visit falls outside the allowed segment.
  return ![...nearest].some(
    (index) =>
      (first <= index && index <= last) ||
      (nextAfterTerminal &&
        visits[index].some((row) => {
          const station = stations[row];
          return (
            sameStop(station, nextAfterTerminal) &&
            station.latitude === nextAfterTerminal.latitude &&
            station.longitude === nextAfterTerminal.longitude
          );
        }))
  );
};
