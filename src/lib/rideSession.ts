import { requireNativeModule } from 'expo';
import type { GpsEvent } from './gpsRust';
import type { ImuEvent } from './imuParity';

type Event = GpsEvent | ImuEvent | { kind: 'snapshot' | 'trialStatus' };
export type NativeSession = { send(event: string): string | null };
type Module = { ImuSession: new () => NativeSession };

export class RideBridgeError extends Error {}

export function openRideSession() {
  let session: InstanceType<Module['ImuSession']>;
  try {
    const native = requireNativeModule<Module>('TrainLCDImu');
    session = new native.ImuSession();
  } catch {
    throw new RideBridgeError('Rust ride engine unavailable');
  }
  const send = <T = void>(event: Event): T => {
    try {
      const output = session.send(JSON.stringify(event));
      // JSON null is a valid empty observation. A null bridge result is an error.
      if (output == null)
        throw new Error(`Rust ride engine failed: ${event.kind}`);
      return JSON.parse(output);
    } catch {
      throw new RideBridgeError(`Rust ride engine failed: ${event.kind}`);
    }
  };
  return Object.assign(send, { session });
}
