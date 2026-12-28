import { render } from '@testing-library/react-native';
import { useAtomValue } from 'jotai';
import type React from 'react';
import { Text } from 'react-native';
import { StopCondition, TransportType } from '~/@types/graphql';
import { createStation } from '~/utils/test/factories';
import getIsPass from '../utils/isPass';
import { useApproachingStation } from './useApproachingStation';
import { useNextStation } from './useNextStation';

jest.mock('jotai', () => ({
  __esModule: true,
  useAtomValue: jest.fn(),
  atom: jest.fn(),
}));

jest.mock('~/store/atoms/location', () => ({
  __esModule: true,
  locationAtom: 'LOCATION_ATOM',
}));

jest.mock('../store/atoms/station', () => ({
  __esModule: true,
  selectedDirectionAtom: 'DIRECTION_ATOM',
  stationAtom: 'STATION_ATOM',
  stationsAtom: 'STATIONS_ATOM',
}));

// This suite supplies coordinates directly to test candidate selection.
jest.mock('./useStationVisitFix', () => ({
  useStationVisitFix: () => ({
    location: jest.requireMock('jotai').useAtomValue('LOCATION_ATOM'),
  }),
}));

jest.mock('./useLoopLine', () => ({
  useLoopLine: () => ({ isLoopLine: false }),
}));

jest.mock('./useNextStation', () => ({
  __esModule: true,
  useNextStation: jest.fn(),
}));

jest.mock('../utils/isPass', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const TestComponent: React.FC = () => {
  const station = useApproachingStation();
  return <Text testID="station">{JSON.stringify(station)}</Text>;
};

describe('useApproachingStation', () => {
  const mockUseAtomValue = useAtomValue as jest.MockedFunction<
    typeof useAtomValue
  >;
  const mockUseNextStation = useNextStation as jest.MockedFunction<
    typeof useNextStation
  >;
  const mockGetIsPass = getIsPass as jest.MockedFunction<typeof getIsPass>;

  const setLocation = (
    coords: { latitude: number; longitude: number } | null,
    currentStation?: ReturnType<typeof createStation>,
    direction = 'INBOUND'
  ) => {
    mockUseAtomValue.mockImplementation((atom: unknown) => {
      if (atom === 'DIRECTION_ATOM') return direction;
      if (atom === 'LOCATION_ATOM') {
        return coords ? { coords } : null;
      }
      if (atom === 'STATIONS_ATOM') {
        return stations;
      }
      if (atom === 'STATION_ATOM') {
        return currentStation ?? null;
      }
      return undefined;
    });
  };

  let stations: ReturnType<typeof createStation>[];

  beforeEach(() => {
    mockGetIsPass.mockReturnValue(false);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('現在地が無い場合はundefinedを返す', () => {
    stations = [
      createStation(1, { latitude: 35.0, longitude: 135.0 }),
      createStation(2, { latitude: 35.2, longitude: 135.0 }),
    ];
    setLocation(null);
    mockUseNextStation.mockReturnValue(undefined);

    const { getByTestId } = render(<TestComponent />);
    expect(getByTestId('station').props.children).toBeUndefined();
  });

  it('最寄り停車駅より次の停車駅へ近づいている場合は次の停車駅を返す', () => {
    const stationA = createStation(1, { latitude: 35.0, longitude: 135.0 });
    const stationB = createStation(2, { latitude: 35.2, longitude: 135.0 });
    stations = [stationA, stationB];

    // A寄りに位置するため最寄り停車駅はA、その次はB
    setLocation({ latitude: 35.05, longitude: 135.0 });
    mockUseNextStation.mockReturnValue(stationB);

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('station').props.children as string);
    expect(result.id).toBe(2);
  });

  it('最寄り停車駅へ向かっている場合は最寄り停車駅を返す', () => {
    const stationA = createStation(1, { latitude: 35.0, longitude: 135.0 });
    const stationB = createStation(2, { latitude: 35.2, longitude: 135.0 });
    const stationC = createStation(3, { latitude: 35.4, longitude: 135.0 });
    stations = [stationA, stationB, stationC];

    // B寄りに位置するため最寄り停車駅はB。Bへ向かっているのでBを返す
    setLocation({ latitude: 35.15, longitude: 135.0 });
    mockUseNextStation.mockReturnValue(stationC);

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('station').props.children as string);
    expect(result.id).toBe(2);
  });

  it('同じ座標の接続駅で進行方向を変えると手前の路線も変わる', () => {
    const coords = { latitude: 35, longitude: 139 };
    const stop = (id: number) =>
      createStation(id, {
        ...coords,
        groupId: 1,
        line: { id, transportType: TransportType.Rail },
      });
    stations = [stop(1), stop(2)];
    mockUseNextStation.mockReturnValue(undefined);
    setLocation(coords, undefined, 'INBOUND');
    const { getByTestId, rerender } = render(<TestComponent />);
    const stationId = () =>
      JSON.parse(getByTestId('station').props.children).id;
    expect(stationId()).toBe(1);
    setLocation(coords, undefined, 'OUTBOUND');
    rerender(<TestComponent />);
    expect(stationId()).toBe(2);
  });

  it.each<{
    scenario: string;
    overrides: Parameters<typeof createStation>[1];
    revisit?: boolean;
  }>([
    { scenario: '片側が通過', overrides: { stopCondition: StopCondition.Not } },
    { scenario: '片側の座標が欠損', overrides: { longitude: null } },
    { scenario: 'ホームの座標が異なる', overrides: { latitude: 35.001 } },
    { scenario: '別の駅グループ', overrides: { groupId: 2 } },
    {
      scenario: '同一路線',
      overrides: { line: { id: 1, transportType: TransportType.Rail } },
    },
    {
      scenario: 'バス停',
      overrides: { line: { id: 2, transportType: TransportType.Bus } },
    },
    { scenario: '通過駅を挟んで再訪', overrides: {}, revisit: true },
  ])('$scenario の場合は最寄りの停車駅を維持する', ({ overrides, revisit }) => {
    const coords = { latitude: 35, longitude: 139 };
    const stop = { ...coords, groupId: 1 };
    stations = [
      createStation(1, {
        ...stop,
        line: { id: 1, transportType: TransportType.Rail },
      }),
      createStation(2, {
        ...stop,
        line: { id: 2, transportType: TransportType.Rail },
        ...overrides,
      }),
    ];
    if (revisit) {
      stations.splice(
        1,
        0,
        createStation(3, { ...coords, stopCondition: StopCondition.Not })
      );
    }
    mockGetIsPass.mockImplementation(
      (s) => s?.stopCondition === StopCondition.Not
    );
    mockUseNextStation.mockReturnValue(undefined);
    setLocation(coords, undefined, 'OUTBOUND');
    const { getByTestId } = render(<TestComponent />);
    expect(JSON.parse(getByTestId('station').props.children).id).toBe(1);
  });

  it('通過駅は接近判定の対象から除外する', () => {
    const stationA = createStation(1, {
      latitude: 35.0,
      longitude: 135.0,
      stopCondition: StopCondition.All,
    });
    // 通過駅(現在地に最も近いが対象外)
    const stationB = createStation(2, {
      latitude: 35.14,
      longitude: 135.0,
      stopCondition: StopCondition.Not,
    });
    const stationC = createStation(3, {
      latitude: 35.4,
      longitude: 135.0,
      stopCondition: StopCondition.All,
    });
    stations = [stationA, stationB, stationC];

    mockGetIsPass.mockImplementation(
      (s) => s?.stopCondition === StopCondition.Not
    );

    // 通過駅Bの近くにいるが、停車駅としての最寄りはC寄りでなくA。
    // AよりCへ近づいていればCを返す
    setLocation({ latitude: 35.14, longitude: 135.0 });
    mockUseNextStation.mockReturnValue(stationC);

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('station').props.children as string);
    // 通過駅Bは除外され、A→Cの区間でCへ接近しているためC
    expect(result.id).toBe(3);
  });

  it('直近で発車した(到着済みの)駅は接近判定の対象から除外する', () => {
    const stationA = createStation(1, { latitude: 35.0, longitude: 135.0 });
    const stationB = createStation(2, { latitude: 35.2, longitude: 135.0 });
    const stationC = createStation(3, { latitude: 35.4, longitude: 135.0 });
    stations = [stationA, stationB, stationC];

    // 直近の到着駅(=発車駅)はA。Aの直近に留まっていても、Aを除外して
    // 次の停車駅Bを接近駅として返す(「まもなくA」の誤表示を防ぐ)。
    setLocation({ latitude: 35.0, longitude: 135.0 }, stationA);
    // Aを除外した最寄り停車駅はB。Bを起点とした次駅はC。
    mockUseNextStation.mockReturnValue(stationC);

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('station').props.children as string);
    expect(result.id).toBe(2);
  });

  it('発車駅を出た直後、手前の区間が短くても発車駅を接近駅に再選択しない', () => {
    // W—X—Y で X を発車直後(現在地は X 付近)。
    // W–X が X–Y より短いと findNearest が手前の W を最寄りに選び、
    // useNextStation(true, W)=X となって「まもなくX(発車済み駅)」に化ける。
    const stationW = createStation(1, { latitude: 35.0, longitude: 135.0 });
    const stationX = createStation(2, { latitude: 35.1, longitude: 135.0 });
    const stationY = createStation(3, { latitude: 35.4, longitude: 135.0 });
    stations = [stationW, stationX, stationY];

    // 発車駅(到着済みの現在駅)は X。現在地は X 直近。
    setLocation({ latitude: 35.1, longitude: 135.0 }, stationX);
    // 起点ごとの次の停車駅: W→X, X→Y
    mockUseNextStation.mockImplementation(
      (_ignorePass?: boolean, origin?: ReturnType<typeof createStation>) => {
        if (origin?.id === stationW.id) {
          return stationX;
        }
        if (origin?.id === stationX.id) {
          return stationY;
        }
        return undefined;
      }
    );

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('station').props.children as string);
    // 発車済みの X ではなく、次の停車駅 Y を接近駅として返す
    expect(result.id).toBe(3);
  });

  it.each(['INBOUND', 'OUTBOUND'])(
    '%s: 新高島を出た後にみなとみらいの位置情報が届いても横浜を案内する',
    (direction) => {
      const minatomirai = createStation(1, { latitude: 35, longitude: 139 });
      const shintakashima = createStation(2, {
        latitude: 35.1,
        longitude: 139,
      });
      const yokohama = createStation(3, { latitude: 35.2, longitude: 139 });
      stations = [minatomirai, shintakashima, yokohama];
      if (direction === 'OUTBOUND') stations.reverse();
      setLocation({ latitude: 35, longitude: 139 }, shintakashima, direction);
      mockUseNextStation.mockImplementation((_ignorePass, origin) =>
        origin === shintakashima ? yokohama : shintakashima
      );

      const { getByTestId } = render(<TestComponent />);
      expect(JSON.parse(getByTestId('station').props.children).id).toBe(
        yokohama.id
      );
    }
  );

  it('次の停車駅が存在しない(終点)場合は最寄り停車駅を返す', () => {
    const stationA = createStation(1, { latitude: 35.0, longitude: 135.0 });
    const stationB = createStation(2, { latitude: 35.2, longitude: 135.0 });
    stations = [stationA, stationB];

    setLocation({ latitude: 35.19, longitude: 135.0 });
    mockUseNextStation.mockReturnValue(undefined);

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('station').props.children as string);
    expect(result.id).toBe(2);
  });
});
