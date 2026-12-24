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

export function readQueueEntry(db: Queue, key: string) {
  return isLegacyIndex(key)
    ? legacyWaveformQueue().getString(legacyKey(key))
    : db.getString(key);
}

export function removeQueueEntry(db: Queue, key: string) {
  // If interrupted, a dangling index is harmless. Never leave an acknowledged
  // source row that the next restore would import again.
  if (isLegacyIndex(key)) legacyWaveformQueue().remove(legacyKey(key));
  db.remove(key);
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
  reconcileReferences();
  // Only paired rows require an ownership transfer. Copy those before
  // removing them, preserving more recent receipts after an interruption.
  for (const key of keys) {
    const index = key + LEGACY_SUFFIX;
    if (db.contains(index)) continue;
    const value = legacy.getString(key);
    if (value && !db.contains(key) && !observations.contains(key)) {
      if (!readWaveform(value)?.observation) {
        db.set(index, true);
        continue;
      }
      ensureReference();
      db.set(key, value);
    }
    legacy.remove(key);
  }
  trimQueue(db);
  // A crash between writing the companion and updating its source row can
  // leave two copies. Reconcile them before either uploader starts.
  if (db.length && observations.length) {
    for (const key of observations.getAllKeys()) {
      if (!db.contains(key)) continue;
      const pending = readWaveformObservation(
        observations.getString(key) ?? ''
      );
      if (!pending) continue;
      if (pending.waveformConfirmed) {
        db.remove(key);
        continue;
      }
      const chunk = readWaveform(db.getString(key) ?? '');
      if (chunk?.observation) {
        delete chunk.observation;
        db.set(key, JSON.stringify(chunk));
      }
    }
  }
  releaseWaveformReference();
}

export function clearWaveformQueues() {
  legacyWaveformQueue().clearAll();
  waveformQueue().clearAll();
  waveformObservationQueue().clearAll();
}

function trimQueue(db: Queue) {
  if (db.length <= MAX_CHUNKS) return;
  for (const key of db.getAllKeys().sort().slice(0, -MAX_CHUNKS))
    removeQueueEntry(db, key);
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

export function saveWaveformRetry(
  key: string,
  chunk: WaveformChunk,
  confirmed: 'waveform' | 'observation' | undefined
) {
  const { context, observation, ...waveform } = chunk;
  const db = waveformQueue();
  if (!observation || !db.contains(key)) return false;
  const observations = waveformObservationQueue();
  // Save the companion before releasing the original row. The receipt also
  // lets us finish the transfer if the process dies between the two writes.
  if (confirmed !== 'observation') {
    const pending: StoredObservation = {
      context,
      observation,
      waveformConfirmed: confirmed === 'waveform',
    };
    observations.set(key, JSON.stringify(pending));
    trimQueue(observations);
    if (pending.waveformConfirmed) return true;
  }
  try {
    db.set(key, JSON.stringify({ context, ...waveform }));
  } catch {
    // The original paired row is still the owner if the split failed.
    observations.remove(key);
  }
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
