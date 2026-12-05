import type { Line, Station, TrainType } from '~/@types/graphql';
import { getInitialLineTrainType } from '~/utils/initialLineTrainType';
import { gqlClient } from './gql';
import {
  GET_LINE_GROUP_STATIONS,
  GET_LINE_STATIONS,
  GET_STATION_TRAIN_TYPES_LIGHT,
} from './graphql/queries';

// 選択時と同じクエリと変数を使うと、タップが取得中でも同じ通信を待てる。
// 先読みでは選択状態を変更せず、失敗時はタップ時の通常取得に任せる。
export const prefetchLineSelection = async (line: Line) => {
  const lineId = line.id;
  const stationId = line.station?.id;
  if (!lineId || !stationId) return;

  try {
    const [stations, types] = await Promise.all([
      gqlClient.query<{ lineStations: Station[] }>({
        query: GET_LINE_STATIONS,
        variables: { lineId, stationId },
      }),
      line.station?.hasTrainTypes
        ? gqlClient.query<{ stationTrainTypes: TrainType[] }>({
            query: GET_STATION_TRAIN_TYPES_LIGHT,
            variables: { stationId },
          })
        : undefined,
    ]);
    if (!types) return;
    const boardingStation = stations.data.lineStations.find(
      (station) => station.id === stationId
    );
    const initialType = getInitialLineTrainType(
      line,
      boardingStation,
      types.data.stationTrainTypes
    );
    if (initialType?.groupId != null) {
      await gqlClient.query({
        query: GET_LINE_GROUP_STATIONS,
        variables: { lineGroupId: initialType.groupId },
      });
    }
  } catch {
    // タップ前の先読みだけでエラーダイアログを出さない。
  }
};
