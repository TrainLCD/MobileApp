import type { DeviceMotionMeasurement } from 'expo-sensors';
import { createMMKV } from 'react-native-mmkv';
import type { InteractionEventProperties } from '~/utils/interactionTelemetry';
import type { getTelemetryEventContext } from '~/utils/telemetryEvents';

type Motion = Pick<
  DeviceMotionMeasurement,
  'acceleration' | 'accelerationIncludingGravity' | 'rotation' | 'rotationRate'
>;
type WaveformSample =
  | ['motion', number, Motion]
  | ['field', number, number, number, number, number]
  | ['pressure', number, number, number];

export type WaveformChunk = {
  context: ReturnType<typeof getTelemetryEventContext>;
  timestamp: number;
  observation?: { timestamp: number; properties: InteractionEventProperties };
  properties: {
    captureId: string;
    sequence: number;
    final: boolean;
    samples: string;
  };
};

export type WaveformObservation = {
  context: WaveformChunk['context'];
  observation: NonNullable<WaveformChunk['observation']>;
};

type StoredObservation = WaveformObservation & { waveformConfirmed: boolean };

function parse<T extends WaveformChunk | StoredObservation>(value: string) {
  try {
    const row: T = JSON.parse(value);
    if (row?.context?.sessionId) return row;
  } catch {
    // An unreadable queue entry must not block subsequent uploads.
  }
}

export function readWaveform(value: string) {
  const row = parse<WaveformChunk>(value);
  if (typeof row?.properties?.samples === 'string') return row;
}

export function readWaveformObservation(value: string) {
  const row = parse<StoredObservation>(value);
  if (row?.observation?.properties) return row;
}

type Queue = ReturnType<typeof createMMKV>;
function openQueue(id: string) {
  let db: Queue | undefined;
  return () => {
    db ??= createMMKV({ id });
    return db;
  };
}

// V1 removes the entire row as soon as it receives a waveform acknowledgement.
// Only a reader which understands both fields may drain these new stores.
const WAVEFORMS = 'ride-waveforms-v2';
export const legacyWaveformQueue = openQueue('ride-waveforms-v1');
export const waveformQueue = openQueue(WAVEFORMS);
export const waveformObservationQueue = openQueue(
  'ride-waveform-observations-v2'
);
const MAX_CHUNKS = 360;

// The old uploader can still drain raw batches on rollback. Index them in
// chronological order alongside V2 batches without copying their payload.
// A real batch key always ends in its numeric sequence.
const LEGACY_SUFFIX = '-v1';
const isLegacyIndex = (key: string) => key.endsWith(LEGACY_SUFFIX);
const legacyKey = (key: string) => key.slice(0, -LEGACY_SUFFIX.length);

// Keep just the keys if the disk is full. The payload stays in V1, so the
// next process can rebuild this index and retry any outstanding batches.
const temporaryIndexes = new Set<string>();
// A failed rewrite can leave the observation in both stores. Keep its own
// retention slot even though the waveform sender still owns delivery.
const OBSERVATION_RECEIPT = 'observation-confirmed';
const OBSERVATION_EVICTED = 'observation-evicted';
const unsplit = new Map<string, 'paired' | 'waveform-only'>();
let receiptsRestored = false;

export function unsplitObservation(key: string) {
  return unsplit.get(key);
}

export function queueKeys(db: Queue) {
  const keys = db.getAllKeys();
  if (db === waveformQueue()) keys.push(...temporaryIndexes);
  else if (unsplit.size)
    return keys.filter((key) => unsplit.get(key) !== 'waveform-only');
  return keys;
}

export function queueLength(db: Queue) {
  if (db === waveformQueue()) return db.length + temporaryIndexes.size;
  return unsplit.size ? queueKeys(db).length : db.length;
}

export function readQueueEntry(db: Queue, key: string) {
  return isLegacyIndex(key)
    ? legacyWaveformQueue().getString(legacyKey(key))
    : db.getString(key);
}

export function removeQueueEntry(db: Queue, key: string) {
  // If interrupted, a dangling index is harmless. Never leave an acknowledged
  // source row that the next restore would import again.
  if (isLegacyIndex(key)) {
    legacyWaveformQueue().remove(legacyKey(key));
    if (temporaryIndexes.delete(key)) return;
  }
  db.remove(key);
  if (db === waveformQueue()) {
    if (unsplit.get(key) === 'waveform-only')
      waveformObservationQueue().remove(key);
    unsplit.delete(key);
  }
}

// A rollback can revoke and re-enable consent before this version runs again.
// V1 clears this reference on revocation. It sorts after real batches, and V1
// cannot parse an MMKV reference as sample JSON, so it never posts or acks it.
const reference = JSON.stringify({
  context: { sessionId: 'local' },
  properties: { samples: `mmkv:${WAVEFORMS}` },
});

function reconcileReferences() {
  const legacy = legacyWaveformQueue();
  const referenced = legacy.getString(WAVEFORMS) === reference;
  const waves = waveformQueue();
  const observations = waveformObservationQueue();
  // V1 can acknowledge or evict individual batches, or clear everything
  // on revocation. Only the latter invalidates V2's own data.
  for (const key of waves.getAllKeys()) {
    const valid = isLegacyIndex(key)
      ? legacy.contains(legacyKey(key))
      : referenced;
    if (!valid) waves.remove(key);
  }
  if (!referenced && observations.length) observations.clearAll();
}

function ensureReference() {
  const legacy = legacyWaveformQueue();
  if (legacy.getString(WAVEFORMS) === reference) return;
  // Capturing a new batch can precede the uploader's first mount.
  reconcileReferences();
  legacy.set(WAVEFORMS, reference);
}

export function releaseWaveformReference() {
  if (
    !waveformObservationQueue().length &&
    waveformQueue().getAllKeys().every(isLegacyIndex)
  )
    legacyWaveformQueue().remove(WAVEFORMS);
}

export function restoreWaveformQueues() {
  const legacy = legacyWaveformQueue();
  const db = waveformQueue();
  const observations = waveformObservationQueue();
  const keys = legacy.getAllKeys().filter((key) => key !== WAVEFORMS);
  temporaryIndexes.clear();
  unsplit.clear();
  receiptsRestored = false;
  reconcileReferences();
  // Only paired rows require an ownership transfer. Copy those before
  // removing them, preserving more recent receipts after an interruption.
  for (const key of keys) {
    const index = key + LEGACY_SUFFIX;
    if (db.contains(index)) continue;
    const value = legacy.getString(key);
    if (value && !db.contains(key) && !observations.contains(key)) {
      if (!readWaveform(value)?.observation) {
        try {
          db.set(index, true);
        } catch {
          if (!db.contains(index)) temporaryIndexes.add(index);
        }
        continue;
      }
      ensureReference();
      db.set(key, value);
    }
    legacy.remove(key);
  }
  restoreWaveformReceipts();
  trimQueue(db);
  releaseWaveformReference();
  return { deferWaves: temporaryIndexes.size > 0 };
}

function restoreWaveformReceipts() {
  const db = waveformQueue();
  const observations = waveformObservationQueue();
  // A crash between writing the companion and updating its source row can
  // leave two copies. Apply receipts before counting pending waveforms, even
  // when a new recording reaches the limit before the uploader mounts.
  if (observations.length) {
    for (const key of observations.getAllKeys()) {
      const value = observations.getString(key) ?? '';
      if (value === OBSERVATION_RECEIPT || value === OBSERVATION_EVICTED) {
        if (db.contains(key)) unsplit.set(key, 'waveform-only');
        else observations.remove(key);
        continue;
      }
      if (!db.contains(key)) continue;
      const pending = readWaveformObservation(value);
      if (!pending) continue;
      if (pending.waveformConfirmed) {
        db.remove(key);
        continue;
      }
      const chunk = readWaveform(db.getString(key) ?? '');
      if (chunk?.observation) separateObservation(key, chunk);
    }
  }
  receiptsRestored = true;
  // A crash may also have interrupted enforcement of the independent cap.
  trimQueue(observations);
}

export function clearWaveformQueues() {
  temporaryIndexes.clear();
  unsplit.clear();
  receiptsRestored = false;
  legacyWaveformQueue().clearAll();
  waveformQueue().clearAll();
  waveformObservationQueue().clearAll();
}

function evictObservation(key: string) {
  const waves = waveformQueue();
  const observations = waveformObservationQueue();
  if (waves.contains(key)) {
    // A late acknowledgement may itself be the oldest entry. Remove its
    // waveform before discarding the only evidence that it was accepted.
    const pending = readWaveformObservation(observations.getString(key) ?? '');
    if (pending?.waveformConfirmed) removeQueueEntry(waves, key);
    else if (unsplit.get(key) === 'paired') {
      const chunk = readWaveform(waves.getString(key) ?? '');
      if (chunk?.observation) {
        separateObservation(key, chunk, OBSERVATION_EVICTED);
        return;
      }
    }
  }
  observations.remove(key);
}

function trimQueue(db: Queue) {
  if (queueLength(db) <= MAX_CHUNKS) return;
  // Once the uploader has restored the queue, trimming must not deserialize
  // up to 360 outstanding observations on every new recording.
  if (db === waveformQueue() && !receiptsRestored) restoreWaveformReceipts();
  for (const key of queueKeys(db).sort().slice(0, -MAX_CHUNKS)) {
    if (db === waveformObservationQueue()) evictObservation(key);
    else removeQueueEntry(db, key);
  }
}

export function saveWaveformChunk(chunk: WaveformChunk) {
  ensureReference();
  const db = waveformQueue();
  const { captureId, sequence } = chunk.properties;
  db.set(
    `${chunk.timestamp.toString().padStart(15, '0')}-${captureId}-${sequence}`,
    JSON.stringify(chunk)
  );
  trimQueue(db);
}

function separateObservation(
  key: string,
  chunk: WaveformChunk,
  marker?: typeof OBSERVATION_RECEIPT | typeof OBSERVATION_EVICTED
) {
  const db = waveformQueue();
  const observations = waveformObservationQueue();
  const { observation: _observation, ...waveform } = chunk;
  unsplit.delete(key);
  try {
    db.set(key, JSON.stringify(waveform));
  } catch {
    // A listener may have thrown after the write completed.
    if (readWaveform(db.getString(key) ?? '')?.observation) {
      unsplit.set(key, marker ? 'waveform-only' : 'paired');
      // Without a marker, the embedded copy would look like a fresh pair
      // after a restart. Neither marker occupies a pending observation slot.
      if (marker) {
        try {
          observations.set(key, marker);
        } catch {
          // Both stores rejected the update. Keep the decision in memory.
        }
      }
      return;
    }
  }
  if (marker && observations.contains(key)) observations.remove(key);
}

export function saveWaveformRetry(
  key: string,
  chunk: WaveformChunk,
  confirmed: 'waveform' | 'observation' | undefined
) {
  const { context, observation } = chunk;
  const db = waveformQueue();
  if (!observation) return false;
  const observations = waveformObservationQueue();
  if (!db.contains(key)) {
    if (confirmed === 'observation') observations.remove(key);
    return false;
  }
  // Save the companion before releasing the original row. The receipt also
  // lets us finish the transfer if the process dies between the two writes.
  if (confirmed !== 'observation') {
    const pending: StoredObservation = {
      context,
      observation,
      waveformConfirmed: confirmed === 'waveform',
    };
    try {
      observations.set(key, JSON.stringify(pending));
    } catch (error) {
      // An existing backup is sufficient to release an accepted waveform
      // when even the receipt cannot be written.
      if (
        pending.waveformConfirmed &&
        unsplit.get(key) === 'paired' &&
        readWaveformObservation(observations.getString(key) ?? '')
      )
        return true;
      throw error;
    }
    // The new entry can itself be the oldest of 361 observations.
    if (!pending.waveformConfirmed) separateObservation(key, chunk);
    trimQueue(observations);
    return pending.waveformConfirmed;
  }
  separateObservation(key, chunk, OBSERVATION_RECEIPT);
  return false;
}

export function recordWaveform(
  captureId: string,
  context: WaveformChunk['context'],
  save = saveWaveformChunk
) {
  let sequence = 0;
  let reportedStorageFailure = false;
  let samples: WaveformSample[] = [];
  function flush(final: boolean) {
    if (!samples.length && (!final || !sequence)) return;
    const timestamp = samples[0]?.[1] ?? Date.now();
    const batch = {
      captureId,
      sequence: sequence++,
      final,
      samples: JSON.stringify(samples),
    };
    samples = [];
    try {
      save({ context, timestamp, properties: batch });
    } catch {
      // Guidance must keep working when local storage is full. A later
      // successful sequence exposes the missing batch during replay.
      if (!reportedStorageFailure)
        console.warn('Unable to store ride waveform');
      reportedStorageFailure = true;
    }
  }
  return {
    add(sample: WaveformSample) {
      samples.push(sample);
      if (samples.length >= 256 || sample[1] - samples[0][1] >= 10_000)
        flush(false);
    },
    finish() {
      flush(true);
    },
  };
}
