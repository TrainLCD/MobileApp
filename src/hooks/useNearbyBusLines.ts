import { useQuery } from '@tanstack/react-query';
import { useAtomValue } from 'jotai';
import { useMemo } from 'react';
import type { LineNested, Station } from '~/@types/graphql';
import { gqlRequest, graphqlQueryKey, queryClient } from '~/lib/gql';
import { GET_NEARBY_BUS_STOPS } from '~/lib/graphql/queries';
import {
  type BusSearchCoords,
  busSearchCoordsAtom,
} from '~/store/atoms/stationSearchPrompt';
import { isBusLine } from '~/utils/line';

type BusStop = Pick<Station, 'line'>;

export const useNearbyBusLines = (station: Station | null) => {
  const variables = useAtomValue(busSearchCoordsAtom);
  const enabled = variables != null && station != null;
  const { data } = useQuery({
    queryKey: graphqlQueryKey(GET_NEARBY_BUS_STOPS, variables ?? undefined),
    queryFn: () =>
      gqlRequest<{ nearbyBusStops: BusStop[] }>(
        GET_NEARBY_BUS_STOPS,
        variables ?? undefined
      ),
    enabled,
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
  queryClient.invalidateQueries(
    { queryKey: graphqlQueryKey(GET_NEARBY_BUS_STOPS, coords), exact: true },
    { cancelRefetch: false }
  );
