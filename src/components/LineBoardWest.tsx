import { useAtomValue } from 'jotai';
import React, { useCallback, useMemo } from 'react';
import { Platform, type StyleProp, type TextStyle, View } from 'react-native';
import type { Line, Station, StationNumber } from '~/@types/graphql';
import {
  useCurrentLine,
  useCurrentStation,
  useDisplayCurrentStation,
  useHasPassStationInRegion,
  useIsPassing,
  useLandscapeWindowDimensions,
  useNextStation,
  usePreviousStation,
  useStationNumberIndexFunc,
  useTransferLinesFromStation,
} from '~/hooks';
import { APP_THEME } from '~/models/Theme';
import { selectedLineAtom } from '~/store/atoms/line';
import { leftStationsAtom } from '~/store/atoms/navigation';
import {
  displayApproachingAtom,
  displayArrivedAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { isEnAtom } from '~/store/selectors/isEn';
import getStationNameR from '~/utils/getStationNameR';
import getIsPass from '~/utils/isPass';
import isTablet from '~/utils/isTablet';
import { ChevronJRWest } from './ChevronJRWest';
import { FittedVerticalStationName } from './LineBoard/shared/components/FittedVerticalStationName';
import { useIncludesLongStationName } from './LineBoard/shared/hooks/useBarStyles';
import {
  BAR_BOTTOM_WEST,
  commonLineBoardStyles,
} from './LineBoard/shared/styles/commonStyles';
import {
  LineBoardCurrentStationContext,
  useLineBoardCurrentStation,
} from './LineBoardCurrentStation';
import PadLineMarks from './PadLineMarks';
import Typography from './Typography';

interface Props {
  stations: Station[];
  lineColors: (string | null | undefined)[];
  // 先頭の駅に着いた区間の路線の色。接続駅に着いた後に先頭のドットより手前を塗る
  arrivingLineColor?: string | null;
}

const useBarWidth = () => {
  const dim = useLandscapeWindowDimensions();
  return useMemo(
    () => (isTablet ? (dim.width - 72) / 8 : (dim.width - 48) / 8),
    [dim.width]
  );
};

const styles = commonLineBoardStyles;

// 駅のドットの中心の x 座標(ルートの左端から)。駅名の枠は画面幅の 1/9 で、
// stationNameWrapper の左余白のあとに並ぶ(タブレットは space-between で両端に揃う)。
// ドット(lineDotWest)は枠の左端に置かれる
const getDotCenters = (windowWidth: number, count: number): number[] => {
  const cellWidth = windowWidth / 9;
  const marginLeft = styles.stationNameWrapper.marginLeft;
  const gap =
    isTablet && count > 1
      ? (windowWidth - marginLeft - cellWidth * count) / (count - 1)
      : 0;
  return Array.from(
    { length: count },
    (_, i) => marginLeft + (cellWidth + gap) * i + styles.lineDotWest.width / 2
  );
};

interface StationNameProps {
  station: Station;
  en?: boolean;
  horizontal?: boolean;
  passed?: boolean;
  hasNumbering?: boolean;
}

const StationName: React.FC<StationNameProps> = ({
  station,
  en,
  horizontal,
  passed,
  hasNumbering,
}: StationNameProps) => {
  const stationNameR = useMemo(() => getStationNameR(station), [station]);

  const stationNameEnExtraStyle = useMemo((): StyleProp<TextStyle> => {
    if (!isTablet) {
      return {
        width: 180,
        marginBottom: 80,
      };
    }
    if (Platform.OS === 'android') {
      // 折り返す幅と駅番号からの間隔は駅名の親枠で決める。
      return { width: '100%' };
    }
    return {
      width: 250,
      marginBottom: hasNumbering ? 150 : 120,
    };
  }, [hasNumbering]);

  if (en) {
    return (
      <Typography
        style={[
          styles.stationNameEn,
          styles.englishStationNameSpacing,
          stationNameEnExtraStyle,
          passed ? styles.grayColor : null,
        ]}
      >
        {stationNameR}
      </Typography>
    );
  }
  if (horizontal) {
    return (
      <Typography
        style={[
          styles.stationNameEn,
          stationNameEnExtraStyle,
          passed ? styles.grayColor : null,
        ]}
      >
        {station.name}
      </Typography>
    );
  }
  return (
    <FittedVerticalStationName bottom={styles.stationNameWest.bottom}>
      {station.name?.split('').map((c, j) => (
        <Typography
          style={[
            styles.stationNameWest,
            { bottom: 0 },
            passed ? styles.grayColor : null,
          ]}
          key={`${j + 1}${c}`}
        >
          {c}
        </Typography>
      ))}
    </FittedVerticalStationName>
  );
};

interface StationNameCellProps {
  arrived: boolean;
  stations: Station[];
  station: Station;
  index: number;
}

// Extract station numbering logic into a separate hook
const useStationNumberingData = (station: Station, passed: boolean) => {
  const getStationNumberIndex = useStationNumberIndexFunc();
  const stationNumberIndex = useMemo(
    () => getStationNumberIndex(station),
    [getStationNumberIndex, station]
  );
  const numberingObj = useMemo<StationNumber | undefined>(
    () => station.stationNumbers?.[stationNumberIndex],
    [station.stationNumbers, stationNumberIndex]
  );

  const stationNumberString = useMemo(
    () => numberingObj?.stationNumber?.split('-').join('') ?? '',
    [numberingObj?.stationNumber]
  );
  const stationNumberBGColor = useMemo(
    () => (passed ? '#aaa' : numberingObj?.lineSymbolColor) ?? '#000',
    [passed, numberingObj?.lineSymbolColor]
  );
  const stationNumberTextColor = useMemo(() => {
    if (passed) {
      return '#fff';
    }
    if (numberingObj?.lineSymbolShape?.includes('DARK_TEXT')) {
      return '#231f20';
    }
    return '#fff';
  }, [passed, numberingObj?.lineSymbolShape]);

  return {
    numberingObj,
    stationNumberString,
    stationNumberBGColor,
    stationNumberTextColor,
  };
};

// Extract station progress calculation into a separate hook
const useStationProgress = (
  arrived: boolean,
  index: number,
  stationInLoop: Station
) => {
  const leftStations = useAtomValue(leftStationsAtom);
  const station = useCurrentStation();
  // 現在地基準の現在駅。到着取りこぼしで記録上の現在駅が古いとき、ヘッダーの
  // 「まもなく」と一致する側へ前方補正された駅が返る。
  const displayStation = useLineBoardCurrentStation();
  const prevStation = usePreviousStation(false);
  // 前方補正が効いている(displayStation が記録上の現在駅より進んでいる)ときだけ
  // 走行中アンカーを補正後の駅へ切り替える。通常運行では従来どおり prevStation を使い、
  // 既存の currentStationIndex === -1 フォールバック挙動を完全に維持する。
  const isHealed = displayStation?.groupId !== station?.groupId;

  const currentStationIndex = useMemo(
    () =>
      leftStations.findIndex(
        (s) =>
          s.groupId ===
          (arrived ? station : isHealed ? displayStation : prevStation)?.groupId
      ),
    [arrived, station, displayStation, isHealed, leftStations, prevStation]
  );

  const passed = useMemo(
    () =>
      arrived
        ? index < currentStationIndex
        : index <= currentStationIndex ||
          (!index && !arrived) ||
          getIsPass(stationInLoop),
    [arrived, index, stationInLoop, currentStationIndex]
  );

  return { currentStationIndex, passed };
};

// Helper to determine if chevron should be shown
const useShowChevron = (
  arrived: boolean,
  currentStationIndex: number,
  index: number
): boolean => {
  return useMemo(
    () =>
      !arrived &&
      (currentStationIndex === index || (currentStationIndex === -1 && !index)),
    [arrived, currentStationIndex, index]
  );
};

// Helper to determine pass mark background color
const getPassMarkBackgroundColor = (
  passed: boolean,
  index: number,
  currentStationIndex: number
): string => {
  const isBeforeCurrentStation = index < currentStationIndex;
  const isAtCurrentStation = index === currentStationIndex;
  const shouldBeGray = passed && !isAtCurrentStation;

  if (shouldBeGray || isBeforeCurrentStation) {
    return '#aaa';
  }

  return '#fff';
};

// Helper to determine if pass mark should be shown
const shouldShowPassMark = (
  hasPassStationInRegion: boolean,
  index: number,
  stationsLength: number
): boolean => {
  return hasPassStationInRegion && index !== stationsLength - 1;
};

// Extract station dot indicators into a separate component
const StationDotIndicators: React.FC<{
  passed: boolean;
  arrived: boolean;
  currentStationIndex: number;
  index: number;
  hasPassStationInRegion: boolean;
  stations: Station[];
  transferLines: Line[];
  station: Station;
}> = ({
  passed,
  arrived,
  currentStationIndex,
  index,
  hasPassStationInRegion,
  stations,
  transferLines,
  station,
}) => {
  const showChevron = useShowChevron(arrived, currentStationIndex, index);
  const showTopBar = isTablet && transferLines.length > 0 && !passed;
  const showArrivedDot = arrived && currentStationIndex === index;
  const showPassMark = shouldShowPassMark(
    hasPassStationInRegion,
    index,
    stations.length
  );
  const passMarkBgColor = getPassMarkBackgroundColor(
    passed,
    index,
    currentStationIndex
  );

  return (
    <View
      style={[
        styles.lineDotWest,
        { backgroundColor: passed ? '#aaa' : '#fff' },
      ]}
    >
      {showTopBar ? <View style={styles.topBarWest} /> : null}

      {showArrivedDot ? <View style={styles.arrivedLineDotWest} /> : null}

      <View
        style={[
          styles.chevronWest,
          transferLines.length ? undefined : { marginTop: isTablet ? 8 : 2 },
        ]}
      >
        {showChevron ? <ChevronJRWest /> : null}
      </View>

      {showPassMark ? (
        <View
          style={[styles.passMarkWest, { backgroundColor: passMarkBgColor }]}
        />
      ) : null}

      {passed ? null : (
        <View style={styles.padLineMarksContainerWest}>
          <PadLineMarks
            shouldGrayscale={passed}
            transferLines={transferLines}
            station={station}
            theme={APP_THEME.JR_WEST}
          />
        </View>
      )}
    </View>
  );
};

const StationNameCell: React.FC<StationNameCellProps> = ({
  stations,
  arrived,
  station,
  index,
}: StationNameCellProps) => {
  const androidTablet = isTablet && Platform.OS === 'android';
  const allStations = useAtomValue(stationsAtom);
  const isEn = useAtomValue(isEnAtom);
  const { width: windowWidth } = useLandscapeWindowDimensions();

  const transferLines = useTransferLinesFromStation(station, {
    omitJR: true,
    omitRepeatingLine: true,
  });

  const nextStation = useNextStation(true, station);
  const { currentStationIndex, passed } = useStationProgress(
    arrived,
    index,
    station
  );

  const {
    numberingObj,
    stationNumberString,
    stationNumberBGColor,
    stationNumberTextColor,
  } = useStationNumberingData(station, passed);

  const hasPassStationInRegion = useHasPassStationInRegion(
    allStations,
    station,
    nextStation
  );

  const includesLongStationName = useIncludesLongStationName(stations);

  // 駅名を路線バーの上へ持ち上げる量。セルの paddingBottom で持ち上げると、
  // Yoga が駅名の Text を「セルの高さ - paddingBottom - marginBottom」以下の
  // 高さで測ってしまう。iPhone ではこれが2行分に届かず、iOS は枠に収まらない
  // 2行目を描かない。相対位置の bottom はレイアウト上の高さを消費しないので、
  // 見た目の位置を変えずに測定時の高さ制限だけを外せる。
  const stationNameBottom = useMemo(() => {
    if (isTablet) {
      return 0;
    }
    return numberingObj ? 110 : 88;
  }, [numberingObj]);

  const diagonal = isEn || includesLongStationName;
  const numberingMarginBottom = passed && isTablet ? -4 : -6;
  // セル下端から駅番号（番号なしなら路線バー）の上端までの距離。
  const anchorBottom = numberingObj
    ? styles.numberingContainerWest.height + numberingMarginBottom
    : BAR_BOTTOM_WEST +
      styles.barWest.height -
      (styles.stationNameContainerWestJO.bottom ?? 0);

  return (
    <View
      testID="station-name-cell-west"
      style={[
        styles.stationNameContainerWestJO,
        {
          width: windowWidth / 9,
          ...(androidTablet && { height: '100%' as const }),
        },
      ]}
    >
      <View
        testID="station-name-wrapper-west"
        style={[
          { bottom: stationNameBottom },
          // 駅名の行数をセルの寸法に反映させず、駅番号・乗換案内と同じ下端を基準にする。
          androidTablet && { position: 'absolute', left: 0, right: 0 },
          androidTablet &&
            diagonal && {
              left: styles.lineDotWest.width / 2,
              right: undefined,
              width: windowWidth / 9,
              bottom: anchorBottom + 4,
              transformOrigin: 'left bottom',
            },
          diagonal
            ? {
                transform: [{ rotate: '-55deg' }],
              }
            : null,
        ]}
      >
        <StationName
          station={station}
          en={isEn}
          horizontal={includesLongStationName}
          passed={passed}
          hasNumbering={!!numberingObj}
        />
      </View>
      {numberingObj ? (
        <View
          style={[
            styles.numberingContainerWest,
            {
              backgroundColor: stationNumberBGColor,
              marginBottom: numberingMarginBottom,
            },
          ]}
        >
          <Typography
            style={[
              styles.numberingTextWest,
              { color: stationNumberTextColor },
            ]}
          >
            {stationNumberString}
          </Typography>
        </View>
      ) : null}

      <StationDotIndicators
        passed={passed}
        arrived={arrived}
        currentStationIndex={currentStationIndex}
        index={index}
        hasPassStationInRegion={hasPassStationInRegion}
        stations={stations}
        transferLines={transferLines}
        station={station}
      />
    </View>
  );
};

const LineBoardWest: React.FC<Props> = ({
  stations,
  lineColors,
  arrivingLineColor,
}: Props) => {
  const selectedLine = useAtomValue(selectedLineAtom);
  const arrived = useAtomValue(displayArrivedAtom);
  const approaching = useAtomValue(displayApproachingAtom);
  const barWidth = useBarWidth();
  const dim = useLandscapeWindowDimensions();

  const isPassing = useIsPassing();
  const currentLine = useCurrentLine();

  const line = useMemo(
    () => currentLine || selectedLine,
    [currentLine, selectedLine]
  );

  const stationNameCellForMap = useCallback(
    (s: Station, i: number): React.ReactNode => (
      <StationNameCell
        key={s.id}
        station={s}
        stations={stations}
        arrived={!isPassing && !approaching && arrived}
        index={i}
      />
    ),
    [approaching, arrived, isPassing, stations]
  );

  // 線を駅のドットの中心で区切り、駅 k に着く区間を lineColors[k] で塗る。
  // 接続駅は到着する側の路線の駅として並ぶので、接続駅のドットの中心で色が変わる。
  // 最後のドットより先は、終端まで最後の駅の路線の色で塗る
  const barSegments = useMemo(() => {
    const boundaries = [
      0,
      ...getDotCenters(dim.width, lineColors.length),
      barWidth * 8,
    ];
    const colors = lineColors.length
      ? [
          arrivingLineColor || lineColors[0],
          ...lineColors.slice(1),
          lineColors.at(-1),
        ]
      : [undefined];
    return colors.map((color, i) => ({
      left: boundaries[i],
      width: Math.max(0, boundaries[i + 1] - boundaries[i]),
      color,
    }));
  }, [arrivingLineColor, barWidth, dim.width, lineColors]);

  if (!line) {
    return null;
  }

  return (
    <View style={styles.rootWestJO}>
      {barSegments.map((segment, i) => (
        <View
          key={`bar-${segment.left}`}
          style={[
            styles.barWest,
            {
              left: segment.left,
              backgroundColor: segment.color ?? line?.color ?? '#000',
              // 境界が物理ピクセルに揃わず白い継ぎ目が出ないよう、右へ 1px 食み出させる
              // (後の区間が上に描かれるので境界の位置は変わらない)
              width: segment.width + (i < barSegments.length - 1 ? 1 : 0),
            },
          ]}
        />
      ))}

      <View
        style={[
          styles.barTerminalWest,
          {
            borderBottomColor: line.color
              ? lineColors.at(-1) || line.color
              : '#000',
            left: isTablet ? dim.width - 72 + 6 : dim.width - 48 + 6,
          },
        ]}
      />
      <View style={styles.stationNameWrapper}>
        {stations.map(stationNameCellForMap)}
      </View>
    </View>
  );
};

const MemoLineBoardWest = React.memo(LineBoardWest);
const LineBoardWestWithCurrentStation = (props: Props) => {
  const station = useDisplayCurrentStation();
  return (
    <LineBoardCurrentStationContext value={station}>
      <MemoLineBoardWest {...props} />
    </LineBoardCurrentStationContext>
  );
};

export default React.memo(LineBoardWestWithCurrentStation);
