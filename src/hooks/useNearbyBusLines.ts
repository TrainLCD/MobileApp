import { useQuery } from '@tanstack/react-query';
import { useAtomValue } from 'jotai';
import { useMemo } from 'react';
import type { LineNested, Station } from '~/@types/graphql';
import { gqlRequest, graphqlQueryKey, queryClient } from '~/lib/gql';
import { GET_NEARBY_BUS_STOPS } from '~/lib/graphql/queries';
import {
  type BusSearchCoords,
  busSearchTargetAtom,
} from '~/store/atoms/stationSearchPrompt';
import { isBusLine } from '~/utils/line';

type BusStop = Pick<Station, 'line'>;

const nearbyBusQuery = (coords?: BusSearchCoords) => ({
  queryKey: graphqlQueryKey(GET_NEARBY_BUS_STOPS, coords),
  queryFn: () =>
    gqlRequest<{ nearbyBusStops: BusStop[] }>(GET_NEARBY_BUS_STOPS, coords),
});

export const useNearbyBusLines = (
  station: Station | null,
  isFocused = true
) => {
  const target = useAtomValue(busSearchTargetAtom);
  const variables = useMemo(() => {
    if (!station) return undefined;
    if (target && station.id != null && target.stationId === station.id) {
      return target.coords ?? undefined;
    }
    // 乗車後に一覧へ戻った場合は、到着した駅の周辺を表示する。
    const { latitude, longitude } = station;
    return latitude != null && longitude != null
      ? { latitude, longitude }
      : undefined;
  }, [station, target]);
  const { data } = useQuery({
    ...nearbyBusQuery(variables),
    enabled: isFocused && !!variables,
  });

  const stationWithNearbyBuses = useMemo(() => {
    if (!station || !variables) return station;
    const railLines = (station.lines ?? []).filter((line) => !isBusLine(line));
    // API は距離順で返すため、同じ路線では最寄りの乗り場を使う。
    const buses = new Map<number, LineNested>();
    for (const stop of data?.nearbyBusStops ?? []) {
      const line = stop.line;
      if (line?.id != null && !buses.has(line.id)) buses.set(line.id, line);
    }
    return { ...station, lines: [...railLines, ...buses.values()] };
  }, [station, variables, data]);

  return { stationWithNearbyBuses };
};

export const refreshNearbyBusLines = (coords: BusSearchCoords) =>
  queryClient.prefetchQuery({ ...nearbyBusQuery(coords), staleTime: 0 });
