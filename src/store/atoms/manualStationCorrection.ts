import type { LocationObject } from 'expo-location';
import { atom } from 'jotai';
import type { Station } from '~/@types/graphql';
import type { LineDirection } from '~/models/Bound';

// 補正時の経路と測位を保持し、同じ位置を再配信しても補正を取り消さない。
export const manualStationCorrectionAtom = atom<{
  station: Station;
  location: LocationObject | null;
  stations: Station[];
  guidance?: {
    timestamp: number;
    bound: Station;
    direction: LineDirection | null;
  };
} | null>(null);
