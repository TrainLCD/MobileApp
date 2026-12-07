import { useAtomValue } from 'jotai';
import { useMemo } from 'react';
import { APP_THEME } from '~/models/Theme';
import { themeAtom } from '~/store/atoms/theme';
import type { CommonHeaderProps } from '../components/Header.types';
import { parenthesisRegexp } from '../constants';
import { headerStateAtom } from '../store/atoms/navigation';
import {
  displayArrivedAtom,
  heldImuNextStationAtom,
  selectedBoundAtom,
} from '../store/atoms/station';
import tuningState from '../store/atoms/tuning';
import { getNumberingColor } from '../utils/numbering';
import { useBoundText } from './useBoundText';
import { useConnectedLines } from './useConnectedLines';
import { useCurrentLine } from './useCurrentLine';
import { useCurrentStation } from './useCurrentStation';
import { useCurrentTrainType } from './useCurrentTrainType';
import { useDisplayNextStation } from './useDisplayNextStation';
import { useFirstStop } from './useFirstStop';
import { useHeaderLangState } from './useHeaderLangState';
import { useHeaderStateText } from './useHeaderStateText';
import { useHeaderStationText } from './useHeaderStationText';
import { useIsNextLastStop } from './useIsNextLastStop';
import { useNextStation } from './useNextStation';
import { useNumbering } from './useNumbering';

/**
 * Header子コンポーネントに渡す共通データを計算するhook
 * Header.tsxで使用し、各子コンポーネントにpropsとして渡す
 */
export const useHeaderCommonData = (): CommonHeaderProps | null => {
  // Atom values
  const selectedBound = useAtomValue(selectedBoundAtom);
  const arrived = useAtomValue(displayArrivedAtom);
  const headerState = useAtomValue(headerStateAtom);
  const { headerTransitionDelay } = useAtomValue(tuningState);
  const theme = useAtomValue(themeAtom);

  // 駅・路線データ
  const currentStation = useCurrentStation();
  const currentLine = useCurrentLine();
  const routeNextStation = useNextStation();
  const heldNextStation = useAtomValue(heldImuNextStationAtom);
  const nextStation = heldNextStation ?? routeNextStation;
  // まもなく表示時は現在地基準で実際に接近している駅を「次の駅」として見せる
  // 停車駅の照合中も、最後に確定した駅からの次駅を案内する。
  const displayNextStation = useDisplayNextStation() ?? nextStation;

  // その他のhooks
  const trainType = useCurrentTrainType();
  const boundStationNameList = useBoundText(
    theme === APP_THEME.YAMANOTE ||
      theme === APP_THEME.JO ||
      theme === APP_THEME.JL,
    theme === APP_THEME.JR_315
  );
  const isLast = useIsNextLastStop(heldNextStation);
  const firstStop = useFirstStop();
  const connectedLines = useConnectedLines();
  const headerLangState = useHeaderLangState();

  // ナンバリング
  const [currentStationNumber, threeLetterCode] = useNumbering(
    false,
    firstStop,
    nextStation
  );

  // 派生データ
  const boundText = useMemo(
    () => boundStationNameList[headerLangState],
    [boundStationNameList, headerLangState]
  );

  const stationText = useHeaderStationText({
    currentStation,
    nextStation: displayNextStation,
    headerLangState,
    firstStop,
  });

  const { stateText, stateTextRight } = useHeaderStateText({
    isLast,
    headerLangState,
    firstStop,
  });

  const numberingColor = useMemo(
    () =>
      getNumberingColor(
        arrived,
        currentStationNumber,
        nextStation,
        currentLine
      ),
    [arrived, currentStationNumber, currentLine, nextStation]
  );

  const connectionText = useMemo(
    () =>
      connectedLines
        ?.map((l) => l.nameShort?.replace(parenthesisRegexp, ''))
        .slice(0, 2)
        .join('・') ?? '',
    [connectedLines]
  );

  const isJapaneseState = useMemo(
    () => headerLangState === 'JA' || headerLangState === 'KANA',
    [headerLangState]
  );

  // currentStationがない場合はnullを返す（現在のHeader.tsxの挙動に合わせる）
  if (!currentStation) {
    return null;
  }

  return {
    currentStation,
    currentLine,
    nextStation,
    displayNextStation,
    selectedBound,
    arrived,
    headerState,
    headerTransitionDelay,
    headerLangState,
    stationText,
    stateText,
    stateTextRight,
    boundText,
    currentStationNumber,
    threeLetterCode,
    numberingColor,
    trainType,
    isLast,
    firstStop,
    connectedLines: connectedLines ?? [],
    connectionText,
    isJapaneseState,
  };
};
