import { render } from '@testing-library/react-native';
import { NavigationBar } from 'expo-navigation-bar';
import { Platform, StatusBar } from 'react-native';
import AndroidSystemBars from './AndroidSystemBars';

jest.mock('expo-navigation-bar', () => ({
  NavigationBar: jest.fn(() => null),
}));

const originalOS = Platform.OS;

afterEach(() => {
  Platform.OS = originalOS;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('Android では両方のバーを非表示にし、配色を自動にする', () => {
  Platform.OS = 'android';
  const push = jest.spyOn(StatusBar, 'pushStackEntry');
  render(<AndroidSystemBars />);
  expect(push).toHaveBeenCalledWith(
    expect.objectContaining({ hidden: true, barStyle: 'auto' })
  );
  expect(jest.mocked(NavigationBar).mock.calls[0][0]).toEqual({
    hidden: true,
    style: 'auto',
  });
});

it.each(['ios', 'web'] as const)('%s では表示を上書きしない', (os) => {
  Platform.OS = os;
  const push = jest.spyOn(StatusBar, 'pushStackEntry');
  render(<AndroidSystemBars />);
  expect(push).not.toHaveBeenCalled();
  expect(NavigationBar).not.toHaveBeenCalled();
});
