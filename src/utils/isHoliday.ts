import holiday_jp from '@holiday-jp/holiday_jp';
import dayjs from 'dayjs';
import memoize from 'lodash/memoize';

const formatDate = (date: Date) =>
  [date.getFullYear(), date.getMonth(), date.getDate()].join('-');

// Day-based route caches can reuse results for all fixes on the same local date.
export const localDayStart = (timestamp = Date.now()) =>
  new Date(timestamp).setHours(0, 0, 0, 0);

export const getIsHoliday = memoize((date: Date): boolean => {
  const now = dayjs(date);

  const isNationalHoliday = holiday_jp.isHoliday(date);
  const isWeekend = now.day() === 0 || now.day() === 6;

  return isWeekend || isNationalHoliday;
}, formatDate);
