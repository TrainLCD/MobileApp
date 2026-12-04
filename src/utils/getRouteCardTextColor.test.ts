import { getRouteCardTextColor } from './getRouteCardTextColor';

it.each([
  ['山手線', '#7FC241', '#fff'],
  ['埼京線', '#00B48D', '#fff'],
  ['湘南新宿ライン', '#F68B1E', '#fff'],
  ['銀座線', '#F39700', '#fff'],
  ['井の頭線', '#000088', '#fff'],
  ['淡い黄色', '#FFF8C0', '#333'],
  ['以前は濃色になった灰色', '#D4D4D4', '#fff'],
  ['境界と同じ比率', '#EAEAEA', '#fff'],
  ['境界の明るい側', '#EBEBEB', '#333'],
  ['白背景', '#fff', '#333'],
  ['無効な色', 'invalid', '#fff'],
])('%sの路線カードに合う文字色を選ぶ', (_name, background, expected) => {
  expect(getRouteCardTextColor(background)).toBe(expected);
});
