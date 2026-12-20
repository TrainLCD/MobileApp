import { atom } from 'jotai';
import { rideKeyAtom } from './station';

export interface WrongDirectionState {
  isWrongDirection: boolean;
  isLoopLineWrongDirection: boolean;
}

const clear: WrongDirectionState = {
  isWrongDirection: false,
  isLoopLineWrongDirection: false,
};

// The display and the notification effect can render before the detector
// processes the first fix on a new service. Retire the old warning immediately.
const warningAtom = atom<{ key: symbol; state: WrongDirectionState } | null>(
  null
);
const wrongDirectionAtom = atom(
  (get) => {
    const warning = get(warningAtom);
    return warning && warning.key === get(rideKeyAtom) ? warning.state : clear;
  },
  (get, set, state: WrongDirectionState) => {
    set(
      warningAtom,
      state.isWrongDirection || state.isLoopLineWrongDirection
        ? { key: get(rideKeyAtom), state }
        : null
    );
  }
);

export default wrongDirectionAtom;
