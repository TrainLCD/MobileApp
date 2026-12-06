import { useQuery } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react-native';
import { createStore, useAtomValue } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { gqlRequest, queryClient } from '~/lib/gql';
import {
  busSearchTargetAtom,
  expireBusSearchTargetAtom,
} from '~/store/atoms/stationSearchPrompt';
import { createLine, createStation } from '~/utils/test/factories';
import { refreshNearbyBusLines, useNearbyBusLines } from './useNearbyBusLines';

jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQuery: jest.fn(),
}));
jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useAtomValue: jest.fn(),
}));
jest.mock('~/lib/gql', () => ({
  queryClient: new (jest.requireActual('@tanstack/react-query').QueryClient)({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  }),
  gqlRequest: jest.fn(),
  graphqlQueryKey: (_: unknown, coords: object) => [coords],
}));

it('確定済みの座標でバス路線を切り替え、同じ路線は近い乗り場を残す', () => {
  const rail = createLine(1);
  const stationBus = createLine(2, { transportType: TransportType.Bus });
  const bus = createLine(3, { transportType: TransportType.Bus });
  const station = createStation(1, {
    lines: [rail, stationBus].map((line) => ({
      ...line,
      __typename: 'LineNested' as const,
    })),
  });
  (useQuery as jest.Mock).mockReturnValue({
    data: {
      nearbyBusStops: [
        { line: bus },
        { line: { ...bus, nameShort: '遠い乗り場' } },
      ],
    },
  });
  (useAtomValue as jest.Mock).mockReturnValue(null);
  const { result, rerender } = renderHook(() => useNearbyBusLines(station));
  expect(result.current.stationWithNearbyBuses).toBe(station);
  expect(useQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ enabled: false })
  );

  const coords = { latitude: 35, longitude: 139 };
  let deviceLocation = { coords };
  (useAtomValue as jest.Mock).mockImplementation((atom) =>
    atom === busSearchTargetAtom
      ? { stationId: station.id, coords }
      : deviceLocation
  );
  rerender({});
  deviceLocation = { coords: { latitude: 34, longitude: 135 } };
  rerender({});
  expect(useQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ queryKey: [coords], enabled: true })
  );
  expect(result.current.stationWithNearbyBuses?.lines).toEqual([
    station.lines?.[0],
    bus,
  ]);
});

it('出発駅の検索座標が残っていても到着駅の周辺を取得する', () => {
  (useQuery as jest.Mock).mockReturnValue({ data: undefined });
  (useAtomValue as jest.Mock).mockReturnValue({
    stationId: 1,
    coords: { latitude: 35, longitude: 139 },
  });
  const coords = { latitude: 34, longitude: 135 };
  renderHook(() => useNearbyBusLines(createStation(2, coords)));
  expect(useQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ queryKey: [coords], enabled: true })
  );
});

it('未購読の座標でもバス取得の完了を待ち、同じ座標で再試行できる', async () => {
  const coords = { latitude: 35, longitude: 139 };
  const pending = Promise.withResolvers<{ nearbyBusStops: [] }>();
  const request = jest.mocked(gqlRequest);
  request
    .mockRejectedValueOnce(new Error('offline'))
    .mockReturnValueOnce(pending.promise);
  await refreshNearbyBusLines(coords);
  const completed = jest.fn();
  const refresh = refreshNearbyBusLines(coords).then(completed);
  await Promise.resolve();
  expect(request).toHaveBeenCalledTimes(2);
  expect(completed).not.toHaveBeenCalled();
  pending.resolve({ nearbyBusStops: [] });
  await refresh;
  expect(queryClient.getQueryData([coords])).toEqual({ nearbyBusStops: [] });
  queryClient.clear();
});

it('出発駅に戻っても乗車前の検索座標を使わない', () => {
  const store = createStore();
  const coords = { latitude: 34, longitude: 135 };
  const station = createStation(1, coords);
  const initial = { latitude: 35, longitude: 139 };
  store.set(busSearchTargetAtom, { stationId: station.id, coords: initial });
  (useAtomValue as jest.Mock).mockImplementation(() =>
    store.get(busSearchTargetAtom)
  );
  (useQuery as jest.Mock).mockReturnValue({ data: undefined });
  const { rerender } = renderHook<
    ReturnType<typeof useNearbyBusLines>,
    { focused: boolean }
  >(({ focused }) => useNearbyBusLines(station, focused), {
    initialProps: { focused: true },
  });
  expect(useQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ queryKey: [initial] })
  );
  store.set(expireBusSearchTargetAtom);
  rerender({ focused: false });
  expect(useQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ enabled: false })
  );
  rerender({ focused: true });
  expect(useQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ queryKey: [coords] })
  );
  expect(store.get(busSearchTargetAtom)).not.toBeNull();
});
