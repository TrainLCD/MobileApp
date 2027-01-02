import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { FlatList, Linking, Platform } from 'react-native';
import { isClip } from 'react-native-app-clip';
import { showDialog } from '~/utils/dialogPresentation';
import Licenses from './Licenses';

const mockNavigate = jest.fn();
const mockShowActionSheet = jest.fn();

jest.mock('~/utils/dialogPresentation', () => ({ showDialog: jest.fn() }));

jest.mock('~/utils/isDevApp', () => ({
  isDevApp: false,
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: mockNavigate }),
}));

jest.mock('@expo/react-native-action-sheet', () => ({
  useActionSheet: () => ({ showActionSheetWithOptions: mockShowActionSheet }),
}));

jest.mock('react-native-app-clip', () => ({
  isClip: jest.fn(() => false),
}));
const mockedIsClip = jest.mocked(isClip);

jest.mock('~/components/FooterTabBar', () => () => null);
jest.mock('~/components/SettingsHeader', () => ({
  SettingsHeader: () => null,
}));
jest.mock('~/components/Button', () => () => null);
jest.mock('~/translation', () => ({
  translate: (key: string) => key,
}));

// jest-expo の既定 Platform.OS は 'ios'。プラットフォーム別の表示を検証する際は
// 明示的に切り替え、afterEach で必ず元へ戻す。
const originalPlatformOS = Platform.OS;
const setPlatformOS = (os: typeof Platform.OS) => {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
};

describe('Licenses', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    mockedIsClip.mockReturnValue(false);
    setPlatformOS(originalPlatformOS);
  });

  // 一覧は FlatList で末尾の項目は初期描画されないため、描画結果ではなく
  // FlatList に渡した data の id で判定する
  const renderedIds = (): string[] => {
    const screen = render(<Licenses />);
    const list = screen.UNSAFE_getByType(FlatList);
    return (list.props.data as Array<{ id: string }>).map((item) => item.id);
  };

  it.each(['ios', 'android'] as const)(
    '%s に名古屋市SRTと名古屋市バスの出典とCC BY 4.0を表示する',
    (os) => {
      setPlatformOS(os);
      const screen = render(<Licenses />);
      const list = screen.UNSAFE_getByType(FlatList);
      expect(list.props.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'nagoya_srt',
            title: 'nagoyaSrt',
            license: 'ccby',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            devOnly: false,
          }),
          expect.objectContaining({
            id: 'nagoya_city_bus',
            title: 'nagoyaCityBus',
            href: 'https://data.bodik.jp/dataset/231002_7109030000_bus-gtfs-jp',
            license: 'ccby',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            devOnly: false,
          }),
        ])
      );
    }
  );

  it.each(['ios', 'android'] as const)(
    '%s でバスデータの出典をタップするとアプリ内の一覧へ遷移する',
    (os) => {
      setPlatformOS(os);
      const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      const screen = render(<Licenses />);
      fireEvent.press(screen.getByText('busDataSources'));
      expect(mockNavigate).toHaveBeenCalledWith('BusDataLicenses');
      expect(open).not.toHaveBeenCalled();
    }
  );

  it('駅データ.jp は選択シートを出さずに直接開く', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const screen = render(<Licenses />);
    await fireEvent.press(screen.getByText('ekidatajp'));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('https://www.ekidata.jp/');
    expect(mockShowActionSheet).not.toHaveBeenCalled();
    expect(showDialog).not.toHaveBeenCalled();
  });

  it.each([
    ['ekidatajp', undefined, 'https://www.ekidata.jp/'],
    ['toei', 0, 'https://www.kotsu.metro.tokyo.jp/'],
    ['toei', 1, 'https://creativecommons.org/licenses/by/4.0/'],
  ] as const)(
    'Android で %s（選択 %s）を開けないときにエラーを表示する',
    async (title, index, url) => {
      setPlatformOS('android');
      const open = jest
        .spyOn(Linking, 'openURL')
        .mockRejectedValueOnce(new Error('No Activity found to handle Intent'));
      const screen = render(<Licenses />);
      fireEvent.press(screen.getByText(title));
      if (index !== undefined) {
        expect(open).not.toHaveBeenCalled();
        const [options, select] = mockShowActionSheet.mock.calls[0];
        expect(options.options).toEqual(['toei', 'ccby', 'cancel']);
        select(index);
      }

      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith(url);
      await waitFor(() =>
        expect(showDialog).toHaveBeenCalledWith(
          'errorTitle',
          'failedToOpenLink'
        )
      );
      expect(showDialog).toHaveBeenCalledTimes(1);
    }
  );

  it.each([2, undefined])(
    '選択を取り消した場合（%s）は何も開かない',
    (index) => {
      const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      const screen = render(<Licenses />);
      fireEvent.press(screen.getByText('toei'));
      const [options, select] = mockShowActionSheet.mock.calls[0];
      expect(options.cancelButtonIndex).toBe(2);
      select(index);
      expect(open).not.toHaveBeenCalled();
      expect(showDialog).not.toHaveBeenCalled();
    }
  );

  // VOICEVOX は iOS 本体アプリだけが使う素材なので、クレジットもそこでだけ出す
  describe('VOICEVOX:夜語トバリ のクレジット (iosOnly)', () => {
    it('[iOS 本体アプリ] 表示する', () => {
      setPlatformOS('ios');
      expect(renderedIds()).toContain('voicevox_tobari');
    });

    it('[iOS App Clip] Platform.OS が ios でも表示しない', () => {
      setPlatformOS('ios');
      mockedIsClip.mockReturnValue(true);
      const ids = renderedIds();
      expect(ids).not.toContain('voicevox_tobari');
      // 他の項目は従来どおり
      expect(ids).toContain('other_oss');
      expect(ids).toContain('ekidata_jp');
    });

    it('[Android] 表示しない', () => {
      setPlatformOS('android');
      expect(renderedIds()).not.toContain('voicevox_tobari');
    });
  });
});
