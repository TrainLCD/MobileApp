// Run the existing integration tests with Rust as the sole publisher. Replace
// only the native transport. A comparison failure must fail the test even if the
// application successfully rolls back after a bridge error.
import { execFileSync as mockExec } from 'node:child_process';
import { resolve } from 'node:path';
import type {
  Decision,
  GuidanceEvent,
  History,
} from '../src/lib/rideGuidance/types';
import { mockEncodeUpdate } from './ride-guidance.transport';

const mockBinary = resolve(
  process.env.CARGO_TARGET_DIR ?? 'rust/imu/target',
  'debug',
  process.platform === 'win32' ? 'trainlcd-imu.exe' : 'trainlcd-imu'
);
const mockFailures: unknown[] = [];
let mockCount = 0;

jest.mock('~/lib/rideGuidance/session', () => ({
  // Exercise the default, without an explicit Rust opt-in.
  configuredMode: undefined,
  openGuidanceSession() {
    const { bindGuidance, encodeRideEvent } =
      require('~/lib/rideGuidance/wire') as typeof import('~/lib/rideGuidance/wire');
    const { decide, emptyHistory } =
      require('~/lib/rideGuidance/reference') as typeof import('~/lib/rideGuidance/reference');
    let state: History = emptyHistory();
    function call(message: string) {
      const input = [
        encodeRideEvent({ kind: 'restoreGuidance', state }),
        message,
      ].join('\n');
      const lines = mockExec(mockBinary, [], { input, encoding: 'utf8' })
        .trim()
        .split('\n');
      return lines[1];
    }
    const send = bindGuidance({
      send: call,
      update: (...args) => call(mockEncodeUpdate(...args)),
    });
    return (event: GuidanceEvent) => {
      try {
        if (event.kind === 'restoreGuidance') {
          send(event);
          state = event.state;
          return null;
        }
        if (event.kind === 'rideQuery') {
          mockCount++;
          return send(event);
        }
        expect(event.previous).toEqual(state);
        const actual = send<Decision>(event);
        const expected = decide(state, event);
        expect(actual).toEqual(expected);
        state = actual.state;
        mockCount++;
        return actual;
      } catch (error) {
        mockFailures.push(error);
        throw error;
      }
    };
  },
}));
afterEach(() => {
  if (mockFailures.length) throw mockFailures.shift();
});
afterAll(() => expect(mockCount).toBeGreaterThan(0));

// Compare each read-only operation too. The transport cannot compute the
// expected result itself: it does not have access to the selected timetable.
let restoreQuery: () => void;
beforeEach(() => {
  const { RideGuidance } =
    require('~/lib/rideGuidance/engine') as typeof import('~/lib/rideGuidance/engine');
  const original = RideGuidance.prototype.query;
  const spy = jest
    .spyOn(RideGuidance.prototype, 'query')
    .mockImplementation(function (
      this: InstanceType<typeof RideGuidance>,
      input,
      reference
    ) {
      const failures = this.status.failures;
      const answer = original.call(this, input, reference);
      expect(this.status.failures).toBe(failures);
      expect(answer).toEqual(reference());
      return answer;
    });
  restoreQuery = () => spy.mockRestore();
});
afterEach(() => restoreQuery());
