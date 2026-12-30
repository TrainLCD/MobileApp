import { atom } from 'jotai';
import { store } from '~/store';

// Only the acquisition time reaches stop recovery. A rejected position must
// never replace locationAtom or become a restart/arrival measurement.
export const locationSampleTimeAtom = atom<number | null>(null);

export const reportLocationSampleTime = (timestamp: number) => {
  if (Number.isFinite(timestamp)) store.set(locationSampleTimeAtom, timestamp);
};
