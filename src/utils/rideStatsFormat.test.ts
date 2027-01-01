import i18n from 'i18n-js';
import { setI18nConfig, translate } from '~/translation';
import { getRidePeriodRange } from './rideStats';
import { formatRange } from './rideStatsFormat';

describe('formatRange', () => {
  beforeEach(() => {
    setI18nConfig();
  });
  afterEach(() => {
    translate.cache.clear?.();
    jest.clearAllMocks();
  });

  it.each([
    ['2027-01-14', '2027年1月11日〜17日', '1/11 – 1/17, 2027'],
    ['2026-09-30', '2026年9月28日〜10月4日', '9/28 – 10/4, 2026'],
    ['2027-01-01', '2026/12/28〜2027/1/3', '12/28/2026 – 1/3/2027'],
  ])('%s を含む週の月曜日と日曜日を年付きで表示する', (date, ja, en) => {
    const range = getRidePeriodRange('week', new Date(date));
    i18n.locale = 'ja';
    expect(formatRange('week', range)).toBe(ja);
    translate.cache.clear?.();
    i18n.locale = 'en';
    expect(formatRange('week', range)).toBe(en);
  });
});
