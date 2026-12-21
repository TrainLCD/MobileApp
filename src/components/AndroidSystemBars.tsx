import { NavigationBar } from 'expo-navigation-bar';
import { Platform, StatusBar } from 'react-native';

export default function AndroidSystemBars() {
  // iOS はルートのネイティブスタックでステータスバーを制御する。
  if (Platform.OS !== 'android') return null;

  return (
    <>
      <StatusBar hidden barStyle="auto" />
      <NavigationBar hidden style="auto" />
    </>
  );
}
