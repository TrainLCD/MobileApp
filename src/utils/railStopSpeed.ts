import type { LocationObject } from 'expo-location';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';

// 運行パターンの停車観測と共有する。中間の速度だけでは停止も走行も確定しない。
export const MAX_STOP_SPEED_MPS = 1.5;
export const MIN_RAIL_MOVING_SPEED_MPS = 5;

export const railSpeedValidUntil = (fix: LocationObject) =>
  fix.timestamp + LOCATION_TIME_INTERVAL;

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
    now > railSpeedValidUntil(fix)
  )
    return null;
  return speed;
};
