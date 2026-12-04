import { useAtomValue } from 'jotai';
import { useCallback, useMemo } from 'react';
import type { Station } from '~/@types/graphql';
import type { HeaderLangState } from '../models/HeaderTransitionState';
import type { PreferredLanguage } from '../models/PreferredLanguage';
import { headerStateAtom } from '../store/atoms/navigation';
import { selectedDirectionAtom } from '../store/atoms/station';
import { isJapanese, translate } from '../translation';
import { useLoopLine } from './useLoopLine';

export const useLoopLineBound = (
  reflectHeaderLanguage = true,
  preferredLanguage?: PreferredLanguage
): {
  boundFor: string;
  boundForKatakana: string;
  stations: Station[];
} | null => {
  const headerState = useAtomValue(headerStateAtom);
  const selectedDirection = useAtomValue(selectedDirectionAtom);

  const {
    isLoopLine,
    outboundStationsForLoopLine,
    inboundStationsForLoopLine,
  } = useLoopLine();

  const headerLangState = headerState.split('_')[1] as HeaderLangState;
  const fixedHeaderLangState: PreferredLanguage = isJapanese ? 'JA' : 'EN';

  const getBoundFor = useCallback(
    (boundStations: Station[]) => {
      if (reflectHeaderLanguage) {
        switch (headerLangState) {
          case 'EN':
            return `${boundStations.map((s) => s.nameRoman).join(' & ')}`;
          case 'ZH':
            return `${boundStations.map((s) => s.nameChinese).join('・')}`;
          case 'KO':
            return `${boundStations.map((s) => s.nameKorean).join('・')}`;
          default:
            return `${boundStations.map((s) => s.name).join('・')}`;
        }
      }

      const overrideLanguage = preferredLanguage ?? fixedHeaderLangState;

      const locale = overrideLanguage === 'EN' ? 'en' : 'ja';
      const names = boundStations
        .map((s) => (locale === 'en' ? s.nameRoman : s.name))
        .join(translate('cardBoundSeparator', { locale }));
      return translate('directionNames', { locale, names });
    },
    [
      fixedHeaderLangState,
      headerLangState,
      preferredLanguage,
      reflectHeaderLanguage,
    ]
  );
  const getBoundForKatakana = useCallback((boundStations: Station[]) => {
    return `${boundStations.map((s) => s.nameKatakana).join('・')}ホウメン`;
  }, []);

  const bounds = useMemo(() => {
    switch (selectedDirection) {
      case 'INBOUND': {
        return {
          stations: inboundStationsForLoopLine,
          boundForKatakana: getBoundForKatakana(inboundStationsForLoopLine),
          boundFor: getBoundFor(inboundStationsForLoopLine),
        };
      }
      case 'OUTBOUND': {
        return {
          stations: outboundStationsForLoopLine,
          boundForKatakana: getBoundForKatakana(outboundStationsForLoopLine),
          boundFor: getBoundFor(outboundStationsForLoopLine),
        };
      }
      default:
        return null;
    }
  }, [
    getBoundFor,
    getBoundForKatakana,
    inboundStationsForLoopLine,
    outboundStationsForLoopLine,
    selectedDirection,
  ]);

  if (!isLoopLine) {
    return {
      stations: [],
      boundForKatakana: '',
      boundFor: '',
    };
  }

  return bounds;
};
