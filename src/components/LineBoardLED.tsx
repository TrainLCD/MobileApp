import { useAtomValue } from 'jotai';
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { StopCondition } from '~/@types/graphql';
import { FONTS, parenthesisRegexp, STATION_NAME_FONT_SIZE } from '../constants';
import {
  useAfterNextStation,
  useBounds,
  useCurrentLine,
  useCurrentTrainType,
  useDisplayNextStation,
  useLoopLine,
  type useNextStation,
  useNumbering,
  useTransferLines,
} from '../hooks';
import type { HeaderStoppingState } from '../models/HeaderTransitionState';
import { headerStateAtom } from '../store/atoms/navigation';
import { selectedDirectionAtom, stationsAtom } from '../store/atoms/station';
import {
  appendBusPlatform,
  getBusPlatformCodeForStop,
} from '../utils/busPlatform';
import { isBusLine } from '../utils/line';
import Marquee from './Marquee';
import Typography from './Typography';

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    gap: 16,
  },
  text: {
    fontSize: STATION_NAME_FONT_SIZE,
    fontFamily: FONTS.JFDotJiskan24h,
    color: 'white',
  },
  green: { color: 'green' },
  orange: { color: 'orange' },
  crimson: { color: 'crimson' },
});

const GreenText = ({ children }: { children: React.ReactNode }) => (
  <Typography numberOfLines={1} style={[styles.text, styles.green]}>
    {children}
  </Typography>
);
const OrangeText = ({ children }: { children: React.ReactNode }) => (
  <Typography numberOfLines={1} style={[styles.text, styles.orange]}>
    {children}
  </Typography>
);
const CrimsonText = ({ children }: { children: React.ReactNode }) => (
  <Typography numberOfLines={1} style={[styles.text, styles.crimson]}>
    {children}
  </Typography>
);

// Helper component for arriving state content
const ArrivingContent = ({
  nextStation,
  afterNextStation,
  transferLines,
  nextStationNumber,
}: {
  nextStation: ReturnType<typeof useNextStation>;
  afterNextStation: ReturnType<typeof useAfterNextStation>;
  transferLines: ReturnType<typeof useTransferLines>;
  nextStationNumber: ReturnType<typeof useNumbering>[0];
}) => (
  <>
    <GreenText>まもなく</GreenText>
    <OrangeText>{nextStation?.name}</OrangeText>
    <GreenText>です。</GreenText>
    {afterNextStation ? (
      <>
        <OrangeText>{nextStation?.name}</OrangeText>
        <GreenText>の次は</GreenText>
        <OrangeText>{afterNextStation?.name}</OrangeText>
        <GreenText>に停車いたします。</GreenText>
        {nextStation?.stopCondition !== StopCondition.All && (
          <>
            <CrimsonText>
              {nextStation?.name}
              は一部列車は通過いたします。
            </CrimsonText>
            <OrangeText>ご注意ください。</OrangeText>
          </>
        )}
      </>
    ) : null}

    {transferLines.length > 0 ? (
      <>
        <OrangeText>
          {transferLines.map((l) => l.nameShort).join('、')}
        </OrangeText>
        <GreenText>はお乗り換えです。</GreenText>
      </>
    ) : null}

    <GreenText>The next stop is</GreenText>
    <Typography numberOfLines={1}>
      <OrangeText>
        {nextStation?.nameRoman}
        {nextStationNumber ? `(${nextStationNumber.stationNumber})` : ''}
      </OrangeText>
      <GreenText>.</GreenText>
    </Typography>

    {afterNextStation ? (
      <>
        <GreenText>The stop after</GreenText>
        <Typography numberOfLines={1}>
          <OrangeText>
            {nextStation?.nameRoman}
            {nextStationNumber ? `(${nextStationNumber.stationNumber})` : ''}
          </OrangeText>
          <GreenText>,</GreenText>
        </Typography>

        <GreenText>will be</GreenText>

        <Typography numberOfLines={1}>
          <OrangeText>
            {afterNextStation?.nameRoman}
            {afterNextStation?.stationNumbers?.[0]
              ? `(${afterNextStation?.stationNumbers?.[0]?.stationNumber})`
              : ''}
          </OrangeText>
          <GreenText>.</GreenText>
        </Typography>
      </>
    ) : null}
    {transferLines.length > 0 ? (
      <>
        <GreenText>Please change here for</GreenText>

        <Typography numberOfLines={1}>
          <OrangeText>
            {transferLines
              .map((l) => l.nameRoman)
              .map((name, idx, arr) => {
                if (!idx) {
                  return name;
                }
                return idx === arr.length - 1 && arr.length > 1
                  ? ` and ${name}`
                  : `, ${name}`;
              })
              .join('')}
          </OrangeText>
          <GreenText>.</GreenText>
        </Typography>
      </>
    ) : null}
  </>
);

// 路線名と同じ現在路線を基準に、日英の案内でバスと電車を区別する。
const CurrentContent = ({
  line,
  trainTypeTexts,
  boundTexts,
}: {
  line: ReturnType<typeof useCurrentLine>;
  trainTypeTexts: [string, string];
  boundTexts: [string, string];
}) => {
  const isBus = isBusLine(line);
  return (
    <>
      <GreenText>
        {isBus ? 'このバスは、' : 'この電車は、'}
        {line?.nameShort?.replace(parenthesisRegexp, '')}
      </GreenText>
      <OrangeText>
        {trainTypeTexts[0]} {boundTexts[0]}行き
      </OrangeText>
      <GreenText>です。</GreenText>
      <GreenText>
        This is the {line?.nameRoman?.replace(parenthesisRegexp, '')}
      </GreenText>
      <OrangeText>{trainTypeTexts[1]}</OrangeText>
      <GreenText>{isBus ? 'bus for' : 'train for'}</GreenText>
      <Typography numberOfLines={1}>
        <OrangeText>{boundTexts[1]}</OrangeText>
        <GreenText>.</GreenText>
      </Typography>
    </>
  );
};

// Helper component for next stop content
const NextStopContent = ({
  nextStation,
  afterNextStation,
  transferLines,
  nextStationNumber,
}: {
  nextStation: ReturnType<typeof useNextStation>;
  afterNextStation: ReturnType<typeof useAfterNextStation>;
  transferLines: ReturnType<typeof useTransferLines>;
  nextStationNumber: ReturnType<typeof useNumbering>[0];
}) => (
  <>
    <GreenText>次は</GreenText>
    <OrangeText>{nextStation?.name}</OrangeText>
    <GreenText>です。</GreenText>
    {afterNextStation ? (
      <>
        <OrangeText>{nextStation?.name}</OrangeText>
        <GreenText>の次は</GreenText>
        <OrangeText>{afterNextStation?.name}</OrangeText>
        <GreenText>に停車いたします。</GreenText>
        {nextStation?.stopCondition !== StopCondition.All && (
          <>
            <CrimsonText>
              {nextStation?.name}
              は一部列車は通過いたします。
            </CrimsonText>
            <OrangeText>ご注意ください。</OrangeText>
          </>
        )}
      </>
    ) : null}
    {transferLines.length > 0 ? (
      <>
        <OrangeText>
          {transferLines.map((l) => l.nameShort).join('、')}
        </OrangeText>
        <GreenText>はお乗り換えです。</GreenText>
      </>
    ) : null}
    <GreenText>The next stop is</GreenText>
    <Typography numberOfLines={1}>
      <OrangeText>
        {nextStation?.nameRoman}
        {nextStationNumber ? `(${nextStationNumber.stationNumber})` : ''}
      </OrangeText>
      <GreenText>.</GreenText>
    </Typography>
    {afterNextStation ? (
      <>
        <GreenText>The stop after</GreenText>
        <Typography numberOfLines={1}>
          <OrangeText>
            {nextStation?.nameRoman}
            {nextStationNumber ? `(${nextStationNumber.stationNumber})` : ''}
          </OrangeText>
          <GreenText>,</GreenText>
        </Typography>

        <GreenText>will be</GreenText>
        <Typography numberOfLines={1}>
          <OrangeText>
            {afterNextStation?.nameRoman}
            {afterNextStation?.stationNumbers?.[0]
              ? `(${afterNextStation?.stationNumbers?.[0]?.stationNumber})`
              : ''}
          </OrangeText>
          <GreenText>.</GreenText>
        </Typography>
      </>
    ) : null}
    {transferLines.length > 0 ? (
      <>
        <GreenText>Please change here for</GreenText>
        <Typography numberOfLines={1}>
          <OrangeText>
            {transferLines
              .map((l) => l.nameRoman)
              .map((name, idx, arr) => {
                if (!idx) {
                  return name;
                }
                return idx === arr.length - 1 && arr.length > 1
                  ? ` and ${name}`
                  : `, ${name}`;
              })
              .join('')}
          </OrangeText>
          <GreenText>.</GreenText>
        </Typography>
      </>
    ) : null}
  </>
);

const LineBoardLED = () => {
  const selectedDirection = useAtomValue(selectedDirectionAtom);
  const stations = useAtomValue(stationsAtom);
  const headerState = useAtomValue(headerStateAtom);
  const line = useCurrentLine();

  const stoppingState = useMemo(
    () => headerState.split('_')[0] as HeaderStoppingState,
    [headerState]
  );

  // ヘッダーの「まもなく」と一致させるため現在地基準の次駅を使う
  const nextStation = useDisplayNextStation();
  const trainType = useCurrentTrainType();
  const { directionalStops } = useBounds(stations);
  const transferLines = useTransferLines();
  const [nextStationNumber] = useNumbering();
  const afterNextStation = useAfterNextStation();
  const [displayNextStop, displayAfterNextStop] = useMemo(
    () =>
      [nextStation, afterNextStation].map((stop) => {
        if (!stop) return stop;
        const code = getBusPlatformCodeForStop(stations, stop);
        if (!code) return stop;
        return {
          ...stop,
          name: appendBusPlatform(stop.name, code, 'ja'),
          nameRoman: appendBusPlatform(stop.nameRoman, code, 'en'),
        };
      }),
    [nextStation, afterNextStation, stations]
  );
  const {
    isLoopLine,
    isPartiallyLoopLine,
    isMeijoLine,
    isOsakaLoopLine,
    isYamanoteLine,
  } = useLoopLine();

  const trainTypeTexts = useMemo(() => {
    if (!line) {
      return ['', ''] as [string, string];
    }

    if (isMeijoLine) {
      return [
        selectedDirection === 'INBOUND' ? '左回り' : '右回り',
        selectedDirection === 'INBOUND' ? 'Counterclockwise' : 'Clockwise',
      ] as [string, string];
    }

    if ((isYamanoteLine || isOsakaLoopLine) && selectedDirection) {
      return [
        selectedDirection === 'INBOUND' ? '内回り' : '外回り',
        selectedDirection === 'INBOUND' ? 'Counterclockwise' : 'Clockwise',
      ] as [string, string];
    }

    return [
      trainType?.name?.replace(parenthesisRegexp, '') ?? '',
      trainType?.nameRoman?.replace(parenthesisRegexp, '') ?? '',
    ] as [string, string];
  }, [
    isMeijoLine,
    isOsakaLoopLine,
    isYamanoteLine,
    line,
    selectedDirection,
    trainType?.name,
    trainType?.nameRoman,
  ]);

  const boundTexts = useMemo(() => {
    const jaText = directionalStops
      .filter(Boolean)
      .map((station) => station.name?.replace(parenthesisRegexp, ''))
      .join('・');
    const enText = directionalStops
      .filter(Boolean)
      .map(
        (station) =>
          `${station?.nameRoman?.replace(parenthesisRegexp, '')}${
            station.stationNumbers?.[0]?.stationNumber
              ? `(${station.stationNumbers?.[0]?.stationNumber})`
              : ''
          }`
      )
      .join(' and ');
    return [
      `${jaText}${isLoopLine || isPartiallyLoopLine ? '方面' : ''}`,
      enText,
    ] as [string, string];
  }, [directionalStops, isLoopLine, isPartiallyLoopLine]);

  if (stoppingState === 'ARRIVING') {
    return (
      <Marquee>
        <View style={styles.container}>
          <ArrivingContent
            nextStation={displayNextStop}
            afterNextStation={displayAfterNextStop}
            transferLines={transferLines}
            nextStationNumber={nextStationNumber}
          />
        </View>
      </Marquee>
    );
  }

  if (stoppingState === 'CURRENT') {
    return (
      <Marquee>
        <View style={styles.container}>
          <CurrentContent
            line={line}
            trainTypeTexts={trainTypeTexts}
            boundTexts={boundTexts}
          />
        </View>
      </Marquee>
    );
  }

  return (
    <Marquee>
      <View style={styles.container}>
        <NextStopContent
          nextStation={displayNextStop}
          afterNextStation={displayAfterNextStop}
          transferLines={transferLines}
          nextStationNumber={nextStationNumber}
        />
      </View>
    </Marquee>
  );
};

export default React.memo(LineBoardLED);
