import findNearest from 'geolib/es/findNearest';
import getDistance from 'geolib/es/getPreciseDistance';
import { useAtomValue } from 'jotai';
import { type Station, TransportType } from '~/@types/graphql';
import {
  point,
  type RideGuidance,
  rideGuidanceAtom,
} from '~/lib/rideGuidance/engine';
import type { Answers, Approach } from '~/lib/rideGuidance/queries';
import { referenceEnabled } from '~/lib/rideGuidance/testMode';
import type { LineDirection } from '~/models/Bound';
import getCurrentStationIndex from '~/utils/currentStationIndex';
import { localDayStart } from '~/utils/isHoliday';
import { memoizeLastCalls, memoizeWeak } from '~/utils/memoizeLastCalls';
import {
  heldApproachLocationAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '../store/atoms/station';
import getIsPass from '../utils/isPass';
import { stationOnObservationDay } from '../utils/stationOnObservationDay';
import { useLoopLine } from './useLoopLine';
import { useNextStation } from './useNextStation';
import { useStationVisitFix } from './useStationVisitFix';

// GPS更新(Androidは約10秒間隔、iOSは移動距離基準)ごとに走る計算のため、
// 複数のフックインスタンス間で結果(と距離計算)を共有できるようモジュールレベルでメモ化する。

// 通過駅を除いた停車駅のうち座標が有効なものだけを接近判定の対象にする。
// さらに直近で発車した(=到着済みの現在)駅を除外する。これを残すと、発車直後で
// まだ当該駅の接近圏内に留まっている間に「まもなく(発車した駅)」と誤表示される
// (例: 五反田を発車直後に「まもなく五反田」)。除外することで次の停車駅(高輪台)を
// 正しく接近駅として扱える。stationState.station は到着時に確定する現在駅のため、
// 値が古い場合でも除外対象は進行方向の後方に限られ、前方の接近対象を消すことはない。
const getValidStops = memoizeLastCalls(
  (
    stations: Station[],
    departedStationId: number | null | undefined,
    departedStationGroupId: number | null | undefined,
    day: number
  ): Station[] =>
    stations.filter(
      (s) =>
        !getIsPass(s, day) &&
        s.latitude != null &&
        s.longitude != null &&
        s.id !== departedStationId &&
        s.groupId !== departedStationGroupId
    ),
  4
);

const getStopCoordinates = memoizeWeak((validStops: Station[]) =>
  validStops.map((s) => ({
    latitude: s.latitude as number,
    longitude: s.longitude as number,
  }))
);

// 現在地に最も近い停車駅
const computeNearestStop = memoizeLastCalls(
  (
    engine: RideGuidance,
    _revision: number,
    stations: Station[],
    direction: LineDirection | null,
    validStops: Station[],
    stopCoordinates: { latitude: number; longitude: number }[],
    latitude: number | undefined,
    longitude: number | undefined
  ): Station | 'hold' | undefined => {
    if (latitude == null || longitude == null || stopCoordinates.length === 0)
      return undefined;
    // A single eligible platform wins without a distance calculation. Keep
    // malformed coordinates on the normal validation and fallback path.
    if (
      stopCoordinates.length === 1 &&
      Number.isFinite(latitude) &&
      Number.isFinite(longitude) &&
      Number.isFinite(stopCoordinates[0].latitude) &&
      Number.isFinite(stopCoordinates[0].longitude)
    )
      return validStops[0];
    const location = { latitude, longitude };
    const reference = () => {
      const nearest = findNearest(location, stopCoordinates) as
        | (typeof stopCoordinates)[number]
        | undefined;
      return nearest
        ? stopCoordinates.findIndex(
            (s) =>
              s.latitude === nearest.latitude &&
              s.longitude === nearest.longitude
          )
        : -1;
    };
    // Use the filtered service array, never the full route or its nearest
    // station cache. The latter can include passes and the departed station.
    const index =
      engine?.query(
        { op: 'nearestStop', point: location, stops: stopCoordinates },
        reference
      ) ?? (referenceEnabled ? reference() : 'hold');
    if (index === 'hold') return index;
    const nearest = validStops[index];
    if (!direction || nearest?.groupId == null) return nearest;

    // 同じ座標の接続駅では、通常の次駅案内と同じく到着前の路線を使う。
    // 通過駅を除く前の駅列でも隣り合うことを確認し、再訪と区別する。
    const stepBack = direction === 'INBOUND' ? -1 : 1;
    const incoming = validStops[index + stepBack];
    if (
      incoming?.groupId === nearest.groupId &&
      incoming.latitude === nearest.latitude &&
      incoming.longitude === nearest.longitude &&
      incoming.line?.transportType === TransportType.Rail &&
      nearest.line?.transportType === TransportType.Rail &&
      incoming.line.id != null &&
      nearest.line.id != null &&
      incoming.line.id !== nearest.line.id &&
      stations[stations.indexOf(nearest) + stepBack] === incoming
    ) {
      return incoming;
    }
    return nearest;
  },
  4
);

function chooseApproach(input: Approach): Answers['approach'] {
  const following =
    input.following &&
    getDistance(input.point, input.following) <
      getDistance(input.nearest, input.following);
  if (!following) return input.nearestBehind ? 'successor' : 'nearest';
  // A short preceding section can put the departed station back in front
  // of the nearest platform. Advance to the actual successor (#6147).
  return input.followingBehind ||
    (input.followingIsOrigin && input.hasSuccessor)
    ? 'successor'
    : 'following';
}

// 地下で古い測位結果が届いても、最後に到着した駅より手前へ案内を戻さない。
const isBehindDepartedStation = memoizeLastCalls(
  (
    stations: Station[],
    departed: Station,
    candidate: Station,
    direction: LineDirection
  ): boolean => {
    const from = getCurrentStationIndex(stations, departed);
    const to = getCurrentStationIndex(stations, candidate);
    if (from < 0 || to < 0) return false;
    return direction === 'INBOUND' ? to < from : to > from;
  }
);

const resolveApproachingStation = memoizeLastCalls(
  (
    engine: RideGuidance,
    _revision: number,
    stations: Station[],
    direction: LineDirection | null,
    loop: boolean,
    latitude: number | undefined,
    longitude: number | undefined,
    departed: Station | null,
    nearest: Station | undefined,
    following: Station | undefined,
    successor: Station | undefined
  ) => {
    const center = point(nearest);
    if (!nearest || !center || latitude == null || longitude == null)
      return nearest;
    const behind = (candidate: Station | undefined) =>
      !!(
        candidate &&
        departed &&
        direction &&
        !loop &&
        isBehindDepartedStation(stations, departed, candidate, direction)
      );
    const nearestBehind = behind(nearest);
    // At a terminal there is no pair to compare. A stale fix behind the
    // departed station still needs the successor check (#7581).
    if (
      !following &&
      !nearestBehind &&
      Number.isFinite(latitude) &&
      Number.isFinite(longitude)
    )
      return nearest;
    const input: Approach = {
      op: 'approach',
      point: { latitude, longitude },
      nearest: center,
      following: point(following),
      nearestBehind,
      followingBehind: behind(following),
      followingIsOrigin: !!(
        following &&
        departed &&
        (departed.id != null || departed.groupId != null) &&
        (following.id === departed.id || following.groupId === departed.groupId)
      ),
      hasSuccessor: !!successor,
    };
    const choice =
      engine?.query(input, () => chooseApproach(input)) ??
      (referenceEnabled ? chooseApproach(input) : 'hold');
    if (choice === 'hold') return 'hold' as const;
    return choice === 'successor'
      ? successor
      : choice === 'following'
        ? following
        : nearest;
  },
  4
);

/**
 * GPSの現在地を起点に「実際に接近している次の停車駅」を求める。
 *
 * useNextStation は最後に到着した駅(stationState.station)を起点にするため、
 * 到着判定の取りこぼし等で起点が古くなると次駅もずれてしまう。
 * 本フックは現在地から最も近い停車駅を起点に進行方向の次駅を求めることで、
 * 「まもなく」表示・接近判定の双方を現在地に追従させ、ずれを自己修復する。
 */
export function useApproachingStation(options: {
  preserveHold: true;
}): Station | 'hold' | undefined;
export function useApproachingStation(): Station | undefined;
export function useApproachingStation(options?: { preserveHold: true }) {
  const engine = useAtomValue(rideGuidanceAtom);
  const { location: currentLocation } = useStationVisitFix();
  const heldLocation = useAtomValue(heldApproachLocationAtom);
  const location = heldLocation ?? currentLocation;
  const stations = useAtomValue(stationsAtom);
  const departedStation = useAtomValue(stationAtom);
  const direction = useAtomValue(selectedDirectionAtom);
  const { isLoopLine } = useLoopLine();
  const latitude = location?.coords.latitude;
  const longitude = location?.coords.longitude;

  const day = localDayStart(location?.timestamp);
  const validStops = getValidStops(
    stations,
    departedStation?.id,
    departedStation?.groupId,
    day
  );
  const stopCoordinates = getStopCoordinates(validStops);
  const nearest = computeNearestStop(
    engine,
    engine?.revision,
    stations,
    direction,
    validStops,
    stopCoordinates,
    latitude,
    longitude
  );

  const nearestStop = nearest === 'hold' ? undefined : nearest;
  // 最寄り停車駅を起点とした進行方向側の次の停車駅
  const nextOfNearestStop = useNextStation(true, nearestStop, day);
  // 発車駅を起点とした次の停車駅。発車直後に発車駅自身が接近駅へ再選択された
  // ときのフォールバック先(=本来向かっている次の停車駅)に使う。
  const nextOfDepartedStation = useNextStation(
    true,
    departedStation ?? undefined,
    day
  );

  const resolved = resolveApproachingStation(
    engine,
    engine?.revision,
    stations,
    direction,
    isLoopLine,
    latitude,
    longitude,
    departedStation,
    nearestStop,
    nextOfNearestStop,
    nextOfDepartedStation
  );
  // Display-only callers only need a candidate. The publisher must distinguish
  // an unavailable query from a successful lookup with no matching stop.
  if (nearest === 'hold' || resolved === 'hold')
    return options?.preserveHold ? 'hold' : undefined;
  return resolved ? stationOnObservationDay(resolved, day) : undefined;
}
