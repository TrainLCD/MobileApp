import type { LocationObject } from 'expo-location';

export type AppLocation = LocationObject & {
  locationTimestampMs?: number;
  // 同じタスクで、これより前の未処理の測位を選外にした。
  skippedFix?: boolean;
};

// iOS can supply fractional milliseconds. Keep the sample's own clock when
// the location is cached or delivered in a background batch.
export const tagOsLocation = (location: LocationObject): AppLocation => {
  if (!Number.isFinite(location.timestamp)) return location;
  const ms = Math.trunc(location.timestamp);
  return Number.isSafeInteger(ms) && ms > 0
    ? Object.assign(location, { locationTimestampMs: ms })
    : location;
};
