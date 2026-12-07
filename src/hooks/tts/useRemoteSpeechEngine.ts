import { useAtomValue, useStore } from 'jotai';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  REMOTE_TTS_MAX_INPUT_BYTES,
  REMOTE_TTS_SPEED_RATES,
  REMOTE_TTS_VOICES,
} from '../../constants';
import { getSessionToken } from '../../lib/session';
import { workerUrl } from '../../lib/workerApi';
import { ttsSpeedPreferenceAtom } from '../../store/atoms/speech';
import { themeAtom } from '../../store/atoms/theme';
import {
  toSpeakableText,
  truncateToByteLimit,
} from '../../utils/speakableText';
import {
  type PlayAudioHandle,
  playAudio,
  safeRemoveListener,
  safeRemovePlayer,
} from '../../utils/ttsAudioPlayer';
import { fetchSpeechAudio } from '../../utils/ttsSpeechFetcher';
import type {
  SpeechEngine,
  SpeechEngineCallbacks,
  SpeechEngineRequest,
} from './speechEngine';

/**
 * Worker の /tts 経由で Google Cloud TTS に合成させ、expo-audio で再生するエンジン。
 * 使用するかどうかは Remote Config (remote_tts_enabled_ios /
 * remote_tts_enabled_android) が決める。合成に失敗した場合は onUnavailable を呼び、
 * 呼び出し側 (useTTS) がその回だけ端末内蔵 TTS へフォールバックする。
 */
export const useRemoteSpeechEngine = (): SpeechEngine => {
  // 発話ごとに採番する世代 ID。停止や新規発話で古い fetch 継続を破棄し、
  // 解決の遅れた音声が後から割り込んで再生されるのを防ぐ。
  const store = useStore();
  const runIdRef = useRef(0);
  const handleRef = useRef<PlayAudioHandle | null>(null);

  // 読み上げ速度は設定変更のたびに speak を作り直す必要が無いので ref で持つ。
  // 発話のたびに最新値を読み、変更直後のアナウンスから新しい速度が反映される。
  const speedPreference = useAtomValue(ttsSpeedPreferenceAtom);
  const speedRef = useRef(speedPreference);
  // 更新はコミット後に行う。React は中断・破棄したレンダーを再実行するため、
  // レンダー中に書き換えると、実際には反映されなかった速度を非同期の speak が
  // 読んでしまう。
  useEffect(() => {
    speedRef.current = speedPreference;
  }, [speedPreference]);

  // iOS は replace() によるプレイヤー再利用がバックグラウンド再生を壊すため、
  // 発話ごとに生成し、終了時にネイティブごと解放する。
  const releasePlayer = useCallback(() => {
    safeRemoveListener(handleRef.current?.listener ?? null);
    safeRemovePlayer(handleRef.current?.player ?? null);
    handleRef.current = null;
  }, []);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    releasePlayer();
  }, [releasePlayer]);

  const playFetched = useCallback(
    (
      pathJa: string | null,
      pathEn: string | null,
      callbacks: SpeechEngineCallbacks,
      isStaleRun: () => boolean
    ) => {
      const paths = [pathJa, pathEn].filter((path) => !!path);
      let started = false;
      const playNext = (index: number) => {
        if (isStaleRun()) return;
        const uri = paths[index];
        if (!uri) {
          callbacks.onSettled();
          return;
        }

        // play() が同期的に失敗した場合も、ハンドルを受け取ってから解放する。
        let starting = true;
        let endedDuringStart = false;
        const finish = () => {
          if (isStaleRun()) return;
          if (starting) {
            endedDuringStart = true;
            return;
          }
          releasePlayer();
          playNext(index + 1);
        };
        try {
          handleRef.current = playAudio({
            uri,
            onFinish: finish,
            onError: finish,
          });
        } catch (error) {
          console.warn(
            '[useRemoteSpeechEngine] playback failed to start:',
            error
          );
          playNext(index + 1);
          return;
        }
        starting = false;
        if (endedDuringStart) {
          finish();
        } else if (!started) {
          started = true;
          callbacks.onSpeechStarted?.();
        }
      };
      playNext(0);
    },
    [releasePlayer]
  );

  const speak = useCallback(
    (request: SpeechEngineRequest, callbacks: SpeechEngineCallbacks) => {
      const theme = store.get(themeAtom);
      const voices = REMOTE_TTS_VOICES[theme];
      const runId = runIdRef.current + 1;
      runIdRef.current = runId;
      const isStaleRun = () => runIdRef.current !== runId;
      // 合成できなかったときの通知。onUnavailable 未指定なら通常の完了として扱う。
      const reportUnavailable = () => {
        if (callbacks.onUnavailable) {
          callbacks.onUnavailable();
          return;
        }
        callbacks.onSettled();
      };

      void (async () => {
        if (!request.speakJa && !request.speakEn) {
          callbacks.onSettled();
          return;
        }

        try {
          const idToken = await getSessionToken();
          if (isStaleRun()) {
            return;
          }
          if (!idToken) {
            console.warn(
              '[useRemoteSpeechEngine] session token is missing, skipping fetch'
            );
            reportUnavailable();
            return;
          }

          // 合成は文字数課金のため、無効な言語のテキストは送らない
          const textJa = request.speakJa
            ? truncateToByteLimit(
                toSpeakableText(request.ssmlJa, 'JA', 'remote'),
                REMOTE_TTS_MAX_INPUT_BYTES
              )
            : '';
          const textEn = request.speakEn
            ? truncateToByteLimit(
                toSpeakableText(request.ssmlEn, 'EN', 'remote'),
                REMOTE_TTS_MAX_INPUT_BYTES
              )
            : '';

          const fetched = await fetchSpeechAudio({
            textJa,
            textEn,
            apiUrl: workerUrl('/tts'),
            idToken,
            theme,
            ...voices,
            speed: REMOTE_TTS_SPEED_RATES[speedRef.current],
          });

          if (isStaleRun()) {
            return;
          }
          if (!fetched || (!fetched.pathJa && !fetched.pathEn)) {
            console.warn(
              '[useRemoteSpeechEngine] failed to fetch speech audio'
            );
            reportUnavailable();
            return;
          }

          playFetched(fetched.pathJa, fetched.pathEn, callbacks, isStaleRun);
        } catch (error) {
          if (isStaleRun()) {
            return;
          }
          console.error('[useRemoteSpeechEngine] speech error:', error);
          reportUnavailable();
        }
      })();
    },
    [playFetched, store]
  );

  useEffect(() => stop, [stop]);

  return useMemo(() => ({ speak, stop }), [speak, stop]);
};
