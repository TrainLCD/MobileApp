import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react-native';
import { AppleMaps } from 'expo-maps';
import { createStore, Provider } from 'jotai';
import { View } from 'react-native';
import { RideRouteMapView } from '~/components/RideRouteMapView';
import { STORAGE_KEYS } from '~/constants';
import { useRideReviewWalkthrough } from '~/hooks/useRideReviewWalkthrough';
import {
  getRideSessionsStartedBetween,
  type RideSessionWithStops,
} from '~/lib/rideLog';
import { storage } from '~/lib/storage';
import { rideLogEnabledAtom } from '~/store/atoms/rideLog';
import { getRidePeriodRange } from '~/utils/rideStats';
import RideReviewScreen from './RideReview';
import RideRouteMapScreen from './RideRouteMap';

const mockDispatch = jest.fn();

jest.mock('@react-navigation/native', () => {
  const { useEffect } = require('react');
  return {
    // 画面が表示されたときの読み込みを、マウント時の effect として再現する
    useFocusEffect: (effect: () => undefined | (() => void)) => {
      useEffect(effect, [effect]);
    },
    useNavigation: () => ({ dispatch: mockDispatch }),
    useRoute: () => mockDispatch.mock.lastCall?.[0].payload,
    CommonActions: {
      navigate: (payload: unknown) => ({ type: 'NAVIGATE', payload }),
    },
  };
});

// 実物のフックを包み、案内を始めてよいか(canStart)を記録する
jest.mock('~/hooks/useRideReviewWalkthrough', () => {
  const actual = jest.requireActual('~/hooks/useRideReviewWalkthrough');
  return {
    ...actual,
    useRideReviewWalkthrough: jest.fn(actual.useRideReviewWalkthrough),
  };
});

jest.mock('~/lib/rideLog', () => ({
  getRideSessionsStartedBetween: jest.fn(() => Promise.resolve([])),
}));

jest.mock('~/components/FooterTabBar', () => {
  const FooterTabBar = () => null;
  return { __esModule: true, default: FooterTabBar, useFooterHeight: () => 0 };
});
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('~/components/Button', () => {
  const { Pressable, Text } = require('react-native');
  return ({ children, onPress }: { children: string; onPress: () => void }) => (
    <Pressable accessibilityRole="button" onPress={onPress}>
      <Text>{children}</Text>
    </Pressable>
  );
});
jest.mock('~/translation', () => {
  const actual = jest.requireActual('~/translation');
  actual.setI18nConfig();
  return {
    translate: (key: string, params?: Record<string, unknown>) =>
      key.startsWith('prefectures.')
        ? actual.translate(key, params)
        : params
          ? `${key}:${JSON.stringify(params)}`
          : key,
  };
});

const mockGetRides = getRideSessionsStartedBetween as jest.Mock;

const renderScreen = (enabled: boolean) => {
  const store = createStore();
  store.set(rideLogEnabledAtom, enabled);
  const screen = render(
    <Provider store={store}>
      <RideReviewScreen />
    </Provider>
  );
  return { ...screen, store };
};

// 今月の中で、2駅進んだ乗車(合計 2,500m・12分)
const sampleRide = (date = new Date()): RideSessionWithStops => {
  const { start } = getRidePeriodRange('month', date);
  const startedAt = start.getTime() + 8 * 60 * 60 * 1000;
  const base = {
    stationGroupId: null,
    stationName: null,
    lineId: 11,
    lineName: '中央線快速',
    lineColor: '#F15A22',
    departedAt: null,
    distanceSource: 'haversine' as const,
    latitude: null,
    longitude: null,
    pathFromPrevious: null,
    prefectureId: null,
    etaMinutesFromPrevious: null,
  };
  return {
    id: 'r1',
    startedAt,
    endedAt: startedAt + 12 * 60 * 1000,
    lineId: 11,
    lineName: '中央線快速',
    lineColor: '#F15A22',
    trainTypeId: null,
    direction: 'INBOUND',
    stops: [
      {
        ...base,
        seq: 0,
        stationId: 1,
        kind: 'arrived',
        arrivedAt: null,
        departedAt: startedAt,
        distanceFromPrevious: 0,
      },
      {
        ...base,
        seq: 1,
        stationId: 2,
        kind: 'arrived',
        arrivedAt: startedAt + 5 * 60 * 1000,
        distanceFromPrevious: 1000,
      },
      {
        ...base,
        seq: 2,
        stationId: 3,
        kind: 'arrived',
        arrivedAt: startedAt + 12 * 60 * 1000,
        distanceFromPrevious: 1500,
      },
    ],
  };
};

// sampleRide の3駅に座標を付ける。1駅目と2駅目のあいだは、検出できなかった駅を1つ通る
const withCoordinates = (ride: RideSessionWithStops): RideSessionWithStops => {
  const coords = [
    { latitude: 35.7027, longitude: 139.5607 },
    { latitude: 35.7031, longitude: 139.5798 },
    { latitude: 35.7046, longitude: 139.62 },
  ];
  return {
    ...ride,
    stops: ride.stops.map((stop, i) => ({
      ...stop,
      ...coords[i],
      pathFromPrevious:
        i === 1 ? [{ latitude: 35.703, longitude: 139.57 }] : [],
    })),
  };
};

describe('RideReviewScreen', () => {
  afterEach(() => {
    jest.clearAllMocks();
    storage.remove(STORAGE_KEYS.RIDE_LOG_ENABLED);
  });

  it('無効のときは紹介を表示し、記録は読みに行かない', () => {
    const { getByText } = renderScreen(false);
    expect(getByText('rideReviewIntroTitle')).toBeTruthy();
    expect(mockGetRides).not.toHaveBeenCalled();
  });

  it('「有効にする」で記録をオンにして保存する', async () => {
    const { getByText, store } = renderScreen(false);
    fireEvent.press(getByText('rideReviewEnable'));
    expect(store.get(rideLogEnabledAtom)).toBe(true);
    expect(storage.getString(STORAGE_KEYS.RIDE_LOG_ENABLED)).toBe('true');
    // 有効になった画面で今月の記録を読みに行く
    await waitFor(() => expect(mockGetRides).toHaveBeenCalled());
  });

  it('有効で記録が無ければ、空の状態を表示する', async () => {
    const { findByText, queryByTestId } = renderScreen(true);
    expect(await findByText('rideReviewEmptyTitle')).toBeTruthy();
    expect(queryByTestId('ride-review-chart')).toBeNull();

    const range = getRidePeriodRange('month', new Date());
    expect(mockGetRides).toHaveBeenCalledWith(
      range.start.getTime(),
      range.end.getTime()
    );
  });

  it('記録があれば、合計・グラフ・よく乗った路線を表示する', async () => {
    mockGetRides.mockResolvedValueOnce([sampleRide()]);
    const { findByTestId, getByTestId, getByText } = renderScreen(true);

    expect((await findByTestId('ride-review-distance')).props.children).toBe(
      (2.5).toLocaleString(undefined, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })
    );
    expect(getByTestId('ride-review-duration').props.children).toBe(
      'rideReviewDurationMinutes:{"minutes":12}'
    );
    expect(getByTestId('ride-review-count').props.children).toBe(
      'rideReviewRideCountValue:{"count":1}'
    );
    expect(getByTestId('ride-review-chart')).toBeTruthy();
    expect(getByText('中央線快速')).toBeTruthy();
  });

  it.each([5, 6])('%i路線のうち6件目以降だけを折りたたむ', async (count) => {
    const rides = Array.from({ length: count }, (_, index) => {
      const ride = sampleRide();
      const lineId = index + 1;
      const lineName = `路線${lineId}`;
      return {
        ...ride,
        id: String(lineId),
        lineId,
        lineName,
        stops: ride.stops.map((stop) => ({ ...stop, lineId, lineName })),
      };
    });
    mockGetRides.mockResolvedValueOnce(rides);
    const { findByText, queryByText, queryByTestId, getByText } =
      renderScreen(true);

    expect(await findByText('路線5')).toBeTruthy();
    expect(queryByText('路線6')).toBeNull();
    if (count === 5) {
      expect(queryByTestId('ride-review-lines-toggle')).toBeNull();
      return;
    }

    fireEvent.press(getByText('rideReviewLinesShowAll:{"count":1}'));
    expect(getByText('路線6')).toBeTruthy();
    fireEvent.press(getByText('close'));
    expect(queryByText('路線6')).toBeNull();
    expect(getByText('路線5')).toBeTruthy();
  });

  it('グラフの棒に、日付と距離を読み上げるラベルを付ける', async () => {
    mockGetRides.mockResolvedValueOnce([sampleRide()]);
    const { findByTestId, getByLabelText } = renderScreen(true);
    await findByTestId('ride-review-chart');
    const { start } = getRidePeriodRange('month', new Date());
    const label = `${start.getMonth() + 1}/${start.getDate()}`;
    expect(
      getByLabelText(
        `rideReviewChartBarLabel:${JSON.stringify({
          label,
          distance: (2.5).toLocaleString(undefined, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
        })}`
      )
    ).toBeTruthy();
  });

  it('駅の座標がある乗車は、移動経路の地図に路線色の線で描く', async () => {
    mockGetRides.mockResolvedValueOnce([withCoordinates(sampleRide())]);
    const { findByTestId, getByLabelText, queryByText, UNSAFE_getAllByType } =
      renderScreen(true);
    await findByTestId('ride-review-route-map-expand');

    // 線は縁取りと路線色の2本を重ねる。通った駅を含めて4駅をつなぐ
    const mapContainer = UNSAFE_getAllByType(RideRouteMapView)[0]
      .findAllByType(View)
      .find((node) => node.props.onLayout);
    if (!mapContainer) throw new Error('地図のレイアウトがありません');
    fireEvent(mapContainer, 'layout', {
      nativeEvent: { layout: { width: 400, height: 220 } },
    });
    const polylines = UNSAFE_getAllByType(AppleMaps.View)[0].props
      .polylines as { color: string; coordinates: unknown[] }[];
    expect(polylines).toHaveLength(2);
    const lines = polylines.filter((l) => l.color === '#F15A22');
    expect(lines).toHaveLength(1);
    expect(lines[0].coordinates).toHaveLength(4);
    expect(
      getByLabelText('rideReviewRouteMapLabel:{"lines":"中央線快速"}')
    ).toBeTruthy();
    expect(queryByText('rideReviewRouteMapNone')).toBeNull();
  });

  it('駅番号の保存前に記録した経路でも、両端の駅の吹き出しに番号を表示する', async () => {
    const ride = withCoordinates(sampleRide());
    const stations = [
      { stationId: 1131220, stationName: '三鷹' },
      { stationId: 1131219, stationName: '吉祥寺' },
      { stationId: 1131217, stationName: '荻窪' },
    ];
    ride.lineId = 11312;
    ride.stops = ride.stops.map((stop, i) => ({
      ...stop,
      ...stations[i],
      lineId: ride.lineId,
      lineSymbol: null,
      stationNumber: null,
      lineSymbolShape: null,
    }));
    mockGetRides.mockResolvedValueOnce([ride]);
    const { findByTestId, getAllByTestId } = renderScreen(true);
    await findByTestId('ride-review-route-map-expand');

    // 地図に渡す前の、画像化用の吹き出しを確認する。
    const options = { includeHiddenElements: true };
    const pills = getAllByTestId('ride-station-pill', options);
    expect(pills).toHaveLength(2);
    for (const [index, name, number] of [
      [0, '三鷹', '12'],
      [1, '荻窪', '09'],
    ] as const) {
      const pill = within(pills[index]);
      expect(pill.getByText(name, options)).toBeTruthy();
      expect(pill.getByText('JC', options)).toBeTruthy();
      expect(pill.getByText(number, options)).toBeTruthy();
    }
  });

  it('地図の全画面ボタンで、表示中の期間の地図を開く', async () => {
    mockGetRides.mockResolvedValueOnce([withCoordinates(sampleRide())]);
    const { findByTestId } = renderScreen(true);
    fireEvent.press(await findByTestId('ride-review-route-map-expand'));
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'NAVIGATE',
      payload: { name: 'RideRouteMap', params: { period: 'month' } },
    });
  });

  it('駅の座標を保存する前の乗車が混ざると、地図に出ていない回数を添える', async () => {
    mockGetRides.mockResolvedValueOnce([
      withCoordinates(sampleRide()),
      { ...sampleRide(), id: 'r2' },
    ]);
    const { findByText } = renderScreen(true);
    expect(
      await findByText('rideReviewRouteMapUnmapped:{"count":1}')
    ).toBeTruthy();
  });

  it('期間の乗車がすべて座標の保存前なら、地図を出さずに理由を出す', async () => {
    mockGetRides.mockResolvedValueOnce([sampleRide()]);
    const { findByText, queryByTestId } = renderScreen(true);
    expect(await findByText('rideReviewRouteMapNone')).toBeTruthy();
    expect(queryByTestId('ride-review-route-map-expand')).toBeNull();
  });

  // sampleRide の3駅に都道府県を付けた乗車。出発駅と到着駅の都道府県を指定する
  const withPrefectures = (
    ride: RideSessionWithStops,
    prefectureIds: number[]
  ): RideSessionWithStops => ({
    ...ride,
    stops: ride.stops.map((stop, i) => ({
      ...stop,
      prefectureId: prefectureIds[i] ?? null,
    })),
  });

  it('訪れた都道府県の数と、都道府県ごとの距離を出す', async () => {
    mockGetRides.mockResolvedValueOnce([
      withPrefectures(sampleRide(), [11, 13, 13]),
    ]);
    const { findByTestId, getAllByTestId, getByText, queryByTestId } =
      renderScreen(true);
    expect(
      (await findByTestId('ride-review-prefecture-count')).props.children
    ).toBe(2);
    expect(getAllByTestId('ride-review-prefecture')).toHaveLength(2);
    expect(getByText(/東京都|Tokyo/)).toBeTruthy();
    expect(queryByTestId('ride-review-prefectures-toggle')).toBeNull();
  });

  it('6都道府県以上なら上位5件だけを出し、「すべて表示」で開閉する', async () => {
    const rides = [1, 2, 3, 4, 5, 6, 7].map((prefectureId, i) => ({
      ...withPrefectures(sampleRide(), [
        prefectureId,
        prefectureId,
        prefectureId,
      ]),
      id: `r${i}`,
    }));
    mockGetRides.mockResolvedValueOnce(rides);
    const { findByTestId, getAllByTestId, getByTestId, getByText } =
      renderScreen(true);
    expect(
      (await findByTestId('ride-review-prefecture-count')).props.children
    ).toBe(7);
    expect(getAllByTestId('ride-review-prefecture')).toHaveLength(5);
    expect(getByText('rideReviewPrefecturesShowAll:{"count":2}')).toBeTruthy();

    fireEvent.press(getByTestId('ride-review-prefectures-toggle'));
    expect(getAllByTestId('ride-review-prefecture')).toHaveLength(7);
    expect(getByText('close')).toBeTruthy();

    fireEvent.press(getByTestId('ride-review-prefectures-toggle'));
    expect(getAllByTestId('ride-review-prefecture')).toHaveLength(5);
  });

  it('都道府県を記録する前の乗車が混ざると、その回数を添える', async () => {
    mockGetRides.mockResolvedValueOnce([
      withPrefectures(sampleRide(), [13, 13, 13]),
      { ...sampleRide(), id: 'old' },
    ]);
    const { findByText } = renderScreen(true);
    expect(
      await findByText('rideReviewPrefecturesUnrecorded:{"count":1}')
    ).toBeTruthy();
  });

  it('期間の乗車がすべて都道府県の記録前なら、理由を出す', async () => {
    mockGetRides.mockResolvedValueOnce([sampleRide()]);
    const { findByText, queryByTestId } = renderScreen(true);
    expect(await findByText('rideReviewPrefecturesNone')).toBeTruthy();
    expect(queryByTestId('ride-review-prefecture-count')).toBeNull();
  });

  describe('ウォークスルー(#7117)', () => {
    const lastCanStart = () => {
      const calls = (useRideReviewWalkthrough as jest.Mock).mock.calls;
      return calls[calls.length - 1]?.[0];
    };

    it('記録があり、案内するカードがそろったら始める', async () => {
      mockGetRides.mockResolvedValueOnce([sampleRide()]);
      const { findByTestId } = renderScreen(true);
      await findByTestId('ride-review-chart');
      await waitFor(() => expect(lastCanStart()).toBe(true));
    });

    it('記録が無ければ始めない', async () => {
      const { findByText } = renderScreen(true);
      await findByText('rideReviewEmptyTitle');
      expect(lastCanStart()).toBe(false);
    });

    it('振り返りが無効なら始めない', () => {
      renderScreen(false);
      expect(lastCanStart()).toBe(false);
    });
  });

  it('読み込みが終わるまで、読み込み中の表示を出す', async () => {
    let resolve: (value: RideSessionWithStops[]) => void = () => {};
    mockGetRides.mockImplementationOnce(
      () =>
        new Promise<RideSessionWithStops[]>((r) => {
          resolve = r;
        })
    );
    const { getByTestId, findByText, queryByTestId } = renderScreen(true);
    expect(getByTestId('ride-review-loading')).toBeTruthy();
    resolve([]);
    await findByText('rideReviewEmptyTitle');
    expect(queryByTestId('ride-review-loading')).toBeNull();
  });

  it('期間を切り替えると、その期間で読み直す', async () => {
    const { findByText, getByText } = renderScreen(true);
    await findByText('rideReviewEmptyTitle');

    fireEvent.press(getByText('rideReviewPeriodWeek'));
    const week = getRidePeriodRange('week', new Date());
    await waitFor(() =>
      expect(mockGetRides).toHaveBeenLastCalledWith(
        week.start.getTime(),
        week.end.getTime()
      )
    );
  });

  describe('期間のページング', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2027-01-14T12:00:00Z'));
    });
    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it('記録のない月でも移動でき、現在に戻ると未来へは進めない', async () => {
      const view = renderScreen(true);
      await view.findByText('rideReviewEmptyTitle');
      const next = () => view.getByLabelText('rideReviewNext');
      expect(next()).toBeDisabled();
      fireEvent.press(next());
      expect(mockGetRides).toHaveBeenCalledTimes(1);
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      await view.findByText('rideReviewPastEmptyTitle');
      expect(mockGetRides).toHaveBeenLastCalledWith(
        Date.UTC(2026, 11, 1),
        Date.UTC(2027, 0, 1)
      );
      expect(next()).toBeEnabled();
      fireEvent.press(next());
      await view.findByText('rideReviewEmptyTitle');
      expect(next()).toBeDisabled();
      expect(view.queryByText('rideReviewReturnMonth')).toBeNull();
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      expect(mockGetRides).toHaveBeenLastCalledWith(
        Date.UTC(2026, 10, 1),
        Date.UTC(2026, 11, 1)
      );
      fireEvent.press(view.getByText('rideReviewReturnMonth'));
      await view.findByText('rideReviewEmptyTitle');
      expect(mockGetRides).toHaveBeenLastCalledWith(
        Date.UTC(2027, 0, 1),
        Date.UTC(2027, 1, 1)
      );
    });

    it('年越しの週を表示し、単位を年に変えると今年に戻る', async () => {
      const view = renderScreen(true);
      await view.findByText('rideReviewEmptyTitle');
      fireEvent.press(view.getByText('rideReviewPeriodWeek'));
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      await view.findByText('rideReviewPastEmptyTitle');
      expect(
        view.getByText(/rideReviewRangeCrossYear.*2026.*12\/28.*2027.*1\/3/)
      ).toBeTruthy();
      fireEvent.press(view.getByText('rideReviewPeriodYear'));
      await view.findByText('rideReviewEmptyTitle');
      expect(mockGetRides).toHaveBeenLastCalledWith(
        Date.UTC(2027, 0, 1),
        Date.UTC(2028, 0, 1)
      );
      expect(view.getByLabelText('rideReviewNext')).toBeDisabled();
    });

    it('同じ単位で連続して移動しても、前の集計や遅れて届いた結果を表示しない', async () => {
      const ride = sampleRide(new Date('2026-11-10'));
      let resolveDecember: (sessions: RideSessionWithStops[]) => void =
        () => {};
      mockGetRides
        .mockResolvedValueOnce([sampleRide()])
        .mockImplementationOnce(
          () =>
            new Promise<RideSessionWithStops[]>((resolve) => {
              resolveDecember = resolve;
            })
        )
        .mockResolvedValueOnce([ride]);
      const view = renderScreen(true);
      await view.findByTestId('ride-review-chart');
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      expect(view.getByTestId('ride-review-loading')).toBeTruthy();
      expect(view.getByText(/rideReviewRangeMonth.*2026.*12/)).toBeTruthy();
      expect(view.queryByTestId('ride-review-chart')).toBeNull();
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      await view.findByTestId('ride-review-chart');
      await act(async () => {
        resolveDecember([]);
      });
      expect(view.getByText(/rideReviewRangeMonth.*2026.*11/)).toBeTruthy();
      expect(view.getByText('中央線快速')).toBeTruthy();
    });

    it('過去の期間で読み込みに失敗したら同じ期間を再試行する', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const view = renderScreen(true);
      await view.findByText('rideReviewEmptyTitle');
      mockGetRides.mockRejectedValueOnce(new Error('db'));
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      await view.findByText('rideReviewLoadFailed');
      expect(view.queryByText('rideReviewPastEmptyTitle')).toBeNull();
      fireEvent.press(view.getByText('rideReviewReload'));
      await view.findByText('rideReviewPastEmptyTitle');
      expect(mockGetRides).toHaveBeenCalledTimes(3);
      expect(mockGetRides).toHaveBeenLastCalledWith(
        Date.UTC(2026, 11, 1),
        Date.UTC(2027, 0, 1)
      );
    });

    it('前月の地図を全画面で開いても同じ範囲の経路と凡例を表示する', async () => {
      const ride = withCoordinates(sampleRide(new Date('2026-12-10')));
      const view = renderScreen(true);
      await view.findByText('rideReviewEmptyTitle');
      mockGetRides.mockResolvedValueOnce([ride]).mockResolvedValueOnce([ride]);
      fireEvent.press(view.getByLabelText('rideReviewPrevious'));
      fireEvent.press(await view.findByTestId('ride-review-route-map-expand'));
      expect(mockDispatch).toHaveBeenCalledWith({
        type: 'NAVIGATE',
        payload: {
          name: 'RideRouteMap',
          params: { period: 'month', pastStart: '2026-12-01' },
        },
      });
      const map = render(<RideRouteMapScreen />);
      await map.findByText('中央線快速');
      expect(mockGetRides).toHaveBeenCalledTimes(3);
      expect(mockGetRides).toHaveBeenLastCalledWith(
        Date.UTC(2026, 11, 1),
        Date.UTC(2027, 0, 1)
      );
      expect(map.getByText(/rideReviewRouteMapTitle.*2026.*12/)).toBeTruthy();
    });
  });

  it('読み込みに失敗したら、エラーの文言を出す', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    mockGetRides.mockRejectedValueOnce(new Error('db'));
    const { findByText } = renderScreen(true);
    expect(await findByText('rideReviewLoadFailed')).toBeTruthy();
    consoleErrorSpy.mockRestore();
  });
});
