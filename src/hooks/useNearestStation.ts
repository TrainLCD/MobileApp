import { useAtomValue } from 'jotai';
import type { Station } from '~/@types/graphql';
import { gpsGeometry } from '~/lib/gpsRust';
import { locationAtom } from '~/store/atoms/location';
import { stationsAtom } from '../store/atoms/station';
import { useCurrentStation } from './useCurrentStation';
import { useNextStation } from './useNextStation';

export const useNearestStation = (): Station | undefined => {
  const location = useAtomValue(locationAtom);
  const stations = useAtomValue(stationsAtom);
  const currentStation = useCurrentStation(false, false, false);
  const nextStation = useNextStation(false);

  return gpsGeometry.nearest(stations, location, currentStation, nextStation);
};
