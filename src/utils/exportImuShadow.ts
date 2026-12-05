import { File, Paths } from 'expo-file-system';
import Share from 'react-native-share';
import {
  getLastImuShadowRecording,
  type Recording,
  serializeImuShadowRecording,
  waitForFinalBatteryObservation,
} from '~/lib/imuShadowRecording';

const exportedFiles = new WeakMap<Recording, File>();

/** Export only from an explicit button press. Never send a recording to telemetry. */
export const exportImuShadow = async (): Promise<void> => {
  const recording = getLastImuShadowRecording();
  if (!recording) {
    return;
  }
  await waitForFinalBatteryObservation(recording);
  let file = exportedFiles.get(recording);
  if (!file?.exists) {
    file = new File(
      Paths.cache,
      `imu-shadow-${recording.startedAtMs}-${Date.now()}.json`
    );
    file.writeSync(serializeImuShadowRecording(recording));
    if (recording.endedAtMs !== null) exportedFiles.set(recording, file);
  }
  await Share.open({
    url: file.uri,
    type: 'application/json',
    failOnCancel: false,
  });
};
