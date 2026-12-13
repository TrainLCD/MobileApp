import { atom } from 'jotai';
import type { Station } from '~/@types/graphql';
import type { LineDirection } from '~/models/Bound';
import { autoModeEnabledAtom } from './navigation';
import {
  selectedBoundAtom,
  selectedDirectionAtom,
  stationsAtom,
} from './station';
import { telemetryEnabledAtom } from './telemetry';

export const observationStationAtom = atom<{
  station: Station;
  stations: Station[];
  bound: Station;
  direction: LineDirection | null;
  arrivalMarked: boolean;
  visitId?: string;
} | null>(null);

export const activeObservationStationAtom = atom((get) => {
  const mark = get(observationStationAtom);
  if (
    !mark ||
    !get(telemetryEnabledAtom) ||
    get(autoModeEnabledAtom) ||
    get(stationsAtom) !== mark.stations ||
    get(selectedBoundAtom) !== mark.bound ||
    get(selectedDirectionAtom) !== mark.direction
  )
    return null;
  return mark;
});

export const lastActualLabelAtom = atom<{
  labelId: string;
  linked: boolean;
  cancelLocal?: () => void;
  stationId: number | null;
  visitId: string;
  kind: 'actual_arrival' | 'actual_departure';
} | null>(null);

export const pendingCancellationsAtom = atom<string[]>([]);
