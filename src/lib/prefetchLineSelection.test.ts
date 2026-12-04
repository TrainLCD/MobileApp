import type { Line } from '~/@types/graphql';
import { gqlClient } from './gql';
import {
  GET_LINE_GROUP_STATIONS,
  GET_LINE_STATIONS,
  GET_STATION_TRAIN_TYPES_LIGHT,
} from './graphql/queries';
import { prefetchLineSelection } from './prefetchLineSelection';

jest.mock('./gql', () => ({ gqlClient: { query: jest.fn() } }));

const query = jest.mocked(gqlClient.query);
const line = {
  id: 1,
  station: { id: 2, hasTrainTypes: true },
} as Line;

beforeEach(() => query.mockReset());

it('乗車駅の指定種別に合う直通系統まで選択時と同じキーで先読みする', async () => {
  query
    .mockResolvedValueOnce({
      data: {
        lineStations: [
          { id: 1, trainType: { id: 10 } },
          { id: 2, trainType: { id: 20 } },
        ],
      },
    })
    .mockResolvedValueOnce({
      data: {
        stationTrainTypes: [
          { id: 10, groupId: 100 },
          { id: 20, groupId: 200 },
        ],
      },
    })
    .mockResolvedValueOnce({ data: { lineGroupStations: [] } });

  await prefetchLineSelection(line);
  expect(query.mock.calls.flat()).toEqual([
    { query: GET_LINE_STATIONS, variables: { lineId: 1, stationId: 2 } },
    { query: GET_STATION_TRAIN_TYPES_LIGHT, variables: { stationId: 2 } },
    { query: GET_LINE_GROUP_STATIONS, variables: { lineGroupId: 200 } },
  ]);
});

it('種別がない路線では乗車駅を指定した駅一覧だけを先読みする', async () => {
  query.mockResolvedValue({ data: { lineStations: [] } });
  await prefetchLineSelection({
    ...line,
    station: { id: 3, hasTrainTypes: false } as Line['station'],
  });
  expect(query.mock.calls.flat()).toEqual([
    { query: GET_LINE_STATIONS, variables: { lineId: 1, stationId: 3 } },
  ]);
});

it('先読みの失敗時には系統を選ばない', async () => {
  query.mockRejectedValue(new Error('offline'));
  await prefetchLineSelection(line);
  expect(query).toHaveBeenCalledTimes(2);
});
