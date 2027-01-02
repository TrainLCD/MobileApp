import { requireOptionalNativeModule } from 'expo';
import type * as Location from 'expo-location';
import { Platform } from 'react-native';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import { getMaxPermitAccuracy } from '~/lib/remoteConfig';
import { reportLocationSampleTime } from '~/store/atoms/locationSampleTime';
import {
  handleTrackingLocation,
  isNewTrackingLocation,
} from './handleTrackingLocation';
import { beginLocationDelivery } from './locationDeliveryDiagnostics';
import type { AppLocation } from './osLocation';

// Android では配列順より測位時刻を優先する。精度で棄却される点を共通入口へ
// 渡すと、その時刻まで処理済みになるため、代替点は時刻を進める前に選ぶ。
// iOS はネイティブの先行配信と通常バッチの末尾を使い分ける。
function selectIndex(locations: Location.LocationObject[]) {
  let latest = locations.length - 1;
  if (Platform.OS !== 'android' || latest < 1) return latest;
  const now = Date.now();
  const limit = getMaxPermitAccuracy();
  let candidate = -1;
  for (const [i, { timestamp, coords }] of locations.entries()) {
    if (!Number.isFinite(timestamp)) continue;
    const newest = locations[latest].timestamp;
    if (!Number.isFinite(newest) || timestamp >= newest) latest = i;
    if (
      now >= timestamp &&
      now - timestamp <= LOCATION_TIME_INTERVAL &&
      (coords.accuracy == null || coords.accuracy <= limit) &&
      (candidate < 0 || timestamp >= locations[candidate].timestamp)
    )
      candidate = i;
  }
  // 鮮度の条件は代替点だけに適用する。端末時計とのずれで最新点を捨てない。
  const accuracy = locations[latest].coords.accuracy;
  if (
    accuracy != null &&
    accuracy > limit &&
    candidate >= 0 &&
    isNewTrackingLocation(locations[candidate].timestamp)
  )
    return candidate;
  return latest;
}

export const handleLocationTaskBatch = (
  locations: Location.LocationObject[]
) => {
  const selected = selectIndex(locations);
  if (selected < 0) return;
  let sample: AppLocation = locations[selected];
  // 直前の測位が watch で処理済みなら、同じ点の再配信を欠測扱いしない。
  if (locations.length > 1) {
    let skipped = 0;
    for (const { timestamp } of locations) {
      if (timestamp < sample.timestamp && timestamp > skipped)
        skipped = timestamp;
    }
    if (skipped && isNewTrackingLocation(skipped))
      sample = { ...sample, skippedFix: true };
  }
  let accepted = false;
  for (const [i, location] of locations.entries()) {
    if (i === selected) {
      accepted = handleTrackingLocation(sample, 'task') === 'accepted';
    } else {
      reportLocationSampleTime(location.timestamp);
      beginLocationDelivery(location, 'task')('not-selected');
    }
  }
  if (!accepted) return;
  const token = (
    sample as Location.LocationObject & {
      trainLCDDiagnostic?: { movingFixToken?: string };
    }
  ).trainLCDDiagnostic?.movingFixToken;
  if (typeof token !== 'string') return;
  return requireOptionalNativeModule<{
    acceptTrainLCDMovingFix?: (token: string) => Promise<void>;
  }>('ExpoLocation')?.acceptTrainLCDMovingFix?.(token);
};
