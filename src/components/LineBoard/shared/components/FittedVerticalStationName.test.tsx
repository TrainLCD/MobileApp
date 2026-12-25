import { fireEvent, render } from '@testing-library/react-native';
import { Text, View } from 'react-native';
import {
  FittedVerticalStationName,
  LineBoardFrame,
} from './FittedVerticalStationName';

afterEach(() => {
  View.prototype.measureLayout.mockReset();
  jest.clearAllMocks();
});

it('ヘッダーにはみ出す分だけ駅名を縦に縮め、再配置で収まれば元に戻す', () => {
  let top = -20;
  const measure = jest.mocked(View.prototype.measureLayout);
  measure.mockImplementation(
    (
      _frame: unknown,
      done: (x: number, y: number, width: number, height: number) => void
    ) => done(0, top, 30, 80)
  );
  const { root, getByText } = render(
    <LineBoardFrame>
      <FittedVerticalStationName>
        <Text>東</Text>
        <Text>京</Text>
      </FittedVerticalStationName>
    </LineBoardFrame>
  );
  const column = getByText('東').parent?.parent;
  fireEvent(root, 'layout');
  expect(column).toHaveStyle({
    transformOrigin: 'center bottom',
    transform: [{ scaleY: 0.75 }],
  });
  expect(getByText('京').parent?.parent).toBe(column);
  top = 0;
  fireEvent(root, 'layout');
  expect(column?.props.style).toBeUndefined();
  top = 10;
  fireEvent(root, 'layout');
  expect(column?.props.style).toBeUndefined();
});
