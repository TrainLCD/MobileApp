import { atom } from 'jotai';

export const lastActualLabelAtom = atom<{
  labelId: string;
  linked: boolean;
  cancelLocal?: () => void;
  stationId: number | null;
  visitId: string;
  kind: 'actual_arrival' | 'actual_departure';
} | null>(null);

export const pendingCancellationsAtom = atom<string[]>([]);
