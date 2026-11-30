import { useSetAtom } from 'jotai';
import { useEffect } from 'react';
import type { LineNested, Station } from '~/@types/graphql';
import { gqlClient } from '~/lib/gql';
import { GET_LINE_LIST_STATIONS_LIGHT } from '~/lib/graphql/queries';
import { isBusLine } from '~/utils/line';
import stationState from '../store/atoms/station';

const updateStationsCache = async (
  station: Station,
  setStationState: ReturnType<typeof useSetAtom<typeof stationState>>,
  isCurrent: () => boolean
) => {
  const fetchedLines = (station.lines ?? []).filter(
    (line): line is LineNested & { id: number } => line?.id != null
  );

  const railIds = fetchedLines
    .filter((line) => !isBusLine(line))
    .map((line) => line.id);
  const busIds = fetchedLines.filter(isBusLine).map((line) => line.id);
  // 鉄道の方面を先に表示し、停留所の多いバス路線は1路線ずつ取得する。
  const batches = [railIds, ...Array.from(new Set(busIds), (id) => [id])];
  const stationsByLineId = new Map<number, Station[]>();
  for (const lineIds of batches) {
    if (!lineIds.length) continue;
    if (!isCurrent()) return;
    try {
      const result = await gqlClient.query<{ lineListStations: Station[] }>({
        query: GET_LINE_LIST_STATIONS_LIGHT,
        variables: { lineIds },
      });
      if (!isCurrent()) return;
      for (const station of result.data.lineListStations) {
        const id = station.line?.id;
        if (id == null) continue;
        const stations = stationsByLineId.get(id);
        if (stations) stations.push(station);
        else stationsByLineId.set(id, [station]);
      }
      const stationsCache = fetchedLines.map(
        (line) => stationsByLineId.get(line.id) ?? []
      );
      setStationState((prev) => ({ ...prev, stationsCache }));
    } catch (err) {
      console.error(err);
    }
  }
};

export const useStationsCache = (station: Station | null): void => {
  const setStationState = useSetAtom(stationState);

  useEffect(() => {
    if (!station) return;
    let current = true;
    void updateStationsCache(station, setStationState, () => current);
    return () => {
      current = false;
    };
  }, [station, setStationState]);
};
