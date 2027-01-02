import { Linking } from 'react-native';
import { translate } from '~/translation';
import { showDialog } from './dialogPresentation';

export const openExternalLink = async (url: string): Promise<void> => {
  try {
    await Linking.openURL(url);
  } catch {
    showDialog(translate('errorTitle'), translate('failedToOpenLink'));
  }
};
