import { act, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { Animated, NativeModules, Platform } from 'react-native';
import { createMockHeaderProps } from '~/__fixtures__/headerProps';
import { TOEI_SHINJUKU_LINE_STATIONS } from '~/__fixtures__/station';
import { headerStateAtom } from '~/store/atoms/navigation';
import HeaderSaikyo from './HeaderSaikyo';
import HeaderTokyoMetro from './HeaderTokyoMetro';

jest.mock('~/hooks', () => ({
  ...jest.requireActual('~/hooks/useHeaderAnimation'),
  ...jest.requireActual('~/hooks/useLazyPrevious'),
  ...jest.requireActual('~/hooks/usePrevious'),
  useLandscapeWindowDimensions: () => ({ width: 812, height: 375 }),
  useCurrentLine: () => null,
  useNextTrainType: () => null,
}));

jest.mock('~/translation', () => ({ translate: (key: string) => key }));
jest.mock('./NumberingIcon', () => () => null);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const initial = createMockHeaderProps({
  selectedBound: TOEI_SHINJUKU_LINE_STATIONS[1],
  headerState: 'NEXT',
  stationText: '豊島園',
  stateText: '次は',
  boundText: '六本木・大門 ゆき',
});

const themes = ['東京メトロ', 'E131系'] as const;

function renderHeader(theme: (typeof themes)[number]) {
  const timing = jest.spyOn(Animated, 'timing');
  const store = createStore();
  store.set(headerStateAtom, initial.headerState);
  const header = (data: typeof initial) => (
    <Provider store={store}>
      {theme === 'E131系' ? (
        <HeaderSaikyo {...data} isE131 />
      ) : (
        <HeaderTokyoMetro {...data} />
      )}
    </Provider>
  );
  const { rerender, getAllByText, getByText } = render(header(initial));
  expect(timing).not.toHaveBeenCalled();
  const update = (data: typeof initial) => {
    act(() => store.set(headerStateAtom, data.headerState));
    rerender(header(data));
  };
  return { timing, getAllByText, getByText, update };
}

function switchLanguage(theme: (typeof themes)[number]) {
  const header = renderHeader(theme);
  header.update({
    ...initial,
    headerState: 'NEXT_ZH',
    headerLangState: 'ZH',
    isJapaneseState: false,
    stationText: '丰岛园',
    stateText: '下一站',
    boundText: '开往 六本木・大门',
  });
  return header;
}

// Jest のネイティブモックは 16ms 後に値なしで完了するため、タイマーは進めず、
// 実際のドライバーが返す終了値（中断時は途中の値）を指定して通知する。
function nativeCallbacks() {
  const start: jest.Mock =
    NativeModules.NativeAnimatedModule.startAnimatingNode;
  return start.mock.calls.map(([, , , finish]) => finish);
}

function notifyNative(
  callbacks: ReturnType<typeof nativeCallbacks>,
  value: number
) {
  act(() => {
    for (const finish of callbacks) {
      finish({ finished: true, value, offset: 0 });
    }
  });
}

describe.each(themes)('%s風のヘッダー', (theme) => {
  it.each(['ios', 'android'] as const)(
    '%sで各アニメーションを一度だけ開始し、完了後に駅名・案内・行先・種別を表示する',
    (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      const { timing, getAllByText, getByText } = switchLanguage(theme);
      // 駅名と案内は進捗を共有し、行先と種別は個別に動く。
      expect(timing).toHaveBeenCalledTimes(3);
      for (const [, config] of timing.mock.calls) {
        expect(config.useNativeDriver).toBe(true);
      }
      expect(getByText('豊島園')).toHaveStyle({
        opacity: 1,
        transform: [{ scaleY: 1 }],
      });
      expect(getByText('丰岛园')).toHaveStyle({
        opacity: 0,
        transform: [{ scaleY: 0 }],
      });
      const callbacks = nativeCallbacks();
      expect(callbacks).toHaveLength(3);
      notifyNative(callbacks, 1);
      expect(timing).toHaveBeenCalledTimes(3);
      expect(getAllByText('丰岛园')[0]).toHaveStyle({
        opacity: 1,
        transform: [{ scaleY: 1 }],
      });
      expect(getAllByText('下一站')[0]).toBeVisible();
      expect(getAllByText('开往 六本木・大门')[0]).toBeVisible();
      expect(getAllByText('localZh')[0]).toHaveStyle({ opacity: 1 });
      expect(getAllByText('localZh')[1]).toHaveStyle({ opacity: 0 });
    }
  );

  it('切り替え途中で元の表示に戻しても中断した処理の通知で文字が縮まない', () => {
    const { update, getAllByText } = switchLanguage(theme);
    const canceled = nativeCallbacks();
    expect(canceled).toHaveLength(3);
    update(initial);
    notifyNative(canceled, 0.3);
    expect(getAllByText('豊島園')[0]).toHaveStyle({
      opacity: 1,
      transform: [{ scaleY: 1 }],
    });
    expect(getAllByText('次は')[0]).toHaveStyle({ opacity: 1 });
    expect(getAllByText('local')[0]).toHaveStyle({ opacity: 1 });
    expect(getAllByText('六本木・大門 ゆき')[0]).toBeVisible();
  });
});

it('切り替え中に行先を解除すると現在駅をすぐに表示する', () => {
  const { update, getAllByText } = switchLanguage('東京メトロ');
  const canceled = nativeCallbacks();
  update({
    ...initial,
    selectedBound: null,
    headerState: 'CURRENT',
    stationText: '練馬春日町',
    stateText: '停車中',
    boundText: '',
  });
  expect(getAllByText('練馬春日町')[0]).toHaveStyle({
    opacity: 1,
    transform: [{ scaleY: 1 }],
  });
  notifyNative(canceled, 0);
  expect(getAllByText('練馬春日町')[0]).toBeVisible();
});

it('同じ行先のまま駅名が変わると駅名と案内だけを切り替える', () => {
  const { update, getAllByText, getByText, timing } =
    renderHeader('東京メトロ');
  const next = { ...initial, stationText: '練馬' };
  update(next);
  update({ ...next, selectedBound: { ...TOEI_SHINJUKU_LINE_STATIONS[1] } });
  expect(timing).toHaveBeenCalledTimes(1);
  expect(getByText('豊島園')).toBeVisible();
  expect(getAllByText(initial.boundText)[0]).toBeVisible();
  notifyNative(nativeCallbacks(), 1);
  expect(getAllByText('練馬')[0]).toBeVisible();
});
