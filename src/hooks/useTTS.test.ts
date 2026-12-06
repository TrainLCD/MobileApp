import { act, renderHook, waitFor } from '@testing-library/react-native';
import { createStore, type PrimitiveAtom, Provider } from 'jotai';
import React from 'react';
import { Platform } from 'react-native';
import { isRemoteTTSEnabled } from '~/lib/remoteConfig';
import speechState, { resetFirstSpeechAtom } from '~/store/atoms/speech';
import { ambiguousImuStopAtom } from '~/store/atoms/station';
import { useTTS } from './useTTS';

jest.mock('~/store/atoms/station', () => ({
  ...jest.requireActual('~/store/atoms/station'),
  ambiguousImuStopAtom: jest.requireActual('jotai').atom(false),
}));

jest.mock('~/utils/isDevApp', () => ({
  isDevApp: false,
}));

// リモートTTSを使うかは Remote Config が決める。既定の実装は beforeEach で
// 出荷時のフォールバック(iOS=リモート / Android=端末内蔵)へ揃える。
jest.mock('~/lib/remoteConfig', () => ({
  isRemoteTTSEnabled: jest.fn(),
}));
const mockedIsRemoteTTSEnabled = jest.mocked(isRemoteTTSEnabled);

const mockSpeak = jest.fn();
const mockSpeechStop = jest.fn();
const mockGetAvailableVoicesAsync = jest.fn(async (): Promise<unknown[]> => []);

jest.mock('expo-speech', () => ({
  speak: (...args: unknown[]) => mockSpeak(...args),
  stop: (...args: unknown[]) => mockSpeechStop(...args),
  getAvailableVoicesAsync: () => mockGetAvailableVoicesAsync(),
  maxSpeechInputLength: 4000,
  VoiceQuality: { Default: 'Default', Enhanced: 'Enhanced' },
}));

const mockSetAudioModeAsync = jest.fn();

jest.mock('expo-audio', () => ({
  setAudioModeAsync: (...args: unknown[]) => mockSetAudioModeAsync(...args),
}));

// このファイルは「端末内蔵 TTS で読み上げるまで」を検証する。リモート TTS の
// 実装そのもの（/tts への送信内容や音声再生）は useRemoteSpeechEngine.test.ts で
// 検証するため、ここではエンジンを差し替えて挙動を固定する。
// 既定はリモート合成が使えない状態とし、iOS でも端末内蔵 TTS へフォールバック
// してくる経路を通す（jest-expo の既定 Platform.OS は 'ios'）。
const remoteSpeakUnavailable = (
  _request: unknown,
  callbacks: { onUnavailable?: () => void; onSettled: () => void }
) => {
  (callbacks.onUnavailable ?? callbacks.onSettled)();
};
const mockRemoteSpeak = jest.fn(remoteSpeakUnavailable);
const mockRemoteStop = jest.fn();

// 本物の useRemoteSpeechEngine と同じく、レンダーをまたいで同一のオブジェクトを
// 返す（毎レンダー新しい参照を返すと useTTS 側の依存が無用に変化してしまう）。
const mockRemoteEngine = {
  speak: (...args: unknown[]) =>
    (mockRemoteSpeak as unknown as (...a: unknown[]) => void)(...args),
  stop: (...args: unknown[]) => mockRemoteStop(...args),
};

jest.mock('./tts/useRemoteSpeechEngine', () => ({
  useRemoteSpeechEngine: () => mockRemoteEngine,
}));

// VOICEVOX (端末内合成) エンジンも同様に差し替える。実装は
// useVoicevoxSpeechEngine.test.ts で検証する。既定は「使えない」状態にして、
// 従来どおり端末内蔵 TTS へ倒れる経路を通す。
const voicevoxSpeakUnavailable = (
  _request: unknown,
  callbacks: { onUnavailable?: () => void; onSettled: () => void }
) => {
  (callbacks.onUnavailable ?? callbacks.onSettled)();
};
const mockVoicevoxSpeak = jest.fn(voicevoxSpeakUnavailable);
const mockVoicevoxStop = jest.fn();
const mockVoicevoxEngine = {
  speak: (...args: unknown[]) =>
    (mockVoicevoxSpeak as unknown as (...a: unknown[]) => void)(...args),
  stop: (...args: unknown[]) => mockVoicevoxStop(...args),
};

jest.mock('./tts/useVoicevoxSpeechEngine', () => ({
  useVoicevoxSpeechEngine: () => mockVoicevoxEngine,
}));

// 英語の端末内合成 (VITS) も同様にモックする。実装の検証は
// useVitsSpeechEngine.test.ts で行う。既定は「使えない」状態にして、
// 従来どおり端末内蔵 TTS が日英をまとめて読む経路を通す。
const mockVitsSpeak = jest.fn(
  (_request: unknown, callbacks: { onSettled: () => void }) => {
    callbacks.onSettled();
  }
);
const mockVitsStop = jest.fn();
let mockVitsAvailable = false;
const mockVitsEngine = {
  speak: (...args: unknown[]) =>
    (mockVitsSpeak as unknown as (...a: unknown[]) => void)(...args),
  stop: () => mockVitsStop(),
  isAvailable: () => mockVitsAvailable,
};

jest.mock('./tts/useVitsSpeechEngine', () => ({
  useVitsSpeechEngine: () => mockVitsEngine,
}));

jest.mock('./useCurrentLine', () => ({
  useCurrentLine: jest.fn(() => undefined),
}));

jest.mock('./useTTSText', () => ({
  useTTSText: jest.fn(() => ({
    text: ['ja text', 'en text'],
  })),
}));

jest.mock('./usePrevious', () => ({
  usePrevious: jest.fn(() => ['', '']),
}));

jest.mock('./useStoppingState', () => ({
  useStoppingState: jest.fn(() => 'CURRENT'),
}));

type SpeechOptions = {
  language: string;
  voice?: string;
  onDone?: () => void;
  onStopped?: () => void;
  onError?: (error: unknown) => void;
};

const defaultSpeechState = {
  enabled: true,
  backgroundEnabled: false,
  ttsEnabledLanguages: ['JA', 'EN'] as ('JA' | 'EN')[],
  monetizedPlanEnabled: false,
};

const createWrapper =
  (store: ReturnType<typeof createStore>) =>
  ({ children }: { children: React.ReactNode }) =>
    React.createElement(Provider, { store }, children);

// 発話開始は音声選択（getAvailableVoicesAsync）の完了を待つため非同期。
// マイクロタスクを数回進めて最初の speak まで到達させる。
const flushAsync = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  });
};

// 全発話の完了で pending の発話が新たにキューへ積まれることがあるため、
// 未完了の発話が無くなるまで onDone を呼び続ける。
let settledSpeakCallCount = 0;
const finishAllUtterances = () => {
  while (settledSpeakCallCount < mockSpeak.mock.calls.length) {
    const call = mockSpeak.mock.calls[settledSpeakCallCount];
    settledSpeakCallCount += 1;
    (call[1] as SpeechOptions).onDone?.();
  }
};

// jest-expo の既定 Platform.OS は 'ios'。Android 固有挙動のテストでは明示的に
// 切り替え、afterEach で必ず元へ戻す。
const originalPlatformOS = Platform.OS;
const setPlatformOS = (os: typeof Platform.OS) => {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
};

describe('useTTS', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    settledSpeakCallCount = 0;
    mockGetAvailableVoicesAsync.mockResolvedValue([]);
    // 未配信時のフォールバックと同じ判定にしておく
    mockedIsRemoteTTSEnabled.mockImplementation(() => Platform.OS === 'ios');
    // 個別テストで差し替えたリモートエンジンの挙動を既定へ戻す
    mockRemoteSpeak.mockImplementation(remoteSpeakUnavailable);
    mockVoicevoxSpeak.mockImplementation(voicevoxSpeakUnavailable);
    // 既定は英語の端末内合成が無い構成 (Android・未配信・未取得)
    mockVitsAvailable = false;
    mockVitsSpeak.mockImplementation((_request, callbacks) => {
      callbacks.onSettled();
    });
    // 端末内蔵 TTS (expo-speech) の挙動を見るケースは Android を既定にする。
    // iOS は端末内蔵 TTS を一切使わない構成になったため、expo-speech の呼び出しを
    // 前提にしたケースは Android でしか成立しない。iOS の経路を見るケースは
    // 各テストで setPlatformOS('ios') を明示する。
    setPlatformOS('android');
    // テスト間で useTTSText の mock を復元
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };
    useTTSText.mockReturnValue({
      text: ['ja text', 'en text'],
    });
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
    setPlatformOS(originalPlatformOS);
  });

  it('英語のみ有効時は英語のみ読み上げる', async () => {
    const store = createStore();
    store.set(speechState, {
      ...defaultSpeechState,
      ttsEnabledLanguages: ['EN'],
    });

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(1);
    expect(mockSpeak).toHaveBeenCalledWith(
      'en text',
      expect.objectContaining({ language: 'en-US' })
    );
  });

  it('JA+EN有効時はJA→ENの順で一括キューへ積む', async () => {
    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    // 一括で積むことでエンジンが JA 再生中に EN の合成を先行でき、
    // 発話間の無音（合成待ちのラグ）が最小化される
    expect(mockSpeak).toHaveBeenCalledTimes(2);
    expect(mockSpeak).toHaveBeenNthCalledWith(
      1,
      'ja text',
      expect.objectContaining({ language: 'ja-JP' })
    );
    expect(mockSpeak).toHaveBeenNthCalledWith(
      2,
      'en text',
      expect.objectContaining({ language: 'en-US' })
    );
  });

  it('英語を端末内で合成できるときは、日本語だけ端末内蔵TTSへ渡して英語を分ける', async () => {
    // VOICEVOX が使えない回でも、英語だけは端末内合成で読めるようにする。
    // 端末内蔵 TTS には日本語だけを渡し、英語は VITS エンジンへ回す。
    mockVitsAvailable = true;
    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(1);
    expect(mockSpeak).toHaveBeenCalledWith(
      'ja text',
      expect.objectContaining({ language: 'ja-JP' })
    );
    // 日本語の発話が終わってから英語へ進む
    finishAllUtterances();
    await flushAsync();

    expect(mockVitsSpeak).toHaveBeenCalledTimes(1);
    expect(mockVitsSpeak).toHaveBeenCalledWith(
      expect.objectContaining({ speakJa: false, speakEn: true }),
      expect.anything()
    );
  });

  it('英語を端末内で合成できないときは、日英をまとめて端末内蔵TTSへ渡す', async () => {
    // 分けて渡すと発話の合間に合成待ちのラグが入るため、VITS が使えない構成では
    // 従来どおり日英を 1 回の speak で OS のキューへ積む
    mockVitsAvailable = false;
    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(2);
    expect(mockVitsSpeak).not.toHaveBeenCalled();
  });

  it('JAのみ有効時は日本語のみ読み上げる', async () => {
    const store = createStore();
    store.set(speechState, {
      ...defaultSpeechState,
      ttsEnabledLanguages: ['JA'],
    });

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(1);
    expect(mockSpeak).toHaveBeenCalledWith(
      'ja text',
      expect.objectContaining({ language: 'ja-JP' })
    );
  });

  it('「JR」は読み上げ直前に読みが確定する表記へ置換される', async () => {
    // TTS エンジンが "Jr."（ジュニア）と誤読するため、日本語はカタカナ、
    // 英語はアルファベット読みさせる表記へ倒す。sub alias 経由（= 読み仮名側に
    // 「JR」が残るケース）でも置換されることを確認する。
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };
    useTTSText.mockReturnValue({
      text: [
        '次は、<sub alias="JRセン">JR線</sub>、お乗り換えです。',
        'Thank you for using the JR Kobe Line.',
      ],
    });

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenNthCalledWith(
      1,
      '次は、ジェーアールセン、お乗り換えです。',
      expect.objectContaining({ language: 'ja-JP' })
    );
    expect(mockSpeak).toHaveBeenNthCalledWith(
      2,
      'Thank you for using the J-R Kobe Line.',
      expect.objectContaining({ language: 'en-US' })
    );
  });

  it('無効時は読み上げない', async () => {
    const store = createStore();
    store.set(speechState, {
      ...defaultSpeechState,
      enabled: false,
    });

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).not.toHaveBeenCalled();
  });

  it('SSML断片をプレーンテキストへ変換してから読み上げる', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };
    useTTSText.mockReturnValue({
      text: [
        '次は<break time="250ms"/><sub alias="オオサキ">大崎</sub>です',
        'The next station is <phoneme alphabet="ipa" ph="oːsaki">Osaki</phoneme>,<break time="200ms"/> J Y <say-as interpret-as="cardinal">24</say-as>.',
      ],
    });

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenNthCalledWith(
      1,
      '次は、オオサキです',
      expect.objectContaining({ language: 'ja-JP' })
    );
    expect(mockSpeak).toHaveBeenNthCalledWith(
      2,
      'The next station is Osaki, J Y 24.',
      expect.objectContaining({ language: 'en-US' })
    );
  });

  it('英語文に日本語が混入している場合は除去してから読み上げる', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };
    // nameRoman 欠落データ等で wrapPhoneme のローマ字フォールバックが効かない
    // ケース。日本語が混じった英語文は TTS エンジンが言語を誤判定して全文を
    // 日本語音声で合成してしまうため、除去して英語音声を維持する
    useTTSText.mockReturnValue({
      text: ['つぎはあかさかです', 'Arriving at あかさか K 7.'],
    });

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenNthCalledWith(
      2,
      'Arriving at K 7.',
      expect.objectContaining({ language: 'en-US' })
    );
    expect(warnSpy).toHaveBeenCalledWith(
      '[speakableText] English text contains Japanese characters, stripping:',
      'Arriving at あかさか K 7.'
    );

    warnSpy.mockRestore();
  });

  it('音声一覧の取得完了を待ってから初回発話を開始する', async () => {
    let resolveVoices: (voices: unknown[]) => void = () => {};
    mockGetAvailableVoicesAsync.mockReturnValue(
      new Promise<unknown[]>((resolve) => {
        resolveVoices = resolve;
      })
    );

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    // 音声一覧が未解決の間は発話を開始しない
    expect(mockSpeak).not.toHaveBeenCalled();

    await act(async () => {
      resolveVoices([
        {
          identifier: 'com.apple.voice.premium.ja-JP.Kyoko',
          name: 'Kyoko',
          quality: 'Default',
          language: 'ja-JP',
        },
      ]);
    });
    await flushAsync();

    // 取得完了後、初回発話から選択済みの音声が指定される
    expect(mockSpeak).toHaveBeenCalledWith(
      'ja text',
      expect.objectContaining({
        language: 'ja-JP',
        voice: 'com.apple.voice.premium.ja-JP.Kyoko',
      })
    );
  });

  it('再生中のテキスト変化はpendingに積み、全発話完了後に読み上げる', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    const { rerender } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(2);

    // 再生完了前に次の駅のテキストへ変化させる
    useTTSText.mockReturnValue({
      text: ['ja text 2', 'en text 2'],
    });
    rerender({});

    // 再生中はpendingに積まれるだけで新たな発話は始まらない
    expect(mockSpeak).toHaveBeenCalledTimes(2);

    // 現在の発話（JA→EN）を完了させるとpendingが読み上げられる
    act(() => {
      finishAllUtterances();
    });
    await flushAsync();

    await waitFor(() => {
      expect(mockSpeak).toHaveBeenCalledTimes(4);
    });
    expect(mockSpeak).toHaveBeenNthCalledWith(
      2,
      'en text',
      expect.objectContaining({ language: 'en-US' })
    );
    expect(mockSpeak).toHaveBeenNthCalledWith(
      3,
      'ja text 2',
      expect.objectContaining({ language: 'ja-JP' })
    );
    expect(mockSpeak).toHaveBeenNthCalledWith(
      4,
      'en text 2',
      expect.objectContaining({ language: 'en-US' })
    );
  });

  it('同じ次駅の文面更新は一度だけ読み、次駅とまもなくの案内は読み分ける', async () => {
    const previous = jest.requireMock('./usePrevious').usePrevious as jest.Mock;
    previous.mockImplementation(
      jest.requireActual('./usePrevious').usePrevious
    );
    const tts = jest.requireMock('./useTTSText').useTTSText as jest.Mock;
    const state = jest.requireMock('./useStoppingState')
      .useStoppingState as jest.Mock;
    state.mockReturnValue('NEXT');
    const store = createStore();
    store.set(speechState, {
      ...defaultSpeechState,
      ttsEnabledLanguages: ['JA'],
    });
    tts.mockReturnValue({ text: ['', ''] });
    try {
      const { rerender } = renderHook(() => useTTS(), {
        wrapper: createWrapper(store),
      });
      const update = async (
        nextAnnouncementKey: string | undefined,
        ja: string,
        en: string
      ) => {
        tts.mockReturnValue({ nextAnnouncementKey, text: [ja, en] });
        rerender({});
        await flushAsync();
      };
      await update('A', '次は、前橋です', 'Maebashi');
      await update('A', '次は、前橋です', 'Maebashi Station');
      await update('A', '次は、前橋です', 'Next stop, Maebashi Station');
      act(finishAllUtterances);
      await flushAsync();
      await update('A', '次は、前橋です。乗り換えです', 'Maebashi');
      await update('B', '次は、新前橋です', 'Shin-Maebashi');
      state.mockReturnValue('ARRIVING');
      await update(undefined, 'まもなく、新前橋です', 'Arriving');
      act(finishAllUtterances);
      await flushAsync();
      act(finishAllUtterances);
      await flushAsync();
      state.mockReturnValue('NEXT');
      await update('B', '次は、新前橋です', 'Shin-Maebashi');
      await update('C', '次は、井野です', 'Ino');
      expect(mockSpeak.mock.calls.map(([text]) => text)).toEqual([
        '次は、前橋です',
        '次は、新前橋です',
        'まもなく、新前橋です',
        '次は、井野です',
      ]);
    } finally {
      previous.mockImplementation(() => ['', '']);
      state.mockReturnValue('CURRENT');
    }
  });

  it('駅名の保留で再生中と待機中の発話を止め、遅い完了通知を無視する', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };
    const store = createStore();
    store.set(speechState, defaultSpeechState);
    const { rerender } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();
    expect(mockSpeak).toHaveBeenCalledTimes(2);
    useTTSText.mockReturnValue({ text: ['queued ja', 'queued en'] });
    rerender({});
    act(() => store.set(ambiguousImuStopAtom as PrimitiveAtom<boolean>, true));
    expect(mockSpeechStop).toHaveBeenCalled();
    act(() => finishAllUtterances());
    await flushAsync();
    expect(mockSpeak).toHaveBeenCalledTimes(2);
    useTTSText.mockReturnValue({ text: ['resolved ja', 'resolved en'] });
    act(() => store.set(ambiguousImuStopAtom as PrimitiveAtom<boolean>, false));
    await flushAsync();
    expect(mockSpeak).toHaveBeenCalledTimes(4);
  });

  it('テキスト空時にpendingをクリアする', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    const { rerender } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(2);

    // テキストを空にして再描画
    useTTSText.mockReturnValue({ text: ['', ''] });
    rerender({});

    // 現在の発話（JA→EN）を完了させてもpendingが無いため追加の発話は起きない
    act(() => {
      finishAllUtterances();
    });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(2);
  });

  it('完了コールバックが届かなくても安全タイムアウトで再生パイプラインが解放される', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();

    const { rerender } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(2);

    // 再生完了前に次のテキストをpendingへ積む
    useTTSText.mockReturnValue({
      text: ['ja text 2', 'en text 2'],
    });
    rerender({});
    expect(mockSpeak).toHaveBeenCalledTimes(2);

    // onDone/onError/onStoppedが一切届かないままタイムアウトさせる
    act(() => {
      jest.advanceTimersByTime(300_000);
    });

    expect(warnSpy).toHaveBeenCalledWith(
      '[useTTS] Playback safety timeout reached, force resetting'
    );
    // ハングした読み上げを停止し、pendingの発話が開始される
    expect(mockSpeechStop).toHaveBeenCalled();
    await flushAsync();
    await waitFor(() => {
      expect(mockSpeak).toHaveBeenCalledTimes(4);
    });
    expect(mockSpeak).toHaveBeenNthCalledWith(
      3,
      'ja text 2',
      expect.objectContaining({ language: 'ja-JP' })
    );
    expect(mockSpeak).toHaveBeenNthCalledWith(
      4,
      'en text 2',
      expect.objectContaining({ language: 'en-US' })
    );

    warnSpy.mockRestore();
  });

  it.each([
    { started: false, expectedCalls: 2 },
    { started: true, expectedCalls: 1 },
  ])(
    'タイムアウト後の同じ次駅の再試行は開始通知に従う (started=$started)',
    async ({ started, expectedCalls }) => {
      setPlatformOS('ios');
      mockRemoteSpeak.mockImplementation(
        (
          _request,
          callbacks: { onSpeechStarted?: () => void; onSettled: () => void }
        ) => {
          if (started) callbacks.onSpeechStarted?.();
        }
      );
      const tts = jest.requireMock('./useTTSText').useTTSText as jest.Mock;
      tts.mockReturnValue({
        nextAnnouncementKey: 'A',
        text: ['次は、前橋です', 'Maebashi'],
      });
      const store = createStore();
      store.set(speechState, defaultSpeechState);
      const { rerender } = renderHook(() => useTTS(), {
        wrapper: createWrapper(store),
      });
      await flushAsync();
      expect(mockRemoteSpeak).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(300_000));
      tts.mockReturnValue({
        nextAnnouncementKey: 'A',
        text: ['次は、前橋です', 'Next stop, Maebashi'],
      });
      rerender({});
      await flushAsync();
      expect(mockRemoteSpeak).toHaveBeenCalledTimes(expectedCalls);
    }
  );

  it('発話エラーも完了として扱い、全発話が終わったらpendingへ進む', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();

    const { rerender } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledTimes(2);

    useTTSText.mockReturnValue({
      text: ['ja text 2', 'en text 2'],
    });
    rerender({});

    // JAがエラー、ENが正常完了してもpendingへ進む
    act(() => {
      (mockSpeak.mock.calls[0][1] as SpeechOptions).onError?.(
        new Error('speech failed')
      );
      (mockSpeak.mock.calls[1][1] as SpeechOptions).onDone?.();
    });
    await flushAsync();

    await waitFor(() => {
      expect(mockSpeak).toHaveBeenNthCalledWith(
        3,
        'ja text 2',
        expect.objectContaining({ language: 'ja-JP' })
      );
    });

    warnSpy.mockRestore();
  });

  it('resetFirstSpeechAtom変更時にuseTTSTextへfirstSpeech=trueが同期的に渡される', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalled();
    useTTSText.mockClear();

    // resetFirstSpeechAtomをインクリメントする
    act(() => {
      store.set(resetFirstSpeechAtom, 1);
    });

    await waitFor(() => {
      expect(useTTSText).toHaveBeenCalled();
    });

    // atom変更直後の再レンダーでfirstSpeech=trueが渡されること
    // （useEffectだと遅延してfalseが先に渡され通常TTSが再生されるデグレが起きる）
    const firstCallAfterReset = useTTSText.mock.calls[0];
    expect(firstCallAfterReset[0]).toBe(true);
  });

  it('端末に高品質音声があれば初回発話から明示指定する', async () => {
    mockGetAvailableVoicesAsync.mockResolvedValue([
      {
        identifier: 'com.apple.voice.premium.ja-JP.Kyoko',
        name: 'Kyoko',
        quality: 'Default',
        language: 'ja-JP',
      },
      {
        identifier: 'com.apple.voice.enhanced.en-US.Ava',
        name: 'Ava',
        quality: 'Enhanced',
        language: 'en-US',
      },
    ]);

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledWith(
      'ja text',
      expect.objectContaining({
        language: 'ja-JP',
        voice: 'com.apple.voice.premium.ja-JP.Kyoko',
      })
    );

    act(() => {
      finishAllUtterances();
    });

    expect(mockSpeak).toHaveBeenCalledWith(
      'en text',
      expect.objectContaining({
        language: 'en-US',
        voice: 'com.apple.voice.enhanced.en-US.Ava',
      })
    );
  });

  it('[Android] 既定品質でもローカル音声を明示指定して読み上げる', async () => {
    setPlatformOS('android');

    // Android の音声は識別子に品質を含まず quality=Default が大半。
    // 言語フォールバック不備を避けるため既定品質でも明示指定する
    mockGetAvailableVoicesAsync.mockResolvedValue([
      {
        identifier: 'ja-jp-x-htm-local',
        name: 'ja-jp-x-htm-local',
        quality: 'Default',
        language: 'ja-JP',
      },
      {
        identifier: 'en-us-x-iob-local',
        name: 'en-us-x-iob-local',
        quality: 'Default',
        language: 'en-US',
      },
    ]);

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledWith(
      'ja text',
      expect.objectContaining({
        language: 'ja-JP',
        voice: 'ja-jp-x-htm-local',
      })
    );

    act(() => {
      finishAllUtterances();
    });

    expect(mockSpeak).toHaveBeenCalledWith(
      'en text',
      expect.objectContaining({
        language: 'en-US',
        voice: 'en-us-x-iob-local',
      })
    );
  });

  it('[Android] 対象言語の音声が端末に無い場合はその言語の発話をスキップする', async () => {
    setPlatformOS('android');

    // 日本語音声しか無い端末を再現。英語を voice 未指定で speak すると
    // 言語データ欠如時のフォールバックで日本語音声により合成されるため、
    // 英語の発話自体をスキップする
    mockGetAvailableVoicesAsync.mockResolvedValue([
      {
        identifier: 'ja-jp-x-htm-local',
        name: 'ja-jp-x-htm-local',
        quality: 'Default',
        language: 'ja-JP',
      },
    ]);

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalledWith(
      'ja text',
      expect.objectContaining({ language: 'ja-JP', voice: 'ja-jp-x-htm-local' })
    );

    // 日本語の発話を完了させても英語の発話は始まらない
    act(() => {
      finishAllUtterances();
    });
    expect(mockSpeak.mock.calls.some(([text]) => text === 'en text')).toBe(
      false
    );

    warnSpy.mockRestore();
  });

  it('アンマウント時に読み上げを停止する', async () => {
    const store = createStore();
    store.set(speechState, defaultSpeechState);

    const { unmount } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();

    expect(mockSpeak).toHaveBeenCalled();

    unmount();

    expect(mockSpeechStop).toHaveBeenCalled();
  });

  it('発話開始直前にダッキングを有効化し、全発話完了後に解除する', async () => {
    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    // マウント時点では非ダッキング（mixWithOthers）が既定
    expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'mixWithOthers' })
    );

    // 発話開始直前にダッキングが有効化される
    expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'duckOthers' })
    );

    // duckOthers の呼び出し有無だけでなく、Speech.speak より前に呼ばれる
    // ことも検証する（speak の後にダッキングする退行を検知するため）
    const duckCallOrder = mockSetAudioModeAsync.mock.calls
      .map((call, index) =>
        (call[0] as { interruptionMode: string }).interruptionMode ===
        'duckOthers'
          ? mockSetAudioModeAsync.mock.invocationCallOrder[index]
          : null
      )
      .filter((order): order is number => order !== null)[0];
    const firstSpeakCallOrder = mockSpeak.mock.invocationCallOrder[0];
    expect(duckCallOrder).toBeLessThan(firstSpeakCallOrder);

    mockSetAudioModeAsync.mockClear();

    // 保留中の発話が無い状態で全発話を完了させると、ダッキングが解除される
    act(() => {
      finishAllUtterances();
    });
    await flushAsync();

    expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'mixWithOthers' })
    );
  });

  it('保留中の発話がある場合はダッキングを解除せず継続する', async () => {
    const { useTTSText } = jest.requireMock('./useTTSText') as {
      useTTSText: jest.Mock;
    };

    const store = createStore();
    store.set(speechState, defaultSpeechState);

    const { rerender } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();

    useTTSText.mockReturnValue({
      text: ['ja text 2', 'en text 2'],
    });
    rerender({});

    mockSetAudioModeAsync.mockClear();

    // 保留中の次の発話があるため、完了直後はダッキングを解除しない
    act(() => {
      finishAllUtterances();
    });
    await flushAsync();

    expect(mockSetAudioModeAsync).not.toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'mixWithOthers' })
    );
    expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'duckOthers' })
    );
  });

  it('発話中にbackgroundEnabledが変化してもダッキングを維持する', async () => {
    const store = createStore();
    store.set(speechState, defaultSpeechState);

    renderHook(() => useTTS(), { wrapper: createWrapper(store) });
    await flushAsync();

    // 発話開始直後（ダッキング有効中）に設定変更でbackgroundEnabledが変わる
    expect(mockSetAudioModeAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        interruptionMode: 'duckOthers',
        interruptionModeAndroid: 'duckOthers',
      })
    );

    mockSetAudioModeAsync.mockClear();
    act(() => {
      store.set(speechState, {
        ...defaultSpeechState,
        backgroundEnabled: true,
      });
    });
    await flushAsync();

    // backgroundEnabled変更の再設定でダッキングがmixWithOthersへ巻き戻らない
    // （Android側のinterruptionModeAndroidのみ戻る退行も検知できるよう
    // 両方のプロパティを検証する）
    expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        interruptionMode: 'duckOthers',
        interruptionModeAndroid: 'duckOthers',
        shouldPlayInBackground: true,
      })
    );
    expect(mockSetAudioModeAsync).not.toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'mixWithOthers' })
    );
  });

  it('発話中にアンマウントされた場合もダッキングを解除する', async () => {
    const store = createStore();
    store.set(speechState, defaultSpeechState);

    const { unmount } = renderHook(() => useTTS(), {
      wrapper: createWrapper(store),
    });
    await flushAsync();

    mockSetAudioModeAsync.mockClear();

    unmount();

    expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'mixWithOthers' })
    );
  });

  describe('プラットフォーム別の読み上げ経路', () => {
    it('[iOS] リモートTTSで読み上げ、端末内蔵TTSは使わない', async () => {
      setPlatformOS('ios');
      mockRemoteSpeak.mockImplementation(
        (
          _request: unknown,
          callbacks: {
            onSpeechStarted?: () => void;
            onSettled: () => void;
          }
        ) => {
          callbacks.onSpeechStarted?.();
          callbacks.onSettled();
        }
      );

      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).toHaveBeenCalledTimes(1);
      expect(mockRemoteSpeak).toHaveBeenCalledWith(
        {
          ssmlJa: 'ja text',
          ssmlEn: 'en text',
          speakJa: true,
          speakEn: true,
        },
        expect.any(Object)
      );
      expect(mockSpeak).not.toHaveBeenCalled();
    });

    it('[iOS] リモートTTSも端末内合成も使えない回は読み上げない', async () => {
      setPlatformOS('ios');
      // 端末内蔵 TTS のコンパクト音声は音質が悪く、突然それが流れる方が体験を損なう。
      // 圏外・トンネル・API 障害で合成できず、端末内合成の資産も無い回は黙る。
      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).toHaveBeenCalledTimes(1);
      expect(mockSpeak).not.toHaveBeenCalled();
    });

    it('[iOS] 読み上げなかった回でも再生パイプラインが解放される', async () => {
      setPlatformOS('ios');
      // 黙る回で playingRef が握られたままだと、以降の放送がすべて詰まる
      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      // ダッキングが解除される = playingRef が解放されている
      expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
        expect.objectContaining({ interruptionMode: 'mixWithOthers' })
      );
    });

    it('[Android] 既定ではリモートTTSを呼ばず端末内蔵TTSで読み上げる', async () => {
      setPlatformOS('android');

      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).not.toHaveBeenCalled();
      expect(mockSpeak).toHaveBeenNthCalledWith(
        1,
        'ja text',
        expect.objectContaining({ language: 'ja-JP' })
      );
      expect(mockSpeak).toHaveBeenNthCalledWith(
        2,
        'en text',
        expect.objectContaining({ language: 'en-US' })
      );
    });

    it('[Android] Remote Configで有効ならリモートTTSで読み上げる', async () => {
      setPlatformOS('android');
      mockedIsRemoteTTSEnabled.mockReturnValue(true);
      mockRemoteSpeak.mockImplementation(
        (
          _request: unknown,
          callbacks: {
            onSpeechStarted?: () => void;
            onSettled: () => void;
          }
        ) => {
          callbacks.onSpeechStarted?.();
          callbacks.onSettled();
        }
      );

      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).toHaveBeenCalledTimes(1);
      expect(mockRemoteSpeak).toHaveBeenCalledWith(
        {
          ssmlJa: 'ja text',
          ssmlEn: 'en text',
          speakJa: true,
          speakEn: true,
        },
        expect.any(Object)
      );
      expect(mockSpeak).not.toHaveBeenCalled();
    });

    it('[Android] Remote Configで有効でも合成できない回は端末内蔵TTSへフォールバックする', async () => {
      setPlatformOS('android');
      mockedIsRemoteTTSEnabled.mockReturnValue(true);

      jest.requireMock('./useTTSText').useTTSText.mockReturnValue({
        text: ['ja text', 'Kaysei Main Line'],
        remoteTextEn: 'Keisei Main Line',
      });
      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).toHaveBeenCalledWith(
        expect.objectContaining({ ssmlEn: 'Keisei Main Line' }),
        expect.any(Object)
      );
      expect(mockSpeak).toHaveBeenNthCalledWith(
        1,
        'ja text',
        expect.objectContaining({ language: 'ja-JP' })
      );
      expect(mockSpeak).toHaveBeenNthCalledWith(
        2,
        'Kaysei Main Line',
        expect.objectContaining({ language: 'en-US' })
      );
    });

    it('[iOS] Remote Configでリモートが無効でも端末内蔵TTSは使わない', async () => {
      setPlatformOS('ios');
      mockedIsRemoteTTSEnabled.mockReturnValue(false);

      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).not.toHaveBeenCalled();
      expect(mockSpeak).not.toHaveBeenCalled();
    });
  });
  describe('VOICEVOX (端末内合成) へのフォールバック', () => {
    it('[iOS] リモートTTSが使えない回はまず VOICEVOX を試し、使えなければ読み上げない', async () => {
      setPlatformOS('ios');
      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).toHaveBeenCalledTimes(1);
      expect(mockVoicevoxSpeak).toHaveBeenCalledTimes(1);
      expect(mockVoicevoxSpeak).toHaveBeenCalledWith(
        {
          ssmlJa: 'ja text',
          ssmlEn: 'en text',
          speakJa: true,
          speakEn: true,
        },
        expect.objectContaining({ onUnavailable: expect.any(Function) })
      );
      // VOICEVOX が onUnavailable を返しても、iOS は端末内蔵 TTS へ倒さない
      expect(mockSpeak).not.toHaveBeenCalled();
    });

    it('[iOS] VOICEVOX が使えない回でも英語だけは端末内合成で読む', async () => {
      setPlatformOS('ios');
      // 日本語は黙るが、英語の音声データが入っていれば英語は読める
      mockVitsAvailable = true;
      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockSpeak).not.toHaveBeenCalled();
      expect(mockVitsSpeak).toHaveBeenCalledTimes(1);
      expect(mockVitsSpeak).toHaveBeenCalledWith(
        expect.objectContaining({ speakJa: false, speakEn: true }),
        expect.anything()
      );
    });

    it('[iOS] VOICEVOX が読み上げた回は端末内蔵TTSを直接は使わない', async () => {
      setPlatformOS('ios');
      mockVoicevoxSpeak.mockImplementation(
        (
          _request: unknown,
          callbacks: { onSpeechStarted?: () => void; onSettled: () => void }
        ) => {
          callbacks.onSpeechStarted?.();
          callbacks.onSettled();
        }
      );

      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockVoicevoxSpeak).toHaveBeenCalledTimes(1);
      expect(mockSpeak).not.toHaveBeenCalled();

      // 完了で再生パイプラインが解放される (ダッキング解除)
      expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
        expect.objectContaining({ interruptionMode: 'mixWithOthers' })
      );
    });

    it('[iOS] Remote Config でリモートTTSが無効でも VOICEVOX を先に試す', async () => {
      setPlatformOS('ios');
      mockedIsRemoteTTSEnabled.mockReturnValue(false);

      const store = createStore();
      store.set(speechState, defaultSpeechState);

      renderHook(() => useTTS(), { wrapper: createWrapper(store) });
      await flushAsync();

      expect(mockRemoteSpeak).not.toHaveBeenCalled();
      expect(mockVoicevoxSpeak).toHaveBeenCalledTimes(1);
      expect(mockSpeak).not.toHaveBeenCalled();
    });

    it('アンマウント時は VOICEVOX の読み上げも停止する', async () => {
      const store = createStore();
      store.set(speechState, defaultSpeechState);

      const { unmount } = renderHook(() => useTTS(), {
        wrapper: createWrapper(store),
      });
      await flushAsync();
      mockVoicevoxStop.mockClear();

      unmount();

      expect(mockVoicevoxStop).toHaveBeenCalled();
    });
  });
});
