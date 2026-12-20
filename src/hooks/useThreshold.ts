import getDistance from 'geolib/es/getPreciseDistance';
import { useEffect, useMemo } from 'react';
import { gpsComparison } from '~/lib/gpsRust';
import {
  APPROACHING_MAX_THRESHOLD,
  APPROACHING_MIN_THRESHOLD,
  ARRIVED_MAX_THRESHOLD,
  ARRIVED_MIN_THRESHOLD,
} from '../constants';
import { useCurrentStation } from './useCurrentStation';
import { useNextStation } from './useNextStation';

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export const useThreshold = () => {
  const currentStation = useCurrentStation(true);
  const nextStation = useNextStation(false);

  const betweenDistance = useMemo(() => {
    if (
      !currentStation ||
      !nextStation ||
      currentStation.latitude == null ||
      currentStation.longitude == null ||
      nextStation.latitude == null ||
      nextStation.longitude == null
    ) {
      return null;
    }
    return getDistance(
      {
        latitude: currentStation.latitude as number,
        longitude: currentStation.longitude as number,
      },
      {
        latitude: nextStation.latitude as number,
        longitude: nextStation.longitude as number,
      }
    );
  }, [currentStation, nextStation]);

  const approachingThreshold = useMemo(() => {
    if (!betweenDistance) {
      return APPROACHING_MAX_THRESHOLD;
    }

    return clamp(
      betweenDistance / 2,
      APPROACHING_MIN_THRESHOLD,
      APPROACHING_MAX_THRESHOLD
    );
  }, [betweenDistance]);

  const arrivedThreshold = useMemo(() => {
    if (!betweenDistance) {
      return ARRIVED_MAX_THRESHOLD;
    }

    return clamp(
      betweenDistance / 4,
      ARRIVED_MIN_THRESHOLD,
      ARRIVED_MAX_THRESHOLD
    );
  }, [betweenDistance]);

  useEffect(() => {
    if (__DEV__)
      gpsComparison()?.threshold(
        currentStation,
        nextStation,
        arrivedThreshold,
        approachingThreshold
      );
  }, [currentStation, nextStation, arrivedThreshold, approachingThreshold]);
  return { approachingThreshold, arrivedThreshold };
};
