import { Linking } from 'react-native';
import { translate } from '~/translation';
import { showDialog } from './dialogPresentation';

// Web での遷移方法が異なるため、expo-linking を使う画面ではそのまま渡す。
export const openExternalLink = async (
  url: string,
  linking: { openURL(url: string): Promise<unknown> } = Linking
): Promise<void> => {
  try {
    await linking.openURL(url);
  } catch {
    showDialog(translate('errorTitle'), translate('failedToOpenLink'));
  }
};
