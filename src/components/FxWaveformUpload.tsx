import { useStore } from 'jotai';
import { useEffect } from 'react';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import { STORAGE_KEYS } from '~/constants/storage';
import { type WaveformChunk, waveformQueue } from '~/lib/rideWaveform';
import { storage } from '~/lib/storage';
import { waveformEnabledAtom } from '~/store/atoms/telemetry';
import { sendRideWaveform } from '~/utils/sendRideWaveform';

export function FxWaveformUpload({
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN,
}: {
  baseUrl?: string;
  token?: string;
} = {}) {
  const store = useStore();
  useEffect(() => {
    const db = waveformQueue();
    let disposed = false;
    let retryMs = 10_000;
    let failedKey: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sending: AbortController | undefined;
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
      sending?.abort();
      retryMs = 10_000;
    };
    const schedule = (delay: number) => {
      if (
        disposed ||
        !baseUrl ||
        !token ||
        timer ||
        sending ||
        !store.get(waveformEnabledAtom) ||
        !db.length
      )
        return;
      timer = setTimeout(() => {
        timer = undefined;
        void drain();
      }, delay);
    };
    const drain = async () => {
      if (!baseUrl || !token || sending || !store.get(waveformEnabledAtom))
        return;
      const controller = new AbortController();
      sending = controller;
      let delay = 0;
      try {
        const keys = db.getAllKeys().sort();
        // An unacknowledged chunk stays on disk. On retry, let later chunks
        // through even if the server keeps rejecting that particular sequence.
        if (failedKey)
          keys.push(...keys.splice(0, keys.indexOf(failedKey) + 1));
        for (const key of keys) {
          if (controller.signal.aborted || !store.get(waveformEnabledAtom))
            return;
          const value = db.getString(key);
          if (!value) continue;
          let chunk: WaveformChunk;
          try {
            chunk = JSON.parse(value);
            if (
              !chunk.context?.sessionId ||
              typeof chunk.properties?.samples !== 'string'
            )
              throw new Error('Invalid chunk');
          } catch {
            db.remove(key);
            continue;
          }
          const timeout = setTimeout(() => controller.abort(), 30_000);
          try {
            const ok = await sendRideWaveform(
              baseUrl,
              token,
              chunk,
              controller.signal
            );
            if (!ok || controller.signal.aborted) {
              failedKey = key;
              delay = retryMs;
              retryMs = Math.min(120_000, retryMs * 2);
              return;
            }
            retryMs = 10_000;
            db.remove(key);
          } finally {
            clearTimeout(timeout);
          }
        }
      } finally {
        sending = undefined;
        schedule(delay);
      }
    };
    const sync = () => {
      if (!store.get(waveformEnabledAtom)) {
        stop();
        // Tuning is hydrated after this component mounts. Preserve consented
        // chunks across a cold start while the persisted settings are loaded.
        if (
          storage.getString(STORAGE_KEYS.TELEMETRY_ENABLED) !== 'true' ||
          storage.getString(STORAGE_KEYS.RIDE_WAVEFORM_ENABLED) !== 'true'
        )
          db.clearAll();
      } else {
        void drain();
      }
    };
    const updates = db.addOnValueChangedListener(() => schedule(0));
    const unsubscribe = store.sub(waveformEnabledAtom, sync);
    sync();
    return () => {
      disposed = true;
      updates.remove();
      unsubscribe();
      stop();
    };
  }, [store, baseUrl, token]);
  return null;
}
