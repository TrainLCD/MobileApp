import { requireOptionalNativeModule } from 'expo';
import type * as Location from 'expo-location';
import { reportLocationSampleTime } from '~/store/atoms/locationSampleTime';
import { handleTrackingLocation } from './handleTrackingLocation';
import { beginLocationDelivery } from './locationDeliveryDiagnostics';

/** Preserve the task's last-item-only policy and account for the other samples. */
export const handleLocationTaskBatch = (
  locations: Location.LocationObject[]
) => {
  const latest = locations[locations.length - 1];
  for (const location of locations.slice(0, -1)) {
    reportLocationSampleTime(location.timestamp);
    beginLocationDelivery(location, 'task')('not-selected');
  }
  if (!latest || handleTrackingLocation(latest, 'task') !== 'accepted') return;
  const token = (
    latest as Location.LocationObject & {
      trainLCDDiagnostic?: { movingFixToken?: string };
    }
  ).trainLCDDiagnostic?.movingFixToken;
  if (typeof token !== 'string') return;
  return requireOptionalNativeModule<{
    acceptTrainLCDMovingFix?: (token: string) => Promise<void>;
  }>('ExpoLocation')?.acceptTrainLCDMovingFix?.(token);
};
