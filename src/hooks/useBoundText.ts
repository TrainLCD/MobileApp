import { useAtomValue } from 'jotai';
import { useMemo } from 'react';
import type { Station } from '~/@types/graphql';
import { translate } from '~/translation';
import { TOEI_OEDO_LINE_ID } from '../constants';
import {
  TOEI_OEDO_LINE_RYOGOKU_STATION_ID,
  TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_OUTER,
  TOEI_OEDO_LINE_TSUKIJISHIJO_STATION_ID,
} from '../constants/station';
import type { HeaderLangState } from '../models/HeaderTransitionState';
import {
  selectedBoundAtom,
  selectedDirectionAtom,
  stationsAtom,
} from '../store/atoms/station';
import katakanaToHiragana from '../utils/kanaToHiragana';
import { useBounds } from './useBounds';
import { useCurrentLine } from './useCurrentLine';
import { useCurrentStation } from './useCurrentStation';
import { useLoopLine } from './useLoopLine';

export const useBoundText = (
  excludePrefixAndSuffix?: boolean,
  jr315 = false
): Record<HeaderLangState, string> => {
  const selectedBound = useAtomValue(selectedBoundAtom);
  const selectedDirection = useAtomValue(selectedDirectionAtom);
  const stations = useAtomValue(stationsAtom);

  const { isLoopLine } = useLoopLine();
  const { directionalStops } = useBounds(stations);
  const currentLine = useCurrentLine();
  const currentStation = useCurrentStation();

  const boundText = useMemo(() => {
    const kanaName = (station: Station | undefined): string =>
      katakanaToHiragana(station?.nameKatakana) || station?.name || '';
    const kanaDestination = directionalStops.map(kanaName).join('・');

    if (!selectedBound) {
      return {
        JA: 'TrainLCD',
        KANA: 'TrainLCD',
        EN: 'TrainLCD',
        ZH: 'TrainLCD',
        KO: 'TrainLCD',
      };
    }

    if (
      currentStation &&
      currentLine?.id === TOEI_OEDO_LINE_ID &&
      selectedBound.id !== directionalStops[0]?.id
    ) {
      const via = directionalStops[0];
      const viaDestination = () => ({
        JA: translate('destinationVia', {
          locale: 'ja',
          via: String(via?.name),
          destination: String(selectedBound.name),
        }),
        KANA: `${kanaName(via)}けいゆ ${kanaName(selectedBound)} ゆき`,
        EN: translate('destinationVia', {
          locale: 'en',
          via: String(via?.nameRoman),
          destination: String(selectedBound.nameRoman),
        }),
        ZH: `经由${via?.nameChinese} 开往${selectedBound.nameChinese}`,
        KO: `${via?.nameKorean} 경유 ${selectedBound.nameKorean} 행`,
      });
      if (
        selectedDirection === 'INBOUND' &&
        (currentStation.id ?? 0) >= TOEI_OEDO_LINE_RYOGOKU_STATION_ID &&
        !excludePrefixAndSuffix
      ) {
        return viaDestination();
      }
      if (
        selectedDirection === 'OUTBOUND' &&
        (currentStation.id ?? 0) <= TOEI_OEDO_LINE_TSUKIJISHIJO_STATION_ID &&
        !excludePrefixAndSuffix
      ) {
        return viaDestination();
      }

      if (
        selectedBound.id !== TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_OUTER &&
        !excludePrefixAndSuffix
      ) {
        return viaDestination();
      }
    }

    const joined = (locale: 'ja' | 'en') =>
      directionalStops
        .map((s) => (locale === 'ja' ? s.name : s.nameRoman))
        .join(translate('cardBoundSeparator', { locale }));
    if (excludePrefixAndSuffix) {
      return {
        JA: joined('ja'),
        KANA: kanaDestination,
        EN: joined('en'),
        ZH: directionalStops.map((s: Station) => s.nameChinese).join('・'),
        KO: directionalStops.map((s: Station) => s.nameKorean).join('・'),
      };
    }

    return {
      JA: translate(isLoopLine ? 'rideLoopBound' : 'rideBound', {
        locale: 'ja',
        names: joined('ja'),
      }),
      KANA: `${kanaDestination} ${isLoopLine ? 'ほうめん' : 'ゆき'}`,
      EN: translate(isLoopLine ? 'rideLoopBound' : 'rideBound', {
        locale: 'en',
        names: joined('en'),
      }),
      ZH: `开往 ${directionalStops.map((s: Station) => s.nameChinese).join('・')}`,
      KO: `${directionalStops.map((s: Station) => s.nameKorean).join('・')} 행`,
    };
  }, [
    currentStation,
    directionalStops,
    excludePrefixAndSuffix,
    isLoopLine,
    selectedBound,
    selectedDirection,
    currentLine?.id,
  ]);

  // 315系風だけ漢字の「行」と、読みデータによるひらがなの「ゆき」を使う。
  return {
    ...boundText,
    JA:
      jr315 && !excludePrefixAndSuffix
        ? boundText.JA.replace(/ ?ゆき$/, ' 行')
        : boundText.JA,
    KANA: jr315 ? boundText.KANA : boundText.JA,
  };
};
