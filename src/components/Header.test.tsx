import { render } from '@testing-library/react-native';
import { useAtomValue } from 'jotai';
import { createMockHeaderProps } from '~/__fixtures__/headerProps';
import { LOW_POWER_THEME_COLORS } from '~/constants';
import { APP_THEME } from '~/models/Theme';
import { ambiguousImuStopAtom } from '~/store/atoms/station';
import { translate } from '~/translation';
import Header from './Header';

// Mock dependencies
const mockUseHeaderCommonData = jest.fn();

jest.mock('jotai', () => ({
  useAtomValue: jest.fn(),
  atom: jest.fn((initialValue) => initialValue),
}));

jest.mock('~/hooks', () => ({
  useLandscapeWindowDimensions: jest.fn(() => ({ width: 812, height: 375 })),
  useHeaderCommonData: () => mockUseHeaderCommonData(),
}));

const mockUseAtomValue = useAtomValue as jest.MockedFunction<
  typeof useAtomValue
>;

// Mock all Header components
jest.mock('./HeaderTokyoMetro', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderTokyoMetro() {
    return (
      <View testID="HeaderTokyoMetro">
        <Text>HeaderTokyoMetro</Text>
      </View>
    );
  };
});

jest.mock('./HeaderJRWest', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderJRWest() {
    return (
      <View testID="HeaderJRWest">
        <Text>HeaderJRWest</Text>
      </View>
    );
  };
});

jest.mock('./HeaderE235', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderE235({ isJO }: { isJO: boolean }) {
    return (
      <View testID="HeaderE235">
        <Text>{isJO ? 'HeaderE235-JO' : 'HeaderE235-Yamanote'}</Text>
      </View>
    );
  };
});

jest.mock('./HeaderTY', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderTY() {
    return (
      <View testID="HeaderTY">
        <Text>HeaderTY</Text>
      </View>
    );
  };
});

jest.mock('./HeaderSaikyo', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderSaikyo() {
    return (
      <View testID="HeaderSaikyo">
        <Text>HeaderSaikyo</Text>
      </View>
    );
  };
});

jest.mock('./HeaderLED', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderLED() {
    return (
      <View testID="HeaderLED">
        <Text>HeaderLED</Text>
      </View>
    );
  };
});

jest.mock('./HeaderJL', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderJL() {
    return (
      <View testID="HeaderJL">
        <Text>HeaderJL</Text>
      </View>
    );
  };
});

jest.mock('./HeaderJRKyushu', () => {
  const { View, Text } = require('react-native');
  return function MockHeaderJRKyushu({ is315 }: { is315?: boolean }) {
    return (
      <View testID="HeaderJRKyushu">
        <Text>{is315 ? 'Header315' : 'HeaderJRKyushu'}</Text>
      </View>
    );
  };
});

const mockCommonData = createMockHeaderProps();

describe('Header', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseHeaderCommonData.mockReturnValue(mockCommonData);
  });

  const setTheme = (theme: string) => {
    mockUseAtomValue.mockImplementation((a) =>
      a === ambiguousImuStopAtom ? false : theme
    );
  };

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('renders null when station is not available', () => {
    it('should return null when useHeaderCommonData returns null', () => {
      mockUseHeaderCommonData.mockReturnValue(null);
      setTheme(APP_THEME.TOKYO_METRO);

      const { toJSON } = render(<Header />);
      expect(toJSON()).toBeNull();
    });

    it('should return null when commonData is null', () => {
      mockUseHeaderCommonData.mockReturnValue(null);
      setTheme(APP_THEME.YAMANOTE);

      const { toJSON } = render(<Header />);
      expect(toJSON()).toBeNull();
    });
  });

  it('保留中は駅名を表示せず、停車駅を確認中と表示する', () => {
    mockUseAtomValue.mockImplementation((a) =>
      a === ambiguousImuStopAtom ? true : APP_THEME.TOEI
    );
    const { getByText, queryByTestId } = render(<Header />);
    expect(getByText(translate('pendingStationIdentification'))).toBeTruthy();
    expect(queryByTestId('HeaderTokyoMetro')).toBeNull();
  });

  it('低電力テーマでは黒背景に白色で保留を表示する', () => {
    mockUseAtomValue.mockImplementation((a) =>
      a === ambiguousImuStopAtom ? true : APP_THEME.LOW_POWER
    );
    const { getByText } = render(<Header />);
    expect(getByText(translate('pendingStationIdentification'))).toHaveStyle({
      color: LOW_POWER_THEME_COLORS.primary,
    });
  });

  describe('theme-based header selection', () => {
    it('should render HeaderTokyoMetro for TOKYO_METRO theme', () => {
      setTheme(APP_THEME.TOKYO_METRO);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderTokyoMetro')).toBeTruthy();
      expect(getByText('HeaderTokyoMetro')).toBeTruthy();
    });

    it('should render HeaderTokyoMetro for TOEI theme', () => {
      setTheme(APP_THEME.TOEI);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderTokyoMetro')).toBeTruthy();
      expect(getByText('HeaderTokyoMetro')).toBeTruthy();
    });

    it('should render HeaderJRWest for JR_WEST theme', () => {
      setTheme(APP_THEME.JR_WEST);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderJRWest')).toBeTruthy();
      expect(getByText('HeaderJRWest')).toBeTruthy();
    });

    it('should render HeaderE235 with isJO=false for YAMANOTE theme', () => {
      setTheme(APP_THEME.YAMANOTE);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderE235')).toBeTruthy();
      expect(getByText('HeaderE235-Yamanote')).toBeTruthy();
    });

    it('should render HeaderE235 with isJO=true for JO theme', () => {
      setTheme(APP_THEME.JO);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderE235')).toBeTruthy();
      expect(getByText('HeaderE235-JO')).toBeTruthy();
    });

    it('should render HeaderTY for TY theme', () => {
      setTheme(APP_THEME.TY);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderTY')).toBeTruthy();
      expect(getByText('HeaderTY')).toBeTruthy();
    });

    it('should render HeaderSaikyo for SAIKYO theme', () => {
      setTheme(APP_THEME.SAIKYO);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderSaikyo')).toBeTruthy();
      expect(getByText('HeaderSaikyo')).toBeTruthy();
    });

    it('should render HeaderLED for LED theme', () => {
      setTheme(APP_THEME.LED);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderLED')).toBeTruthy();
      expect(getByText('HeaderLED')).toBeTruthy();
    });

    it('should render HeaderJL for JL theme', () => {
      setTheme(APP_THEME.JL);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderJL')).toBeTruthy();
      expect(getByText('HeaderJL')).toBeTruthy();
    });

    it('315系テーマでは共通ヘッダーの315系表示を使う', () => {
      setTheme(APP_THEME.JR_315);
      expect(render(<Header />).getByText('Header315')).toBeTruthy();
    });

    it('should render HeaderJRKyushu for JR_KYUSHU theme', () => {
      setTheme(APP_THEME.JR_KYUSHU);

      const { getByTestId, getByText } = render(<Header />);
      expect(getByTestId('HeaderJRKyushu')).toBeTruthy();
      expect(getByText('HeaderJRKyushu')).toBeTruthy();
    });

    it('should return null for unknown theme', () => {
      setTheme('UNKNOWN_THEME');

      const { toJSON } = render(<Header />);
      expect(toJSON()).toBeNull();
    });
  });
});
