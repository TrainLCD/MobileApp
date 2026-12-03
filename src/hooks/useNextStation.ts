import { useAtomValue } from 'jotai';
import type { Station } from '~/@types/graphql';
import dropEitherJunctionStation from '~/utils/dropJunctionStation';
import { localDayStart } from '~/utils/isHoliday';
import { memoizeLastCalls } from '~/utils/memoizeLastCalls';
import reverseStations from '~/utils/reverseStations';
import { selectedDirectionAtom, stationsAtom } from '../store/atoms/station';
import getIsPass from '../utils/isPass';
import { useCurrentStation } from './useCurrentStation';
import { useLoopLine } from './useLoopLine';

// 本フックは20箇所以上から呼ばれ、originStation違いの呼び出しも同一レンダー内で
// 混在するため、O(n)走査をインスタンスごとのuseMemoではなくモジュールレベルの
// 共有キャッシュ(複数スロット)で集約する。
const computeNextStation = memoizeLastCalls(
  (
    stations: Station[],
    step: 1 | -1,
    isLoopLine: boolean,
    stationId: number | null | undefined,
    stationGroupId: number | null | undefined,
    ignorePass: boolean,
    day: number
  ): Station | undefined => {
    const idMatchIndex = stations.findIndex((s) => s.id === stationId);
    const origin =
      idMatchIndex !== -1
        ? idMatchIndex
        : stations.findIndex((s) => s.groupId === stationGroupId);
    if (origin < 0) return undefined;

    // A loop uses the same direction through passing stations and across its seam.
    const length = stations.length;
    const limit = isLoopLine ? Math.max(1, length - 1) : length - 1 - origin;
    for (let offset = 1; offset <= limit; offset++) {
      const index = origin + step * offset;
      const station = stations[isLoopLine ? (index + length) % length : index];
      if (!ignorePass || !getIsPass(station, day)) return station;
    }
    return undefined;
  }
);

export const useNextStation = (
  ignorePass = true,
  originStation?: Station,
  observedAt?: number,
  keepDistinctStops = false
): Station | undefined => {
  const stationsFromState = useAtomValue(stationsAtom);
  const selectedDirection = useAtomValue(selectedDirectionAtom);
  const currentStation = useCurrentStation();
  const { isLoopLine } = useLoopLine();

  const station = originStation ?? currentStation;

  // dropEitherJunctionStation / reverseStations はモジュールレベルでメモ化済みのため、
  // 全インスタンスが同一の配列参照を共有する
  const stations = dropEitherJunctionStation(
    stationsFromState,
    selectedDirection,
    keepDistinctStops
  );
  const isInbound = selectedDirection === 'INBOUND';
  const orderedStations =
    !isLoopLine && !isInbound ? reverseStations(stations) : stations;

  return computeNextStation(
    orderedStations,
    isLoopLine && isInbound ? -1 : 1,
    isLoopLine,
    station?.id,
    station?.groupId,
    ignorePass,
    localDayStart(observedAt)
  );
};
