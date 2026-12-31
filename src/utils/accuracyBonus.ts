import { ARRIVED_MIN_THRESHOLD } from '~/constants/threshold';

// GPS精度に応じた閾値補正の上限(m)。公開しない: 値そのものは
// accuracyBonus.test.ts がリテラルで固定しており、外から突き合わせる用途は無い。
// 公開して突き合わせに使うと、値を変えてもテストが通るトートロジーになる。
const MAX_ACCURACY_BONUS = 150;

/**
 * GPS精度に応じて到着圏・接近圏へ加える補正(m)を返す。
 * 精度が悪い場合は判定圏を広げることで検知漏れを減らす。
 */
export const getAccuracyBonus = (
  accuracy: number | null | undefined
): number => {
  if (accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0) {
    return 0;
  }
  return Math.min(accuracy * 0.5, MAX_ACCURACY_BONUS);
};

// この速度では駅の外側の到着圏を走行中に横切ることがある。
const FAST_RAIL_SPEED_MPS = 9;

export const isPreciseRailFix = (accuracy: number | null | undefined) =>
  accuracy != null && accuracy > 0 && accuracy < ARRIVED_MIN_THRESHOLD;

export const isFastRailFix = (
  accuracy: number | null | undefined,
  speed: number | null | undefined
) =>
  speed != null &&
  Number.isFinite(speed) &&
  speed >= FAST_RAIL_SPEED_MPS &&
  isPreciseRailFix(accuracy);

/** センサーで発車を確認した次の停車駅では、測定速度も到着圏の判定に使う。 */
export const getEffectiveArrivalThreshold = (
  threshold: number,
  accuracy: number | null | undefined,
  measuredSpeedToImuTarget: number | null | undefined
): number => {
  const radius = isFastRailFix(accuracy, measuredSpeedToImuTarget)
    ? Math.min(threshold, ARRIVED_MIN_THRESHOLD)
    : threshold;
  return radius + getAccuracyBonus(accuracy);
};
