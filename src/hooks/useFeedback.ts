import * as Application from 'expo-application';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as Localization from 'expo-localization';
import { useAtomValue, useStore } from 'jotai';
import { useCallback } from 'react';
import { Platform } from 'react-native';
import { isClip } from 'react-native-app-clip';
import { getRemoteTTSOverride } from '~/lib/remoteTTSOverride';
import { rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import { imuShadowEnabledAtom } from '~/store/atoms/imuShadow';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  rideGuidancePreferenceAtom,
  supportsRideGuidanceSelection,
} from '~/store/atoms/rideGuidance';
import { servicePatternDetectionEnabledAtom } from '~/store/atoms/servicePatternMismatch';
import { consoleLogOptInAtom } from '~/store/atoms/telemetry';
import tuningState from '~/store/atoms/tuning';
import { getSessionToken } from '../lib/session';
import { workerUrl } from '../lib/workerApi';
import type { Report, ReportType } from '../models/Report';
import type { AppUser } from '../store/atoms/auth';
import { isJapanese, translate } from '../translation';
import { isDevApp } from '../utils/isDevApp';

const {
  brand,
  manufacturer,
  modelName,
  modelId,
  designName,
  productName,
  deviceYearClass,
  totalMemory,
  supportedCpuArchitectures,
  osName,
  osVersion,
  osBuildId,
  osInternalBuildId,
  osBuildFingerprint,
  platformApiLevel,
} = Device;

export const useFeedback = (
  user: AppUser | null
): {
  sendReport: ({
    reportType,
    description,
    screenShotBase64,
    stacktrace,
    sentryEventId,
  }: {
    reportType: ReportType;
    description: string;
    screenShotBase64?: string;
    stacktrace?: string;
    sentryEventId?: string;
  }) => Promise<void>;
} => {
  const store = useStore();
  const autoModeEnabled = useAtomValue(autoModeEnabledAtom);

  const sendReport = useCallback(
    async ({
      reportType,
      description,
      screenShotBase64,
      stacktrace,
      sentryEventId,
    }: {
      reportType: ReportType;
      description: string;
      screenShotBase64?: string;
      stacktrace?: string;
      sentryEventId?: string;
    }) => {
      // 本文が空白のみのフィードバックは送信しない。文字数の下限は設けず、
      // クラッシュレポートのように本文が短くなる経路も取りこぼさない。
      if (!description.trim().length || !user) {
        return;
      }

      try {
        const API_URL = workerUrl('/postFeedback');

        const [locale] = Localization.getLocales();

        const feedbackId = Crypto.randomUUID();

        const idToken = await getSessionToken();
        if (!idToken) {
          throw new Error('セッショントークンの取得に失敗しました');
        }

        let imageUrl: string | null = null;
        if (screenShotBase64) {
          // 画像アップロードは補助機能。失敗してもフィードバック本体送信は継続する
          try {
            const uploadRes = await fetch(workerUrl('/feedback/upload-image'), {
              method: 'POST',
              headers: {
                'content-type': 'application/json; charset=UTF-8',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({
                data: { feedbackId, imageBase64: screenShotBase64 },
              }),
            });
            if (uploadRes.ok) {
              const uploadJson = (await uploadRes.json()) as {
                result?: { imageUrl?: string };
              };
              imageUrl = uploadJson?.result?.imageUrl ?? null;
            } else {
              console.warn(
                `[useFeedback] image upload failed: ${uploadRes.status}`
              );
            }
          } catch (e) {
            console.warn('[useFeedback] image upload error', e);
          }
        }

        let reportDescription = description.trim();
        if (reportType === 'feedback') {
          const tuning = store.get(tuningState);
          const toggle = (name: string, value: boolean) =>
            `${name}: ${value ? 'ON' : 'OFF'}`;
          const settings = [
            toggle(
              translate('untouchableModeTitle'),
              tuning.untouchableModeEnabled
            ),
            toggle(
              translate('servicePatternDetectionTitle'),
              store.get(servicePatternDetectionEnabledAtom)
            ),
          ];
          if (
            !isClip() &&
            (Platform.OS === 'ios' || Platform.OS === 'android')
          ) {
            settings.push(
              toggle(
                translate('trainMotionDetectionTitle'),
                store.get(imuShadowEnabledAtom)
              )
            );
          }
          if (supportsRideGuidanceSelection()) {
            settings.push(
              `${translate('rideGuidanceTitle')}: ${store.get(rideGuidancePreferenceAtom)} (${store.get(rideGuidanceAtom).mode})`
            );
          }
          settings.push(
            `${translate('remoteTTSOverrideTitle')}: ${getRemoteTTSOverride()}`
          );
          if (isDevApp) {
            settings.push(
              toggle(translate('optInTelemetryTitle'), tuning.telemetryEnabled),
              toggle(
                translate('consoleLogTelemetryTitle'),
                store.get(consoleLogOptInAtom)
              )
            );
          }
          reportDescription += `\n\n${translate('experimentalSettings')}\n${settings.join('\n')}`;
        }

        const report: Report = {
          id: feedbackId,
          reportType,
          description: reportDescription,
          stacktrace: stacktrace ?? '',
          resolved: false,
          reporterUid: user.uid,
          language: isJapanese ? 'ja-JP' : 'en-US',
          appVersion: `${Application.nativeApplicationVersion}(${Application.nativeBuildVersion})`,
          autoModeEnabled,
          deviceInfo: Device.isDevice
            ? {
                brand,
                manufacturer,
                modelName,
                modelId,
                designName,
                productName,
                deviceYearClass,
                totalMemory,
                supportedCpuArchitectures,
                osName,
                osVersion,
                osBuildId,
                osInternalBuildId,
                osBuildFingerprint,
                platformApiLevel,
                locale: locale.languageTag,
              }
            : null,
          imageUrl,
          appEdition: isDevApp ? 'canary' : 'production',
          appClip: isClip(),
          createdAt: Date.now(),
          updatedAt: Date.now(),
          sentryEventId,
        };

        const res = await fetch(API_URL, {
          headers: {
            'content-type': 'application/json; charset=UTF-8',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ data: { report } }),
          method: 'POST',
        });

        if (!res.ok) {
          throw new Error(`フィードバックの送信に失敗しました: ${res.status}`);
        }
      } catch (err) {
        throw new Error(`フィードバックの送信に失敗しました: ${err}`);
      }
    },
    [user, autoModeEnabled, store]
  );

  return { sendReport };
};
