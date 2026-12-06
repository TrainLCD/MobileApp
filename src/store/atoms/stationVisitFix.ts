import type { LocationObject } from 'expo-location';
import { atom, type ExtractAtomValue } from 'jotai';
import { type Station, TransportType } from '~/@types/graphql';
import getIsPass from '~/utils/isPass';
import { locationAtom } from './gpsProgress';
import { autoModeEnabledAtom } from './navigation';
import { currentStationVisitAtom } from './station';

export const lastStationVisitFixAtom = atom<{
  fix: LocationObject;
  visit: ExtractAtomValue<typeof currentStationVisitAtom>;
  candidate: Station | undefined;
  held: boolean;
  usable: LocationObject | null;
} | null>(null);

// A held position must not refresh the dwell timestamp of the current stop.
export const stationVisitFixTimeAtom = atom((get) => {
  const fix = get(locationAtom);
  const previous = get(lastStationVisitFixAtom);
  if (
    fix &&
    previous?.visit &&
    previous.visit === get(currentStationVisitAtom) &&
    !get(autoModeEnabledAtom) &&
    (previous.visit.station.line?.transportType ??
      previous.visit.station.transportType) === TransportType.Rail &&
    !getIsPass(previous.visit.station, previous.visit.timestamp) &&
    (previous.fix === fix
      ? previous.held
      : previous.fix.timestamp <= Date.now() &&
        fix.timestamp <= previous.fix.timestamp)
  )
    return null;
  return fix?.timestamp ?? null;
});
