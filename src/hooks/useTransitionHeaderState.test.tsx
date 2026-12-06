import { act, render } from '@testing-library/react-native';
import { useAtomValue, useSetAtom } from 'jotai';
import type React from 'react';
import { createStation } from '~/utils/test/factories';
import { useCurrentStation } from './useCurrentStation';
import { useInterval } from './useInterval';
import { useIsPassing } from './useIsPassing';
import { useNextStation } from './useNextStation';
import { useTransitionHeaderState } from './useTransitionHeaderState';

jest.mock('jotai', () => ({
  __esModule: true,
  useAtomValue: jest.fn(),
  useSetAtom: jest.fn(),
}));

jest.mock('../store/atoms/navigation', () => ({
  __esModule: true,
  default: 'NAVIGATION_ATOM',
  headerStateAtom: 'HEADER_STATE_ATOM',
  enabledLanguagesAtom: 'ENABLED_LANGUAGES_ATOM',
  stationForHeaderAtom: 'STATION_FOR_HEADER_ATOM',
}));

jest.mock('../store/atoms/station', () => ({
  __esModule: true,
  default: 'STATION_ATOM',
  displayArrivedAtom: 'ARRIVED_ATOM',
  displayApproachingAtom: 'APPROACHING_ATOM',
  selectedBoundAtom: 'SELECTED_BOUND_ATOM',
}));

jest.mock('../store/atoms/theme', () => ({
  __esModule: true,
  isLEDThemeAtom: 'LED_THEME_ATOM',
}));

jest.mock('../store/atoms/tuning', () => ({
  __esModule: true,
  default: 'TUNING_ATOM',
}));

jest.mock('../translation', () => ({
  __esModule: true,
  isJapanese: true,
}));

jest.mock('../utils/isPass', () => ({
  __esModule: true,
  default: jest.fn(() => false),
}));

jest.mock('./useCurrentStation', () => ({
  __esModule: true,
  useCurrentStation: jest.fn(),
}));

jest.mock('./useNextStation', () => ({
  __esModule: true,
  useNextStation: jest.fn(),
}));

jest.mock('./useIsPassing', () => ({
  __esModule: true,
  useIsPassing: jest.fn(),
}));

jest.mock('./useInterval', () => ({
  __esModule: true,
  useInterval: jest.fn(),
}));

jest.mock('./useValueRef', () => ({
  __esModule: true,
  useValueRef: jest.fn(() => ({
    get current() {
      return (
        globalThis as { __headerStateGetter?: () => string }
      ).__headerStateGetter?.();
    },
  })),
}));

const TestComponent: React.FC = () => {
  useTransitionHeaderState();
  return null;
};

describe('useTransitionHeaderState', () => {
  const mockUseSetAtom = useSetAtom as jest.Mock;
  const mockUseAtomValue = useAtomValue as jest.Mock;
  const mockUseCurrentStation = useCurrentStation as jest.MockedFunction<
    typeof useCurrentStation
  >;
  const mockUseNextStation = useNextStation as jest.MockedFunction<
    typeof useNextStation
  >;
  const mockUseIsPassing = useIsPassing as jest.MockedFunction<
    typeof useIsPassing
  >;
  const mockUseInterval = useInterval as jest.MockedFunction<
    typeof useInterval
  >;

  let intervalHandler: (() => void) | undefined;
  let navigationAtomValue: {
    headerState: string;
    enabledLanguages: Array<'JA' | 'EN' | 'ZH' | 'KO'>;
    stationForHeader: { id: number } | null;
  };
  let stationAtomValue: {
    arrived: boolean;
    approaching: boolean;
    selectedBound: { id: number } | null;
  };
  let isLEDTheme = false;
  let setNavigationMock: jest.Mock;

  const tick = () => {
    expect(intervalHandler).toBeDefined();
    act(() => {
      intervalHandler?.();
    });
  };

  beforeEach(() => {
    intervalHandler = undefined;
    isLEDTheme = false;
    navigationAtomValue = {
      headerState: 'CURRENT_EN',
      enabledLanguages: ['JA', 'EN', 'ZH', 'KO'],
      stationForHeader: null,
    };
    stationAtomValue = {
      arrived: true,
      approaching: false,
      selectedBound: { id: 1 },
    };

    setNavigationMock = jest.fn((updater) => {
      navigationAtomValue = updater(navigationAtomValue);
    });
    (globalThis as { __headerStateGetter?: () => string }).__headerStateGetter =
      () => navigationAtomValue.headerState;

    mockUseSetAtom.mockImplementation((atom: unknown) => {
      if (atom === 'NAVIGATION_ATOM') {
        return setNavigationMock;
      }
      throw new Error('unknown atom');
    });

    mockUseAtomValue.mockImplementation((atom: unknown) => {
      if (atom === 'ARRIVED_ATOM') {
        return stationAtomValue.arrived;
      }
      if (atom === 'APPROACHING_ATOM') {
        return stationAtomValue.approaching;
      }
      if (atom === 'SELECTED_BOUND_ATOM') {
        return stationAtomValue.selectedBound;
      }
      if (atom === 'HEADER_STATE_ATOM') {
        return navigationAtomValue.headerState;
      }
      if (atom === 'ENABLED_LANGUAGES_ATOM') {
        return navigationAtomValue.enabledLanguages;
      }
      if (atom === 'STATION_FOR_HEADER_ATOM') {
        return navigationAtomValue.stationForHeader;
      }
      if (atom === 'TUNING_ATOM') {
        return { headerTransitionInterval: 1000 };
      }
      if (atom === 'LED_THEME_ATOM') {
        return isLEDTheme;
      }
      throw new Error('unknown atom');
    });

    mockUseCurrentStation.mockReturnValue(
      createStation(10, {
        name: '新宿',
        nameKatakana: 'シンジュク',
        nameRoman: 'Shinjuku',
        nameChinese: '新宿',
        nameKorean: '신주쿠',
      })
    );
    mockUseNextStation.mockReturnValue(
      createStation(11, {
        name: '渋谷',
        nameKatakana: 'シブヤ',
        nameRoman: 'Shibuya',
        nameChinese: '涩谷',
        nameKorean: '시부야',
      })
    );
    mockUseIsPassing.mockReturnValue(false);
    mockUseInterval.mockImplementation((handler) => {
      intervalHandler = handler;
      return { isPausing: false, pause: jest.fn() };
    });
  });

  afterEach(() => {
    (globalThis as { __headerStateGetter?: () => string }).__headerStateGetter =
      undefined;
    jest.clearAllMocks();
  });

  it('EN -> ZH -> KO -> EN の順で循環する', () => {
    navigationAtomValue.enabledLanguages = ['EN', 'ZH', 'KO'];
    navigationAtomValue.headerState = 'CURRENT_EN';

    render(<TestComponent />);

    tick();
    expect(navigationAtomValue.headerState).toBe('CURRENT_ZH');

    tick();
    expect(navigationAtomValue.headerState).toBe('CURRENT_KO');

    tick();
    expect(navigationAtomValue.headerState).toBe('CURRENT_EN');
  });

  it('全言語有効時に KO の次は日本語（CURRENT）へ戻る', () => {
    navigationAtomValue.enabledLanguages = ['JA', 'EN', 'ZH', 'KO'];
    navigationAtomValue.headerState = 'CURRENT_KO';

    render(<TestComponent />);

    tick();

    expect(navigationAtomValue.headerState).toBe('CURRENT');
  });

  it('未到着のまま approaching が解除されたら ARRIVING から NEXT へ戻る', () => {
    // 到着を挟まず接近が解除されるケース(到着検知の取りこぼし・GPS補正・接近駅切替)。
    // arrived のリセット useEffect が効かないため、interval 側で ARRIVING を抜ける。
    navigationAtomValue.enabledLanguages = ['JA'];
    navigationAtomValue.headerState = 'ARRIVING';
    stationAtomValue.arrived = false;
    stationAtomValue.approaching = false;

    render(<TestComponent />);

    tick();

    expect(navigationAtomValue.headerState).toBe('NEXT');
  });

  it('到着中は ARRIVING から interval では NEXT に戻さない（arrived の useEffect に委ねる）', () => {
    navigationAtomValue.enabledLanguages = ['JA'];
    navigationAtomValue.headerState = 'ARRIVING';
    stationAtomValue.arrived = true;
    stationAtomValue.approaching = false;

    render(<TestComponent />);

    tick();

    // interval は NEXT へ遷移させない（言語循環のみ）。CURRENT への復帰は別 useEffect の責務。
    expect(navigationAtomValue.headerState).not.toBe('NEXT');
  });

  it('日本語無効かつ次言語が見つからない場合は JA に戻らない', () => {
    navigationAtomValue.enabledLanguages = ['EN', 'KO'];
    navigationAtomValue.headerState = 'NEXT_KO';
    stationAtomValue.arrived = false;
    mockUseNextStation.mockReturnValue(
      createStation(12, {
        name: '池袋',
        nameKatakana: 'イケブクロ',
        nameRoman: null,
        nameChinese: null,
        nameKorean: '이케부쿠로',
      })
    );

    render(<TestComponent />);

    tick();

    expect(navigationAtomValue.headerState).toBe('NEXT_KO');
  });
});
