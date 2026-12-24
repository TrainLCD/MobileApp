import { useStore } from 'jotai';
import { useEffect } from 'react';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import { STORAGE_KEYS } from '~/constants/storage';
import {
  clearWaveformQueues,
  queueKeys,
  queueLength,
  readQueueEntry,
  readWaveform,
  readWaveformObservation,
  releaseWaveformReference,
  removeQueueEntry,
  restoreWaveformQueues,
  saveWaveformRetry,
  unsplitObservation,
  waveformObservationQueue,
  waveformQueue,
} from '~/lib/rideWaveform';
import { storage } from '~/lib/storage';
import { waveformEnabledAtom } from '~/store/atoms/telemetry';
import {
  sendRideWaveform,
  sendWaveformObservation,
} from '~/utils/sendRideWaveform';

const RETRY_MS = 10_000;

// Each queue has its own timer, abort controller and retry cursor. A missing
// observation acknowledgement must not delay the next waveform.
function uploader(
  db: ReturnType<typeof waveformQueue>,
  enabled: () => boolean,
  upload: (
    key: string,
    value: string,
    signal: AbortSignal,
    current: () => boolean
  ) => Promise<boolean>,
  delayOnWrite = 0,
  deferred?: (key: string) => boolean
) {
  let disposed = false;
  let retryMs = RETRY_MS;
  let failedKey: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: AbortController | undefined;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    sending?.abort();
    sending = undefined;
    failedKey = undefined;
    retryMs = RETRY_MS;
  };
  const schedule = (delay: number) => {
    if (disposed || timer || sending || !enabled() || !queueLength(db)) return;
    timer = setTimeout(() => {
      timer = undefined;
      void drain();
    }, delay);
  };
  const drain = async () => {
    if (disposed || sending || !enabled()) return;
    const controller = new AbortController();
    sending = controller;
    // A timeout aborts the request but still belongs to this consent
    // interval. Stopping or replacing the uploader invalidates the attempt.
    const current = () => sending === controller && enabled();
    let delay = 0;
    try {
      const keys = queueKeys(db).sort();
      // Let later batches through even when a particular sequence is rejected.
      if (failedKey) keys.push(...keys.splice(0, keys.indexOf(failedKey) + 1));
      for (const key of keys) {
        if (controller.signal.aborted || !current()) return;
        if (deferred?.(key)) {
          delay = RETRY_MS;
          continue;
        }
        const value = readQueueEntry(db, key);
        if (!value) {
          removeQueueEntry(db, key);
          continue;
        }
        const timeout = setTimeout(() => controller.abort(), 30_000);
        try {
          const ok = await upload(key, value, controller.signal, current);
          if (!current()) return;
          if (!ok || controller.signal.aborted) {
            failedKey = key;
            delay = retryMs;
            retryMs = Math.min(120_000, retryMs * 2);
            return;
          }
          retryMs = RETRY_MS;
          removeQueueEntry(db, key);
        } finally {
          clearTimeout(timeout);
        }
      }
    } finally {
      if (sending === controller) {
        sending = undefined;
        releaseWaveformReference();
        schedule(delay);
      }
    }
  };
  const updates = db.addOnValueChangedListener(() => schedule(delayOnWrite));
  return {
    drain,
    schedule,
    stop,
    dispose() {
      disposed = true;
      updates.remove();
      stop();
    },
  };
}

export function FxWaveformUpload({
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN,
}: {
  baseUrl?: string;
  token?: string;
} = {}) {
  const store = useStore();
  useEffect(() => {
    let restored = false;
    let retryRestore: ReturnType<typeof setTimeout> | undefined;
    const db = waveformQueue();
    const companions = waveformObservationQueue();
    let sendingPair: string | undefined;
    const enabled = () =>
      Boolean(restored && baseUrl && token && store.get(waveformEnabledAtom));
    const waves = uploader(db, enabled, async (key, value, signal, current) => {
      const chunk = readWaveform(value);
      if (!chunk) return true;
      // If the companion was already acknowledged or aged out separately,
      // a failed rewrite must not send the embedded copy again.
      const split = unsplitObservation(key);
      if (
        split === 'waveform-only' ||
        (split === 'paired' && !companions.contains(key))
      )
        delete chunk.observation;
      if (chunk.observation) sendingPair = key;
      let confirmed: 'waveform' | 'observation' | undefined;
      const ok = await sendRideWaveform(
        baseUrl,
        token,
        chunk,
        signal,
        (field) => {
          confirmed = field;
        }
      );
      if (!current()) return false;
      sendingPair = undefined;
      if (!chunk.observation) return ok;
      if (ok) {
        if (companions.contains(key)) companions.remove(key);
        return true;
      }
      try {
        return saveWaveformRetry(key, chunk, confirmed);
      } catch {
        // Keep the original batch for the next retry if storage is full.
        return false;
      }
    });
    const observations = uploader(
      companions,
      enabled,
      async (_, value, signal) => {
        const entry = readWaveformObservation(value);
        if (!entry) return true;
        return sendWaveformObservation(baseUrl, token, entry, signal);
      },
      RETRY_MS,
      // Eviction can detach the backup before the combined response arrives.
      (key) => sendingPair === key || unsplitObservation(key) != null
    );

    const sync = () => {
      clearTimeout(retryRestore);
      restored = false;
      if (!store.get(waveformEnabledAtom)) {
        sendingPair = undefined;
        waves.stop();
        observations.stop();
        // The in-memory setting starts off until Permitted restores telemetry.
        if (storage.getString(STORAGE_KEYS.TELEMETRY_ENABLED) !== 'true')
          clearWaveformQueues();
      } else {
        let deferWaves: boolean;
        try {
          ({ deferWaves } = restoreWaveformQueues());
        } catch {
          // Don't drain a partially migrated queue or interrupt guidance when
          // storage is full. V1 still owns every row we couldn't copy.
          retryRestore = setTimeout(sync, RETRY_MS);
          return;
        }
        restored = true;
        // Keep the initial retry delay on an index write failure. The next
        // attempt can read V1 directly, even if storage is still full.
        if (deferWaves) waves.schedule(RETRY_MS);
        else void waves.drain();
        void observations.drain();
      }
    };
    const unsubscribe = store.sub(waveformEnabledAtom, sync);
    sync();
    return () => {
      clearTimeout(retryRestore);
      unsubscribe();
      waves.dispose();
      observations.dispose();
    };
  }, [store, baseUrl, token]);
  return null;
}
