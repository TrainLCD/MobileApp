import { renderHook, waitFor } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';
import VersionCheck from 'react-native-version-check';
import { APP_STORE_URL, GOOGLE_PLAY_URL } from '~/constants';
import {
  completePresentedDialogDismissal,
  dismissPresentedDialog,
  getDialogPresentationSnapshot,
  resetDialogPresentationForTests,
} from '~/utils/dialogPresentation';
import { useCheckStoreVersion } from './useCheckStoreVersion';

jest.mock('react-native-version-check', () => ({ needUpdate: jest.fn() }));
jest.mock('~/translation', () => ({ translate: (key: string) => key }));

const runtime = globalThis as unknown as { __DEV__: boolean };
const originalDev = runtime.__DEV__;

afterEach(() => {
  runtime.__DEV__ = originalDev;
  resetDialogPresentationForTests();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('更新案内を閉じた後にストアを開けない場合はエラーを表示する', async () => {
  runtime.__DEV__ = false;
  jest.mocked(VersionCheck.needUpdate).mockResolvedValueOnce({
    isNeeded: true,
    currentVersion: '1.0.0',
    latestVersion: '1.1.0',
    storeUrl: 'https://example.org/store',
  });
  const open = jest
    .spyOn(Linking, 'openURL')
    .mockRejectedValueOnce(new Error('failure'));
  renderHook(useCheckStoreVersion);
  await waitFor(() =>
    expect(getDialogPresentationSnapshot().request?.message).toBe(
      'newVersionAvailableText'
    )
  );
  expect(open).not.toHaveBeenCalled();
  dismissPresentedDialog(1);
  completePresentedDialogDismissal();
  expect(open).toHaveBeenCalledWith(
    Platform.OS === 'android' ? GOOGLE_PLAY_URL : APP_STORE_URL
  );
  await waitFor(() =>
    expect(getDialogPresentationSnapshot()).toMatchObject({
      visible: true,
      request: { title: 'errorTitle', message: 'failedToOpenLink' },
    })
  );
});
