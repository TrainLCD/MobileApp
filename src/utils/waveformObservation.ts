import type { DeviceMotionMeasurement } from 'expo-sensors';
import type { createStore } from 'jotai';
import {
  recordWaveform,
  saveWaveformChunk,
  type WaveformChunk,
} from '~/lib/rideWaveform';
import { waveformProperties } from './rideObservation';
import { rideTrace } from './rideTrace';

type AndroidMotion = DeviceMotionMeasurement & {
  rawGravity?: DeviceMotionMeasurement['acceleration'];
  rawAccelerometer?: DeviceMotionMeasurement['acceleration'];
  linearReceivedMs?: number | null;
  accelerometerReceivedMs?: number | null;
  gravityReceivedMs?: number | null;
  gyroReceivedMs?: number | null;
};
type Context = ReturnType<typeof rideTrace>['context'];

// THQ v1 validates the exact motion fields. Keep Android component clocks
// and route boundaries in a companion observation keyed by chunk and offset.
export function observeWaveform(
  store: ReturnType<typeof createStore>,
  captureId: string,
  context: WaveformChunk['context']
) {
  let ranges: { offset: number; context: Context }[] = [];
  let readings: [number, Partial<AndroidMotion>][] = [];
  let offset = 0;
  const record = recordWaveform(captureId, context, (chunk) => {
    const properties = {
      captureId,
      batch: chunk.properties.sequence,
      count: offset,
      ranges: JSON.stringify(ranges),
      android: JSON.stringify(readings),
    };
    offset = 0;
    ranges = [];
    readings = [];
    if (properties.count) {
      chunk.observation = {
        timestamp: Date.now(),
        properties: waveformProperties(store, properties),
      };
    }
    saveWaveformChunk(chunk);
  });
  return {
    add(sample: Parameters<typeof record.add>[0], data?: AndroidMotion) {
      const context = rideTrace(store).context;
      if (ranges.at(-1)?.context !== context) ranges.push({ offset, context });
      if (data && 'rawGravity' in data) {
        const {
          rawGravity,
          rawAccelerometer,
          linearReceivedMs,
          accelerometerReceivedMs,
          gravityReceivedMs,
          gyroReceivedMs,
        } = data;
        readings.push([
          offset,
          {
            rawGravity,
            rawAccelerometer,
            linearReceivedMs,
            accelerometerReceivedMs,
            gravityReceivedMs,
            gyroReceivedMs,
          },
        ]);
      }
      offset++;
      record.add(sample);
    },
    finish: record.finish,
  };
}
