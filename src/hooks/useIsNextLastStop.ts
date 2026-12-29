import { useAtomValue } from 'jotai';
import type { Station } from '~/@types/graphql';
import { selectedBoundAtom } from '../store/atoms/station';
import { useLoopLine } from './useLoopLine';
import { useNextStation } from './useNextStation';

export const useIsNextLastStop = (displayedNextStation?: Station): boolean => {
  const selectedBound = useAtomValue(selectedBoundAtom);
  const routeNextStation = useNextStation();
  const nextStation = displayedNextStation ?? routeNextStation;
  const { isLoopLine, isOedoLine } = useLoopLine();

  if (isLoopLine || !nextStation || !selectedBound) return false;

  // 大江戸線では途中駅と終点の都庁前が同じ駅グループに属する。
  if (isOedoLine) {
    return nextStation.id != null && nextStation.id === selectedBound.id;
  }

  return (
    nextStation.groupId != null && nextStation.groupId === selectedBound.groupId
  );
};
