import { act, render } from '@testing-library/react-native';
import { Image } from 'expo-image';
import { AppleMaps, GoogleMaps } from 'expo-maps';
import { createStore, Provider } from 'jotai';
import { Platform, StyleSheet, View } from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import { Path } from 'react-native-svg';
import { captureRef, releaseCapture } from 'react-native-view-shot';
import { DARK_APP_COLORS, LIGHT_APP_COLORS } from '~/constants/colorScheme';
import { colorSchemePreferenceAtom } from '~/store/atoms/colorScheme';
import type { RideRoutes } from '~/utils/rideRoutes';
import { LegacyRideRouteMapView } from './LegacyRideRouteMapView';
import { RideRouteMapView } from './RideRouteMapView';

jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(async () => 'tmp.png'),
  releaseCapture: jest.fn(),
}));
jest.mock('expo-image', () => ({
  Image: { loadAsync: jest.fn(async () => ({ image: true })) },
}));

const ikebukuro = {
  latitude: 35.5,
  longitude: 139.5,
  isTerminal: true,
  name: '池袋',
  lineColor: '#E60012',
  stationNumber: 'M-25',
  lineSymbol: 'M',
  lineSymbolShape: 'ROUND',
};
const okachimachi = {
  ...ikebukuro,
  longitude: 139.51,
  name: '御徒町',
  lineColor: '#80C241',
  stationNumber: 'JY-04',
  lineSymbol: 'JY',
  lineSymbolShape: 'SQUARE',
};
const routes: RideRoutes = {
  lines: [],
  lineIds: [],
  unmappedRideCount: 0,
  bounds: {
    minLatitude: 35,
    maxLatitude: 36,
    minLongitude: 139,
    maxLongitude: 140,
  },
  stations: [
    ikebukuro,
    okachimachi,
    { latitude: 35.1, longitude: 139.6, name: '高崎', isTerminal: true },
  ],
};

const originalOS = Platform.OS;
afterEach(() => {
  Platform.OS = originalOS;
  jest.clearAllMocks();
});

const layoutLabels = async (view: ReturnType<typeof render>) => {
  await act(async () => {
    const labels = view.getAllByTestId('ride-station-pill', {
      includeHiddenElements: true,
    });
    expect(labels).toHaveLength(3);
    labels.forEach((label, i) =>
      label.props.onLayout({
        nativeEvent: { layout: { width: [66, 81, 46][i] } },
      })
    );
  });
};

const expectNumberingStyle = (
  view: ReturnType<typeof render>,
  os: 'ios' | 'android',
  includeHiddenElements = false
) => {
  const options = { includeHiddenElements };
  const symbol = {
    fontSize: 6.5,
    lineHeight: 10,
    marginTop: os === 'ios' ? 0 : -0.5,
  };
  expect(view.getByText('M', options)).toHaveStyle({
    ...symbol,
    marginBottom: os === 'ios' ? -1.5 : -2,
  });
  expect(view.getByText('JY', options)).toHaveStyle({
    ...symbol,
    marginBottom: os === 'ios' ? -1 : -1.5,
  });
  expect(view.getByText('25', options)).toHaveStyle({
    fontSize: 8.5,
    lineHeight: 8,
  });
  expect(view.getByText('04', options)).toHaveStyle({
    fontSize: 9,
    lineHeight: 8,
  });
};

it.each(['card', 'fullscreen'] as const)(
  'iOS 16 の %s で丸形と角形を描き、駅番号のない駅名の両側は同じ余白にする',
  async (variant) => {
    Platform.OS = 'ios';
    const view = render(
      <LegacyRideRouteMapView variant={variant} routes={routes} />
    );
    act(() =>
      view.UNSAFE_getByType(MapView).props.onLayout({
        nativeEvent: { layout: { width: 400, height: 500 } },
      })
    );
    await layoutLabels(view);
    const numbers = view.getAllByTestId('ride-station-number');
    const pills = view.getAllByTestId('ride-station-pill');
    expect(numbers).toHaveLength(2);
    expectNumberingStyle(view, 'ios');
    expect(numbers[0]).toHaveStyle({
      width: 22,
      height: 22,
      borderRadius: 11,
      marginRight: 4,
    });
    expect(numbers[1]).toHaveStyle({
      width: 20,
      height: 20,
      borderRadius: 3,
      marginRight: 5,
    });
    expect(pills[1]).toHaveStyle({ paddingLeft: 7 });
    expect(pills[2]).toHaveStyle({
      paddingLeft: 10,
      paddingRight: 10,
    });
    expect(pills[2].children).toHaveLength(1);
    expect(
      view.UNSAFE_getAllByType(Marker).map((m) => m.props.centerOffset)
    ).toEqual([
      { x: -13, y: -17 },
      { x: 20.5, y: -17 },
      { x: 0, y: -15 },
    ]);
  }
);

it('路線記号がない場合は行間を詰めず、駅番号だけを中央に置く', () => {
  const station = { ...okachimachi, lineSymbol: null, stationNumber: '04' };
  const view = render(
    <LegacyRideRouteMapView
      variant="card"
      routes={{ ...routes, stations: [station] }}
    />
  );
  const badge = view.getByTestId('ride-station-number');
  expect(badge).toHaveStyle({ justifyContent: 'center' });
  expect(badge.children).toHaveLength(1);
  expect(view.getByText('04')).toHaveStyle({ fontSize: 9 });
  const style = StyleSheet.flatten(view.getByText('04').props.style);
  expect(style.marginTop).toBeUndefined();
  expect(style.marginBottom).toBeUndefined();
});

it.each([
  ['ios', 'card'],
  ['ios', 'fullscreen'],
  ['android', 'card'],
  ['android', 'fullscreen'],
] as const)(
  '%s の %s は画像内の先端を駅に固定し、配色を変えたら画像を作り直す',
  async (os, variant) => {
    Platform.OS = os;
    const store = createStore();
    store.set(colorSchemePreferenceAtom, 'LIGHT');
    const view = render(
      <Provider store={store}>
        <RideRouteMapView variant={variant} routes={routes} />
      </Provider>
    );
    act(() =>
      view.UNSAFE_getAllByType(View)[0].props.onLayout({
        nativeEvent: { layout: { width: 400, height: 500 } },
      })
    );
    const markers = () =>
      os === 'ios'
        ? view.UNSAFE_getByType(AppleMaps.View).props.annotations
        : view.UNSAFE_getByType(GoogleMaps.View).props.markers;
    await layoutLabels(view);
    expectNumberingStyle(view, os, true);
    expect(captureRef).toHaveBeenCalledTimes(3);
    expect(releaseCapture).toHaveBeenCalledTimes(3);
    expect(markers()[0]).toMatchObject({
      coordinates: ikebukuro,
      icon: { image: true },
    });
    if (os === 'android') {
      expect(markers()[0].showCallout).toBe(false);
      expect(markers()[0].title).toBeUndefined();
    } else {
      expect(markers()[0].text).toBeUndefined();
      expect(markers()[0].title).toBeUndefined();
    }
    expect(markers()[0].anchor.x * 74).toBeCloseTo(50);
    expect(markers()[1].anchor.x * 89).toBeCloseTo(24);
    expect(markers()[2].anchor.x).toBe(0.5);
    expect(markers()[2].anchor.y * 38).toBeCloseTo(34);
    const outline = () =>
      view
        .UNSAFE_getAllByType(Path)
        .find((p) => p.props.stroke === ikebukuro.lineColor)?.props;
    expect(outline()?.fill).toBe(LIGHT_APP_COLORS.background);
    expect(view.getByText('池袋', { includeHiddenElements: true })).toHaveStyle(
      { color: LIGHT_APP_COLORS.text, fontSize: 13, fontWeight: 'bold' }
    );
    act(() => store.set(colorSchemePreferenceAtom, 'DARK'));
    expect(markers()[0].icon).toBeUndefined();
    await layoutLabels(view);
    expect(outline()?.fill).toBe(DARK_APP_COLORS.background);
    expect(view.getByText('池袋', { includeHiddenElements: true })).toHaveStyle(
      { color: DARK_APP_COLORS.text }
    );
    expect(captureRef).toHaveBeenCalledTimes(6);
  }
);

it.each(['ios', 'android'] as const)(
  '%s は画像化に失敗しても駅名を残す',
  async (os) => {
    Platform.OS = os;
    jest.mocked(captureRef).mockRejectedValueOnce(new Error('capture failed'));
    const view = render(
      <RideRouteMapView variant="fullscreen" routes={routes} />
    );
    act(() =>
      view.UNSAFE_getAllByType(View)[0].props.onLayout({
        nativeEvent: { layout: { width: 400, height: 500 } },
      })
    );
    await layoutLabels(view);
    if (os === 'ios') {
      expect(
        view.UNSAFE_getByType(AppleMaps.View).props.annotations[0].text
      ).toBe('池袋');
    } else {
      expect(
        view.UNSAFE_getByType(GoogleMaps.View).props.markers[0]
      ).toMatchObject({ title: '池袋', showCallout: true });
    }
  }
);

it.each(['card', 'fullscreen'] as const)(
  '%s では名前のある端の駅だけを最大30駅まで描く',
  (variant) => {
    const many = {
      ...routes,
      stations: [
        { ...ikebukuro, isTerminal: false },
        { ...okachimachi, name: null },
        ...Array.from({ length: 31 }, (_, i) => ({
          ...ikebukuro,
          name: String(i),
          longitude: 139 + i / 100,
        })),
      ],
    };
    const view = render(<RideRouteMapView variant={variant} routes={many} />);
    act(() =>
      view.UNSAFE_getAllByType(View)[0].props.onLayout({
        nativeEvent: { layout: { width: 400, height: 500 } },
      })
    );
    const annotations = view.UNSAFE_getByType(AppleMaps.View).props.annotations;
    expect(annotations).toHaveLength(30);
    expect(annotations[0].text).toBe('0');
    expect(annotations[29].text).toBe('29');
  }
);

it('カードの上端と左右に駅名が収まる余白を確保し、期間を変えたら駅名を入れ替える', () => {
  const edge = { ...ikebukuro, latitude: 36, longitude: 139 };
  const view = render(
    <LegacyRideRouteMapView
      variant="card"
      routes={{ ...routes, stations: [edge] }}
    />
  );
  act(() =>
    view
      .UNSAFE_getByType(MapView)
      .props.onLayout({ nativeEvent: { layout: { width: 280, height: 200 } } })
  );
  const { region } = view.UNSAFE_getByType(MapView).props;
  expect(
    200 * (0.5 - (edge.latitude - region.latitude) / region.latitudeDelta)
  ).toBeGreaterThanOrEqual(34);
  expect(
    280 * (0.5 - (region.longitude - edge.longitude) / region.longitudeDelta)
  ).toBeGreaterThanOrEqual(33);
  view.rerender(
    <LegacyRideRouteMapView
      variant="card"
      routes={{ ...routes, stations: [okachimachi] }}
    />
  );
  expect(view.queryByText('池袋')).toBeNull();
  expect(view.getByText('御徒町')).toBeTruthy();
});

it.each([139, 140])(
  '経度 %s のカード端で近接する駅を横にずらしても左右が切れない',
  (longitude) => {
    const station = { ...okachimachi, name: '高崎商科大学前駅', longitude };
    const neighbor = {
      ...station,
      longitude: longitude === 139 ? 139.0001 : 139.9999,
    };
    const view = render(
      <LegacyRideRouteMapView
        variant="card"
        routes={{ ...routes, stations: [station, neighbor] }}
      />
    );
    act(() => {
      view.UNSAFE_getByType(MapView).props.onLayout({
        nativeEvent: { layout: { width: 280, height: 200 } },
      });
      for (const label of view.getAllByTestId('ride-station-pill')) {
        label.props.onLayout({ nativeEvent: { layout: { width: 144 } } });
      }
    });
    const { region } = view.UNSAFE_getByType(MapView).props;
    const markers = view.UNSAFE_getAllByType(Marker);
    for (const marker of markers) {
      const { coordinate, centerOffset } = marker.props;
      const x =
        280 *
        (0.5 +
          (coordinate.longitude - region.longitude) / region.longitudeDelta);
      // 実測幅 144 の半分に、影を含めるための余白 4 を足す。
      expect(x + centerOffset.x - 76).toBeGreaterThanOrEqual(0);
      expect(x + centerOffset.x + 76).toBeLessThanOrEqual(280);
    }
    expect(Math.abs(markers[1].props.centerOffset.x)).toBeGreaterThan(0);
  }
);

it.each([139, 140])(
  '経度 %s のカード端で実測幅が見積もりを超えたら、駅が単独でも吹き出しを内側へ移す',
  (longitude) => {
    const station = { ...okachimachi, name: '高崎商科大学前駅', longitude };
    const view = render(
      <LegacyRideRouteMapView
        variant="card"
        routes={{ ...routes, stations: [station] }}
      />
    );
    act(() => {
      view.UNSAFE_getByType(MapView).props.onLayout({
        nativeEvent: { layout: { width: 280, height: 200 } },
      });
      view.getByTestId('ride-station-pill').props.onLayout({
        nativeEvent: { layout: { width: 160 } },
      });
    });
    // 推定幅 146 と実測幅 160 の差の半分だけ、先端を残して内側にずらす。
    const { centerOffset } = view.UNSAFE_getByType(Marker).props;
    expect(centerOffset.x).toBeCloseTo(longitude === 139 ? 7 : -7);
  }
);

it('Android のカードでは画像化に失敗した駅だけをタップ不要で地図に重ねる', async () => {
  Platform.OS = 'android';
  jest.mocked(captureRef).mockRejectedValueOnce(new Error('capture failed'));
  const view = render(<RideRouteMapView variant="card" routes={routes} />);
  act(() =>
    view.UNSAFE_getAllByType(View)[0].props.onLayout({
      nativeEvent: { layout: { width: 400, height: 500 } },
    })
  );
  await layoutLabels(view);
  expect(view.getByText('池袋')).toBeVisible();
  expect(view.getByText('M')).toHaveStyle({
    marginTop: -0.5,
    marginBottom: -2,
  });
  expect(view.queryByText('御徒町')).toBeNull();
  expect(view.getByTestId('ride-station-overlay')).toHaveStyle({
    left: 150,
    top: 212,
  });
  const markers = view.UNSAFE_getByType(GoogleMaps.View).props.markers;
  expect(markers).toHaveLength(2);
  expect(markers[0].icon).toBeDefined();
  await act(async () => {
    view.rerender(
      <RideRouteMapView
        variant="card"
        routes={{ ...routes, stations: [okachimachi] }}
      />
    );
  });
  expect(view.queryByText('池袋')).toBeNull();
});

it('Android のカードで画像を読み込めないときは駅の位置に先端を合わせ、配色変更後は画像に戻せる', async () => {
  Platform.OS = 'android';
  const store = createStore();
  store.set(colorSchemePreferenceAtom, 'LIGHT');
  jest.mocked(Image.loadAsync).mockRejectedValueOnce(new Error('load failed'));
  const station = { ...ikebukuro, longitude: 139.75, latitude: 35.75 };
  const view = render(
    <Provider store={store}>
      <RideRouteMapView
        variant="card"
        routes={{ ...routes, stations: [station] }}
      />
    </Provider>
  );
  act(() =>
    view.UNSAFE_getAllByType(View)[0].props.onLayout({
      nativeEvent: { layout: { width: 400, height: 500 } },
    })
  );
  const measure = async () => {
    await act(async () =>
      view
        .getByTestId('ride-station-pill', { includeHiddenElements: true })
        .props.onLayout({
          nativeEvent: { layout: { width: 66 } },
        })
    );
  };
  await measure();
  expect(releaseCapture).toHaveBeenCalledWith('tmp.png');
  const position = view.getByTestId('ride-station-overlay').props.style;
  // 経度幅 1.3 度が 400dp のカードに収まる。先端は中心から東へ 0.25 度、北へ 0.25 度。
  expect(position.left + 37).toBeCloseTo(200 + (400 * 0.25) / 1.3);
  expect(position.top + 38).toBeCloseTo(155, 0);
  act(() => store.set(colorSchemePreferenceAtom, 'DARK'));
  await measure();
  expect(view.queryByTestId('ride-station-overlay')).toBeNull();
  expect(
    view.UNSAFE_getByType(GoogleMaps.View).props.markers[0].icon
  ).toBeDefined();
});
