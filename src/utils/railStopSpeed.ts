import type { LocationObject } from 'expo-location';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';

// 停車駅での停止を認める速度。運行パターンの停車観測とも共有する。
export const MAX_STOP_SPEED_MPS = 1.5;

export const freshRailSpeed = (
  fix: LocationObject | null | undefined,
  now: number
) => {
  const speed = fix?.coords?.speed;
  if (
    !fix ||
    speed == null ||
    !Number.isFinite(speed) ||
    speed < 0 ||
    !Number.isFinite(fix.timestamp) ||
    now < fix.timestamp ||
    now - fix.timestamp > LOCATION_TIME_INTERVAL
  )
    return null;
  return speed;
};
