import { gpsGeometry } from '~/lib/gpsRust';
import { useCurrentStation } from './useCurrentStation';
import { useNextStation } from './useNextStation';

export const useThreshold = () => {
  const current = useCurrentStation(true);
  const next = useNextStation(false);
  return gpsGeometry.threshold(current, next);
};
