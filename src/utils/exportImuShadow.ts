import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import Share from 'react-native-share';
import {
  getLastImuShadowRecording,
  type Recording,
  serializeImuShadowRecording,
  waitForFinalBatteryObservation,
} from '~/lib/imuShadowRecording';

const lastExport = new WeakMap<Recording, string>();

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
  if (lastExport.get(recording) !== digest || !file.exists) {
    // The OS may have purged a previously successful export before this retry.
    lastExport.delete(recording);
    file.writeSync(json);
    lastExport.set(recording, digest);
  }
  await Share.open({
    url: file.uri,
    type: 'application/json',
    failOnCancel: false,
  });
};
