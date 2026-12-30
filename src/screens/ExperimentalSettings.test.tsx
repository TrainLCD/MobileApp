import { act, fireEvent, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { Platform } from 'react-native';
import { STORAGE_KEYS } from '~/constants';
import {
  getRemoteTTSOverride,
  REMOTE_TTS_OVERRIDE,
  resetRemoteTTSOverrideForTests,
} from '~/lib/remoteTTSOverride';
import { rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import { storage } from '~/lib/storage';
import { imuShadowEnabledAtom } from '~/store/atoms/imuShadow';
import { rideGuidancePreferenceAtom } from '~/store/atoms/rideGuidance';
import { servicePatternDetectionEnabledAtom } from '~/store/atoms/servicePatternMismatch';
import {
  consoleLogOptInAtom,
  waveformEnabledAtom,
} from '~/store/atoms/telemetry';
import tuningState from '~/store/atoms/tuning';
import { translate } from '~/translation';
import {
  completePresentedDialogDismissal,
  dismissPresentedDialog,
  getDialogPresentationSnapshot,
  resetDialogPresentationForTests,
} from '~/utils/dialogPresentation';
import * as appVariant from '~/utils/isDevApp';
import { measureRide } from '~/utils/rideMetrics';
import * as observations from '~/utils/rideObservation';
import * as telemetryConfig from '~/utils/telemetryConfig';
import ExperimentalSettingsScreen from './ExperimentalSettings';

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void) =>
    require('react').useEffect(effect, [effect]),
  useNavigation: () => ({
    goBack: jest.fn(),
  }),
}));

let mockIsClip = false;

jest.mock('react-native-app-clip', () => ({
  isClip: () => mockIsClip,
}));

jest.mock('~/lib/rideGuidance/session', () => ({
  configuredMode: 'compare',
  openGuidanceSession: () => {
    throw new Error('unavailable');
  },
}));

jest.mock('~/utils/telemetryConfig', () => ({
  __esModule: true,
  isTelemetryEnabledByBuild: true,
}));

jest.mock('~/components/FooterTabBar', () => () => null);
jest.mock('~/components/SettingsHeader', () => ({
  SettingsHeader: () => null,
}));
jest.mock('~/components/Button', () => () => null);
jest.mock('~/translation', () => ({
  translate: jest.fn((key: string) => key),
  isJapanese: false,
}));

const renderWithStore = (
  telemetryEnabled = false,
  untouchableModeEnabled = false
) => {
  const store = createStore();
  store.set(tuningState, (prev) => ({
    ...prev,
    telemetryEnabled,
    untouchableModeEnabled,
  }));

  const screen = render(
    <Provider store={store}>
      <ExperimentalSettingsScreen />
    </Provider>
  );

  const notice = getDialogPresentationSnapshot().request;
  dismissPresentedDialog(0);
  completePresentedDialogDismissal();
  return { ...screen, store, notice };
};

describe('ExperimentalSettingsScreen', () => {
  afterEach(() => {
    mockIsClip = false;
    jest.clearAllMocks();
    // アサーション失敗で個別のmockRestoreに到達しなくても、
    // spyOnした実装が後続テストへ漏れないようここで一括復元する
    jest.restoreAllMocks();
    resetDialogPresentationForTests();
    resetRemoteTTSOverrideForTests();
    storage.remove(STORAGE_KEYS.RIDE_GUIDANCE_MODE);
  });

  it.each(['ios', 'android'] as const)(
    'switches the same ride immediately on %s and restores the saved option',
    (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      jest.replaceProperty(appVariant, 'isDevApp', os === 'ios');
      const screen = renderWithStore();
      const engine = screen.store.get(rideGuidanceAtom);
      const send = jest
        .spyOn(observations, 'sendRideEvent')
        .mockResolvedValue(true);
      const finish = measureRide(screen.store);
      const press = (label: string) =>
        fireEvent.press(screen.getByLabelText(label));
      expect(engine.mode).toBe('compare');
      press('TypeScript');
      expect(engine.mode).toBe('typescript');
      expect(createStore().get(rideGuidanceAtom).mode).toBe('typescript');
      expect(
        screen.getByLabelText('TypeScript').props.accessibilityState.checked
      ).toBe(true);
      press('Rust');
      press('Rust');
      expect(screen.store.get(rideGuidanceAtom)).toBe(engine);
      expect(engine.mode).toBe('rust');
      expect(createStore().get(rideGuidanceAtom).mode).toBe('rust');
      expect(
        screen.getByLabelText('Rust').props.accessibilityState.checked
      ).toBe(true);
      press('rideGuidanceDefault');
      expect(createStore().get(rideGuidancePreferenceAtom)).toBe('default');
      expect(engine.mode).toBe('compare');
      expect(createStore().get(rideGuidanceAtom).mode).toBe('compare');
      press('rideGuidanceCompare');
      expect(engine.mode).toBe('compare');
      expect(
        screen.getByLabelText('rideGuidanceCompare').props.accessibilityState
          .checked
      ).toBe(true);
      expect(storage.getString(STORAGE_KEYS.RIDE_GUIDANCE_MODE)).toBe(
        'compare'
      );
      expect(createStore().get(rideGuidancePreferenceAtom)).toBe('compare');
      finish();
      const switches = send.mock.calls
        .map(([, , , event]) => event)
        .filter((event) => event.kind === 'switch');
      expect(switches).toMatchObject([
        {
          fromMode: 'compare',
          toMode: 'typescript',
          reason: 'manual',
          op: null,
        },
        { fromMode: 'typescript', toMode: 'rust', reason: 'manual', op: null },
        { fromMode: 'rust', toMode: 'compare', reason: 'manual', op: null },
      ]);
      expect(screen.store.get(tuningState).telemetryEnabled).toBe(false);
    }
  );

  it('keeps the settings unchanged on rollback and retries on explicit selection', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    storage.set(STORAGE_KEYS.RIDE_GUIDANCE_MODE, 'rust');
    const screen = renderWithStore();
    const engine = screen.store.get(rideGuidanceAtom);
    expect(engine.mode).toBe('rust');
    const before = screen.toJSON();
    act(() => {
      engine.send({ op: 'restart' });
    });
    expect(engine.mode).toBe('typescript');
    screen.rerender(
      <Provider store={screen.store}>
        <ExperimentalSettingsScreen />
      </Provider>
    );
    expect(screen.toJSON()).toEqual(before);
    expect(screen.getByLabelText('Rust').props.accessibilityState.checked).toBe(
      true
    );
    expect(storage.getString(STORAGE_KEYS.RIDE_GUIDANCE_MODE)).toBe('rust');
    fireEvent.press(screen.getByLabelText('Rust'));
    expect(engine.mode).toBe('rust');
  });

  it('keeps the build default on invalid settings and failed writes', () => {
    storage.set(STORAGE_KEYS.RIDE_GUIDANCE_MODE, 'invalid');
    const screen = renderWithStore();
    const engine = screen.store.get(rideGuidanceAtom);
    expect(engine.mode).toBe('compare');
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(storage, 'set').mockImplementationOnce(() => {
      throw new Error('storage failure');
    });
    fireEvent.press(screen.getByLabelText('Rust'));
    expect(engine.mode).toBe('compare');
    expect(
      screen.getByLabelText('rideGuidanceDefault').props.accessibilityState
        .checked
    ).toBe(true);
    expect(getDialogPresentationSnapshot().request?.message).toBe(
      'failedToSavePreference'
    );
  });

  it('uses the build default if reading the preference fails', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(storage, 'getString').mockImplementationOnce(() => {
      throw new Error('storage failure');
    });
    expect(createStore().get(rideGuidanceAtom).mode).toBe('compare');
  });

  it('does not offer a native engine override on web', () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    storage.set(STORAGE_KEYS.RIDE_GUIDANCE_MODE, 'rust');
    const screen = renderWithStore();
    expect(screen.queryByText('rideGuidanceTitle')).toBeNull();
    expect(screen.store.get(rideGuidanceAtom).mode).toBe('compare');
  });

  it('uses the existing telemetry setting for waveforms on native Canary', () => {
    jest.replaceProperty(appVariant, 'isCanaryApp', true);
    jest.replaceProperty(appVariant, 'isDevApp', true);
    const screen = renderWithStore(false);
    expect(screen.getByText('waveformTelemetryDescription')).toBeTruthy();
    expect(screen.store.get(waveformEnabledAtom)).toBe(false);
    fireEvent.press(screen.getByLabelText('optInTelemetryTitle'));
    expect(screen.store.get(waveformEnabledAtom)).toBe(true);
    fireEvent.press(screen.getByLabelText('optInTelemetryTitle'));
    expect(screen.store.get(waveformEnabledAtom)).toBe(false);
  });

  it('excludes local development builds even when other telemetry is available', () => {
    jest.replaceProperty(appVariant, 'isDevApp', true);
    jest.replaceProperty(appVariant, 'isCanaryApp', false);
    const screen = renderWithStore(true);
    expect(screen.queryByText('waveformTelemetryDescription')).toBeNull();
    expect(screen.store.get(waveformEnabledAtom)).toBe(false);
    expect(screen.getByLabelText('consoleLogTelemetryTitle')).toBeTruthy();
  });

  it('本番で注意を表示し、テレメトリ関連以外の設定を開放する', () => {
    jest.replaceProperty(appVariant, 'isDevApp', false);
    const { notice, getByLabelText, queryByLabelText } = renderWithStore(true);
    expect(notice?.message).toBe('experimentalSettingsWarning');
    for (const label of [
      'untouchableModeTitle',
      'servicePatternDetectionTitle',
      'trainMotionDetectionTitle',
      'remoteTTSOverrideAuto',
    ]) {
      expect(getByLabelText(label)).toBeTruthy();
    }
    expect(queryByLabelText('optInTelemetryTitle')).toBeNull();
    expect(queryByLabelText('consoleLogTelemetryTitle')).toBeNull();
  });

  it('カナリア版で種別違いの検知を明示的に有効化し、オフに戻せる', () => {
    jest.replaceProperty(appVariant, 'isCanaryApp', true);
    const { getByLabelText, store } = renderWithStore();
    const toggle = () => getByLabelText('servicePatternDetectionTitle');

    expect(toggle().props.accessibilityState.checked).toBe(false);
    fireEvent.press(toggle());
    expect(store.get(servicePatternDetectionEnabledAtom)).toBe(true);
    expect(
      storage.getString(STORAGE_KEYS.SERVICE_PATTERN_DETECTION_ENABLED)
    ).toBe('true');

    fireEvent.press(toggle());
    expect(store.get(servicePatternDetectionEnabledAtom)).toBe(false);
    expect(
      storage.getString(STORAGE_KEYS.SERVICE_PATTERN_DETECTION_ENABLED)
    ).toBe('false');
  });

  it('地下鉄対応をオンにしても磁気・気圧の個別設定は表示せず、旧OFF設定が残っていても両方強制オンにする', () => {
    storage.set('@TrainLCD:imuMagneticGuidance', 'false');
    storage.set('@TrainLCD:imuBarometerObservation', 'false');
    const screen = renderWithStore();
    const {
      barometerWindowAtom,
      imuMagneticGuidanceAtom,
      ridePressureAssistAtom,
    } =
      require('~/store/atoms/imuShadow') as typeof import('~/store/atoms/imuShadow');
    const { BarometerWindow } =
      require('~/lib/barometerWindow') as typeof import('~/lib/barometerWindow');
    const window = new BarometerWindow();
    screen.store.set(barometerWindowAtom, window);

    expect(screen.store.get(imuShadowEnabledAtom)).toBe(false);
    expect(screen.store.get(imuMagneticGuidanceAtom)).toBe(false);
    expect(screen.store.get(ridePressureAssistAtom)).toBeUndefined();
    expect(screen.queryByLabelText('magneticStopDetectionTitle')).toBeNull();
    expect(screen.queryByLabelText('barometerSensorTitle')).toBeNull();

    fireEvent.press(screen.getByLabelText('trainMotionDetectionTitle'));
    expect(screen.store.get(imuShadowEnabledAtom)).toBe(true);
    expect(screen.store.get(imuMagneticGuidanceAtom)).toBe(true);
    expect(screen.store.get(ridePressureAssistAtom)).toBe(window);
    expect(screen.queryByLabelText('magneticStopDetectionTitle')).toBeNull();
    expect(screen.queryByLabelText('barometerSensorTitle')).toBeNull();

    fireEvent.press(screen.getByLabelText('trainMotionDetectionTitle'));
    expect(screen.store.get(imuShadowEnabledAtom)).toBe(false);
    expect(screen.store.get(imuMagneticGuidanceAtom)).toBe(false);
    expect(screen.store.get(ridePressureAssistAtom)).toBeUndefined();
  });

  it('開発版で設定した地下鉄対応のオン・オフを次回起動時にも反映する', () => {
    jest.replaceProperty(appVariant, 'isDevApp', true);
    const { getByLabelText, store } = renderWithStore();
    const toggle = () => getByLabelText('trainMotionDetectionTitle');

    expect(store.get(imuShadowEnabledAtom)).toBe(false);
    expect(toggle().props.accessibilityState.checked).toBe(false);
    fireEvent.press(toggle());
    expect(store.get(imuShadowEnabledAtom)).toBe(true);
    expect(toggle().props.accessibilityState.checked).toBe(true);
    expect(createStore().get(imuShadowEnabledAtom)).toBe(true);
    fireEvent.press(toggle());
    expect(store.get(imuShadowEnabledAtom)).toBe(false);
    expect(createStore().get(imuShadowEnabledAtom)).toBe(false);
  });

  it('旧設定で磁気併用だけがオンなら地下鉄対応を開始しない', () => {
    storage.set('@TrainLCD:imuMagneticGuidance', 'true');
    const screen = renderWithStore();
    expect(screen.store.get(imuShadowEnabledAtom)).toBe(false);
    expect(screen.queryByLabelText('magneticStopDetectionTitle')).toBeNull();
    expect(screen.queryByLabelText('barometerSensorTitle')).toBeNull();
  });

  it('旧IMUシャドーモードのオンを更新後の地下鉄対応に引き継ぐ', () => {
    storage.set('@TrainLCD:imuShadowEnabled', 'true');
    const { getByLabelText, store } = renderWithStore();
    expect(store.get(imuShadowEnabledAtom)).toBe(true);
    expect(
      getByLabelText('trainMotionDetectionTitle').props.accessibilityState
        .checked
    ).toBe(true);
  });

  it('地下鉄対応の保存に失敗すると以前の設定を維持する', () => {
    jest.replaceProperty(appVariant, 'isDevApp', true);
    storage.set(STORAGE_KEYS.IMU_SHADOW_ENABLED, 'true');
    const { getByLabelText, store } = renderWithStore();
    jest.spyOn(storage, 'set').mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    fireEvent.press(getByLabelText('trainMotionDetectionTitle'));

    expect(store.get(imuShadowEnabledAtom)).toBe(true);
    expect(createStore().get(imuShadowEnabledAtom)).toBe(true);
    expect(getDialogPresentationSnapshot().request?.message).toBe(
      'failedToSavePreference'
    );
  });

  it('App Clipで地下鉄対応と系統検知を表示しない', () => {
    jest.replaceProperty(appVariant, 'isDevApp', true);
    mockIsClip = true;
    const { queryByLabelText, queryByText } = renderWithStore();
    expect(queryByLabelText('trainMotionDetectionTitle')).toBeNull();
    expect(queryByLabelText('servicePatternDetectionTitle')).toBeNull();
    expect(queryByText('servicePatternDetectionDescription')).toBeNull();
  });

  it('日本語翻訳で地下鉄対応の文言を表示し、磁気・気圧の翻訳キーを持たない', () => {
    const ja = require('../../assets/translations/ja.json');
    const en = require('../../assets/translations/en.json');
    expect(ja.trainMotionDetectionTitle).toBe('地下鉄対応');
    expect(ja.magneticStopDetectionTitle).toBeUndefined();
    expect(ja.barometerSensorTitle).toBeUndefined();
    expect(en.magneticStopDetectionTitle).toBeUndefined();
    expect(en.barometerSensorTitle).toBeUndefined();
  });

  it('ポートレートモードのトグルは外観設定へ移設され表示されない', () => {
    const { queryByLabelText } = renderWithStore();

    expect(queryByLabelText('portraitModeTitle')).toBeNull();
  });

  it('ETA補助トグルは廃止され表示されない(自動有効化)', () => {
    const { queryByLabelText } = renderWithStore();

    expect(queryByLabelText('etaAssistTitle')).toBeNull();
  });

  it.each([
    require('../../assets/translations/ja.json'),
    require('../../assets/translations/en.json'),
  ])(
    'shows the magnetic measurement and purpose beside the telemetry switch',
    (messages) => {
      jest.replaceProperty(appVariant, 'isDevApp', true);
      jest
        .mocked(translate)
        .mockImplementation((key: string) => messages[key] ?? key);
      try {
        const screen = renderWithStore(false);
        expect(screen.getByText(messages.telemetryDescription)).toBeTruthy();
        expect(messages.telemetryDescription).toMatch(/µT/);
        expect(messages.telemetryDescription).toMatch(/閾値|threshold/);
        const toggle = () =>
          screen.getByLabelText(messages.optInTelemetryTitle);
        fireEvent.press(toggle());
        expect(screen.store.get(tuningState).telemetryEnabled).toBe(true);
        fireEvent.press(toggle());
        expect(screen.store.get(tuningState).telemetryEnabled).toBe(false);
      } finally {
        jest.mocked(translate).mockImplementation((key: string) => key);
      }
    }
  );
  it('テレメトリをONにするとatomとストレージへ保存される', () => {
    const { getByLabelText, store } = renderWithStore();

    fireEvent.press(getByLabelText('optInTelemetryTitle'));

    expect(store.get(tuningState).telemetryEnabled).toBe(true);
    expect(storage.getString(STORAGE_KEYS.TELEMETRY_ENABLED)).toBe('true');
  });

  it('ビルドでテレメトリが無効ならユーザー設定がオンでもログ送信の項目を表示しない', () => {
    jest.replaceProperty(telemetryConfig, 'isTelemetryEnabledByBuild', false);
    const screen = renderWithStore(true);

    expect(screen.queryByLabelText('consoleLogTelemetryTitle')).toBeNull();
    expect(screen.queryByText('consoleLogTelemetryDescription')).toBeNull();
  });

  it('既存のテレメトリ設定からログ送信に同意したとみなさず、保存した選択を次回も使う', () => {
    storage.remove(STORAGE_KEYS.CONSOLE_LOGS_ENABLED);
    storage.set(STORAGE_KEYS.TELEMETRY_ENABLED, 'true');
    const screen = renderWithStore(true);
    const toggle = () => screen.getByLabelText('consoleLogTelemetryTitle');
    expect(screen.getByText('consoleLogTelemetryDescription')).toBeTruthy();
    expect(toggle().props.accessibilityState.checked).toBe(false);
    fireEvent.press(toggle());
    expect(createStore().get(consoleLogOptInAtom)).toBe(true);
    fireEvent.press(toggle());
    expect(createStore().get(consoleLogOptInAtom)).toBe(false);
    expect(screen.store.get(tuningState).telemetryEnabled).toBe(true);
    fireEvent.press(screen.getByLabelText('optInTelemetryTitle'));
    expect(screen.queryByLabelText('consoleLogTelemetryTitle')).toBeNull();
  });

  it('ログ送信の同意を保存できなければオフのままにする', () => {
    storage.remove(STORAGE_KEYS.CONSOLE_LOGS_ENABLED);
    const screen = renderWithStore(true);
    jest.spyOn(storage, 'set').mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    fireEvent.press(screen.getByLabelText('consoleLogTelemetryTitle'));
    expect(screen.store.get(consoleLogOptInAtom)).toBe(false);
    expect(getDialogPresentationSnapshot().request?.message).toBe(
      'failedToSavePreference'
    );
  });

  it('テレメトリをOFFにするとatomとストレージへ保存される', () => {
    const { getByLabelText, store } = renderWithStore(true);

    fireEvent.press(getByLabelText('optInTelemetryTitle'));

    expect(store.get(tuningState).telemetryEnabled).toBe(false);
    expect(storage.getString(STORAGE_KEYS.TELEMETRY_ENABLED)).toBe('false');
  });

  it('テレメトリの保存失敗時には同意の変更を通知せずエラーを表示する', () => {
    jest.spyOn(storage, 'set').mockImplementationOnce(() => {
      throw new Error('storage failure');
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const { getByLabelText, store } = renderWithStore();

    const listener = jest.fn();
    const unsubscribe = store.sub(tuningState, listener);
    fireEvent.press(getByLabelText('optInTelemetryTitle'));

    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
    expect(store.get(tuningState).telemetryEnabled).toBe(false);

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to save telemetry setting',
      expect.any(Error)
    );
    expect(getDialogPresentationSnapshot()).toMatchObject({
      visible: true,
      request: {
        title: 'errorTitle',
        message: 'failedToSavePreference',
      },
    });
  });

  it('タッチ不可モードをONにするとatomとストレージへ保存される', () => {
    const { getByLabelText, store } = renderWithStore();

    fireEvent.press(getByLabelText('untouchableModeTitle'));

    expect(store.get(tuningState).untouchableModeEnabled).toBe(true);
    expect(storage.getString(STORAGE_KEYS.UNTOUCHABLE_MODE_ENABLED)).toBe(
      'true'
    );
  });

  it('タッチ不可モードをOFFにするとatomとストレージへ保存される', () => {
    const { getByLabelText, store } = renderWithStore(false, true);

    fireEvent.press(getByLabelText('untouchableModeTitle'));

    expect(store.get(tuningState).untouchableModeEnabled).toBe(false);
    expect(storage.getString(STORAGE_KEYS.UNTOUCHABLE_MODE_ENABLED)).toBe(
      'false'
    );
  });

  it('リモートTTSの強制切替は既定で自動が使用中になっている', () => {
    const { getByLabelText } = renderWithStore();

    expect(
      getByLabelText('remoteTTSOverrideAuto').props.accessibilityState.checked
    ).toBe(true);
    expect(
      getByLabelText('remoteTTSOverrideOn').props.accessibilityState.checked
    ).toBe(false);
  });

  it('リモートTTSを強制的に有効にすると保存され表示も切り替わる', () => {
    const { getByLabelText } = renderWithStore();

    fireEvent.press(getByLabelText('remoteTTSOverrideOn'));

    expect(getRemoteTTSOverride()).toBe(REMOTE_TTS_OVERRIDE.ON);
    expect(storage.getString(STORAGE_KEYS.REMOTE_TTS_OVERRIDE)).toBe('on');
    expect(
      getByLabelText('remoteTTSOverrideOn').props.accessibilityState.checked
    ).toBe(true);
  });

  it('リモートTTSを強制的に無効にすると保存される', () => {
    const { getByLabelText } = renderWithStore();

    fireEvent.press(getByLabelText('remoteTTSOverrideOff'));

    expect(getRemoteTTSOverride()).toBe(REMOTE_TTS_OVERRIDE.OFF);
    expect(storage.getString(STORAGE_KEYS.REMOTE_TTS_OVERRIDE)).toBe('off');
  });

  it('リモートTTSの強制切替の保存に失敗した場合はエラーを通知し値を進めない', () => {
    jest.spyOn(storage, 'set').mockImplementationOnce(() => {
      throw new Error('storage failure');
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const { getByLabelText } = renderWithStore();

    fireEvent.press(getByLabelText('remoteTTSOverrideOn'));

    expect(getRemoteTTSOverride()).toBe(REMOTE_TTS_OVERRIDE.AUTO);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to save remote TTS override setting',
      expect.any(Error)
    );
    expect(getDialogPresentationSnapshot()).toMatchObject({
      visible: true,
      request: {
        title: 'errorTitle',
        message: 'failedToSavePreference',
      },
    });
  });

  it('タッチ不可モードのストレージ保存に失敗した場合はatom状態をロールバックしエラーを通知する', () => {
    jest.spyOn(storage, 'set').mockImplementationOnce(() => {
      throw new Error('storage failure');
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const { getByLabelText, store } = renderWithStore();

    fireEvent.press(getByLabelText('untouchableModeTitle'));

    expect(store.get(tuningState).untouchableModeEnabled).toBe(false);

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to save untouchable mode setting',
      expect.any(Error)
    );
    expect(getDialogPresentationSnapshot()).toMatchObject({
      visible: true,
      request: {
        title: 'errorTitle',
        message: 'failedToSavePreference',
      },
    });
  });
});

describe('背景測位の距離制限', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
  });
  it.each(['ios', 'android'] as const)('%sには解除設定を表示しない', (os) => {
    Platform.OS = os;
    expect(
      renderWithStore().queryByLabelText('backgroundDistanceFilterBypassTitle')
    ).toBeNull();
  });
});
