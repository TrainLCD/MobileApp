import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import Share from 'react-native-share';
import {
  getLastImuShadowRecording,
  serializeImuShadowRecording,
  waitForFinalBatteryObservation,
} from '~/lib/imuShadowRecording';

/** Export only from an explicit button press. Never send a recording to telemetry. */
export const exportImuShadow = async (): Promise<void> => {
  const recording = getLastImuShadowRecording();
  if (!recording) {
    return;
  }
  await waitForFinalBatteryObservation(recording);
  // Handoff observations can still arrive after foreground recording ends.
  const json = serializeImuShadowRecording(recording);
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, json);
  const file = new File(Paths.cache, `imu-shadow-${digest}.json`);
  if (!file.exists) file.writeSync(json);
  await Share.open({
    url: file.uri,
    type: 'application/json',
    failOnCancel: false,
  });
};
