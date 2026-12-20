import { imuDifference } from '../imuParity';
import type { Frame, Mode, RideGuidance } from './engine';
import { decide } from './reference';
import { openGuidanceSession } from './session';
import type { Decision, History } from './types';

// Only for explicit on-device measurements. Keep coordinates in memory, never
// write them to diagnostics, logs, a file, or the network.
export function guidanceTools(live: RideGuidance) {
  let initial: History | undefined;
  let frames: Frame[] = [];
  const finish = () => {
    live.observer = undefined;
    return frames.length;
  };
  return {
    status: () => live.status,
    switchTo(mode: Mode) {
      live.switchTo(mode);
      return live.status;
    },
    begin() {
      initial = undefined;
      frames = [];
      live.observer = (frame, previous) => {
        initial ??= previous;
        frames.push(frame);
        if (frame.kind === 'decision' && frame.input.action.op === 'end')
          finish();
      };
    },
    finish,
    clear() {
      finish();
      frames = [];
      initial = undefined;
    },
    profile(mode: Exclude<Mode, 'compare'>) {
      if (mode !== 'typescript' && mode !== 'rust')
        throw new Error('Select one implementation');
      if (live.observer || !initial || !frames.length)
        throw new Error('Finish recording a ride first');
      let state = initial;
      const send = mode === 'rust' ? openGuidanceSession() : null;
      send?.({ kind: 'restoreGuidance', state });
      const durations: number[] = [];
      let notices = 0;
      let totalMs = 0;
      let queries = 0;
      for (const [index, frame] of frames.entries()) {
        const start = performance.now();
        const result =
          frame.kind === 'query'
            ? send
              ? send<unknown>({ kind: 'rideQuery', query: frame.input })
              : frame.reference()
            : send
              ? send<Decision>({
                  kind: 'guidance',
                  previous: state,
                  ...frame.input,
                })
              : decide(state, frame.input);
        const elapsed = performance.now() - start;
        durations.push(elapsed);
        totalMs += elapsed;
        const difference = imuDifference(frame.output, result);
        if (difference) {
          const op =
            frame.kind === 'query' ? frame.input.op : frame.input.action.op;
          throw new Error(`Mismatch at event ${index} (${op}): ${difference}`);
        }
        if (frame.kind === 'query') queries++;
        else {
          state = (result as Decision).state;
          notices += (result as Decision).notices.length;
        }
      }
      durations.sort((a, b) => a - b);
      return {
        mode,
        events: frames.length,
        queries,
        notices,
        totalMs,
        p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
      };
    },
  };
}
