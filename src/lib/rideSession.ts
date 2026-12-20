import { requireNativeModule } from 'expo';
import type { GpsEvent } from './gpsRust';
import type { ImuEvent } from './imuParity';

type Event = GpsEvent | ImuEvent | { kind: 'snapshot' | 'trialStatus' };
type Module = { ImuSession: new () => { send(event: string): string | null } };

export function openRideSession() {
  const native = requireNativeModule<Module>('TrainLCDImu');
  const session = new native.ImuSession();
  return <T = void>(event: Event): T => {
    const output = session.send(JSON.stringify(event));
    // JSON null is a valid empty observation. A null bridge result is an error.
    if (output == null)
      throw new Error(`Rust ride engine failed: ${event.kind}`);
    return JSON.parse(output);
  };
}
