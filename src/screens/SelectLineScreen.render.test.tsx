import { useIsFocused } from '@react-navigation/native';
import { render, within } from '@testing-library/react-native';
import { useAtomValue, useSetAtom } from 'jotai';
import React from 'react';
import type { Line, Station } from '~/@types/graphql';
import { TransportType } from '~/@types/graphql';
import { useDeviceOrientation } from '~/hooks/useDeviceOrientation';
import { useInitialNearbyStation } from '~/hooks/useInitialNearbyStation';
import { useLineSelection } from '~/hooks/useLineSelection';
import { usePresetCarouselData } from '~/hooks/usePresetCarouselData';
import { useSelectLineWalkthrough } from '~/hooks/useSelectLineWalkthrough';
import { useStationsCache } from '~/hooks/useStationsCache';
import { prefetchLineSelection } from '~/lib/prefetchLineSelection';
import { pendingQuickActionRouteIdAtom } from '~/store/atoms/navigation';
import { rideLogEnabledAtom } from '~/store/atoms/rideLog';
import { stationsCacheAtom } from '~/store/atoms/station';
import { isLEDThemeAtom } from '~/store/atoms/theme';
import { createLine, createStation } from '~/utils/test/factories';
import SelectLineScreen from './SelectLineScreen';

jest.mock('@react-navigation/native', () => ({
  useIsFocused: jest.fn(() => true),
}));

// --- モジュールモック ---

jest.mock('react-native-device-info', () => ({
  getBundleId: jest.fn(() => 'me.tinykitten.trainlcd.dev'),
}));

jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useAtomValue: jest.fn(),
  useSetAtom: jest.fn(() => jest.fn()),
}));

// usePresetCarouselData → useSavedRoutes → expo-sqlite のチェーンを断つ
jest.mock('expo-sqlite', () => ({
  openDatabaseSync: jest.fn(() => ({
    execAsync: jest.fn(),
    getAllAsync: jest.fn().mockResolvedValue([]),
    runAsync: jest.fn(),
  })),
}));

// usePresetCarouselData → gqlClient → react-native-device-info のチェーンを断つ
jest.mock('~/lib/gql', () => ({
  gqlClient: { query: jest.fn() },
}));

jest.mock('expo-screen-orientation', () => ({
  Orientation: {
    PORTRAIT_UP: 1,
    PORTRAIT_DOWN: 2,
    LANDSCAPE_LEFT: 3,
    LANDSCAPE_RIGHT: 4,
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children, ...props }: { children: React.ReactNode }) => {
    const { View } = require('react-native');
    return <View {...props}>{children}</View>;
  },
  useSafeAreaInsets: jest.fn(() => ({ top: 0, bottom: 0, left: 0, right: 0 })),
}));

jest.mock('react-native-skeleton-placeholder', () => {
  const { View } = require('react-native');
  const SkeletonPlaceholder = ({ children }: { children: React.ReactNode }) => (
    <View testID="skeleton-placeholder">{children}</View>
  );
  SkeletonPlaceholder.Item = ({ children }: { children?: React.ReactNode }) => (
    <View testID="skeleton-item">{children}</View>
  );
  return SkeletonPlaceholder;
});

// カスタムフック
jest.mock('~/hooks/useInitialNearbyStation', () => ({
  useInitialNearbyStation: jest.fn(),
}));
jest.mock('~/hooks/useNearbyBusLines', () => ({
  useNearbyBusLines: (station: Station | null) => ({
    stationWithNearbyBuses: station,
  }),
}));
jest.mock('~/hooks/useStationsCache');
jest.mock('~/hooks/usePresetCarouselData');
jest.mock('~/hooks/useLineSelection');
jest.mock('~/hooks/useSelectLineWalkthrough');
jest.mock('~/hooks/useDeviceOrientation');
jest.mock('~/lib/prefetchLineSelection');

// 子コンポーネント
jest.mock('~/components/CommonCard', () => ({
  CommonCard: ({
    testID,
    line,
    stations,
  }: {
    stations?: Station[];
    testID?: string;
    line: { nameShort?: string };
  }) => {
    const { View, Text } = require('react-native');
    return (
      <View testID={testID ?? 'common-card'}>
        <Text>{line?.nameShort ?? ''}</Text>
        <Text>{stations?.map((s) => s.name).join(',')}</Text>
      </View>
    );
  },
}));

jest.mock('~/components/PortraitModePromoBanner', () => ({
  PortraitModePromoBanner: () => {
    const { View } = require('react-native');
    return <View testID="portrait-mode-promo-banner" />;
  },
}));

jest.mock('~/components/NowHeader', () => ({
  NowHeader: ({ station }: { station: Station | null }) => {
    const { View, Text } = require('react-native');
    return (
      <View testID="now-header">
        <Text testID="now-header-station">{station?.name ?? ''}</Text>
      </View>
    );
  },
}));

jest.mock('~/components/SelectBoundModal', () => ({
  SelectBoundModal: ({
    visible,
    loading,
  }: {
    visible: boolean;
    loading: boolean;
  }) => {
    const { View } = require('react-native');
    return visible ? (
      <View testID="select-bound-modal">
        {loading && <View testID="modal-loading" />}
      </View>
    ) : null;
  },
}));

jest.mock('~/components/WalkthroughOverlay', () => {
  const { View } = require('react-native');
  return ({
    visible,
    currentStepIndex,
  }: {
    visible: boolean;
    currentStepIndex: number;
  }) =>
    visible ? (
      <View testID={`walkthrough-overlay-step-${currentStepIndex}`} />
    ) : null;
});

jest.mock('../components/FooterTabBar', () => {
  const { View } = require('react-native');
  const FooterTabBar = ({ active }: { active: string }) => (
    <View testID={`footer-tab-${active}`} />
  );
  FooterTabBar.FOOTER_BASE_HEIGHT = 72;
  return {
    __esModule: true,
    default: FooterTabBar,
    FOOTER_BASE_HEIGHT: 72,
    useFooterHeight: () => 80,
  };
});

jest.mock('../components/Heading', () => ({
  Heading: ({ children }: { children: React.ReactNode }) => {
    const { Text } = require('react-native');
    return <Text testID="heading">{children}</Text>;
  },
}));

jest.mock('~/components/EmptyLineSeparator', () => ({
  EmptyLineSeparator: () => {
    const { View } = require('react-native');
    return <View testID="empty-separator" />;
  },
}));

// 振り返りタブの案内はナビゲーションに依存するので、この画面のテストでは描かない
// (中身は RideReviewTabIntro.test.tsx で確かめる)
jest.mock('~/components/RideReviewTabIntro', () => ({
  RideReviewTabIntro: () => null,
}));

jest.mock('~/components/RideMonthCard', () => ({
  RideMonthCard: () => {
    const { View } = require('react-native');
    return <View testID="ride-month-card" />;
  },
}));

jest.mock('./SelectLineScreenPresets', () => ({
  SelectLineScreenPresets: ({
    isPresetsLoading,
    carouselData,
  }: {
    isPresetsLoading: boolean;
    carouselData: unknown[];
  }) => {
    const { View, Text } = require('react-native');
    return (
      <View testID="presets">
        <Text testID="presets-count">{carouselData.length}</Text>
        {isPresetsLoading && <View testID="presets-loading" />}
      </View>
    );
  },
}));

jest.mock('../translation', () => ({
  translate: jest.fn((key: string) => key),
  isJapanese: true,
}));

jest.mock('../utils/generateTestID', () => ({
  generateLineTestId: jest.fn(
    (line: { id: number | null }) => `line_${line.id}`
  ),
}));

jest.mock('~/utils/line', () => ({
  ...jest.requireActual('~/utils/line'),
  isBusLine: jest.fn(
    (line: { transportType?: string } | null) =>
      line?.transportType === 'BUS' || line?.transportType === 'Bus'
  ),
}));

// ウィジェット同期は画面の描画結果に影響しない副作用のため切り離す
jest.mock('~/hooks/usePresetsWidgetSync', () => ({
  usePresetsWidgetSync: jest.fn(),
}));

// --- ヘルパー ---

const mockHandleLineSelected = jest.fn();
const mockHandleTrainTypeSelect = jest.fn();
const mockHandlePresetPress = jest.fn();
const mockHandleCloseSelectBoundModal = jest.fn();
const mockNextStep = jest.fn();
const mockGoToStep = jest.fn();
const mockSkipWalkthrough = jest.fn();

const defaultLineSelection = () => ({
  handleLineSelected: mockHandleLineSelected,
  handleTrainTypeSelect: mockHandleTrainTypeSelect,
  handlePresetPress: mockHandlePresetPress,
  handleCloseSelectBoundModal: mockHandleCloseSelectBoundModal,
  isSelectBoundModalOpen: false,
  fetchTrainTypesLoading: false,
  fetchStationsByLineIdLoading: false,
  fetchStationsByLineGroupIdLoading: false,
  fetchTrainTypesError: undefined,
  fetchStationsByLineIdError: undefined,
  fetchStationsByLineGroupIdError: undefined,
});

const defaultWalkthrough = () => ({
  isWalkthroughActive: false,
  currentStepIndex: 0,
  currentStep: null as Record<string, unknown> | null,
  totalSteps: 5,
  nextStep: mockNextStep,
  goToStep: mockGoToStep,
  skipWalkthrough: mockSkipWalkthrough,
  setSettingsButtonLayout: jest.fn(),
  setNowHeaderLayout: jest.fn(),
  lineListRef: { current: null },
  presetsRef: { current: null },
  handlePresetsLayout: jest.fn(),
  handleLineListLayout: jest.fn(),
});

const setupDefaults = ({
  station = null as Station | null,
  nearbyStationLoading = false,
  carouselData = [] as unknown[],
  isRoutesDBInitialized = true,
  lineSelection = defaultLineSelection(),
  walkthrough = defaultWalkthrough(),
  stationsCache = [] as Station[][],
  pendingQuickActionRouteId = null as string | null,
  rideLogEnabled = false,
} = {}) => {
  jest.mocked(useIsFocused).mockReturnValue(true);
  (useInitialNearbyStation as jest.Mock).mockReturnValue({
    station,
    nearbyStationLoading,
  });
  (useStationsCache as jest.Mock).mockImplementation(() => {});
  (usePresetCarouselData as jest.Mock).mockReturnValue({
    carouselData,
    routes: [],
    isRoutesDBInitialized,
  });
  (useLineSelection as jest.Mock).mockReturnValue(lineSelection);
  (useSelectLineWalkthrough as jest.Mock).mockReturnValue(walkthrough);
  (useDeviceOrientation as jest.Mock).mockReturnValue(1); // PORTRAIT_UP
  // 渡されたatomの同一性で読み出し値を出し分ける
  (useAtomValue as jest.Mock).mockImplementation((atom: unknown) => {
    if (atom === stationsCacheAtom) return stationsCache;
    if (atom === pendingQuickActionRouteIdAtom)
      return pendingQuickActionRouteId;
    if (atom === isLEDThemeAtom) return false;
    if (atom === rideLogEnabledAtom) return rideLogEnabled;
    return undefined;
  });
};

// --- テスト ---

describe('SelectLineScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('ローディング状態', () => {
    it('nearbyStationLoading=true のときスケルトンが表示される', () => {
      setupDefaults({ nearbyStationLoading: true });

      const { getByTestId, queryByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('skeleton-placeholder')).toBeTruthy();
      expect(queryByTestId('presets')).toBeNull();
    });

    it('nearbyStationLoading=false のときプリセットが表示される', () => {
      setupDefaults({ nearbyStationLoading: false });

      const { getByTestId, queryByTestId } = render(<SelectLineScreen />);

      expect(queryByTestId('skeleton-placeholder')).toBeNull();
      expect(getByTestId('presets')).toBeTruthy();
    });
  });

  describe('今月の振り返りカード', () => {
    it('振り返りが無効なら出さない', () => {
      setupDefaults({ rideLogEnabled: false });

      const { queryByTestId } = render(<SelectLineScreen />);

      expect(queryByTestId('ride-month-card')).toBeNull();
    });

    it('振り返りが有効なら、プリセットの下に出す(#7124)', () => {
      setupDefaults({ rideLogEnabled: true });

      const { getByTestId, UNSAFE_root } = render(<SelectLineScreen />);

      expect(getByTestId('ride-month-card')).toBeTruthy();
      // findAll は深さ優先で描画ツリーの並び順に返すので、testID の出てくる順で比べる
      const order = UNSAFE_root.findAll(
        (node) =>
          typeof node.type === 'string' &&
          (node.props.testID === 'presets' ||
            node.props.testID === 'ride-month-card')
      ).map((node) => node.props.testID);
      expect(order).toEqual(['presets', 'ride-month-card']);
    });
  });

  describe('路線一覧の表示', () => {
    it('一覧表示時は先頭路線だけ先読みし、選択は確定しない', () => {
      const lines = [createLine(100), createLine(200)];
      const lineSelection = defaultLineSelection();
      setupDefaults({
        station: createStation(1, { lines: lines as Station['lines'] }),
        lineSelection,
      });
      render(<SelectLineScreen />);
      expect(jest.mocked(prefetchLineSelection).mock.calls).toEqual([
        [lines[0]],
      ]);
      expect(lineSelection.handleLineSelected).not.toHaveBeenCalled();
    });

    it('背面で到着駅が変わっても先読みせず、一覧に戻ったときに到着駅の路線を先読みする', () => {
      const origin = createLine(100);
      const arrival = createLine(200);
      setupDefaults({
        station: createStation(1, { lines: [origin] as Station['lines'] }),
      });
      const Focus = React.createContext({ focused: true });
      jest
        .mocked(useIsFocused)
        .mockImplementation(() => React.useContext(Focus).focused);
      const tree = (focused: boolean) => (
        <Focus.Provider value={{ focused }}>
          <SelectLineScreen />
        </Focus.Provider>
      );
      const screen = render(tree(true));
      screen.rerender(tree(false));
      jest.mocked(useInitialNearbyStation).mockReturnValue({
        ...jest.mocked(useInitialNearbyStation).mock.results[0].value,
        station: createStation(2, { lines: [arrival] as Station['lines'] }),
      });
      screen.rerender(tree(false));
      expect(jest.mocked(prefetchLineSelection).mock.calls).toEqual([[origin]]);
      screen.rerender(tree(true));
      expect(jest.mocked(prefetchLineSelection).mock.calls).toEqual([
        [origin],
        [arrival],
      ]);
    });

    it('駅がない場合はヘッディングが表示されない', () => {
      setupDefaults({ station: null });

      const { queryByTestId } = render(<SelectLineScreen />);

      expect(queryByTestId('heading')).toBeNull();
    });

    it('鉄道路線がある駅が設定されると路線カードが表示される', () => {
      const railLine = createLine(100, {
        nameShort: '山手線',
        station: { id: 1, hasTrainTypes: false } as Line['station'],
        transportType: null,
      });
      const station = createStation(1, {
        name: '渋谷',
        nameRoman: 'Shibuya',
        lines: [railLine] as Station['lines'],
      } as Parameters<typeof createStation>[1]);

      setupDefaults({ station, stationsCache: [[createStation(10)]] });

      const { getByTestId, getAllByTestId } = render(<SelectLineScreen />);

      // ヘッディングが表示される
      const headings = getAllByTestId('heading');
      expect(headings.length).toBeGreaterThan(0);

      // 路線カードが表示される
      expect(getByTestId('line_100')).toBeTruthy();
    });

    it('バス路線がある場合はバスセクションも表示される', () => {
      const railLine = createLine(100, {
        nameShort: '山手線',
        station: { id: 1, hasTrainTypes: false } as Line['station'],
        transportType: null,
      });
      const busLine = createLine(200, {
        nameShort: '路線バス',
        station: { id: 1, hasTrainTypes: false } as Line['station'],
        transportType: TransportType.Bus,
      });
      const station = createStation(1, {
        name: '新宿',
        nameRoman: 'Shinjuku',
        lines: [railLine, busLine] as Station['lines'],
      } as Parameters<typeof createStation>[1]);

      setupDefaults({ station, stationsCache: [[], []] });

      const { getByTestId, getAllByTestId } = render(<SelectLineScreen />);

      // 鉄道とバスの両方のヘッディングが表示される
      const headings = getAllByTestId('heading');
      expect(headings.length).toBe(2);

      // 両方の路線カードが表示される
      expect(getByTestId('line_100')).toBeTruthy();
      expect(getByTestId('line_200')).toBeTruthy();
    });
  });

  it('単独系統はのりば情報の有無によらず直接選択カードを表示する', () => {
    const bus = createLine(200, {
      nameShort: '47A',
      transportType: TransportType.Bus,
      station: {
        ...createStation(1, { platformCode: '4' }),
        __typename: 'StationNested',
      },
    });
    setupDefaults({
      station: createStation(1, { lines: [bus] as Station['lines'] }),
      stationsCache: [[]],
    });
    const ui = render(<SelectLineScreen />);
    // A案では単独系統を直接選択できます。
    expect(ui.getByTestId('line_200')).toBeTruthy();
    const noPlatform = {
      ...bus,
      station: { ...bus.station, platformCode: null },
    };
    setupDefaults({
      station: createStation(1, { lines: [noPlatform] as Station['lines'] }),
      stationsCache: [[]],
    });
    ui.unmount();
    const fallback = render(<SelectLineScreen />);
    expect(fallback.getByTestId('line_200')).toBeTruthy();
  });

  describe('NowHeader', () => {
    it('station が NowHeader に渡される', () => {
      const station = createStation(1, { name: '東京' });
      setupDefaults({ station });

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('now-header')).toBeTruthy();
      expect(getByTestId('now-header-station').props.children).toBe('東京');
    });

    it('station が null の場合も NowHeader が表示される', () => {
      setupDefaults({ station: null });

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('now-header')).toBeTruthy();
      expect(getByTestId('now-header-station').props.children).toBe('');
    });
  });

  describe('FooterTabBar', () => {
    it('home タブがアクティブで表示される', () => {
      setupDefaults();

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('footer-tab-home')).toBeTruthy();
    });
  });

  describe('SelectBoundModal', () => {
    it('isSelectBoundModalOpen=false のときモーダルは非表示', () => {
      setupDefaults();

      const { queryByTestId } = render(<SelectLineScreen />);

      expect(queryByTestId('select-bound-modal')).toBeNull();
    });

    it('isSelectBoundModalOpen=true のときモーダルが表示される', () => {
      setupDefaults({
        lineSelection: {
          ...defaultLineSelection(),
          isSelectBoundModalOpen: true,
        },
      });

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('select-bound-modal')).toBeTruthy();
    });

    it('loading 中はモーダル内にローディング表示', () => {
      setupDefaults({
        lineSelection: {
          ...defaultLineSelection(),
          isSelectBoundModalOpen: true,
          fetchStationsByLineIdLoading: true,
        },
      });

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('modal-loading')).toBeTruthy();
    });
  });

  describe('ウォークスルー', () => {
    it('currentStep が null のときウォークスルーは非表示', () => {
      setupDefaults();

      const { queryByTestId } = render(<SelectLineScreen />);

      expect(queryByTestId(/walkthrough-overlay/)).toBeNull();
    });

    it('currentStep がある場合はウォークスルーが表示される', () => {
      setupDefaults({
        walkthrough: {
          ...defaultWalkthrough(),
          isWalkthroughActive: true,
          currentStep: {
            id: 'welcome',
            titleKey: 'walkthroughTitle1',
            descriptionKey: 'walkthroughDescription1',
            tooltipPosition: 'bottom' as const,
          },
          currentStepIndex: 0,
        },
      });

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('walkthrough-overlay-step-0')).toBeTruthy();
    });
  });

  describe('プリセット', () => {
    it('DB 未初期化時はプリセットがローディング状態', () => {
      setupDefaults({ isRoutesDBInitialized: false });

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('presets-loading')).toBeTruthy();
    });

    it('carouselData の件数がプリセットに渡される', () => {
      const carouselData = [
        {
          id: '1',
          __k: '1-0',
          stations: [],
          name: 'a',
          lineId: 1,
          trainTypeId: null,
          hasTrainType: false,
          createdAt: new Date(),
        },
        {
          id: '2',
          __k: '2-1',
          stations: [],
          name: 'b',
          lineId: 2,
          trainTypeId: null,
          hasTrainType: false,
          createdAt: new Date(),
        },
      ];
      setupDefaults({ carouselData, isRoutesDBInitialized: true });

      const { getByTestId } = render(<SelectLineScreen />);

      expect(getByTestId('presets-count').props.children).toBe(2);
    });
  });

  describe('クイックアクション', () => {
    it('pendingQuickActionRouteId がセットされるとプリセットが自動選択される', () => {
      const localHandlePresetPress = jest.fn();
      const mockSetNavigationState = jest.fn();
      const routeId = '00000000-0000-0000-0000-000000000001';

      setupDefaults({ pendingQuickActionRouteId: routeId });

      // handlePresetPress を差し替え
      (useLineSelection as jest.Mock).mockReturnValue({
        ...defaultLineSelection(),
        handlePresetPress: localHandlePresetPress,
      });

      // routes に該当するプリセットを用意
      (usePresetCarouselData as jest.Mock).mockReturnValue({
        carouselData: [],
        routes: [
          {
            id: routeId,
            name: 'テスト路線',
            lineId: 1,
            trainTypeId: null,
            hasTrainType: false,
            wantedDestinationId: null,
            direction: null,
            notifyStationIds: [],
            createdAt: new Date(),
          },
        ],
        isRoutesDBInitialized: true,
      });

      (useSetAtom as jest.Mock).mockReturnValue(mockSetNavigationState);

      render(<SelectLineScreen />);

      expect(localHandlePresetPress).toHaveBeenCalledWith(
        expect.objectContaining({ id: routeId })
      );
      expect(mockSetNavigationState).toHaveBeenCalledWith(expect.any(Function));
      // setter が pendingQuickActionRouteId を null にリセットすることを検証
      const setterFn = mockSetNavigationState.mock.calls[0][0];
      const result = setterFn({ pendingQuickActionRouteId: routeId });
      expect(result.pendingQuickActionRouteId).toBeNull();
    });

    it('pendingQuickActionRouteId に該当するルートがない場合は handlePresetPress を呼ばない', () => {
      const mockSetNavigationState = jest.fn();

      setupDefaults({ pendingQuickActionRouteId: 'non-existent-id' });

      (usePresetCarouselData as jest.Mock).mockReturnValue({
        carouselData: [],
        routes: [],
        isRoutesDBInitialized: true,
      });

      (useSetAtom as jest.Mock).mockReturnValue(mockSetNavigationState);

      render(<SelectLineScreen />);

      expect(mockHandlePresetPress).not.toHaveBeenCalled();
    });
  });

  describe('フック呼び出しの統合', () => {
    it('useStationsCache に station が渡される', () => {
      const station = createStation(1);
      setupDefaults({ station });

      render(<SelectLineScreen />);

      expect(useStationsCache).toHaveBeenCalledWith(station);
    });

    it('station が null のとき useStationsCache に null が渡される', () => {
      setupDefaults({ station: null });

      render(<SelectLineScreen />);

      expect(useStationsCache).toHaveBeenCalledWith(null);
    });
  });
});

it('鉄道とバスが混在し、キャッシュ順が違っても路線IDで停留所を対応づける', () => {
  const bus = createLine(200, {
    nameShort: 'バス',
    transportType: TransportType.Bus,
  });
  const rail = createLine(100, { nameShort: '鉄道', transportType: null });
  setupDefaults({
    station: createStation(1, { lines: [bus, rail] as Station['lines'] }),
    stationsCache: [
      [createStation(10, { name: '鉄道終点', line: { id: 100 } })],
      [createStation(20, { name: 'バス終点', line: { id: 200 } })],
    ],
  });
  const ui = render(<SelectLineScreen />);
  expect(within(ui.getByTestId('line_100')).getByText('鉄道終点')).toBeTruthy();
  expect(within(ui.getByTestId('line_200')).getByText('バス終点')).toBeTruthy();
});
