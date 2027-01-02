import type { LocationObject } from 'expo-location';
import { atom, type ExtractAtomValue } from 'jotai';
import { type Station, TransportType } from '~/@types/graphql';
import getIsPass from '~/utils/isPass';
import { locationAtom } from './gpsProgress';
import { manualStationCorrectionAtom } from './manualStationCorrection';
import { autoModeEnabledAtom } from './navigation';
import {
  currentStationVisitAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from './station';

// Manual selection establishes position on this route without reporting an arrival.
export const positionVisitAtom = atom((get) => {
  const visit = get(currentStationVisitAtom);
  if (visit) return visit;
  const correction = get(manualStationCorrectionAtom);
  const scope = correction?.guidance;
  if (
    !scope ||
    correction.station !== get(stationAtom) ||
    correction.stations !== get(stationsAtom) ||
    scope.bound !== get(selectedBoundAtom) ||
    scope.direction !== get(selectedDirectionAtom)
  )
    return undefined;
  return {
    source: 'manual' as const,
    referenceFix: correction.location,
    station: correction.station,
    origin: null,
    timestamp: scope.timestamp,
  };
});

export const lastStationVisitFixAtom = atom<{
  fix: LocationObject;
  visit: ExtractAtomValue<typeof positionVisitAtom>;
  candidate: Station | undefined;
  held: boolean;
  usable: LocationObject | null;
} | null>(null);

// A held position must not refresh the dwell timestamp of the current stop.
export const stationVisitFixTimeAtom = atom((get) => {
  const fix = get(locationAtom);
  const previous = get(lastStationVisitFixAtom);
  if (
    !fix ||
    !previous ||
    previous.visit !== get(positionVisitAtom) ||
    get(autoModeEnabledAtom)
  )
    return fix?.timestamp ?? null;

  // 初回の訪問を確定する前は、実際に保留した測位だけを除外する。
  if (!previous.visit)
    return previous.fix === fix && previous.held ? null : fix.timestamp;

  if (
    (previous.visit.station.line?.transportType ??
      previous.visit.station.transportType) === TransportType.Rail &&
    !getIsPass(previous.visit.station, previous.visit.timestamp) &&
    (previous.fix === fix
      ? previous.held
      : previous.fix.timestamp <= Date.now() &&
        fix.timestamp <= previous.fix.timestamp)
  )
    return null;
  return fix.timestamp;
});
