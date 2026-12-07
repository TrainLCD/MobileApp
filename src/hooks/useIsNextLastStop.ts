import { useAtomValue } from 'jotai';
import { useMemo } from 'react';
import type { Station } from '~/@types/graphql';
import { selectedBoundAtom } from '../store/atoms/station';
import { useLoopLine } from './useLoopLine';
import { useNextStation } from './useNextStation';

export const useIsNextLastStop = (displayedNextStation?: Station): boolean => {
  const selectedBound = useAtomValue(selectedBoundAtom);
  const routeNextStation = useNextStation();
  const nextStation = displayedNextStation ?? routeNextStation;
  const { isLoopLine } = useLoopLine();

  const isNextLastStop = useMemo(() => {
    if (isLoopLine) {
      return false;
    }

    return nextStation?.groupId === selectedBound?.groupId;
  }, [isLoopLine, nextStation?.groupId, selectedBound?.groupId]);

  return isNextLastStop;
};
