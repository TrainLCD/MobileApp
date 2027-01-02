import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { STATUS_URL } from '~/constants';
import { showDialog } from '~/utils/dialogPresentation';
import ErrorScreen from './ErrorScreen';
import FatalErrorScreen from './FatalErrorScreen';

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ dispatch: jest.fn() }),
}));
jest.mock('expo-splash-screen', () => ({
  hideAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('~/translation', () => ({ translate: (key: string) => key }));
jest.mock('~/utils/dialogPresentation', () => ({ showDialog: jest.fn() }));

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each([
  ['ErrorScreen', ErrorScreen],
  ['FatalErrorScreen', FatalErrorScreen],
] as const)(
  '%s で障害情報を開けない場合はエラーを表示する',
  async (_, Screen) => {
    const open = jest
      .spyOn(Linking, 'openURL')
      .mockRejectedValueOnce(new Error('failure'));
    const screen = render(<Screen title="エラー" text="本文" showStatus />);
    fireEvent.press(screen.getByText('openStatusText'));
    expect(open).toHaveBeenCalledWith(STATUS_URL);
    await waitFor(() =>
      expect(showDialog).toHaveBeenCalledWith('errorTitle', 'failedToOpenLink')
    );
  }
);
