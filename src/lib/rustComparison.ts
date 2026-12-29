import { requireOptionalNativeModule } from 'expo';
import { isDevApp } from '~/utils/isDevApp';
import { imuDifference } from './imuParity';

type NativeModule = {
  available: boolean;
  ImuSession: new () => { send(event: string): string | null };
};

// Totals span handoffs and leg changes. A silent log alone cannot distinguish
// a successful comparison from a build without the optional library.
export const comparisonTotals = () =>
  __DEV__ && process.env.EXPO_PUBLIC_IMU_PROFILE === '1'
    ? { sessions: 0, matches: 0, mismatches: 0, errors: 0 }
    : null;

// Each comparison belongs to the original TS object's lifetime, including
// handoff and resubscription. Never publish a second decision to ride atoms.
export function nativeComparison<E extends { kind: string }, R>(
  label: 'GPS' | 'IMU',
  totals: ReturnType<typeof comparisonTotals>,
  time: (event: E) => number | undefined,
  onStop?: () => void,
  report?: (
    event: E,
    result: 'match' | 'mismatch' | 'error',
    field?: string
  ) => void
): ((event: E, expected: R) => void) | null {
  if (
    !(label === 'IMU' ? isDevApp : __DEV__) ||
    process.env.EXPO_PUBLIC_IMU_ENGINE === 'typescript'
  )
    return null;
  try {
    const module = requireOptionalNativeModule<NativeModule>('TrainLCDImu');
    if (!module?.available) {
      if (totals) totals.errors++;
      return null;
    }
    const session = new module.ImuSession();
    if (totals) totals.sessions++;
    let active = true;
    return (event, expected) => {
      if (!active) return;
      const operation = 'op' in event ? event.op : event.kind;
      try {
        const output = session.send(JSON.stringify(event));
        if (output == null) throw new Error();
        const field = imuDifference(expected, JSON.parse(output));
        if (field) {
          active = false;
          onStop?.();
          report?.(event, 'mismatch', field);
          if (totals) totals.mismatches++;
          console.warn(
            `[${label}] Rust mismatch`,
            operation,
            field,
            time(event)
          );
        } else {
          report?.(event, 'match');
          if (totals) totals.matches++;
        }
      } catch {
        active = false;
        onStop?.();
        report?.(event, 'error');
        if (totals) totals.errors++;
        console.warn(`[${label}] Rust comparison failed`, operation);
      }
    };
  } catch {
    if (totals) totals.errors++;
    console.warn(`[${label}] Rust comparison unavailable`);
    return null;
  }
}
