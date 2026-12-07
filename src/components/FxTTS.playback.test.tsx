import { act, render } from '@testing-library/react-native';
import { atom, createStore, Provider } from 'jotai';
import speechState from '~/store/atoms/speech';
import { FxTTS } from './FxTTS';

const mockPrompt = atom({ text: ['', ''], nextAnnouncementKey: '' });
jest.mock('~/hooks/useTTSText', () => ({
  useTTSText: () => jest.requireActual('jotai').useAtomValue(mockPrompt),
}));
jest.mock('~/hooks/useCurrentLine', () => ({
  useCurrentLine: () => undefined,
}));
jest.mock('~/hooks/useStoppingState', () => ({
  useStoppingState: () => 'NEXT',
}));
jest.mock('~/lib/remoteConfig', () => ({
  isTTSFeatureEnabled: () => true,
  isRemoteTTSEnabled: () => true,
  isVitsTTSEnabled: () => false,
  isVoicevoxTTSEnabled: () => false,
  subscribeRemoteConfig: () => () => {},
}));
jest.mock('~/lib/session', () => ({ getSessionToken: async () => 'test' }));
jest.mock('~/lib/workerApi', () => ({ workerUrl: () => '/tts' }));
jest.mock('~/utils/ttsSpeechFetcher', () => ({
  fetchSpeechAudio: async ({
    textJa,
    textEn,
  }: {
    textJa: string;
    textEn: string;
  }) => ({ pathJa: textJa, pathEn: textEn }),
}));
function createPlayer(uri: string) {
  let finish = () => {};
  return {
    uri,
    currentTime: 0,
    duration: 90,
    playing: true,
    remove: jest.fn(),
    pause: jest.fn(),
    play: jest.fn(),
    addListener(
      _event: string,
      cb: (status: { didJustFinish: boolean }) => void
    ) {
      finish = () => cb({ didJustFinish: true });
      return {
        remove: () => {
          finish = () => {};
        },
      };
    },
    complete() {
      this.currentTime = this.duration;
      finish();
    },
  };
}
const mockCreate = jest.fn(({ uri }: { uri: string }) => createPlayer(uri));
jest.mock('expo-audio', () => ({
  createAudioPlayer: (v: { uri: string }) => mockCreate(v),
  setAudioModeAsync: async () => {},
}));
function mountAnnouncements(bilingual = false) {
  const store = createStore();
  store.set(speechState, {
    ...store.get(speechState),
    enabled: true,
    ttsEnabledLanguages: bilingual ? ['JA', 'EN'] : ['JA'],
  });
  render(
    <Provider store={store}>
      <FxTTS />
    </Provider>
  );
  return async (key: string, text = key) => {
    await act(async () => {
      store.set(mockPrompt, {
        text: [text, `English ${text}`],
        nextAnnouncementKey: key,
      });
    });
  };
}
const players = () =>
  mockCreate.mock.results.map(
    ({ value }) => value as ReturnType<typeof createPlayer>
  );
const sources = () => players().map((p) => p.uri);
const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
});
it('releases stalled audio before the next station gets overwritten', async () => {
  const update = mountAnnouncements();
  await update('A');
  await update('B');
  await advance(10000);
  expect(sources()).toEqual(['A']);
  await advance(1000);
  expect(sources()).toEqual(['A', 'B']);
  expect(players()[0].remove).toHaveBeenCalledTimes(1);
  await update('C');
  await update('D');
  await act(async () => {
    players()[1].complete();
  });
  expect(sources()).toEqual(['A', 'B', 'D']);
});
it('keeps advancing audio through a short interruption and starts pending audio on completion', async () => {
  const update = mountAnnouncements();
  await update('A');
  await update('B');
  const player = players()[0];
  for (let i = 0; i < 30; i++) {
    player.currentTime++;
    await advance(1000);
  }
  player.playing = false;
  await advance(7000);
  player.playing = true;
  player.currentTime++;
  await advance(6000);
  expect(sources()).toEqual(['A']);
  await act(async () => {
    player.complete();
  });
  expect(sources()).toEqual(['A', 'B']);
});
function failNextPlay() {
  mockCreate.mockImplementationOnce(({ uri }) => {
    const player = createPlayer(uri);
    player.play.mockImplementation(() => {
      throw Error('start failed');
    });
    return player;
  });
}
it('permits fresh text for the same station after both starts failed without timer retries', async () => {
  const update = mountAnnouncements(true);
  failNextPlay();
  failNextPlay();
  await update('A');
  await advance(300000);
  expect(sources()).toEqual(['A', 'English A']);
  await update('A', 'updated');
  expect(sources()).toEqual(['A', 'English A', 'updated']);
  expect(players()[0].remove).toHaveBeenCalledTimes(1);
  expect(players()[1].remove).toHaveBeenCalledTimes(1);
});
it('suppresses repeats after the second language starts successfully', async () => {
  const update = mountAnnouncements(true);
  failNextPlay();
  await update('A');
  await act(async () => {
    players()[1].complete();
  });
  await update('A', 'updated');
  expect(sources()).toEqual(['A', 'English A']);
});
