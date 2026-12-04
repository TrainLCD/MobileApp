import { getContrast } from 'polished';

// 路線カードは白文字で揃え、白との区別がつきにくい淡色だけ濃色に切り替えます。
const MIN_WHITE_CONTRAST = 1.2;

export const getRouteCardTextColor = (backgroundColor: string): string => {
  try {
    return getContrast(backgroundColor, '#fff') < MIN_WHITE_CONTRAST
      ? '#333'
      : '#fff';
  } catch {
    return '#fff';
  }
};
