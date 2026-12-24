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

// The queue has its own keyspace so erasing waveforms never touches settings.
let queue: ReturnType<typeof createMMKV> | undefined;
export const waveformQueue = () => {
  queue ??= createMMKV({ id: 'ride-waveforms-v1' });
  return queue;
};
const MAX_CHUNKS = 360;

export function saveWaveformChunk(chunk: WaveformChunk) {
  const db = waveformQueue();
  const { captureId, sequence } = chunk.properties;
  db.set(
    `${chunk.timestamp.toString().padStart(15, '0')}-${captureId}-${sequence}`,
    JSON.stringify(chunk)
  );
  const keys = db.getAllKeys();
  if (keys.length > MAX_CHUNKS) {
    for (const key of keys.sort().slice(0, keys.length - MAX_CHUNKS))
      db.remove(key);
  }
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
